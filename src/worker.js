/* ==========================================================================
   Cloudflare Worker Entry · 托管 /api/* 与静态资源（wrangler.worker.jsonc）
   ========================================================================== */

import { handleApiRequest } from './app.js';
import { wrapD1WithMysqlCompat } from './db/sql-compat.js';
import { buildAdminDeniedHtml, checkAdminPageAccess } from './middleware/auth.js';
import { buildCspHeader, getStaticCachePolicy, resolveCdnConfig } from './shared/cdn.js';

function withStaticSecurityHeaders(resp, pathname, isHttps = false, env = {}) {
  const cdnConfig = resolveCdnConfig(env);
  const headers = new Headers(resp.headers);
  if (!headers.has('X-Content-Type-Options')) headers.set('X-Content-Type-Options', 'nosniff');
  if (!headers.has('X-Frame-Options')) headers.set('X-Frame-Options', 'SAMEORIGIN');
  if (!headers.has('Referrer-Policy')) headers.set('Referrer-Policy', 'same-origin');
  if (!headers.has('Permissions-Policy')) headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  if (!headers.has('Cross-Origin-Opener-Policy')) headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  if (!headers.has('Cross-Origin-Resource-Policy')) {
    headers.set('Cross-Origin-Resource-Policy', cdnConfig.enabled ? 'same-site' : 'same-origin');
  }
  if (!headers.has('X-DNS-Prefetch-Control')) headers.set('X-DNS-Prefetch-Control', 'off');
  if (!headers.has('Content-Security-Policy')) headers.set('Content-Security-Policy', buildCspHeader(cdnConfig.origins));
  if (isHttps && !headers.has('Strict-Transport-Security')) {
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  const contentType = (resp.headers.get('content-type') || '').toLowerCase();
  const lowerPath = String(pathname || '').toLowerCase();
  const isNonHtmlPath = /\.(css|js|mjs|json|svg|png|jpg|jpeg|gif|webp|ico|woff2?|ttf|map)$/i.test(lowerPath);
  if (contentType.includes('text/html') && isNonHtmlPath) {
    headers.set('Cache-Control', 'no-store');
    headers.set('CDN-Cache-Control', 'no-store');
  } else {
    const { cacheControl, cdnCacheControl } = getStaticCachePolicy(pathname, cdnConfig);
    headers.set('Cache-Control', cacheControl);
    headers.set('CDN-Cache-Control', cdnCacheControl);
  }
  return new Response(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers,
  });
}

const WORKER_BLOCKED_PREFIXES = ['/.data', '/.git', '/.agents', '/.workbuddy', '/.wrangler', '/migrations', '/src', '/scripts', '/docs', '/test'];
const WORKER_BLOCKED_FILES = new Set([
  '/server.mjs',
  '/package.json',
  '/package-lock.json',
  '/wrangler.worker.jsonc',
  '/wrangler.jsonc',
  '/wrangler.json',
  '/tsconfig.json',
  '/jsconfig.json',
  '/.gitignore',
  '/.assetsignore',
  '/.env',
]);

function decodeAndNormalizePath(rawPathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(String(rawPathname || '/'));
  } catch {
    return { ok: false, status: 400 };
  }
  if (decoded.includes('\0')) {
    return { ok: false, status: 400 };
  }
  const rawSegments = decoded.replace(/\\/g, '/').split('/');
  const stack = [];
  for (const seg of rawSegments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length === 0) return { ok: false, status: 403 };
      stack.pop();
      continue;
    }
    stack.push(seg);
  }
  const normalized = `/${stack.join('/')}`;
  const lower = normalized.toLowerCase();
  const hasHidden = stack.some((seg) => seg.startsWith('.'));
  const isRootJson = /^\/[^/]+\.json$/i.test(lower);
  if (
    hasHidden ||
    isRootJson ||
    WORKER_BLOCKED_FILES.has(lower) ||
    WORKER_BLOCKED_PREFIXES.some((p) => lower === p || lower.startsWith(`${p}/`))
  ) {
    return { ok: false, status: 403 };
  }
  return { ok: true, pathname: normalized, lower };
}

export default {
  async fetch(request, env, ctx) {
    try {
      const compatEnv = env && env.DB ? { ...env, DB: wrapD1WithMysqlCompat(env.DB) } : env;
      const url = new URL(request.url);
      const isHttps = url.protocol === 'https:';
      const norm = decodeAndNormalizePath(url.pathname);
      if (!norm.ok) {
        return new Response(norm.status === 400 ? 'Bad Request' : 'Forbidden', {
          status: norm.status,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' },
        });
      }
      if (norm.pathname === '/api' || norm.pathname.startsWith('/api/')) {
        if (norm.pathname !== url.pathname) {
          const rewrittenApi = new URL(norm.pathname + url.search, url.origin);
          return handleApiRequest(new Request(rewrittenApi.toString(), request), compatEnv, ctx);
        }
        return handleApiRequest(request, compatEnv, ctx);
      }
      if (norm.pathname === '/favicon.ico') {
        return new Response(null, {
          status: 204,
          headers: {
            'Cache-Control': 'public, max-age=86400',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method Not Allowed', {
          status: 405,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            Allow: 'GET, HEAD',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
      if (compatEnv.ASSETS && typeof compatEnv.ASSETS.fetch === 'function') {
        const cleanPath = norm.lower.replace(/\/+$/, '') || '/';
        const isAdminPage = cleanPath === '/admin' || cleanPath === '/admin.html';
        if (isAdminPage) {
          const gate = await checkAdminPageAccess(compatEnv.DB, request);
          if (!gate.allowed) {
            const denied = new Response(
              request.method === 'HEAD' ? null : buildAdminDeniedHtml(gate.status, gate.message),
              {
                status: gate.status,
                headers: {
                  'Content-Type': 'text/html; charset=utf-8',
                  'Cache-Control': 'private, no-store',
                  'CDN-Cache-Control': 'no-store',
                  Vary: 'Cookie',
                },
              },
            );
            return withStaticSecurityHeaders(denied, '/admin.html', isHttps, env);
          }
        }

        let targetPath = null;
        if (isAdminPage) targetPath = '/admin.html';
        else if (norm.pathname === '/tokens') targetPath = '/tokens.html';
        else if (norm.pathname === '/chat') targetPath = '/chat.html';
        else if (norm.pathname === '/compose') targetPath = '/compose.html';
        else if (norm.pathname === '/post' || norm.pathname.startsWith('/post/')) targetPath = '/post.html';
        else if (norm.pathname !== url.pathname) targetPath = norm.pathname;

        if (targetPath) {
          const rewritten = new URL(targetPath, url.origin);
          const method = request.method === 'HEAD' ? 'HEAD' : 'GET';
          const res = await env.ASSETS.fetch(new Request(rewritten.toString(), { method, headers: request.headers }));
          const secured = withStaticSecurityHeaders(res, targetPath, isHttps, env);
          if (isAdminPage) {
            const h = new Headers(secured.headers);
            h.set('Cache-Control', 'private, no-store');
            h.set('CDN-Cache-Control', 'no-store');
            h.set('Vary', 'Cookie');
            return new Response(secured.body, { status: secured.status, statusText: secured.statusText, headers: h });
          }
          return secured;
        }
        const res = await env.ASSETS.fetch(request);
        const secured = withStaticSecurityHeaders(res, norm.pathname, isHttps, env);
        if (isAdminPage) {
          const h = new Headers(secured.headers);
          h.set('Cache-Control', 'private, no-store');
          h.set('CDN-Cache-Control', 'no-store');
          h.set('Vary', 'Cookie');
          return new Response(secured.body, { status: secured.status, statusText: secured.statusText, headers: h });
        }
        return secured;
      }
      return new Response('Static assets binding not configured', { status: 404 });
    } catch (err) {
      console.error('[Worker Unhandled Error]', err);
      return new Response('Internal Server Error', {
        status: 500,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        },
      });
    }
  }
};

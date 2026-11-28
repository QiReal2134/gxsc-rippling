/* ==========================================================================
   Cloudflare Worker Entry · 托管 /api/* 与静态资源（wrangler.worker.jsonc）
   ========================================================================== */

import { handleApiRequest } from './app.js';
import { buildCspHeader, getStaticCachePolicy, resolveCdnConfig } from './shared/cdn.js';

function withStaticSecurityHeaders(resp, pathname, isHttps = false, env = {}) {
  const cdnConfig = resolveCdnConfig(env);
  const headers = new Headers(resp.headers);
  if (!headers.has('X-Content-Type-Options')) headers.set('X-Content-Type-Options', 'nosniff');
  if (!headers.has('X-Frame-Options')) headers.set('X-Frame-Options', 'SAMEORIGIN');
  if (!headers.has('Referrer-Policy')) headers.set('Referrer-Policy', 'same-origin');
  if (!headers.has('Content-Security-Policy')) headers.set('Content-Security-Policy', buildCspHeader(cdnConfig.origins));
  if (isHttps && !headers.has('Strict-Transport-Security')) {
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  const { cacheControl, cdnCacheControl } = getStaticCachePolicy(pathname, cdnConfig);
  if (!headers.has('Cache-Control')) headers.set('Cache-Control', cacheControl);
  if (!headers.has('CDN-Cache-Control')) headers.set('CDN-Cache-Control', cdnCacheControl);
  return new Response(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const isHttps = url.protocol === 'https:';
    if (url.pathname.startsWith('/api/')) {
      return handleApiRequest(request, env, ctx);
    }
    if (url.pathname === '/favicon.ico') {
      return new Response(null, { status: 204 });
    }
    if (env.ASSETS && typeof env.ASSETS.fetch === 'function') {
      let targetPath = null;
      if (url.pathname === '/admin') targetPath = '/admin.html';
      else if (url.pathname === '/tokens') targetPath = '/tokens.html';
      else if (url.pathname === '/chat') targetPath = '/chat.html';
      else if (url.pathname === '/post' || url.pathname.startsWith('/post/')) targetPath = '/post.html';

      if (targetPath) {
        const rewritten = new URL(targetPath, url.origin);
        const method = request.method === 'HEAD' ? 'HEAD' : 'GET';
        const res = await env.ASSETS.fetch(new Request(rewritten.toString(), { method, headers: request.headers }));
        return withStaticSecurityHeaders(res, targetPath, isHttps, env);
      }
      const res = await env.ASSETS.fetch(request);
      return withStaticSecurityHeaders(res, url.pathname, isHttps, env);
    }
    return new Response('Static assets binding not configured', { status: 404 });
  }
};

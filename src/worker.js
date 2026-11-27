/* ==========================================================================
   Cloudflare Worker Entry · 托管 /api/* 与静态资源（wrangler.worker.jsonc）
   ========================================================================== */

import { handleApiRequest } from './app.js';

const BASE_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'";

function withStaticSecurityHeaders(resp, isHttps = false) {
  const headers = new Headers(resp.headers);
  if (!headers.has('X-Content-Type-Options')) headers.set('X-Content-Type-Options', 'nosniff');
  if (!headers.has('X-Frame-Options')) headers.set('X-Frame-Options', 'SAMEORIGIN');
  if (!headers.has('Referrer-Policy')) headers.set('Referrer-Policy', 'same-origin');
  if (!headers.has('Content-Security-Policy')) headers.set('Content-Security-Policy', BASE_CSP);
  if (isHttps && !headers.has('Strict-Transport-Security')) {
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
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
      else if (url.pathname === '/post' || url.pathname.startsWith('/post/')) targetPath = '/post.html';

      if (targetPath) {
        const rewritten = new URL(targetPath, url.origin);
        const method = request.method === 'HEAD' ? 'HEAD' : 'GET';
        const res = await env.ASSETS.fetch(new Request(rewritten.toString(), { method, headers: request.headers }));
        return withStaticSecurityHeaders(res, isHttps);
      }
      const res = await env.ASSETS.fetch(request);
      return withStaticSecurityHeaders(res, isHttps);
    }
    return new Response('Static assets binding not configured', { status: 404 });
  }
};

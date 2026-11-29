/* ==========================================================================
   App Router · 统一 /api/* 业务路由入口（Cloudflare Worker 与 Node 24 共用）
   ========================================================================== */

import { IP_RATE_LIMIT, IP_RATE_WINDOW_MS, checkIpRateLimit, fail, recordIpAccess } from './shared/http.js';
import { resolveCdnConfig } from './shared/cdn.js';
import { ensureSeeded } from './db/seed.js';
import { isSecureRequest, resolveSession } from './middleware/auth.js';
import { checkLoginWall } from './middleware/loginWall.js';
import { withApiCache } from './middleware/cache.js';
import { handleSystemRoutes } from './routes/system.js';
import { handleAuthRoutes } from './routes/auth.js';
import { handleRecommendRoutes } from './routes/recommend.js';
import { handleBlockRoutes } from './routes/blocks.js';
import { handlePostRoutes } from './routes/posts.js';
import { handleChatRoutes } from './routes/chat.js';
import { handleCheckinRoutes } from './routes/checkin.js';
import { handleAdminRoutes } from './routes/admin.js';

const seededDbs = new WeakSet();

const ROUTE_HANDLERS = [
  handleSystemRoutes,
  handleAuthRoutes,
  handleRecommendRoutes,
  handleBlockRoutes,
  handlePostRoutes,
  handleChatRoutes,
  handleCheckinRoutes,
  handleAdminRoutes,
];

function checkCsrfOrigin(request, env, url) {
  const method = request.method;
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;

  const cdnOrigins = resolveCdnConfig(env).origins;
  const trusted = [
    ...String(env.TRUSTED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    ...cdnOrigins,
  ];
  const isAllowedOrigin = (val) => val === url.origin || trusted.includes(val);

  const secFetchSite = (request.headers.get('sec-fetch-site') || '').trim().toLowerCase();
  const origin = request.headers.get('origin');
  if (secFetchSite) {
    if (secFetchSite === 'cross-site') return false;
    if (secFetchSite === 'same-site' && (!origin || !trusted.includes(origin))) return false;
    if (secFetchSite === 'none' && (!origin || !isAllowedOrigin(origin))) return false;
    if (secFetchSite !== 'same-origin' && secFetchSite !== 'none' && secFetchSite !== 'same-site') {
      return false;
    }
  }

  if (origin) return isAllowedOrigin(origin);

  const referer = request.headers.get('referer');
  if (referer) {
    try {
      return isAllowedOrigin(new URL(referer).origin);
    } catch {
      return false;
    }
  }

  return true; // 无 Origin/Referer 的非浏览器客户端请求（配合下方 JSON Content-Type 门禁）
}

function hasJsonContentType(request) {
  const method = request.method;
  if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH' && method !== 'DELETE') return true;
  const ct = (request.headers.get('content-type') || '').trim().toLowerCase();
  if (ct) return ct === 'application/json' || ct.startsWith('application/json;');
  const len = Number(request.headers.get('content-length') || '0');
  return len === 0 && request.body === null;
}

function computeWeakEtag(text) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  return `W/"${text.length.toString(16)}-${(h1 >>> 0).toString(16)}${(h2 >>> 0).toString(16)}"`;
}

function matchesIfNoneMatch(headerVal, etag) {
  if (!headerVal) return false;
  return headerVal.split(',').some((tag) => {
    const t = tag.trim();
    return t === '*' || t === etag || t === etag.replace(/^W\//, '');
  });
}

async function withApiEtag(request, res) {
  const method = request.method;
  if ((method !== 'GET' && method !== 'HEAD') || !res || res.status !== 200) {
    return res;
  }
  const headers = new Headers(res.headers);
  const bodyText = await res.text();
  const etag = headers.get('etag') || computeWeakEtag(bodyText);
  headers.set('ETag', etag);

  const ifNoneMatch = request.headers.get('if-none-match');
  if (matchesIfNoneMatch(ifNoneMatch, etag)) {
    const notModHeaders = new Headers();
    for (const k of [
      'etag',
      'cache-control',
      'cdn-cache-control',
      'x-edge-cache',
      'vary',
      'content-type',
      'strict-transport-security',
      'x-content-type-options',
      'x-frame-options',
      'referrer-policy',
      'cross-origin-resource-policy',
      'content-security-policy',
    ]) {
      if (headers.has(k)) notModHeaders.set(k, headers.get(k));
    }
    return new Response(null, { status: 304, headers: notModHeaders });
  }

  return new Response(method === 'HEAD' ? null : bodyText, {
    status: 200,
    statusText: res.statusText,
    headers,
  });
}

export async function handleApiRequest(request, env, ctx) {
  const db = env.DB;
  if (!db) return fail('DB_NOT_BOUND', '数据库未绑定（需绑定名为 DB）', 500);

  try {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const secureCookie = isSecureRequest(request);

    const ipLimitRaw = env.IP_RATE_LIMIT !== undefined && env.IP_RATE_LIMIT !== ''
      ? Number(env.IP_RATE_LIMIT)
      : IP_RATE_LIMIT;
    const ipAllowed = checkIpRateLimit(request, ipLimitRaw, IP_RATE_WINDOW_MS, env);
    if (method !== 'OPTIONS') {
      const ipAccessTask = recordIpAccess(db, request, { path, method, isBlocked: !ipAllowed, env });
      if (ctx?.waitUntil) {
        ctx.waitUntil(Promise.resolve(ipAccessTask).catch(() => {}));
      } else {
        await ipAccessTask;
      }
    }
    if (!ipAllowed) {
      return fail('RATE_LIMITED', '请求过于频繁', 429, { 'Retry-After': '1' });
    }

    if (!checkCsrfOrigin(request, env, url)) {
      return fail('CSRF_FORBIDDEN', '非法跨站请求来源', 403);
    }
    if (!hasJsonContentType(request)) {
      return fail('UNSUPPORTED_MEDIA_TYPE', '写请求必须使用 application/json', 415);
    }

    if (method === 'OPTIONS') {
      return new Response(null, { status: 204 });
    }

    if (!seededDbs.has(db) && env.AUTO_SEED === 'true' && env.NODE_ENV !== 'production') {
      await ensureSeeded(db, env);
      seededDbs.add(db);
    }

    /* 1. 会话中间件 */
    const { user, session, token } = await resolveSession(db, request);

    /* 2. 三档登录墙中间件 */
    const wallResp = await checkLoginWall(db, request, user);
    if (wallResp) return wallResp;

    /* 3. 边缘缓存包装 + 模块化路由分发 + ETag 条件请求 (304 省流量) */
    const cacheUserKey = user ? `${user.id}:${user.permissions}` : null;
    const res = await withApiCache(db, request, cacheUserKey, async () => {
      const routeCtx = { db, env, ctx, request, url, path, method, user, session, token, secureCookie };
      for (const route of ROUTE_HANDLERS) {
        const out = await route(routeCtx);
        if (out) return out;
      }
      return fail('NOT_FOUND', `未找到接口 ${method} ${path}`, 404);
    }, { ctx });
    const finalRes = await withApiEtag(request, res);
    if (secureCookie && !finalRes.headers.has('Strict-Transport-Security')) {
      const secHeaders = new Headers(finalRes.headers);
      secHeaders.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      return new Response(finalRes.body, {
        status: finalRes.status,
        statusText: finalRes.statusText,
        headers: secHeaders,
      });
    }
    return finalRes;
  } catch (err) {
    if (err && err.status === 413) {
      return fail(err.code || 'PAYLOAD_TOO_LARGE', err.message || '请求体超过大小限制', 413);
    }
    console.error('[API Error]', err);
    return fail('INTERNAL_ERROR', '服务器内部错误', 500);
  }
}

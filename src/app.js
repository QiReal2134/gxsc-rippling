/* ==========================================================================
   App Router · 统一 /api/* 业务路由入口（Cloudflare Worker 与 Node 24 共用）
   ========================================================================== */

import { fail } from './shared/http.js';
import { ensureSeeded } from './db/seed.js';
import { isSecureRequest, resolveSession } from './middleware/auth.js';
import { checkLoginWall } from './middleware/loginWall.js';
import { withApiCache } from './middleware/cache.js';
import { handleSystemRoutes } from './routes/system.js';
import { handleAuthRoutes } from './routes/auth.js';
import { handleRecommendRoutes } from './routes/recommend.js';
import { handleBlockRoutes } from './routes/blocks.js';
import { handlePostRoutes } from './routes/posts.js';
import { handleAdminRoutes } from './routes/admin.js';

const seededDbs = new WeakSet();

const ROUTE_HANDLERS = [
  handleSystemRoutes,
  handleAuthRoutes,
  handleRecommendRoutes,
  handleBlockRoutes,
  handlePostRoutes,
  handleAdminRoutes
];

function checkCsrfOrigin(request, env, url) {
  const method = request.method;
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;

  const trusted = String(env.TRUSTED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const isAllowedOrigin = (val) => val === url.origin || trusted.includes(val);

  const secFetchSite = (request.headers.get('sec-fetch-site') || '').trim().toLowerCase();
  const origin = request.headers.get('origin');
  if (secFetchSite) {
    if (secFetchSite === 'cross-site') return false;
    if (secFetchSite === 'same-site' && (!origin || !trusted.includes(origin))) return false;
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
  if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH') return true;
  const ct = (request.headers.get('content-type') || '').trim().toLowerCase();
  if (ct) return ct === 'application/json' || ct.startsWith('application/json;');
  const len = Number(request.headers.get('content-length') || '0');
  return len === 0 && request.body === null;
}

export async function handleApiRequest(request, env) {
  const db = env.DB;
  if (!db) return fail('DB_NOT_BOUND', '数据库未绑定（需绑定名为 DB）', 500);

  if (!seededDbs.has(db) && env.AUTO_SEED !== 'false') {
    await ensureSeeded(db);
    seededDbs.add(db);
  }

  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const secureCookie = isSecureRequest(request);

  if (!checkCsrfOrigin(request, env, url)) {
    return fail('CSRF_FORBIDDEN', '非法跨站请求来源', 403);
  }
  if (!hasJsonContentType(request)) {
    return fail('UNSUPPORTED_MEDIA_TYPE', '写请求必须使用 application/json', 415);
  }

  try {
    /* 1. 会话中间件 */
    const { user, session, token } = await resolveSession(db, request);

    /* 2. 三档登录墙中间件 */
    const wallResp = await checkLoginWall(db, request, user);
    if (wallResp) return wallResp;

    /* 3. 边缘缓存包装 + 模块化路由分发 */
    return await withApiCache(db, request, token, async () => {
      const ctx = { db, env, request, url, path, method, user, session, token, secureCookie };
      for (const route of ROUTE_HANDLERS) {
        const res = await route(ctx);
        if (res) return res;
      }
      return fail('NOT_FOUND', `未找到接口 ${method} ${path}`, 404);
    });
  } catch (err) {
    console.error('[API Error]', err);
    return fail('INTERNAL_ERROR', '服务器内部错误', 500);
  }
}

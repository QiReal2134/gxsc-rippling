/* ==========================================================================
   LoginWall Middleware · 三档登录墙（严格遵循 docs/login-wall.md）
   - none：游客与登录用户一致可读
   - soft：游客仅允许读取单条帖子、评论、作者资料、单板块详情与聊天室首屏只读预览（仅 GET，历史翻页需登录）
   - hard：游客仅允许访问白名单（auth / config / setup / bootstrap / health / permissions/me）
   - 带 10 秒进程内缓存，保存配置时立即失效
   ========================================================================== */

import { getSiteConfigRow } from '../db/config.js';
import { fail } from '../shared/http.js';
import { PERM, hasPerm } from '../shared/permissions.js';

const WALL_TTL_MS = 10_000;
let wallCacheVersion = 0;
const wallCacheByDb = new WeakMap();

export function invalidateLoginWallCache() {
  wallCacheVersion += 1;
}

async function getEffectiveWall(db) {
  const now = Date.now();
  const cached = wallCacheByDb.get(db);
  if (cached && cached.version === wallCacheVersion && now < cached.expiresAt) {
    return cached;
  }
  const { initialized, config } = await getSiteConfigRow(db);
  const entry = {
    version: wallCacheVersion,
    expiresAt: now + WALL_TTL_MS,
    initialized,
    mode: initialized ? config.loginWall : 'none', // 未初始化时豁免整面墙
  };
  wallCacheByDb.set(db, entry);
  return entry;
}

const ALWAYS_ALLOW_EXACT = new Set([
  '/api/config',
  '/api/setup/status',
  '/api/setup/initialize',
  '/api/bootstrap',
  '/api/health',
  '/api/permissions/me',
]);

export async function checkLoginWall(db, request, user) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (
    path.startsWith('/api/auth/') ||
    path === '/api/image' ||
    path.startsWith('/api/image/') ||
    ALWAYS_ALLOW_EXACT.has(path)
  ) {
    return null;
  }

  if (user) {
    if (!hasPerm(user.permissions, PERM.ENTER_SITE)) {
      return fail('FORBIDDEN', '当前账号无权访问社区', 403);
    }
    return null;
  }

  const { mode } = await getEffectiveWall(db);
  if (mode === 'none') return null;

  if (mode === 'soft' && request.method === 'GET') {
    if (path === '/api/post' && url.searchParams.get('id')) return null;
    if (path === '/api/post/comments') return null;
    if (path === '/api/user/profile') return null;
    if (path === '/api/block' && (url.searchParams.get('id') || url.searchParams.get('slug'))) return null;
    if (path === '/api/chat/rooms' || path === '/api/chat/messages') return null;
  }

  return fail('UNAUTHORIZED', '当前社区访问受限，请先登录校园账号', 401);
}


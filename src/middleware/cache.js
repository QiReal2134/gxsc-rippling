/* ==========================================================================
   Edge / Memory Cache · 响应缓存层（遵循 docs/performance.md）
   - /api/config (60s 共享)
   - /api/setup/status (60s 共享)
   - /api/recommend (30s 按用户 token SHA-256 分桶 + 配置版本，返回 private, max-age=15)
   ========================================================================== */

import { sha256Hex } from '../shared/crypto.js';
import { getSiteConfigRow } from '../db/config.js';

const store = new Map();
const MAX_CACHE_ENTRIES = 500;

function pruneCache(now) {
  for (const [k, v] of store) {
    if (v.expiresAt <= now) store.delete(k);
  }
  while (store.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = store.keys().next().value;
    if (oldestKey === undefined) break;
    store.delete(oldestKey);
  }
}

export function purgeApiCache() {
  store.clear();
}

export async function withApiCache(db, request, sessionToken, handler) {
  if (request.method !== 'GET') return handler();

  const url = new URL(request.url);
  const path = url.pathname;

  let ttlMs = 0;
  let perUser = false;
  if (path === '/api/config' || path === '/api/setup/status') {
    ttlMs = 60_000;
  } else if (path === '/api/recommend') {
    ttlMs = 30_000;
    perUser = true;
  } else {
    return handler();
  }

  try {
    let cacheKey = perUser ? `${path}?${url.searchParams.toString()}` : path;
    if (perUser) {
      const { updatedAt } = await getSiteConfigRow(db);
      const bucket = sessionToken ? (await sha256Hex(sessionToken)).slice(0, 16) : 'anon';
      cacheKey += `|u=${bucket}|v=${updatedAt}`;
    }

    const now = Date.now();
    const hit = store.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      const headers = new Headers(hit.headers);
      headers.set('X-Edge-Cache', 'HIT');
      headers.set('Cache-Control', perUser ? 'private, no-cache' : 'public, no-cache');
      return new Response(hit.body, { status: hit.status, headers });
    }

    const res = await handler();
    if (res.status !== 200) return res;

    const cloned = res.clone();
    const bodyText = await cloned.text();
    const cleanHeaders = {};
    res.headers.forEach((val, key) => {
      const low = key.toLowerCase();
      if (low !== 'set-cookie' && low !== 'cache-control') cleanHeaders[key] = val;
    });

    if (store.size >= MAX_CACHE_ENTRIES) pruneCache(now);
    store.set(cacheKey, {
      status: res.status,
      headers: cleanHeaders,
      body: bodyText,
      expiresAt: now + ttlMs
    });

    const outHeaders = new Headers(res.headers);
    outHeaders.set('X-Edge-Cache', 'MISS');
    outHeaders.set('Cache-Control', perUser ? 'private, no-cache' : 'public, no-cache');
    return new Response(bodyText, { status: res.status, headers: outHeaders });
  } catch {
    /* docs/performance.md：缓存层任何异常退化为不缓存照常返回，绝不搞坏请求 */
    return handler();
  }
}

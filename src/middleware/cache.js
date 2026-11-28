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
const EDGE_CACHE_ORIGIN = 'https://edge-cache.internal';
let feedVersion = Date.now();

function getEdgeCache() {
  return typeof caches !== 'undefined' && caches && caches.default ? caches.default : null;
}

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

export function purgeApiCache(context = null) {
  feedVersion = Math.max(feedVersion + 1, Date.now());
  store.clear();
  const edgeCache = getEdgeCache();
  if (edgeCache) {
    const deleteTask = Promise.allSettled([
      edgeCache.delete(`${EDGE_CACHE_ORIGIN}/api/config`),
      edgeCache.delete(`${EDGE_CACHE_ORIGIN}/api/setup/status`),
      edgeCache.delete(`${EDGE_CACHE_ORIGIN}/api/changelog`)
    ]).catch(() => {});
    context?.ctx?.waitUntil?.(deleteTask);
  }
}

function buildClientHeaders(rawHeaders, perUser, cacheState, path = '') {
  const headers = new Headers(rawHeaders);
  headers.set('X-Edge-Cache', cacheState);
  if (path === '/api/changelog') {
    headers.set('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    headers.set('CDN-Cache-Control', 'public, max-age=600, stale-while-revalidate=1800');
    return headers;
  }
  headers.set(
    'Cache-Control',
    perUser ? 'private, max-age=15' : 'public, max-age=30, stale-while-revalidate=60'
  );
  headers.set(
    'CDN-Cache-Control',
    perUser ? 'private' : 'public, max-age=30, stale-while-revalidate=60'
  );
  return headers;
}

export async function withApiCache(db, request, sessionToken, handler, context = null) {
  if (request.method !== 'GET') return handler();

  const url = new URL(request.url);
  const path = url.pathname;

  let ttlMs = 0;
  let perUser = false;
  if (path === '/api/config' || path === '/api/setup/status') {
    ttlMs = 60_000;
  } else if (path === '/api/changelog' && url.searchParams.get('refresh') !== '1') {
    ttlMs = 600_000;
  } else if (path === '/api/recommend' || path === '/api/block/list') {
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
      if (path === '/api/recommend') {
        cacheKey += `|fv=${feedVersion}`;
      }
    }

    const now = Date.now();
    const hit = store.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      return new Response(hit.body, {
        status: hit.status,
        headers: buildClientHeaders(hit.headers, perUser, 'HIT', path)
      });
    }

    const edgeCache = getEdgeCache();
    const edgeReq = edgeCache ? new Request(`${EDGE_CACHE_ORIGIN}${cacheKey}`) : null;
    if (edgeCache && edgeReq) {
      const edgeHit = await edgeCache.match(edgeReq);
      if (edgeHit) {
        return new Response(edgeHit.body, {
          status: edgeHit.status,
          headers: buildClientHeaders(edgeHit.headers, perUser, 'HIT', path)
        });
      }
    }

    const res = await handler();
    if (res.status !== 200) return res;
    if (res.headers.get('x-cache-bypass') === '1') {
      return res;
    }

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

    if (edgeCache && edgeReq) {
      const edgeHeaders = new Headers(cleanHeaders);
      edgeHeaders.set('Cache-Control', `public, max-age=${Math.floor(ttlMs / 1000)}`);
      const putTask = edgeCache
        .put(edgeReq, new Response(bodyText, { status: res.status, headers: edgeHeaders }))
        .catch(() => {});
      context?.ctx?.waitUntil?.(putTask);
    }

    return new Response(bodyText, {
      status: res.status,
      headers: buildClientHeaders(res.headers, perUser, 'MISS', path)
    });
  } catch {
    /* docs/performance.md：缓存层任何异常退化为不缓存照常返回，绝不搞坏请求 */
    return handler();
  }
}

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
    ]).catch(() => { /* ignore */ });
    context?.ctx?.waitUntil?.(deleteTask);
  }
}

function buildClientHeaders(rawHeaders, perUser, cacheState) {
  const headers = new Headers(rawHeaders);
  headers.set('X-Edge-Cache', cacheState);
  headers.set(
    'Cache-Control',
    perUser ? 'private, max-age=15' : 'public, max-age=30, stale-while-revalidate=60'
  );
  headers.set(
    'CDN-Cache-Control',
    perUser ? 'private' : 'public, max-age=30, stale-while-revalidate=60'
  );
  if (perUser) {
    const existingVary = headers.get('Vary') || '';
    const varyParts = existingVary.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (!varyParts.includes('cookie')) {
      headers.set('Vary', existingVary ? `${existingVary}, Cookie` : 'Cookie');
    }
  }
  return headers;
}

export async function withApiCache(db, request, userKey, handler, context = null) {
  if (request.method !== 'GET') return handler();

  const url = new URL(request.url);
  const path = url.pathname;

  let ttlMs = 0;
  let perUser = false;
  if (path === '/api/config' || path === '/api/setup/status') {
    ttlMs = 60_000;
  } else if (path === '/api/recommend' || path === '/api/block/list') {
    ttlMs = 30_000;
    perUser = true;
  } else {
    return handler();
  }

  try {
    let cacheKey = perUser ? `${path}?${url.searchParams.toString()}` : path;
    if (perUser) {
      let scopeSuffix = '';
      if (userKey) {
        const uid = String(userKey).split(':')[0];
        if (uid) {
          const [bmRows, pvaRows] = await Promise.all([
            db.prepare('SELECT block_id, permissions FROM block_member WHERE user_id = ?').bind(uid).all(),
            db.prepare('SELECT post_id FROM post_visibility_allow WHERE user_id = ?').bind(uid).all()
          ]);
          const aclTokens = [
            ...(bmRows.results || []).map((r) => `b:${r.block_id}:${r.permissions}`),
            ...(pvaRows.results || []).map((r) => `p:${r.post_id}`)
          ].sort();
          scopeSuffix = aclTokens.join(',');
        }
      }
      const { updatedAt } = await getSiteConfigRow(db);
      const bucket = userKey ? (await sha256Hex(`${userKey}|${scopeSuffix}`)).slice(0, 16) : 'anon';
      cacheKey += `|u=${bucket}|v=${updatedAt}|fv=${feedVersion}`;
    }

    const now = Date.now();
    const hit = store.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      return new Response(hit.body, {
        status: hit.status,
        headers: buildClientHeaders(hit.headers, perUser, 'HIT'),
      });
    }

    /* 个性化接口仅使用进程内内存缓存与客户端私有缓存，不写入跨 isolate 共享的 caches.default */
    const edgeCache = perUser ? null : getEdgeCache();
    const edgeReq = edgeCache ? new Request(`${EDGE_CACHE_ORIGIN}${cacheKey}`) : null;
    if (edgeCache && edgeReq) {
      const edgeHit = await edgeCache.match(edgeReq);
      if (edgeHit) {
        return new Response(edgeHit.body, {
          status: edgeHit.status,
          headers: buildClientHeaders(edgeHit.headers, perUser, 'HIT'),
        });
      }
    }

    const res = await handler();
    if (res.status !== 200) return res;

    const cloned = res.clone();
    const bodyText = await cloned.text();
    const cleanHeaders = {};
    res.headers.forEach((val, key) => {
      const low = key.toLowerCase();
      if (
        low !== 'set-cookie' &&
        low !== 'cache-control' &&
        low !== '__proto__' &&
        low !== 'constructor' &&
        low !== 'prototype'
      ) {
        cleanHeaders[key] = val;
      }
    });

    if (store.size >= MAX_CACHE_ENTRIES) pruneCache(now);
    store.set(cacheKey, {
      status: res.status,
      headers: cleanHeaders,
      body: bodyText,
      expiresAt: now + ttlMs,
    });

    if (edgeCache && edgeReq) {
      const edgeHeaders = new Headers(cleanHeaders);
      edgeHeaders.set('Cache-Control', `public, max-age=${Math.floor(ttlMs / 1000)}`);
      const putTask = edgeCache
        .put(edgeReq, new Response(bodyText, { status: res.status, headers: edgeHeaders }))
        .catch(() => { /* ignore */ });
      context?.ctx?.waitUntil?.(putTask);
    }

    return new Response(bodyText, {
      status: res.status,
      headers: buildClientHeaders(res.headers, perUser, 'MISS'),
    });
  } catch {
    /* docs/performance.md：缓存层任何异常退化为不缓存照常返回，绝不搞坏请求 */
    return handler();
  }
}


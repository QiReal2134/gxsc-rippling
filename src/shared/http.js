/* ==========================================================================
   HTTP & Audit Helpers · 统一响应封装、限流、输入解析与审计日志工具
   ========================================================================== */

import { randomId } from './crypto.js';
import { resolveCdnConfig } from './cdn.js';

export const MAX_PASSWORD_LEN = 128;

const authRateMap = new Map();
const accountFailMap = new Map();
const writeRateMap = new Map();
const ipRateMap = new Map();
const AUTH_RATE_WINDOW_MS = 60_000;
const AUTH_RATE_LIMIT = 30;
export const IP_RATE_WINDOW_MS = 1_000;
export const IP_RATE_LIMIT = 5;
const MAX_RATE_BUCKETS = 2000;

export function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders
    }
  });
}

export function ok(data, extraHeaders = {}) {
  return json({ success: true, data }, 200, extraHeaders);
}

export function fail(code, message, status = 400, extraHeaders = {}) {
  return json({ success: false, error: { code, message } }, status, extraHeaders);
}

const MAX_JSON_BODY_BYTES = 1024 * 1024;
const bodyTextEncoder = new TextEncoder();

function createPayloadTooLargeError() {
  const err = new Error('请求体超过大小限制');
  err.status = 413;
  err.code = 'PAYLOAD_TOO_LARGE';
  return err;
}

export async function readBody(request) {
  const contentLen = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(contentLen) && contentLen > MAX_JSON_BODY_BYTES) {
    throw createPayloadTooLargeError();
  }
  let raw = '';
  try {
    raw = await request.text();
  } catch {
    return {};
  }
  if (!raw) return {};
  if (bodyTextEncoder.encode(raw).byteLength > MAX_JSON_BODY_BYTES) {
    throw createPayloadTooLargeError();
  }
  try {
    const data = JSON.parse(raw);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function extractFirstIp(raw) {
  if (!raw) return '';
  const ip = String(raw).split(',')[0].trim().replace(/^::ffff:/i, '');
  return ip;
}

export function getClientIp(request, env = null) {
  if (env) {
    const cdn = resolveCdnConfig(env);
    for (const h of cdn.ipHeaders) {
      const ip = extractFirstIp(request.headers.get(h));
      if (ip) return ip;
    }
  }
  const cfIp = extractFirstIp(request.headers.get('cf-connecting-ip'));
  if (cfIp) return cfIp;
  const fallbackIp = extractFirstIp(request.headers.get('x-rippling-client-ip'));
  return fallbackIp || 'unknown';
}

function consumeRateBucket(map, key, limit, windowMs) {
  const now = Date.now();
  let bucket = map.get(key);
  if (!bucket || bucket.resetAt <= now) {
    if (map.size > 1000) {
      for (const [k, v] of map) {
        if (v.resetAt <= now) map.delete(k);
      }
      while (map.size >= MAX_RATE_BUCKETS) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
    }
    bucket = { count: 0, resetAt: now + windowMs };
    map.set(key, bucket);
  }
  bucket.count += 1;
  return bucket.count <= limit;
}

export function checkAuthRateLimit(request, action, limit = AUTH_RATE_LIMIT, env = null) {
  const ip = getClientIp(request, env);
  return consumeRateBucket(authRateMap, `${action}:${ip}`, limit, AUTH_RATE_WINDOW_MS);
}

export function checkIpRateLimit(request, limit = IP_RATE_LIMIT, windowMs = IP_RATE_WINDOW_MS, env = null) {
  if (!Number.isFinite(limit) || limit <= 0) return true;
  const ip = getClientIp(request, env);
  return consumeRateBucket(ipRateMap, ip, limit, windowMs);
}

export async function recordIpAccess(db, request, { path = '/', method = 'GET', isBlocked = false, env = null } = {}) {
  if (!db) return;
  try {
    const ip = getClientIp(request, env) || 'unknown';
    const now = new Date().toISOString();
    const safeMethod = String(method || 'GET').slice(0, 12);
    const safePath = String(path || '/').slice(0, 200);
    const safeUa = String(request.headers.get('user-agent') || '').slice(0, 200);
    const blockedInc = isBlocked ? 1 : 0;

    await db
      .prepare(
        `INSERT INTO ip_access_log (
           ip, hit_count, blocked_count, last_method, last_path, last_user_agent, first_seen_at, last_seen_at
         ) VALUES (?, 1, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(ip) DO UPDATE SET
           hit_count = ip_access_log.hit_count + 1,
           blocked_count = ip_access_log.blocked_count + excluded.blocked_count,
           last_method = excluded.last_method,
           last_path = excluded.last_path,
           last_user_agent = excluded.last_user_agent,
           last_seen_at = excluded.last_seen_at`
      )
      .bind(ip, blockedInc, safeMethod, safePath, safeUa, now, now)
      .run();
  } catch {
    /* IP 访问日志记录失败不阻断业务请求 */
  }
}

export function checkAccountLockout(action, account) {
  const acc = String(account || '').trim().toLowerCase();
  if (!acc) return true;
  const key = `${action}:${acc}`;
  const entry = accountFailMap.get(key);
  if (!entry) return true;
  const now = Date.now();
  if (entry.lockUntil > now) return false;
  if (entry.resetAt <= now) {
    accountFailMap.delete(key);
  }
  return true;
}

export function recordAuthFailure(action, account) {
  const acc = String(account || '').trim().toLowerCase();
  if (!acc) return;
  const key = `${action}:${acc}`;
  const now = Date.now();
  let entry = accountFailMap.get(key);
  if (!entry || entry.resetAt <= now) {
    if (accountFailMap.size >= MAX_RATE_BUCKETS) {
      for (const [k, v] of accountFailMap) {
        if (v.resetAt <= now) accountFailMap.delete(k);
      }
      while (accountFailMap.size >= MAX_RATE_BUCKETS) {
        const oldest = accountFailMap.keys().next().value;
        if (oldest === undefined) break;
        accountFailMap.delete(oldest);
      }
    }
    entry = { failures: 0, lockUntil: 0, resetAt: now + 15 * 60_000 };
    accountFailMap.set(key, entry);
  }
  entry.failures += 1;
  entry.resetAt = now + 15 * 60_000;
  if (entry.failures >= 5) {
    const backoffSec = Math.min(900, 30 * (2 ** Math.min(5, entry.failures - 5)));
    entry.lockUntil = now + backoffSec * 1000;
  }
}

export function clearAuthFailure(action, account) {
  const acc = String(account || '').trim().toLowerCase();
  if (!acc) return;
  accountFailMap.delete(`${action}:${acc}`);
}

export function checkWriteRateLimit(userId, action, limit = 15, windowMs = 60_000) {
  if (!userId) return false;
  return consumeRateBucket(writeRateMap, `${action}:${userId}`, limit, windowMs);
}

export function isUniqueConstraintError(err) {
  const msg = String(err?.message || err || '');
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT_UNIQUE|CONSTRAINT/i.test(msg);
}

export function escapeLike(str) {
  return String(str || '').replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export async function cleanupExpiredSessions(db) {
  try {
    await db
      .prepare('DELETE FROM session WHERE expires_at <= ?')
      .bind(new Date().toISOString())
      .run();
  } catch {
    /* 过期会话清理为尽力而为，不阻断主请求 */
  }
}

export async function writeAudit(db, user, action, targetType, targetId, detail) {
  try {
    await db
      .prepare(
        `INSERT INTO audit_log (id, actor_id, actor_name, action, target_type, target_id, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        randomId('log'),
        user ? user.id : null,
        user ? user.name : '系统',
        action,
        targetType,
        targetId || null,
        detail || '',
        new Date().toISOString()
      )
      .run();
  } catch (err) {
    console.error('[Audit Error]', err);
  }
}

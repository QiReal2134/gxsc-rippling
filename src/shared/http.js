/* ==========================================================================
   HTTP & Audit Helpers · 统一响应封装、限流、输入解析与审计日志工具
   ========================================================================== */

import { randomId } from './crypto.js';

export const MAX_PASSWORD_LEN = 128;

const authRateMap = new Map();
const accountFailMap = new Map();
const writeRateMap = new Map();
const AUTH_RATE_WINDOW_MS = 60_000;
const AUTH_RATE_LIMIT = 30;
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

export function fail(code, message, status = 400) {
  return json({ success: false, error: { code, message } }, status);
}

export async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

export function getClientIp(request) {
  return (
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-rippling-client-ip') ||
    '127.0.0.1'
  )
    .split(',')[0]
    .trim();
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

export function checkAuthRateLimit(request, action, limit = AUTH_RATE_LIMIT) {
  const ip = getClientIp(request);
  return consumeRateBucket(authRateMap, `${action}:${ip}`, limit, AUTH_RATE_WINDOW_MS);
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
      const oldest = accountFailMap.keys().next().value;
      if (oldest !== undefined) accountFailMap.delete(oldest);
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
}

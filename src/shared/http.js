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
export const IP_RATE_LIMIT = 10;
const MAX_RATE_BUCKETS = 2000;

export function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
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

function sanitizeParsedJson(val, depth = 0) {
  if (depth > 20 || !val || typeof val !== 'object') return val;
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeParsedJson(item, depth + 1));
  }
  const clean = {};
  for (const [k, v] of Object.entries(val)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    clean[k] = sanitizeParsedJson(v, depth + 1);
  }
  return clean;
}

export async function readBody(request) {
  const hasContentLength = request.headers?.has('content-length');
  const contentLen = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(contentLen) && contentLen > MAX_JSON_BODY_BYTES) {
    throw createPayloadTooLargeError();
  }
  let raw = '';
  if (!hasContentLength && request.body && typeof request.body.getReader === 'function') {
    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let totalBytes = 0;
    const chunks = [];
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
        totalBytes += bytes.byteLength;
        if (totalBytes > MAX_JSON_BODY_BYTES) {
          await reader.cancel().catch(() => {});
          throw createPayloadTooLargeError();
        }
        chunks.push(decoder.decode(bytes, { stream: true }));
      }
      chunks.push(decoder.decode());
      raw = chunks.join('');
    } catch (err) {
      if (err?.status === 413 || err?.code === 'PAYLOAD_TOO_LARGE') throw err;
      return {};
    }
  } else {
    try {
      raw = await request.text();
    } catch {
      return {};
    }
    if (!raw) return {};
    if (bodyTextEncoder.encode(raw).byteLength > MAX_JSON_BODY_BYTES) {
      throw createPayloadTooLargeError();
    }
  }
  if (!raw) return {};
  try {
    const data = JSON.parse(raw);
    return data && typeof data === 'object' && !Array.isArray(data) ? sanitizeParsedJson(data) : {};
  } catch {
    return {};
  }
}

const IPV4_RE = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6_RE = /^[0-9a-fA-F:]{2,45}$/;

export function normalizeValidIp(candidate) {
  if (!candidate) return '';
  let ip = String(candidate).trim();
  if (!ip || ip.length > 64) return '';
  if (ip.startsWith('[') && ip.includes(']')) {
    ip = ip.slice(1, ip.indexOf(']'));
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}$/.test(ip)) {
    ip = ip.slice(0, ip.lastIndexOf(':'));
  }
  ip = ip.replace(/^::ffff:/i, '');
  if (IPV4_RE.test(ip)) return ip;
  if (ip.includes(':') && IPV6_RE.test(ip)) return ip.toLowerCase();
  return '';
}

function extractFirstIp(raw) {
  if (!raw) return '';
  const first = String(raw).split(',')[0].trim();
  return normalizeValidIp(first);
}

export function extractRightmostIp(raw) {
  if (!raw) return '';
  const parts = String(raw).split(',');
  let loopbackFallback = '';
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const valid = normalizeValidIp(parts[i]);
    if (!valid) continue;
    if (valid === '127.0.0.1' || valid === '::1') {
      if (!loopbackFallback) loopbackFallback = valid;
      continue;
    }
    return valid;
  }
  return loopbackFallback;
}

function extractHeaderIp(headerName, raw) {
  if (!raw) return '';
  return headerName === 'x-forwarded-for' ? extractRightmostIp(raw) : extractFirstIp(raw);
}

function hasAnyIpHeader(request, env = null) {
  if (env) {
    const cdn = resolveCdnConfig(env);
    for (const h of cdn.ipHeaders) {
      if (request.headers.has(h)) return true;
    }
  }
  return request.headers.has('cf-connecting-ip') || request.headers.has('x-rippling-client-ip');
}

export function getClientIp(request, env = null) {
  if (env) {
    const cdn = resolveCdnConfig(env);
    for (const h of cdn.ipHeaders) {
      const ip = extractHeaderIp(h, request.headers.get(h));
      if (ip) return ip;
    }
  }
  const cfIp = extractFirstIp(request.headers.get('cf-connecting-ip'));
  if (cfIp) return cfIp;
  const fallbackIp = extractFirstIp(request.headers.get('x-rippling-client-ip'));
  return fallbackIp || 'unknown';
}

export function isLoopbackClient(request, env = null) {
  const ip = getClientIp(request, env);
  if (ip === '127.0.0.1' || ip === '::1') return true;
  if (ip === 'unknown' && !hasAnyIpHeader(request, env)) {
    try {
      const host = new URL(request.url).hostname.toLowerCase();
      return host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
    } catch {
      return false;
    }
  }
  return false;
}

const CONTROL_OR_BIDI_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F\u202A-\u202E\u2066-\u2069]/g;
const INVISIBLE_NAME_RE = /[\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u2028\u2029\u2060-\u206F\u2800\u3164\uFEFF\uFFA0]/g;

export function sanitizeTextInput(raw, { singleLine = false } = {}) {
  let out = String(raw ?? '').replace(/\r\n?/g, '\n').replace(CONTROL_OR_BIDI_RE, '');
  if (singleLine) {
    out = out.replace(/[\n\t]+/g, ' ').replace(/\s{2,}/g, ' ');
  }
  return out.trim();
}

export function sanitizeNickname(raw) {
  return String(raw ?? '')
    .normalize('NFKC')
    .replace(CONTROL_OR_BIDI_RE, '')
    .replace(INVISIBLE_NAME_RE, '')
    .replace(/\s+/g, ' ')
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

export function checkAuthRateLimit(request, action, limit = AUTH_RATE_LIMIT, env = null) {
  const ip = getClientIp(request, env);
  return consumeRateBucket(authRateMap, `${action}:${ip}`, limit, AUTH_RATE_WINDOW_MS);
}

export function checkIpRateLimit(request, limit = IP_RATE_LIMIT, windowMs = IP_RATE_WINDOW_MS, env = null) {
  if (!Number.isFinite(limit) || limit <= 0) return true;
  const ip = getClientIp(request, env);
  return consumeRateBucket(ipRateMap, ip, limit, windowMs);
}

const ipLogFloodMap = new Map();
const MAX_IP_LOG_ROWS = 10_000;
let ipLogWriteCounter = 0;

export async function recordIpAccess(db, request, { path = '/', method = 'GET', isBlocked = false, env = null } = {}) {
  if (!db) return;
  try {
    const ip = getClientIp(request, env) || 'unknown';
    const nowMs = Date.now();
    const blockedInc = isBlocked ? 1 : 0;

    /* 防护 429 洪泛导致 SQLite WAL 锁竞争与 D1 写入配额耗尽：单窗口超阈值拦截先在内存合并计数 */
    let flood = ipLogFloodMap.get(ip);
    if (!flood || flood.resetAt <= nowMs) {
      if (ipLogFloodMap.size >= MAX_RATE_BUCKETS) {
        for (const [k, v] of ipLogFloodMap) {
          if (v.resetAt <= nowMs && v.pendingHits === 0) ipLogFloodMap.delete(k);
        }
        while (ipLogFloodMap.size >= MAX_RATE_BUCKETS) {
          const oldest = ipLogFloodMap.keys().next().value;
          if (oldest === undefined) break;
          ipLogFloodMap.delete(oldest);
        }
      }
      flood = {
        windowBlocked: 0,
        resetAt: nowMs + IP_RATE_WINDOW_MS,
        pendingHits: flood ? flood.pendingHits : 0,
        pendingBlocked: flood ? flood.pendingBlocked : 0
      };
      ipLogFloodMap.set(ip, flood);
    }

    if (isBlocked) {
      flood.windowBlocked += 1;
      if (flood.windowBlocked > 5) {
        flood.pendingHits += 1;
        flood.pendingBlocked += 1;
        return;
      }
    }

    const hitDelta = 1 + flood.pendingHits;
    const blockedDelta = blockedInc + flood.pendingBlocked;
    flood.pendingHits = 0;
    flood.pendingBlocked = 0;

    const now = new Date(nowMs).toISOString();
    const safeMethod = sanitizeTextInput(method || 'GET', { singleLine: true }).slice(0, 12) || 'GET';
    const safePath = sanitizeTextInput(path || '/', { singleLine: true }).slice(0, 200) || '/';
    const safeUa = sanitizeTextInput(request.headers.get('user-agent') || '', { singleLine: true }).slice(0, 200);

    await db
      .prepare(
        `INSERT INTO ip_access_log (
           ip, hit_count, blocked_count, last_method, last_path, last_user_agent, first_seen_at, last_seen_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?) AS new_row
         ON DUPLICATE KEY UPDATE
           hit_count = ip_access_log.hit_count + new_row.hit_count,
           blocked_count = ip_access_log.blocked_count + new_row.blocked_count,
           last_method = new_row.last_method,
           last_path = new_row.last_path,
           last_user_agent = new_row.last_user_agent,
           last_seen_at = new_row.last_seen_at`
      )
      .bind(ip, hitDelta, blockedDelta, safeMethod, safePath, safeUa, now, now)
      .run();

    ipLogWriteCounter += 1;
    if (ipLogWriteCounter >= 500) {
      ipLogWriteCounter = 0;
      await db
        .prepare(
          `DELETE FROM ip_access_log
           WHERE ip NOT IN (
             SELECT ip FROM (
               SELECT ip FROM ip_access_log ORDER BY last_seen_at DESC LIMIT ?
             ) AS recent_ips
           )`
        )
        .bind(MAX_IP_LOG_ROWS)
        .run();
    }
  } catch {
    /* IP 访问日志记录失败不阻断业务请求 */
  }
}

export function checkAccountLockout(action, account) {
  const acc = String(account || '').trim().toLowerCase();
  if (!acc) return true;
  const key = `${action}:${acc}`.slice(0, 128);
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
  const key = `${action}:${acc}`.slice(0, 128);
  const now = Date.now();
  let entry = accountFailMap.get(key);
  if (!entry || entry.resetAt <= now) {
    if (accountFailMap.size >= MAX_RATE_BUCKETS) {
      for (const [k, v] of accountFailMap) {
        if (v.resetAt <= now) accountFailMap.delete(k);
      }
      if (accountFailMap.size >= MAX_RATE_BUCKETS) {
        for (const [k, v] of accountFailMap) {
          if (v.lockUntil <= now) {
            accountFailMap.delete(k);
            if (accountFailMap.size < MAX_RATE_BUCKETS) break;
          }
        }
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

export async function checkAccountLockoutDb(db, action, account) {
  const acc = String(account || '').trim().toLowerCase();
  if (!acc) return true;
  if (!checkAccountLockout(action, acc)) return false;
  if (!db) return true;
  const key = `${action}:${acc}`.slice(0, 128);
  const now = Date.now();
  try {
    const row = await db
      .prepare('SELECT failures, lock_until, reset_at FROM auth_lockout WHERE lock_key = ?')
      .bind(key)
      .first();
    if (!row) return true;
    const lockUntil = Number(row.lock_until || 0);
    const resetAt = Number(row.reset_at || 0);
    if (lockUntil > now) {
      accountFailMap.set(key, {
        failures: Number(row.failures || 5),
        lockUntil,
        resetAt: Math.max(resetAt, lockUntil)
      });
      return false;
    }
    if (resetAt <= now) {
      await db.prepare('DELETE FROM auth_lockout WHERE lock_key = ?').bind(key).run();
    }
  } catch {
    /* 兼容未建表测试桩，降级使用进程内锁定状态 */
  }
  return true;
}

export async function recordAuthFailureDb(db, action, account) {
  const acc = String(account || '').trim().toLowerCase();
  if (!acc) return;
  recordAuthFailure(action, acc);
  if (!db) return;
  const key = `${action}:${acc}`.slice(0, 128);
  const now = Date.now();
  const nextResetAt = now + 15 * 60_000;
  const nowIso = new Date(now).toISOString();
  try {
    await db.batch([
      db
        .prepare('INSERT IGNORE INTO auth_lockout (lock_key, failures, lock_until, reset_at, updated_at) VALUES (?, 0, 0, ?, ?)')
        .bind(key, nextResetAt, nowIso),
      db
        .prepare(
          `UPDATE auth_lockout
           SET lock_until = CASE
                 WHEN (CASE WHEN reset_at > ? THEN failures + 1 ELSE 1 END) >= 10 THEN ?
                 WHEN (CASE WHEN reset_at > ? THEN failures + 1 ELSE 1 END) = 9 THEN ?
                 WHEN (CASE WHEN reset_at > ? THEN failures + 1 ELSE 1 END) = 8 THEN ?
                 WHEN (CASE WHEN reset_at > ? THEN failures + 1 ELSE 1 END) = 7 THEN ?
                 WHEN (CASE WHEN reset_at > ? THEN failures + 1 ELSE 1 END) = 6 THEN ?
                 WHEN (CASE WHEN reset_at > ? THEN failures + 1 ELSE 1 END) = 5 THEN ?
                 ELSE 0
               END,
               failures = CASE WHEN reset_at > ? THEN failures + 1 ELSE 1 END,
               reset_at = ?,
               updated_at = ?
           WHERE lock_key = ?`
        )
        .bind(
          now, now + 900_000,
          now, now + 480_000,
          now, now + 240_000,
          now, now + 120_000,
          now, now + 60_000,
          now, now + 30_000,
          now, nextResetAt, nowIso, key
        )
    ]);
  } catch {
    /* 兼容未建表测试桩 */
  }
}

export async function clearAuthFailureDb(db, action, account) {
  const acc = String(account || '').trim().toLowerCase();
  if (!acc) return;
  clearAuthFailure(action, acc);
  if (!db) return;
  try {
    await db.prepare('DELETE FROM auth_lockout WHERE lock_key = ?').bind(`${action}:${acc}`).run();
  } catch {
    /* 兼容未建表测试桩 */
  }
}

export function checkWriteRateLimit(userId, action, limit = 15, windowMs = 60_000) {
  if (!userId) return false;
  return consumeRateBucket(writeRateMap, `${action}:${userId}`, limit, windowMs);
}

export function isUniqueConstraintError(err) {
  if (err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062) return true;
  const msg = String(err?.message || err || '');
  return /Duplicate entry|ER_DUP_ENTRY|UNIQUE constraint failed|SQLITE_CONSTRAINT_UNIQUE|SQLITE_CONSTRAINT_PRIMARYKEY/i.test(msg);
}

/* LIKE 转义统一使用 '!'：MySQL 与 SQLite 都支持 ESCAPE '!'，
   而反斜杠在 MySQL 字符串字面量里需要二次转义，与 SQLite 语义天然分叉。
   调用方必须在 SQL 中写 `LIKE ? ESCAPE '!'`，否则转义不生效。 */
export function escapeLike(str) {
  return String(str || '').replace(/[!%_]/g, (ch) => `!${ch}`);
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

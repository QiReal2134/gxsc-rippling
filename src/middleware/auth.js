/* ==========================================================================
   Auth Middleware · Cookie 会话解析与签发（HttpOnly + SameSite=Lax）
   ========================================================================== */

import { sha256Hex } from '../shared/crypto.js';

export const SESSION_COOKIE = 'rippling_session';
const SESSION_DAYS = 14;

export async function hashSessionToken(token) {
  return sha256Hex(String(token || ''));
}

export function parseCookies(header) {
  const map = {};
  if (!header) return map;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        map[k] = decodeURIComponent(v);
      } catch {
        map[k] = v;
      }
    }
  }
  return map;
}

export function isSecureRequest(request) {
  try {
    const url = new URL(request.url);
    if (url.protocol === 'https:') return true;
  } catch {}
  const proto = request.headers.get('x-forwarded-proto') || '';
  return proto.split(',')[0].trim().toLowerCase() === 'https';
}

export function makeSessionCookie(token, maxAgeSec = SESSION_DAYS * 86400, isSecure = false) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${isSecure ? '; Secure' : ''}; Max-Age=${maxAgeSec}`;
}

export function clearSessionCookie(isSecure = false) {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax${isSecure ? '; Secure' : ''}; Max-Age=0`;
}

export function normalizeStudentEmail(account) {
  const clean = String(account || '').trim().toLowerCase();
  if (!clean) return { studentId: '', email: '', isEmail: false, valid: false };
  if (clean.includes('@')) {
    const m = /^([a-z0-9._-]{4,32})@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)$/.exec(clean);
    if (!m) {
      return { studentId: '', email: '', isEmail: true, valid: false };
    }
    return {
      studentId: m[1],
      email: clean,
      isEmail: true,
      valid: true
    };
  }
  const validId = /^[a-z0-9._-]{4,32}$/.test(clean);
  return {
    studentId: clean,
    email: `${clean}@rippling.local`,
    isEmail: false,
    valid: validId
  };
}

export async function resolveSession(db, request) {
  const cookies = parseCookies(request.headers.get('cookie') || '');
  const token = cookies[SESSION_COOKIE];
  if (!token) return { session: null, user: null, token: null };

  const now = new Date().toISOString();
  const tokenHash = await hashSessionToken(token);
  const row = await db
    .prepare(
      `SELECT s.id AS session_id, s.token, s.expires_at,
              u.id, u.student_id, u.email, u.name, u.role, u.level,
              u.name_color, u.badge, u.permissions, u.is_banned
       FROM session s
       JOIN user u ON u.id = s.user_id
       WHERE s.token = ? AND s.expires_at > ?`
    )
    .bind(tokenHash, now)
    .first();

  if (!row || row.is_banned === 1) {
    return { session: null, user: null, token: null };
  }

  const user = {
    id: row.id,
    studentId: row.student_id,
    email: row.email,
    name: row.name,
    role: row.role,
    level: row.level,
    nameColor: row.name_color,
    badge: row.badge,
    permissions: row.permissions
  };

  return {
    token,
    user,
    session: {
      id: row.session_id,
      expiresAt: row.expires_at,
      user
    }
  };
}

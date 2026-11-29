/* ==========================================================================
   Auth Middleware · Cookie 会话解析与签发（HttpOnly + SameSite=Lax）
   ========================================================================== */

import { sha256Hex } from '../shared/crypto.js';
import { PERM, hasPerm } from '../shared/permissions.js';
import {
  computeLevelInfo,
  getLuckTier,
  getShanghaiDateKey,
  getShanghaiYesterdayKey,
  resolveUserTitles,
} from '../shared/levels.js';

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
    if (k && k !== '__proto__' && k !== 'constructor' && k !== 'prototype') {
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
  } catch {
    /* ignore invalid URL */
  }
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
      valid: true,
    };
  }
  const validId = /^[a-z0-9._-]{4,32}$/.test(clean);
  return {
    studentId: clean,
    email: `${clean}@rippling.local`,
    isEmail: false,
    valid: validId,
  };
}

export function serializeAuthUser(row, latestCheckin = null) {
  const levelInfo = computeLevelInfo(row.exp, row.level);
  const titleInfo = resolveUserTitles({
    level: levelInfo.level,
    role: row.role,
    specialTitle: row.special_title,
    badge: row.badge,
  });
  const today = getShanghaiDateKey();
  const yesterday = getShanghaiYesterdayKey();
  const checkedInToday = Boolean(row.last_checkin_date && row.last_checkin_date >= today);
  const activeStreak =
    checkedInToday || row.last_checkin_date === yesterday
      ? Number(row.checkin_streak || 0)
      : 0;
  const isTodayCheckin = Boolean(latestCheckin && latestCheckin.checkin_date && latestCheckin.checkin_date >= today);
  const todayLuck = isTodayCheckin && latestCheckin.luck_value !== null && latestCheckin.luck_value !== undefined
    ? Number(latestCheckin.luck_value)
    : null;
  const todayLuckTier = todayLuck !== null ? getLuckTier(todayLuck) : '';
  const dailyQuote = isTodayCheckin && latestCheckin.daily_quote ? String(latestCheckin.daily_quote) : null;
  const lastCheckinAt = latestCheckin && latestCheckin.created_at ? String(latestCheckin.created_at) : null;

  return {
    id: row.id,
    studentId: row.student_id,
    email: row.email,
    name: row.name,
    role: row.role,
    level: levelInfo.level,
    exp: levelInfo.exp,
    levelInfo,
    nameColor: row.name_color,
    badge: row.badge,
    specialTitle: titleInfo.specialTitle,
    levelTitle: titleInfo.levelTitle,
    titles: titleInfo.titles,
    checkedInToday,
    lastCheckinDate: row.last_checkin_date || null,
    lastCheckinAt,
    checkinStreak: activeStreak,
    totalCheckins: Number(row.total_checkins || 0),
    todayLuck,
    todayLuckTier,
    dailyQuote,
    permissions: row.permissions,
  };
}

export async function resolveSession(db, request) {
  const rawCookie = request.headers.get('cookie') || '';
  if (rawCookie.length > 8192) return { session: null, user: null, token: null };
  const cookies = parseCookies(rawCookie);
  const token = cookies[SESSION_COOKIE];
  if (!token || !/^[a-zA-Z0-9_-]{8,256}$/.test(token)) {
    return { session: null, user: null, token: null };
  }

  const now = new Date().toISOString();
  const tokenHash = await hashSessionToken(token);
  const row = await db
    .prepare(
      `SELECT s.id AS session_id, s.token, s.expires_at,
              u.id, u.student_id, u.email, u.name, u.role, u.level, u.exp,
              u.name_color, u.badge, u.special_title, u.permissions, u.is_banned,
              u.last_checkin_date, u.checkin_streak, u.total_checkins
       FROM session s
       JOIN user u ON u.id = s.user_id
       WHERE s.token = ? AND s.expires_at > ?`
    )
    .bind(tokenHash, now)
    .first();

  if (!row || row.is_banned === 1) {
    return { session: null, user: null, token: null };
  }

  let latestCheckin = null;
  if (row.last_checkin_date) {
    latestCheckin = await db
      .prepare(
        `SELECT checkin_date, luck_value, daily_quote, created_at
         FROM user_checkin
         WHERE user_id = ?
         ORDER BY checkin_date DESC, created_at DESC
         LIMIT 1`
      )
      .bind(row.id)
      .first();
  }

  const user = serializeAuthUser(row, latestCheckin);

  return {
    token,
    user,
    session: {
      id: row.session_id,
      expiresAt: row.expires_at,
      user,
    },
  };
}

export async function checkAdminPageAccess(db, request) {
  if (!db) {
    return { allowed: false, status: 500, code: 'DB_NOT_BOUND', message: '数据库未绑定' };
  }
  const { user } = await resolveSession(db, request);
  if (!user) {
    return { allowed: false, status: 401, code: 'UNAUTHORIZED', message: '请先登录管理员账号后访问后台' };
  }
  if (!hasPerm(user.permissions, PERM.ENTER_SITE) || !hasPerm(user.permissions, PERM.ACCESS_ADMIN)) {
    return { allowed: false, status: 403, code: 'FORBIDDEN', message: '需要管理员及以上权限才能访问后台' };
  }
  return { allowed: true, user };
}

export function buildAdminDeniedHtml(status, message) {
  const safeStatus = Number.isFinite(Number(status)) ? Number(status) : 403;
  const title = safeStatus === 401 ? '需要管理员登录' : '无权访问管理后台';
  const safeMsg = String(message || title)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="refresh" content="0;url=/" />
  <title>${safeStatus} · ${title}</title>
  <style>
    body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:"PingFang SC",-apple-system,BlinkMacSystemFont,"Microsoft YaHei",Arial,sans-serif;background:#f3f3f3;color:rgba(0,0,0,.9)}
    .card{max-width:420px;margin:24px;padding:28px 24px;background:#fff;border:1px solid #e8e8e8;border-radius:9px;box-shadow:0 6px 30px 5px rgba(0,0,0,.05),0 16px 24px 2px rgba(0,0,0,.04),0 8px 10px -5px rgba(0,0,0,.08);text-align:center}
    .code{font-size:12px;font-weight:600;letter-spacing:.06em;color:#d54941;background:#fff0ed;display:inline-block;padding:2px 8px;border-radius:3px;margin:0 0 12px}
    h1{font-size:20px;line-height:28px;margin:0 0 8px}
    p{font-size:14px;line-height:22px;color:rgba(0,0,0,.6);margin:0 0 20px}
    a{display:inline-flex;align-items:center;justify-content:center;height:36px;padding:0 16px;border-radius:3px;background:#0052d9;color:#fff;text-decoration:none;font-size:14px;font-weight:600}
  </style>
</head>
<body>
  <main class="card">
    <p class="code">HTTP ${safeStatus}</p>
    <h1>${title}</h1>
    <p>${safeMsg}，正在返回首页…</p>
    <a href="/">立即返回首页</a>
  </main>
</body>
</html>`;
}


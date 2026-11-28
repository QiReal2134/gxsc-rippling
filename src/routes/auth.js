/* ==========================================================================
   Auth Routes · 学号登录、注册、会话查询与登出
   ========================================================================== */

import { DEFAULT_USER_PERMISSIONS, computeNameColor } from '../shared/permissions.js';
import { hashPassword, randomId, randomToken, safeTokenEqual, verifyPassword } from '../shared/crypto.js';
import {
  MAX_PASSWORD_LEN,
  checkAccountLockout,
  checkAuthRateLimit,
  cleanupExpiredSessions,
  clearAuthFailure,
  fail,
  getClientIp,
  isUniqueConstraintError,
  ok,
  readBody,
  recordAuthFailure,
  writeAudit
} from '../shared/http.js';
import { getSiteConfigRow } from '../db/config.js';
import {
  SESSION_COOKIE,
  clearSessionCookie,
  hashSessionToken,
  makeSessionCookie,
  normalizeStudentEmail
} from '../middleware/auth.js';

function buildSessionCookie(sessToken, maxAge, secureCookie, remember) {
  if (remember === false) {
    return `${SESSION_COOKIE}=${encodeURIComponent(sessToken)}; Path=/; HttpOnly; SameSite=Lax${secureCookie ? '; Secure' : ''}`;
  }
  return makeSessionCookie(sessToken, maxAge, secureCookie);
}

const DUMMY_PASSWORD_HASH =
  'pbkdf2$100000$000102030405060708090a0b0c0d0e0f$000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

const MAX_SESSIONS_PER_USER = 10;

export async function handleAuthRoutes(ctx) {
  const { db, env, request, path, method, user, session, token, secureCookie } = ctx;

  if (path === '/api/auth/get-session' && method === 'GET') {
    return ok({ session });
  }

  if (path === '/api/auth/login' && method === 'POST') {
    if (!checkAuthRateLimit(request, 'login', 60, env)) {
      return fail('RATE_LIMITED', '登录尝试过于频繁，请稍后再试', 429);
    }
    const body = await readBody(request);
    const rawAcc = String(body.account || '').trim();
    const password = String(body.password || '');
    if (!rawAcc || !password || rawAcc.length > 64 || password.length > MAX_PASSWORD_LEN) {
      return fail('INVALID_CREDENTIALS', '请输入有效的学号/工号与密码', 400);
    }

    /* 邮箱按 email 精确匹配避免前缀碰撞；纯学号按 student_id 匹配；演示模式兼容 admin 别名 */
    const normalized = normalizeStudentEmail(rawAcc);
    const isDemoAdminAlias =
      env.AUTO_SEED === 'true' &&
      env.NODE_ENV !== 'production' &&
      rawAcc.toLowerCase() === 'admin';
    const lockKey = isDemoAdminAlias
      ? '20240001'
      : (normalized.valid ? normalized.studentId : rawAcc.toLowerCase());

    if (!checkAccountLockout('login', lockKey)) {
      return fail('RATE_LIMITED', '该账号登录失败次数过多，请稍后再试', 429);
    }

    let row = null;
    if (normalized.valid) {
      row = normalized.isEmail
        ? await db.prepare('SELECT * FROM user WHERE email = ?').bind(normalized.email).first()
        : await db.prepare('SELECT * FROM user WHERE student_id = ?').bind(normalized.studentId).first();
    }
    if (!row && isDemoAdminAlias) {
      row = await db
        .prepare("SELECT * FROM user WHERE student_id = '20240001' AND role = 'super_admin'")
        .first();
    }

    let pwdOk = false;
    if (row) {
      pwdOk = await verifyPassword(password, row.password_hash);
    } else {
      await verifyPassword(password, DUMMY_PASSWORD_HASH);
    }
    if (!row || !pwdOk) {
      recordAuthFailure('login', lockKey);
      return fail('INVALID_CREDENTIALS', '账号或密码不正确，请核对后重试', 401);
    }
    if (row.is_banned === 1) {
      return fail('USER_BANNED', '该账号已被限制登录', 403);
    }

    clearAuthFailure('login', lockKey);
    await cleanupExpiredSessions(db);

    const sessToken = randomToken();
    const sessTokenHash = await hashSessionToken(sessToken);
    const now = new Date();
    const maxAge = body.remember === false ? 86400 : 14 * 86400;
    const expiresAt = new Date(now.getTime() + maxAge * 1000).toISOString();

    await db.batch([
      db
        .prepare(
          `INSERT INTO session (id, token, user_id, ip_address, user_agent, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          randomId('sess'),
          sessTokenHash,
          row.id,
          getClientIp(request, env),
          (request.headers.get('user-agent') || '').slice(0, 180),
          expiresAt,
          now.toISOString()
        ),
      db
        .prepare(
          `DELETE FROM session
           WHERE user_id = ?
             AND id NOT IN (
               SELECT id FROM session WHERE user_id = ? ORDER BY created_at DESC LIMIT ?
             )`
        )
        .bind(row.id, row.id, MAX_SESSIONS_PER_USER)
    ]);

    const authUser = {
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

    return ok(
      { user: authUser, expiresAt },
      { 'Set-Cookie': buildSessionCookie(sessToken, maxAge, secureCookie, body.remember) }
    );
  }

  if (path === '/api/auth/register' && method === 'POST') {
    if (!checkAuthRateLimit(request, 'register', undefined, env)) {
      return fail('RATE_LIMITED', '注册请求过于频繁，请稍后再试', 429);
    }
    const body = await readBody(request);
    const name = String(body.nickname || body.name || '').trim();
    const rawAcc = String(body.account || '').trim();
    const password = String(body.password || '');

    if (!name || name.length > 24) return fail('INVALID_NAME', '昵称需为 1–24 个字符', 400);
    if (!rawAcc || rawAcc.length > 64) return fail('INVALID_ACCOUNT', '请输入有效的学号或校园邮箱（≤64位）', 400);
    if (password.length < 8 || password.length > MAX_PASSWORD_LEN) {
      return fail('WEAK_PASSWORD', '密码长度需为 8–128 位', 400);
    }

    if (env.REGISTER_INVITE_CODE) {
      const invite = String(body.inviteCode || '').trim();
      if (!(await safeTokenEqual(invite, String(env.REGISTER_INVITE_CODE).trim()))) {
        return fail('INVALID_INVITE_CODE', '注册邀请码无效或缺失', 403);
      }
    }

    const normalized = normalizeStudentEmail(rawAcc);
    if (!normalized.valid) {
      return fail('INVALID_ACCOUNT', '请输入 4–32 位学号，或格式正确的校园邮箱（前缀 4–32 位）', 400);
    }
    const { studentId, email, isEmail } = normalized;

    if (isEmail && env.ALLOWED_EMAIL_DOMAINS) {
      const domain = email.split('@')[1] || '';
      const allowed = String(env.ALLOWED_EMAIL_DOMAINS)
        .split(',')
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean);
      if (allowed.length && !allowed.some((d) => domain === d || domain.endsWith(`.${d}`))) {
        return fail('INVALID_EMAIL_DOMAIN', '仅支持指定校园邮箱域名注册', 400);
      }
    }

    const { config } = await getSiteConfigRow(db);
    try {
      const re = new RegExp(config.studentIdPattern);
      if (!re.test(rawAcc)) {
        return fail('INVALID_STUDENT_ID', config.studentIdHint || '学号格式不符合学校规则', 400);
      }
    } catch {
      /* 正则配置异常时跳过客户端格式限制 */
    }

    const dup = await db
      .prepare('SELECT id FROM user WHERE student_id = ? OR email = ?')
      .bind(studentId, email)
      .first();
    if (dup) return fail('ACCOUNT_EXISTS', '该学号或邮箱已注册，请直接登录', 409);

    const uid = randomId('u');
    const pwdHash = await hashPassword(password);
    const now = new Date();
    const nowIso = now.toISOString();
    const nameColor = computeNameColor('user', 1);
    const sessToken = randomToken();
    const sessTokenHash = await hashSessionToken(sessToken);
    const maxAge = 14 * 86400;
    const expiresAt = new Date(now.getTime() + maxAge * 1000).toISOString();

    try {
      await db.batch([
        db
          .prepare(
            `INSERT INTO user
             (id, student_id, email, name, password_hash, role, level, name_color, badge, permissions, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'user', 1, ?, NULL, ?, ?, ?)`
          )
          .bind(uid, studentId, email, name, pwdHash, nameColor, DEFAULT_USER_PERMISSIONS.toString(), nowIso, nowIso),
        db
          .prepare(
            `INSERT INTO session (id, token, user_id, ip_address, user_agent, expires_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            randomId('sess'),
            sessTokenHash,
            uid,
            getClientIp(request, env),
            (request.headers.get('user-agent') || '').slice(0, 180),
            expiresAt,
            nowIso
          )
      ]);
    } catch (regErr) {
      if (isUniqueConstraintError(regErr)) {
        return fail('ACCOUNT_EXISTS', '该学号或邮箱已注册，请直接登录', 409);
      }
      throw regErr;
    }

    await writeAudit(db, { id: uid, name }, 'register', 'user', uid, `新用户注册：${name} (${studentId})`);

    const authUser = {
      id: uid,
      studentId,
      email,
      name,
      role: 'user',
      level: 1,
      nameColor,
      badge: null,
      permissions: DEFAULT_USER_PERMISSIONS.toString()
    };

    return ok(
      { user: authUser, expiresAt },
      { 'Set-Cookie': buildSessionCookie(sessToken, maxAge, secureCookie, body.remember) }
    );
  }

  if (path === '/api/auth/password' && method === 'POST') {
    if (!user) return fail('UNAUTHORIZED', '请先登录后再修改密码', 401);
    if (!checkAuthRateLimit(request, 'password', 20, env)) {
      return fail('RATE_LIMITED', '修改密码请求过于频繁，请稍后再试', 429);
    }
    if (!checkAccountLockout('password', user.id)) {
      return fail('RATE_LIMITED', '修改密码失败次数过多，请稍后再试', 429);
    }
    const body = await readBody(request);
    const oldPassword = String(body.oldPassword ?? body.currentPassword ?? '');
    const newPassword = String(body.newPassword ?? '');
    if (!oldPassword || oldPassword.length > MAX_PASSWORD_LEN) {
      return fail('INVALID_PASSWORD', '请输入当前密码', 400);
    }
    if (newPassword.length < 8 || newPassword.length > MAX_PASSWORD_LEN) {
      return fail('WEAK_PASSWORD', '新密码长度需为 8–128 位', 400);
    }
    if (oldPassword === newPassword) {
      return fail('SAME_PASSWORD', '新密码不能与当前密码相同', 400);
    }

    const row = await db.prepare('SELECT id, password_hash FROM user WHERE id = ?').bind(user.id).first();
    if (!row || !(await verifyPassword(oldPassword, row.password_hash))) {
      recordAuthFailure('password', user.id);
      return fail('INVALID_PASSWORD', '当前密码不正确', 401);
    }
    clearAuthFailure('password', user.id);

    const nextHash = await hashPassword(newPassword);
    const now = new Date();
    const nowIso = now.toISOString();
    const nextToken = randomToken();
    const nextTokenHash = await hashSessionToken(nextToken);
    const maxAge = 14 * 86400;
    const expiresAt = new Date(now.getTime() + maxAge * 1000).toISOString();
    await db.batch([
      db.prepare('UPDATE user SET password_hash = ?, updated_at = ? WHERE id = ?').bind(nextHash, nowIso, user.id),
      db.prepare('DELETE FROM session WHERE user_id = ?').bind(user.id),
      db
        .prepare(
          `INSERT INTO session (id, token, user_id, ip_address, user_agent, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          randomId('sess'),
          nextTokenHash,
          user.id,
          getClientIp(request, env),
          (request.headers.get('user-agent') || '').slice(0, 180),
          expiresAt,
          nowIso
        )
    ]);
    await writeAudit(db, user, 'change_password', 'user', user.id, '用户修改登录密码并轮换会话令牌');
    return ok(
      { changed: true, expiresAt },
      { 'Set-Cookie': makeSessionCookie(nextToken, maxAge, secureCookie) }
    );
  }

  if (path === '/api/auth/logout' && method === 'POST') {
    if (token) {
      const tokenHash = await hashSessionToken(token);
      await db.prepare('DELETE FROM session WHERE token = ?').bind(tokenHash).run();
    }
    return ok({ loggedOut: true }, { 'Set-Cookie': clearSessionCookie(secureCookie) });
  }

  return null;
}

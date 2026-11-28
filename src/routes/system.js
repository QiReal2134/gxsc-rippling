/* ==========================================================================
   System Routes · 探活、初始化向导、配置、权限与首屏 Bootstrap
   ========================================================================== */

import { ALL_PERMISSIONS, computeNameColor } from '../shared/permissions.js';
import { hashPassword, randomId, safeTokenEqual } from '../shared/crypto.js';
import { MAX_PASSWORD_LEN, checkAuthRateLimit, fail, json, ok, readBody } from '../shared/http.js';
import { APP_VERSION, fetchLatestChangelog } from '../shared/changelog.js';
import { getSiteConfigRow, saveSiteConfig } from '../db/config.js';
import { ensureDefaultBlocks } from '../db/seed.js';
import { normalizeStudentEmail } from '../middleware/auth.js';
import { invalidateLoginWallCache } from '../middleware/loginWall.js';
import { purgeApiCache } from '../middleware/cache.js';

export async function handleSystemRoutes(ctx) {
  const { db, env, request, path, method, user, session } = ctx;

  if (path === '/api/health' && method === 'GET') {
    return ok({ status: 'ok', version: APP_VERSION, time: new Date().toISOString() });
  }

  if (path === '/api/changelog' && method === 'GET') {
    const reqUrl = new URL(request.url);
    const forceRefresh = reqUrl.searchParams.get('refresh') === '1';
    const data = await fetchLatestChangelog({
      db,
      repo: env?.GITHUB_REPO,
      currentVersion: APP_VERSION,
      token: String(env?.GITHUB_TOKEN || '').trim(),
      forceRefresh
    });
    if (forceRefresh && data.ok) {
      purgeApiCache({ ctx: ctx.ctx });
    }
    const headers = data.ok
      ? {
          'Cache-Control': 'public, max-age=300, stale-while-revalidate=600',
          'CDN-Cache-Control': 'public, max-age=600, stale-while-revalidate=1800'
        }
      : { 'Cache-Control': 'no-store', 'X-Cache-Bypass': '1' };
    return ok(data, 200, headers);
  }

  if (path === '/api/setup/status' && method === 'GET') {
    const { initialized } = await getSiteConfigRow(db);
    return ok({ initialized });
  }

  if (path === '/api/setup/initialize' && method === 'POST') {
    if (!checkAuthRateLimit(request, 'setup', undefined, env)) {
      return fail('RATE_LIMITED', '初始化请求过于频繁，请稍后再试', 429);
    }
    const current = await getSiteConfigRow(db);
    if (current.initialized) return fail('ALREADY_INITIALIZED', '站点已完成初始化', 409);

    const body = await readBody(request);
    const expectedSetupToken = String(env?.SETUP_TOKEN || '').trim();
    const reqHostname = new URL(request.url).hostname.toLowerCase();
    const isLocalHost = reqHostname === 'localhost' || reqHostname === '127.0.0.1';
    const allowTokenless =
      env?.NODE_ENV !== 'production' &&
      (env?.ALLOW_LOCAL_SETUP === 'true' || isLocalHost);
    if (!expectedSetupToken && !allowTokenless) {
      return fail('SETUP_TOKEN_REQUIRED', '未配置 SETUP_TOKEN，已禁用免令牌初始化', 403);
    }
    if (expectedSetupToken) {
      const provided = String(request.headers.get('x-setup-token') || body.setupToken || '').trim();
      if (!(await safeTokenEqual(provided, expectedSetupToken))) {
        return fail('FORBIDDEN', '初始化令牌无效或缺失', 403);
      }
    }

    const adminAccount = String(body.adminStudentId || '').trim();
    const adminPwd = String(body.adminPassword || '');
    if (!adminAccount || adminAccount.length > 64 || adminPwd.length < 8 || adminPwd.length > MAX_PASSWORD_LEN) {
      return fail('INVALID_INPUT', '管理员学号不能为空（≤64位），且密码需为 8–128 位', 400);
    }

    const normalized = normalizeStudentEmail(adminAccount);
    if (!normalized.valid) {
      return fail('INVALID_INPUT', '管理员账号需为 4–32 位学号或有效校园邮箱', 400);
    }
    const { studentId, email } = normalized;
    const dupAdmin = await db
      .prepare('SELECT id FROM user WHERE student_id = ? OR email = ?')
      .bind(studentId, email)
      .first();
    if (dupAdmin) return fail('ACCOUNT_EXISTS', '该管理员学号或邮箱已存在', 409);

    const pwdHash = await hashPassword(adminPwd);
    const now = new Date().toISOString();
    const uid = randomId('u');

    /* 原子抢占初始化标记，防止并发初始化写入多个 super_admin */
    const claimIns = await db
      .prepare('INSERT OR IGNORE INTO site_config (key, value, initialized, updated_at) VALUES (?, ?, 1, ?)')
      .bind('site_config', '{}', now)
      .run();
    let claimed = Number(claimIns.meta?.changes || 0) > 0;
    if (!claimed) {
      const claimUpd = await db
        .prepare('UPDATE site_config SET initialized = 1, updated_at = ? WHERE key = ? AND initialized = 0')
        .bind(now, 'site_config')
        .run();
      claimed = Number(claimUpd.meta?.changes || 0) > 0;
    }
    if (!claimed) return fail('ALREADY_INITIALIZED', '站点已完成初始化', 409);

    try {
      await db
        .prepare(
          `INSERT INTO user (id, student_id, email, name, password_hash, role, level, name_color, badge, permissions, created_at, updated_at)
           VALUES (?, ?, ?, '站长', ?, 'super_admin', 6, ?, '站长', ?, ?, ?)`
        )
        .bind(uid, studentId, email, pwdHash, computeNameColor('super_admin', 6), ALL_PERMISSIONS.toString(), now, now)
        .run();

      await ensureDefaultBlocks(db, now);

      const saved = await saveSiteConfig(
        db,
        {
          siteName: body.siteName || '校园论坛',
          siteTheme: body.siteTheme || 'light',
          studentIdPattern: body.studentIdPattern,
          loginWall: body.loginWall || 'none'
        },
        true
      );

      invalidateLoginWallCache();
      purgeApiCache({ ctx: ctx.ctx });
      return ok({ initialized: true, config: saved.config });
    } catch (initErr) {
      try {
        await db.batch([
          db.prepare('DELETE FROM user WHERE id = ?').bind(uid),
          db.prepare('UPDATE site_config SET initialized = 0 WHERE key = ?').bind('site_config')
        ]);
      } catch {
        /* 回滚尽力而为 */
      }
      throw initErr;
    }
  }

  if (path === '/api/config' && method === 'GET') {
    const { config, updatedAt } = await getSiteConfigRow(db);
    return ok({ ...config, updatedAt });
  }

  if (path === '/api/permissions/me' && method === 'GET') {
    return ok({ permissions: user ? user.permissions : '0' });
  }

  /* docs/performance.md：首屏 4 合 1 接口 */
  if (path === '/api/bootstrap' && method === 'GET') {
    const { initialized, config, updatedAt } = await getSiteConfigRow(db);
    return json({
      initialized,
      demoMode: env?.AUTO_SEED === 'true' && env?.NODE_ENV !== 'production',
      config: { ...config, updatedAt },
      session: session ? { id: session.id, expiresAt: session.expiresAt, user } : null,
      permissions: user ? user.permissions : '0'
    });
  }

  return null;
}

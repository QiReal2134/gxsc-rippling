/* ==========================================================================
   System Routes · 探活、初始化向导、配置、权限与首屏 Bootstrap
   ========================================================================== */

import { ALL_PERMISSIONS, computeNameColor } from '../shared/permissions.js';
import { hashPassword, randomId, safeTokenEqual } from '../shared/crypto.js';
import {
  MAX_PASSWORD_LEN,
  checkAuthRateLimit,
  fail,
  isLoopbackClient,
  isUniqueConstraintError,
  json,
  ok,
  readBody,
  sanitizeTextInput,
  writeAudit,
} from '../shared/http.js';
import { getSiteConfigRow, normalizeConfig } from '../db/config.js';
import { DEFAULT_BLOCKS } from '../db/seed.js';
import { normalizeStudentEmail } from '../middleware/auth.js';
import { invalidateLoginWallCache } from '../middleware/loginWall.js';
import { purgeApiCache } from '../middleware/cache.js';

export async function handleSystemRoutes(ctx) {
  const { db, env, request, path, method, user, session } = ctx;

  if (path === '/api/health' && method === 'GET') {
    return ok({ status: 'ok', time: new Date().toISOString() });
  }

  if (path === '/api/setup/status' && method === 'GET') {
    const { initialized } = await getSiteConfigRow(db);
    /* 把「令牌是否已配置」暴露给运维自检：生产模式缺少 SETUP_TOKEN 时初始化会固定 403，
       而这通常表现为「站点起来了但永远进不去」，从外部无从判断。 */
    const setupTokenConfigured = Boolean(String(env?.SETUP_TOKEN || '').trim());
    return ok({
      initialized,
      setupTokenConfigured,
      setupTokenRequired: !initialized && !setupTokenConfigured,
    });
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
    const loopbackClient = isLoopbackClient(request, env);
    const allowTokenless =
      env?.NODE_ENV !== 'production' &&
      (env?.ALLOW_LOCAL_SETUP === 'true' || (isLocalHost && loopbackClient));
    if (!expectedSetupToken && !allowTokenless) {
      return fail(
        'SETUP_TOKEN_REQUIRED',
        '服务端未配置 SETUP_TOKEN，生产模式下已禁用免令牌初始化。请在部署环境中设置 SETUP_TOKEN（例如 openssl rand -hex 24 的输出）后重新启动服务，再携带 x-setup-token 请求头重试。本地调试可改用 NODE_ENV=development 或 ALLOW_LOCAL_SETUP=true。',
        403
      );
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
    const initConfig = normalizeConfig({
      ...current.config,
      siteName: sanitizeTextInput(body.siteName || '三初校园墙', { singleLine: true }) || '三初校园墙',
      siteTheme: body.siteTheme || 'light',
      studentIdPattern: body.studentIdPattern !== undefined ? body.studentIdPattern : current.config.studentIdPattern,
      loginWall: body.loginWall || 'none',
    });

    /* 单事务原子写入初始化配置、站长账号与默认版块，杜绝半初始化死锁或并发双站长 */
    let batchRes;
    try {
      batchRes = await db.batch([
        db
          .prepare(
            `INSERT INTO site_config (\`key\`, value, initialized, updated_at)
             VALUES (?, ?, 1, ?) AS new_row
             ON DUPLICATE KEY UPDATE
               value = IF(site_config.initialized = 0, new_row.value, site_config.value),
               initialized = 1,
               updated_at = IF(site_config.initialized = 0, new_row.updated_at, site_config.updated_at)`
          )
          .bind('site_config', JSON.stringify(initConfig), now),
        db
          .prepare(
            `INSERT INTO user (id, student_id, email, name, password_hash, role, level, exp, name_color, badge, special_title, permissions, created_at, updated_at)
             SELECT ?, ?, ?, '站长', ?, 'super_admin', 6, 1200, ?, '站长', 'Ownner', ?, ?, ?
             FROM DUAL
             WHERE ROW_COUNT() > 0
               AND NOT EXISTS (SELECT 1 FROM (SELECT 1 FROM user WHERE role = 'super_admin' LIMIT 1) AS existing_sa)`
          )
          .bind(uid, studentId, email, pwdHash, computeNameColor('super_admin', 6), ALL_PERMISSIONS.toString(), now, now),
        ...DEFAULT_BLOCKS.map((b) =>
          db
            .prepare(
              `INSERT IGNORE INTO block (id, slug, name, description, is_anonymous, sort_order, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`
            )
            .bind(b[0], b[1], b[2], b[3], b[4], b[5], now),
        ),
      ]);
    } catch (initErr) {
      if (isUniqueConstraintError(initErr)) {
        return fail('ACCOUNT_EXISTS', '该管理员学号或邮箱已存在', 409);
      }
      throw initErr;
    }

    if (Number(batchRes?.[0]?.meta?.changes || 0) === 0) {
      return fail('ALREADY_INITIALIZED', '站点已完成初始化', 409);
    }

    await writeAudit(
      db,
      { id: uid, name: '站长' },
      'setup_initialize',
      'site_config',
      'site_config',
      `完成站点首次初始化（站长学号：${studentId}）`
    );

    invalidateLoginWallCache();
    purgeApiCache({ ctx: ctx.ctx });
    return ok({ initialized: true, config: initConfig });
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
      demoMode: env?.AUTO_SEED === 'true' && env?.NODE_ENV !== 'production' && isLoopbackClient(request, env),
      inviteRequired: Boolean(String(env?.REGISTER_INVITE_CODE || '').trim()),
      config: { ...config, updatedAt },
      session: session ? { id: session.id, expiresAt: session.expiresAt, user } : null,
      permissions: user ? user.permissions : '0',
    });
  }

  return null;
}


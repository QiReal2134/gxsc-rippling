/* ==========================================================================
   Admin Routes · 后台概览统计、帖子审核队列与站点配置
   ========================================================================== */

import { PERM, computeNameColor, hasPerm } from '../shared/permissions.js';
import {
  LEVEL_THRESHOLDS,
  POST_EXP_REWARD,
  awardUserExp,
  clampLevel,
  computeLevelFromExp,
  computeLevelInfo,
  normalizeSpecialTitle,
  resolveUserTitles,
} from '../shared/levels.js';
import { isValidNumericId, randomId } from '../shared/crypto.js';
import { cleanupExpiredSessions, escapeLike, fail, ok, readBody, sanitizeTextInput, writeAudit } from '../shared/http.js';
import {
  VALID_ACTIONS,
  VALID_CATEGORIES,
  evaluateForbiddenWords,
  invalidateForbiddenWordsCache,
  loadEnabledForbiddenWords,
  normalizeWord,
} from '../shared/moderation.js';
import { saveSiteConfig } from '../db/config.js';
import { canUserViewPrivateBlock, loadViewableBlockIds } from '../db/pinned.js';
import { invalidateLoginWallCache } from '../middleware/loginWall.js';
import { purgeApiCache } from '../middleware/cache.js';

function resolveIpRateLimit(env) {
  const raw = env?.IP_RATE_LIMIT;
  if (raw === undefined || raw === null || raw === '') return 5;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 5;
}

async function fetchIpStatsAndLogs(db, limit = 50) {
  const [rows, summary] = await Promise.all([
    db
      .prepare(
        `SELECT ip, hit_count, blocked_count, last_method, last_path, last_user_agent, first_seen_at, last_seen_at
         FROM ip_access_log
         ORDER BY last_seen_at DESC
         LIMIT ?`
      )
      .bind(limit)
      .all(),
    db
      .prepare(
        `SELECT COUNT(*) AS unique_ips,
                COALESCE(SUM(hit_count), 0) AS total_hits,
                COALESCE(SUM(blocked_count), 0) AS total_blocked
         FROM ip_access_log`
      )
      .first(),
  ]);

  return {
    stats: {
      uniqueIps: Number(summary?.unique_ips || 0),
      totalHits: Number(summary?.total_hits || 0),
      totalBlocked: Number(summary?.total_blocked || 0),
    },
    items: (rows.results || []).map((r) => ({
      ip: r.ip,
      hitCount: Number(r.hit_count || 0),
      blockedCount: Number(r.blocked_count || 0),
      lastMethod: r.last_method,
      lastPath: r.last_path,
      lastUserAgent: r.last_user_agent,
      firstSeenAt: r.first_seen_at,
      lastSeenAt: r.last_seen_at,
    })),
  };
}

export async function handleAdminRoutes(ctx) {
  const { db, request, path, method, user } = ctx;

  if (path === '/api/admin/overview' && method === 'GET') {
    if (!user) return fail('UNAUTHORIZED', '请先登录管理员账号', 401);
    if (!hasPerm(user.permissions, PERM.ACCESS_ADMIN)) {
      return fail('FORBIDDEN', '当前账号无后台访问权限', 403);
    }
    await cleanupExpiredSessions(db);
    const canModerate = hasPerm(user.permissions, PERM.MODERATE_POST);
    const canManageBlocks = hasPerm(user.permissions, PERM.MANAGE_BLOCK);
    const canViewSystemLogs =
      hasPerm(user.permissions, PERM.MANAGE_CONFIG) || hasPerm(user.permissions, PERM.MANAGE_USER);

    const nowMs = Date.now();
    /* 统一按 UTC+8（Asia/Shanghai）计算自然日，避免 Node 与 Cloudflare Worker(UTC) 时区漂移 */
    const tzOffsetMs = 8 * 3600_000;
    const todayStartMs = Math.floor((nowMs + tzOffsetMs) / 86400_000) * 86400_000 - tzOffsetMs;
    const todayEndMs = todayStartMs + 86400_000;
    const todayStartIso = new Date(todayStartMs).toISOString();
    const monthAgo = new Date(todayStartMs - 29 * 86400_000).toISOString();

    const viewablePrivateBlocks = !canManageBlocks ? await loadViewableBlockIds(db, user.id) : null;
    let privateBlockFilterSql = '';
    const privateBlockBinds = [];
    if (!canManageBlocks) {
      const allowedIds = [...(viewablePrivateBlocks || [])];
      if (allowedIds.length > 0) {
        const placeholders = allowedIds.map(() => '?').join(', ');
        privateBlockFilterSql = ` AND (b.is_private IS NULL OR b.is_private != 1 OR p.block_id IN (${placeholders}))`;
        privateBlockBinds.push(...allowedIds);
      } else {
        privateBlockFilterSql = ' AND (b.is_private IS NULL OR b.is_private != 1)';
      }
    }

    let queueQueryPromise = Promise.resolve({ results: [] });
    if (canModerate) {
      queueQueryPromise = db
        .prepare(
          `SELECT p.id, p.title, p.author_id, p.is_anonymous, p.status, p.review_reason,
                  p.is_archived, p.is_pinned, p.created_at, p.updated_at, p.block_id, p.visibility,
                  u.name AS author_name, u.name_color AS author_color,
                  b.name AS block_name, b.is_private AS block_is_private
           FROM post p
           LEFT JOIN user u ON u.id = p.author_id
           LEFT JOIN block b ON b.id = p.block_id
           WHERE p.parent_id IS NULL
             AND p.is_deleted = 0
             AND (p.visibility NOT IN ('private', 'selected') OR p.author_id = ?)${privateBlockFilterSql}
           ORDER BY CASE WHEN p.status = 'pending' THEN 0 ELSE 1 END, p.created_at DESC
           LIMIT 50`
        )
        .bind(user.id, ...privateBlockBinds)
        .all();
    }

    let logsQueryPromise = Promise.resolve({ results: [] });
    if (canViewSystemLogs) {
      logsQueryPromise = db
        .prepare('SELECT id, actor_name, action, detail, created_at FROM audit_log ORDER BY created_at DESC LIMIT 6')
        .all();
    } else if (canModerate) {
      logsQueryPromise = db
        .prepare(
          "SELECT id, actor_name, action, detail, created_at FROM audit_log WHERE target_type IN ('post', 'forbidden_word', 'chat_message') ORDER BY created_at DESC LIMIT 6"
        )
        .all();
    }

    const ipQueryPromise = canViewSystemLogs
      ? fetchIpStatsAndLogs(db, 50)
      : Promise.resolve({ stats: { uniqueIps: 0, totalHits: 0, totalBlocked: 0 }, items: [] });

    const [
      todayPosts,
      totalPosts,
      newUsers,
      totalUsers,
      pendingPosts,
      activeSessions,
      recentLogs,
      queueRows,
      recentPostDates,
      ipData,
    ] = await Promise.all([
      db.prepare('SELECT COUNT(*) AS c FROM post WHERE parent_id IS NULL AND is_deleted = 0 AND created_at >= ?').bind(todayStartIso).first(),
      db.prepare('SELECT COUNT(*) AS c FROM post WHERE parent_id IS NULL AND is_deleted = 0').first(),
      db.prepare('SELECT COUNT(*) AS c FROM user WHERE created_at >= ?').bind(todayStartIso).first(),
      db.prepare('SELECT COUNT(*) AS c FROM user').first(),
      db
        .prepare(
          `SELECT COUNT(*) AS c
           FROM post p
           LEFT JOIN block b ON b.id = p.block_id
           WHERE p.parent_id IS NULL
             AND p.is_deleted = 0
             AND p.is_archived = 0
             AND p.status = 'pending'
             AND (p.visibility NOT IN ('private', 'selected') OR p.author_id = ?)${privateBlockFilterSql}`
        )
        .bind(user.id, ...privateBlockBinds)
        .first(),
      db.prepare('SELECT COUNT(*) AS c FROM session WHERE expires_at > ?').bind(new Date(nowMs).toISOString()).first(),
      logsQueryPromise,
      queueQueryPromise,
      db.prepare('SELECT created_at FROM post WHERE parent_id IS NULL AND is_deleted = 0 AND created_at >= ?').bind(monthAgo).all(),
      ipQueryPromise,
    ]);

    const filteredQueue = queueRows.results || [];

    /* 计算近 7 天（按自然日）与近 30 天（按 7 段聚合）真实发帖趋势 */
    const trend7d = [0, 0, 0, 0, 0, 0, 0];
    const trend30d = [0, 0, 0, 0, 0, 0, 0];
    for (const r of recentPostDates.results || []) {
      const ts = Date.parse(r.created_at);
      if (!Number.isFinite(ts)) continue;
      const daysAgo = Math.floor((todayEndMs - 1 - ts) / 86400_000);
      if (daysAgo >= 0 && daysAgo < 7) trend7d[6 - daysAgo] += 1;
      if (daysAgo >= 0 && daysAgo < 30) {
        const bucket = Math.min(6, Math.floor(((29 - daysAgo) * 7) / 30));
        trend30d[bucket] += 1;
      }
    }

    const rateLimitPerSec = resolveIpRateLimit(ctx.env);
    return ok({
      kpis: {
        todayPosts: Number(todayPosts?.c || 0),
        totalPosts: Number(totalPosts?.c || 0),
        newUsers: Number(newUsers?.c || 0),
        totalUsers: Number(totalUsers?.c || 0),
        pendingPosts: Number(pendingPosts?.c || 0),
        activeSessions: Number(activeSessions?.c || 0),
      },
      trends: { '7d': trend7d, '30d': trend30d },
      logs: (recentLogs.results || []).map((l) => ({
        id: l.id,
        actorName: l.actor_name,
        action: l.action,
        detail: l.detail,
        createdAt: l.created_at,
      })),
      ipStats: {
        ...ipData.stats,
        rateLimitPerSec,
      },
      ipLogs: ipData.items,
      queue: filteredQueue.map((p) => ({
        id: p.id,
        title: p.title,
        authorName: p.is_anonymous === 1 ? '匿名同学' : p.author_name || '未知',
        authorColor: p.is_anonymous === 1 ? null : p.author_color || '#8A5A00',
        isAnonymous: p.is_anonymous === 1,
        blockName: p.block_name || '未分类',
        status: p.status,
        reviewReason: p.review_reason || null,
        isArchived: p.is_archived === 1,
        isPinned: p.is_pinned === 1,
        createdAt: p.created_at,
        updatedAt: p.updated_at,
      })),
    });
  }

  if (path === '/api/admin/ip-logs' && method === 'GET') {
    if (!user) return fail('UNAUTHORIZED', '请先登录管理员账号', 401);
    if (
      !hasPerm(user.permissions, PERM.ACCESS_ADMIN) ||
      (!hasPerm(user.permissions, PERM.MANAGE_CONFIG) && !hasPerm(user.permissions, PERM.MANAGE_USER))
    ) {
      return fail('FORBIDDEN', '需要系统配置或用户管理权限', 403);
    }
    const rawLimit = Number(ctx.url.searchParams.get('limit') || 50);
    const limit = Math.max(1, Math.min(200, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 50));
    const ipData = await fetchIpStatsAndLogs(db, limit);
    return ok({
      stats: {
        ...ipData.stats,
        rateLimitPerSec: resolveIpRateLimit(ctx.env),
      },
      items: ipData.items,
    });
  }

  if (path === '/api/admin/post-status' && method === 'POST') {
    if (!user) return fail('UNAUTHORIZED', '请先登录管理员账号', 401);
    if (!hasPerm(user.permissions, PERM.ACCESS_ADMIN) || !hasPerm(user.permissions, PERM.MODERATE_POST)) {
      return fail('FORBIDDEN', '需要管理员审核权限', 403);
    }
    const body = await readBody(request);
    const id = String(body.id || '').trim();
    const action = String(body.action || '').trim();
    if (!id || !action) return fail('INVALID_INPUT', '缺少帖子 ID 或审核动作', 400);
    if (!isValidNumericId(id)) return fail('INVALID_ID', '无效的帖子 ID', 400);
    const postRow = await db
      .prepare(
        `SELECT p.id, p.author_id, p.block_id, p.visibility, p.status, p.title, p.is_deleted,
                b.is_private AS block_is_private
         FROM post p
         LEFT JOIN block b ON b.id = p.block_id
         WHERE p.id = ? AND p.parent_id IS NULL`
      )
      .bind(id)
      .first();
    if (!postRow) return fail('NOT_FOUND', '帖子不存在', 404);
    if (postRow.visibility === 'private' && postRow.author_id !== user.id) {
      return fail('NOT_FOUND', '帖子不存在', 404);
    }
    if (postRow.visibility === 'selected' && postRow.author_id !== user.id) {
      const allow = await db
        .prepare('SELECT 1 AS ok FROM post_visibility_allow WHERE post_id = ? AND user_id = ?')
        .bind(postRow.id, user.id)
        .first();
      if (!allow) return fail('FORBIDDEN', '无权操作该限定可见帖子', 403);
    }
    if (postRow.block_is_private === 1 && !hasPerm(user.permissions, PERM.MANAGE_BLOCK)) {
      const canView = await canUserViewPrivateBlock(db, postRow.block_id, user.id);
      if (!canView) return fail('NOT_FOUND', '帖子不存在', 404);
    }
    if (postRow.is_deleted === 1 && action !== 'delete') {
      return fail('NOT_FOUND', '帖子已删除，无法执行该操作', 404);
    }
    if (postRow.is_deleted === 1 && action === 'delete') {
      return ok({ id, action, alreadyDeleted: true });
    }

    const now = new Date().toISOString();
    const rejectReason = sanitizeTextInput(body.reason || '', { singleLine: true }).slice(0, 120);
    if (action === 'approve') {
      if (postRow.status === 'pending') {
        const upd = await db
          .prepare("UPDATE post SET status = 'published', is_archived = 0, review_reason = NULL, updated_at = ? WHERE id = ? AND status = 'pending'")
          .bind(now, id)
          .run();
        if (Number(upd.meta?.changes || 0) > 0 && postRow.author_id) {
          await awardUserExp(db, postRow.author_id, POST_EXP_REWARD);
        }
      } else {
        await db
          .prepare("UPDATE post SET status = 'published', is_archived = 0, review_reason = NULL, updated_at = ? WHERE id = ?")
          .bind(now, id)
          .run();
      }
    } else if (action === 'reject') {
      await db.batch([
        db
          .prepare("UPDATE post SET status = 'rejected', is_pinned = 0, review_reason = COALESCE(NULLIF(?, ''), review_reason), updated_at = ? WHERE id = ?")
          .bind(rejectReason, now, id),
        db.prepare("DELETE FROM pinned_item WHERE target_type = 'post' AND target_id = ?").bind(id),
      ]);
    } else if (action === 'archive') {
      await db.batch([
        db.prepare('UPDATE post SET is_archived = 1, is_pinned = 0, updated_at = ? WHERE id = ?').bind(now, id),
        db.prepare("DELETE FROM pinned_item WHERE target_type = 'post' AND target_id = ?").bind(id),
      ]);
    } else if (action === 'delete') {
      await db.batch([
        db.prepare('UPDATE post SET is_deleted = 1, is_pinned = 0, updated_at = ? WHERE id = ?').bind(now, id),
        db.prepare("DELETE FROM pinned_item WHERE target_type = 'post' AND target_id = ?").bind(id),
      ]);
    } else {
      return fail('INVALID_ACTION', '未知审核动作', 400);
    }

    await writeAudit(db, user, `moderate_${action}`, 'post', id, `对《${String(postRow.title || '').slice(0, 20)}》执行 ${action}`);
    purgeApiCache({ ctx: ctx.ctx });
    return ok({ id, action });
  }

  if (path === '/api/admin/config' && (method === 'PUT' || method === 'POST')) {
    if (!user) return fail('UNAUTHORIZED', '请先登录管理员账号', 401);
    if (!hasPerm(user.permissions, PERM.ACCESS_ADMIN) || !hasPerm(user.permissions, PERM.MANAGE_CONFIG)) {
      return fail('FORBIDDEN', '需要超级管理员权限', 403);
    }
    const body = await readBody(request);
    const saved = await saveSiteConfig(db, body, true);
    invalidateLoginWallCache();
    purgeApiCache({ ctx: ctx.ctx });
    await writeAudit(
      db,
      user,
      'update_config',
      'site_config',
      'site_config',
      `更新站点设置（登录墙：${saved.config.loginWall}，主题：${saved.config.siteTheme}）`
    );
    return ok(saved);
  }

  /* 违禁词库管理：列表 / 新增 / 更新 / 删除 / 测试 */
  if (path === '/api/admin/forbidden-words' && method === 'GET') {
    if (!user) return fail('UNAUTHORIZED', '请先登录管理员账号', 401);
    if (!hasPerm(user.permissions, PERM.ACCESS_ADMIN) || !hasPerm(user.permissions, PERM.MODERATE_POST)) {
      return fail('FORBIDDEN', '需要管理员审核权限', 403);
    }
    const rows = await db
      .prepare('SELECT id, word, category, action, is_enabled, created_at, updated_at FROM forbidden_word ORDER BY created_at DESC, word ASC')
      .all();
    return ok({
      items: (rows.results || []).map((r) => ({
        id: r.id,
        word: r.word,
        category: r.category,
        action: r.action,
        isEnabled: r.is_enabled === 1,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
    });
  }

  if (path === '/api/admin/forbidden-words' && method === 'POST') {
    if (!user) return fail('UNAUTHORIZED', '请先登录管理员账号', 401);
    if (!hasPerm(user.permissions, PERM.ACCESS_ADMIN) || !hasPerm(user.permissions, PERM.MODERATE_POST)) {
      return fail('FORBIDDEN', '需要管理员审核权限', 403);
    }
    const body = await readBody(request);
    if (body.category !== undefined && !VALID_CATEGORIES.has(body.category)) {
      return fail('INVALID_INPUT', '无效的违禁词分类', 400);
    }
    if (body.action !== undefined && !VALID_ACTIONS.has(body.action)) {
      return fail('INVALID_INPUT', '无效的违禁词策略', 400);
    }
    const category = body.category ?? 'general';
    const action = body.action ?? 'review';

    const rawInput = Array.isArray(body.words)
      ? body.words
      : String(body.words || body.word || '')
          .split(/[\r\n,，;；]+/)
          .map((s) => s.trim());

    const uniqueWords = [...new Set(rawInput.map(normalizeWord).filter((w) => w && w.length <= 40))];
    if (!uniqueWords.length) {
      return fail('INVALID_INPUT', '请输入有效的违禁词（1–40 个字符）', 400);
    }
    if (uniqueWords.length > 100) {
      return fail('INVALID_INPUT', '单次最多添加 100 个违禁词', 400);
    }

    const now = new Date().toISOString();
    const stmt = db.prepare(
      `INSERT INTO forbidden_word (id, word, category, action, is_enabled, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?) AS new_row
       ON DUPLICATE KEY UPDATE
         category = new_row.category,
         action = new_row.action,
         is_enabled = 1,
         updated_at = new_row.updated_at`
    );
    const results = await db.batch(
      uniqueWords.map((w) => stmt.bind(randomId('fw'), w, category, action, user.id, now, now))
    );
    const added = results.reduce((sum, r) => sum + (Number(r?.meta?.changes || 0) > 0 ? 1 : 0), 0);

    await writeAudit(
      db,
      user,
      'upsert_forbidden_words',
      'forbidden_word',
      null,
      `更新违禁词 ${added} 条（策略：${action}）：${uniqueWords.slice(0, 4).join('、')}${uniqueWords.length > 4 ? ' 等' : ''}`
    );
    invalidateForbiddenWordsCache(db);
    purgeApiCache({ ctx: ctx.ctx });
    return ok({ added, words: uniqueWords });
  }

  if (path === '/api/admin/forbidden-words' && (method === 'PATCH' || method === 'PUT')) {
    if (!user) return fail('UNAUTHORIZED', '请先登录管理员账号', 401);
    if (!hasPerm(user.permissions, PERM.ACCESS_ADMIN) || !hasPerm(user.permissions, PERM.MODERATE_POST)) {
      return fail('FORBIDDEN', '需要管理员审核权限', 403);
    }
    const body = await readBody(request);
    const id = String(body.id || '').trim();
    if (!id) return fail('INVALID_INPUT', '缺少违禁词 ID', 400);
    if (body.category !== undefined && !VALID_CATEGORIES.has(body.category)) {
      return fail('INVALID_INPUT', '无效的违禁词分类', 400);
    }
    if (body.action !== undefined && !VALID_ACTIONS.has(body.action)) {
      return fail('INVALID_INPUT', '无效的违禁词策略', 400);
    }

    const existing = await db.prepare('SELECT * FROM forbidden_word WHERE id = ?').bind(id).first();
    if (!existing) return fail('NOT_FOUND', '违禁词不存在', 404);

    let nextEnabled = existing.is_enabled;
    if (typeof body.isEnabled === 'boolean') {
      nextEnabled = body.isEnabled ? 1 : 0;
    }
    const nextCategory = body.category ?? existing.category;
    const nextAction = body.action ?? existing.action;
    const now = new Date().toISOString();

    await db
      .prepare('UPDATE forbidden_word SET is_enabled = ?, category = ?, action = ?, updated_at = ? WHERE id = ?')
      .bind(nextEnabled, nextCategory, nextAction, now, id)
      .run();

    await writeAudit(
      db,
      user,
      'update_forbidden_word',
      'forbidden_word',
      id,
      `调整违禁词「${existing.word}」（${nextEnabled ? '启用' : '停用'} / ${nextAction}）`
    );
    invalidateForbiddenWordsCache(db);
    purgeApiCache({ ctx: ctx.ctx });
    return ok({
      id,
      word: existing.word,
      category: nextCategory,
      action: nextAction,
      isEnabled: nextEnabled === 1,
      updatedAt: now,
    });
  }

  if (path === '/api/admin/forbidden-words' && method === 'DELETE') {
    if (!user) return fail('UNAUTHORIZED', '请先登录管理员账号', 401);
    if (!hasPerm(user.permissions, PERM.ACCESS_ADMIN) || !hasPerm(user.permissions, PERM.MODERATE_POST)) {
      return fail('FORBIDDEN', '需要管理员审核权限', 403);
    }
    const url = ctx.url;
    let id = String(url.searchParams.get('id') || '').trim();
    if (!id) {
      const body = await readBody(request);
      id = String(body.id || '').trim();
    }
    if (!id) return fail('INVALID_INPUT', '缺少违禁词 ID', 400);

    const existing = await db.prepare('SELECT id, word FROM forbidden_word WHERE id = ?').bind(id).first();
    if (!existing) return fail('NOT_FOUND', '违禁词不存在', 404);

    await db.prepare('DELETE FROM forbidden_word WHERE id = ?').bind(id).run();
    await writeAudit(db, user, 'delete_forbidden_word', 'forbidden_word', id, `删除违禁词「${existing.word}」`);
    invalidateForbiddenWordsCache(db);
    purgeApiCache({ ctx: ctx.ctx });
    return ok({ deleted: true, id });
  }

  if (path === '/api/admin/forbidden-words/test' && method === 'POST') {
    if (!user) return fail('UNAUTHORIZED', '请先登录管理员账号', 401);
    if (!hasPerm(user.permissions, PERM.ACCESS_ADMIN) || !hasPerm(user.permissions, PERM.MODERATE_POST)) {
      return fail('FORBIDDEN', '需要管理员审核权限', 403);
    }
    const body = await readBody(request);
    const rules = await loadEnabledForbiddenWords(db);
    const result = evaluateForbiddenWords(rules, {
      title: String(body.title || '').slice(0, 20000),
      content: String(body.content || '').slice(0, 20000),
    });
    return ok(result);
  }

  if (path === '/api/admin/users' && method === 'GET') {
    if (!user) return fail('UNAUTHORIZED', '请先登录管理员账号', 401);
    if (!hasPerm(user.permissions, PERM.ACCESS_ADMIN) || !hasPerm(user.permissions, PERM.MANAGE_USER)) {
      return fail('FORBIDDEN', '需要用户管理权限', 403);
    }
    const q = String(ctx.url.searchParams.get('q') || '').trim();
    let sql = `
      SELECT id, student_id, email, name, role, level, exp, name_color, badge, special_title,
             is_banned, last_checkin_date, checkin_streak, total_checkins, created_at
      FROM user
    `;
    const binds = [];
    if (q) {
      const pat = `%${escapeLike(q)}%`;
      sql += " WHERE name LIKE ? ESCAPE '\\' OR student_id LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\'";
      binds.push(pat, pat, pat);
    }
    sql += ' ORDER BY created_at DESC LIMIT 100';

    const rows = await db.prepare(sql).bind(...binds).all();
    return ok({
      items: (rows.results || []).map((u) => {
        const levelInfo = computeLevelInfo(u.exp, u.level);
        const titleInfo = resolveUserTitles({
          level: levelInfo.level,
          role: u.role,
          isBanned: u.is_banned,
          specialTitle: u.special_title,
          badge: u.badge
        });
        return {
          id: u.id,
          studentId: u.student_id,
          email: u.email,
          name: u.name,
          role: u.role,
          level: levelInfo.level,
          exp: levelInfo.exp,
          levelInfo,
          nameColor: u.name_color,
          badge: u.badge,
          specialTitle: titleInfo.specialTitle,
          levelTitle: titleInfo.levelTitle,
          titles: titleInfo.titles,
          isBanned: u.is_banned === 1,
          lastCheckinDate: u.last_checkin_date || null,
          checkinStreak: Number(u.checkin_streak || 0),
          totalCheckins: Number(u.total_checkins || 0),
          createdAt: u.created_at,
        };
      }),
    });
  }

  if (path === '/api/admin/users' && (method === 'PATCH' || method === 'PUT')) {
    if (!user) return fail('UNAUTHORIZED', '请先登录管理员账号', 401);
    if (!hasPerm(user.permissions, PERM.ACCESS_ADMIN) || !hasPerm(user.permissions, PERM.MANAGE_USER)) {
      return fail('FORBIDDEN', '需要用户管理权限', 403);
    }
    const body = await readBody(request);
    const targetId = String(body.id || body.userId || '').trim();
    if (!targetId || targetId.length > 64) return fail('INVALID_INPUT', '缺少或无效的用户 ID', 400);

    const target = await db.prepare('SELECT * FROM user WHERE id = ?').bind(targetId).first();
    if (!target) return fail('NOT_FOUND', '用户不存在', 404);
    if (user.role !== 'super_admin') {
      if (target.role === 'super_admin') {
        return fail('FORBIDDEN', '仅超级管理员可修改站长账号属性', 403);
      }
      if (target.role !== 'user' || hasPerm(target.permissions, PERM.ACCESS_ADMIN)) {
        return fail('FORBIDDEN', '仅超级管理员可修改管理员或后台账号属性', 403);
      }
    }

    let nextSpecialTitle = target.special_title;
    if (Object.hasOwn(body, 'specialTitle')) {
      if (body.specialTitle === null || body.specialTitle === '') {
        if ((target.special_title === 'Ownner' || target.special_title === 'Admin') && user.role !== 'super_admin') {
          return fail('FORBIDDEN', '仅超级管理员可变更管理称号', 403);
        }
        nextSpecialTitle = null;
      } else {
        const normalized = normalizeSpecialTitle(body.specialTitle);
        if (!normalized) {
          return fail('INVALID_INPUT', '称号仅支持 Admin、Ownner 或清空', 400);
        }
        if ((normalized === 'Ownner' || normalized === 'Admin') && user.role !== 'super_admin') {
          return fail('FORBIDDEN', '仅超级管理员可授予管理称号', 403);
        }
        nextSpecialTitle = normalized;
      }
    }

    let nextBanned = target.is_banned === 1 ? 1 : 0;
    if (typeof body.isBanned === 'boolean') {
      nextBanned = body.isBanned ? 1 : 0;
    }

    if (target.id === user.id && nextBanned === 1) {
      return fail('INVALID_OPERATION', '不能封禁当前登录的管理员账号', 400);
    }

    let nextExp = Math.max(0, Number(target.exp || 0));
    const hasExp = typeof body.exp === 'number' || (typeof body.exp === 'string' && body.exp.trim() !== '');
    if (hasExp) {
      const parsedExp = Math.floor(Number(body.exp));
      if (!Number.isSafeInteger(parsedExp) || parsedExp < 0 || parsedExp > 10_000_000) {
        return fail('INVALID_INPUT', '经验值必须为 0–10000000 的整数', 400);
      }
      nextExp = parsedExp;
    }

    let nextLevel = clampLevel(target.level || 1);
    if (body.level !== undefined) {
      const parsedLevel = Math.floor(Number(body.level));
      if (!Number.isFinite(parsedLevel) || parsedLevel < 1 || parsedLevel > 6) {
        return fail('INVALID_INPUT', '等级必须为 1–6', 400);
      }
      nextLevel = parsedLevel;
      if (!hasExp) {
        const floorExp = LEVEL_THRESHOLDS[nextLevel - 1] ?? 0;
        if (nextExp < floorExp || computeLevelFromExp(nextExp) > nextLevel) {
          nextExp = floorExp;
        }
      }
    } else if (hasExp) {
      nextLevel = computeLevelFromExp(nextExp);
    }

    const nextColor = computeNameColor(target.role, nextLevel);
    const nowIso = new Date().toISOString();

    const stmts = [
      db
        .prepare(
          `UPDATE user
           SET level = ?, exp = ?, name_color = ?, special_title = ?, is_banned = ?, updated_at = ?
           WHERE id = ?`
        )
        .bind(nextLevel, nextExp, nextColor, nextSpecialTitle, nextBanned, nowIso, targetId),
    ];
    if (nextBanned === 1) {
      stmts.push(db.prepare('DELETE FROM session WHERE user_id = ?').bind(targetId));
    }
    await db.batch(stmts);

    const levelInfo = computeLevelInfo(nextExp, nextLevel);
    const titleInfo = resolveUserTitles({
      level: levelInfo.level,
      role: target.role,
      isBanned: nextBanned,
      specialTitle: nextSpecialTitle,
      badge: target.badge,
    });

    await writeAudit(
      db,
      user,
      'update_user_title_level',
      'user',
      targetId,
      `调整用户「${target.name}」：${titleInfo.titles.join(' + ')}${nextBanned ? '（已封禁）' : ''}`
    );
    purgeApiCache({ ctx: ctx.ctx });

    return ok({
      id: target.id,
      name: target.name,
      role: target.role,
      level: levelInfo.level,
      exp: levelInfo.exp,
      levelInfo,
      nameColor: nextColor,
      specialTitle: titleInfo.specialTitle,
      levelTitle: titleInfo.levelTitle,
      titles: titleInfo.titles,
      isBanned: nextBanned === 1,
    });
  }

  return null;
}


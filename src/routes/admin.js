/* ==========================================================================
   Admin Routes · 后台概览统计、帖子审核队列与站点配置
   ========================================================================== */

import { PERM, hasPerm } from '../shared/permissions.js';
import { randomId } from '../shared/crypto.js';
import { cleanupExpiredSessions, fail, ok, readBody, writeAudit } from '../shared/http.js';
import {
  VALID_ACTIONS,
  VALID_CATEGORIES,
  evaluateForbiddenWords,
  loadEnabledForbiddenWords,
  normalizeWord
} from '../shared/moderation.js';
import { saveSiteConfig } from '../db/config.js';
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
      .first()
  ]);

  return {
    stats: {
      uniqueIps: Number(summary?.unique_ips || 0),
      totalHits: Number(summary?.total_hits || 0),
      totalBlocked: Number(summary?.total_blocked || 0)
    },
    items: (rows.results || []).map((r) => ({
      ip: r.ip,
      hitCount: Number(r.hit_count || 0),
      blockedCount: Number(r.blocked_count || 0),
      lastMethod: r.last_method,
      lastPath: r.last_path,
      lastUserAgent: r.last_user_agent,
      firstSeenAt: r.first_seen_at,
      lastSeenAt: r.last_seen_at
    }))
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
    const nowMs = Date.now();
    /* 统一按 UTC+8（Asia/Shanghai）计算自然日，避免 Node 与 Cloudflare Worker(UTC) 时区漂移 */
    const TZ_OFFSET_MS = 8 * 3600_000;
    const todayStartMs = Math.floor((nowMs + TZ_OFFSET_MS) / 86400_000) * 86400_000 - TZ_OFFSET_MS;
    const todayEndMs = todayStartMs + 86400_000;
    const todayStartIso = new Date(todayStartMs).toISOString();
    const monthAgo = new Date(todayStartMs - 29 * 86400_000).toISOString();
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
      ipData
    ] = await Promise.all([
      db.prepare('SELECT COUNT(*) AS c FROM post WHERE parent_id IS NULL AND is_deleted = 0 AND created_at >= ?').bind(todayStartIso).first(),
      db.prepare('SELECT COUNT(*) AS c FROM post WHERE parent_id IS NULL AND is_deleted = 0').first(),
      db.prepare('SELECT COUNT(*) AS c FROM user WHERE created_at >= ?').bind(todayStartIso).first(),
      db.prepare('SELECT COUNT(*) AS c FROM user').first(),
      db.prepare("SELECT COUNT(*) AS c FROM post WHERE parent_id IS NULL AND is_deleted = 0 AND is_archived = 0 AND status = 'pending'").first(),
      db.prepare('SELECT COUNT(*) AS c FROM session WHERE expires_at > ?').bind(new Date(nowMs).toISOString()).first(),
      db.prepare('SELECT * FROM audit_log ORDER BY created_at DESC LIMIT 6').all(),
      db
        .prepare(
          `SELECT p.*, u.name AS author_name, u.name_color AS author_color, b.name AS block_name
           FROM post p
           LEFT JOIN user u ON u.id = p.author_id
           LEFT JOIN block b ON b.id = p.block_id
           WHERE p.parent_id IS NULL AND p.is_deleted = 0
           ORDER BY CASE WHEN p.status = 'pending' THEN 0 ELSE 1 END, p.created_at DESC
           LIMIT 50`
        )
        .all(),
      db.prepare('SELECT created_at FROM post WHERE parent_id IS NULL AND is_deleted = 0 AND created_at >= ?').bind(monthAgo).all(),
      fetchIpStatsAndLogs(db, 50)
    ]);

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
        activeSessions: Number(activeSessions?.c || 0)
      },
      trends: { '7d': trend7d, '30d': trend30d },
      logs: (recentLogs.results || []).map((l) => ({
        id: l.id,
        actorName: l.actor_name,
        action: l.action,
        detail: l.detail,
        createdAt: l.created_at
      })),
      ipStats: {
        ...ipData.stats,
        rateLimitPerSec
      },
      ipLogs: ipData.items,
      queue: (queueRows.results || []).map((p) => ({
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
        updatedAt: p.updated_at
      }))
    });
  }

  if (path === '/api/admin/ip-logs' && method === 'GET') {
    if (!user) return fail('UNAUTHORIZED', '请先登录管理员账号', 401);
    if (!hasPerm(user.permissions, PERM.ACCESS_ADMIN)) {
      return fail('FORBIDDEN', '当前账号无后台访问权限', 403);
    }
    const rawLimit = Number(ctx.url.searchParams.get('limit') || 50);
    const limit = Math.max(1, Math.min(200, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 50));
    const ipData = await fetchIpStatsAndLogs(db, limit);
    return ok({
      stats: {
        ...ipData.stats,
        rateLimitPerSec: resolveIpRateLimit(ctx.env)
      },
      items: ipData.items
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
    const postRow = await db.prepare('SELECT id, title, is_deleted FROM post WHERE id = ? AND parent_id IS NULL').bind(id).first();
    if (!postRow) return fail('NOT_FOUND', '帖子不存在', 404);
    if (postRow.is_deleted === 1 && action !== 'delete') {
      return fail('NOT_FOUND', '帖子已删除，无法执行该操作', 404);
    }
    if (postRow.is_deleted === 1 && action === 'delete') {
      return ok({ id, action, alreadyDeleted: true });
    }

    const now = new Date().toISOString();
    const rejectReason = String(body.reason || '').trim().slice(0, 120);
    if (action === 'approve') {
      await db.prepare("UPDATE post SET status = 'published', is_archived = 0, review_reason = NULL, updated_at = ? WHERE id = ?").bind(now, id).run();
    } else if (action === 'reject') {
      await db.prepare("UPDATE post SET status = 'rejected', is_pinned = 0, review_reason = COALESCE(NULLIF(?, ''), review_reason), updated_at = ? WHERE id = ?").bind(rejectReason, now, id).run();
    } else if (action === 'archive') {
      await db.prepare('UPDATE post SET is_archived = 1, is_pinned = 0, updated_at = ? WHERE id = ?').bind(now, id).run();
    } else if (action === 'delete') {
      await db.prepare('UPDATE post SET is_deleted = 1, is_pinned = 0, updated_at = ? WHERE id = ?').bind(now, id).run();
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
    if (!hasPerm(user.permissions, PERM.ACCESS_ADMIN)) {
      return fail('FORBIDDEN', '当前账号无后台访问权限', 403);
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
        updatedAt: r.updated_at
      }))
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
       VALUES (?, ?, ?, ?, 1, ?, ?, ?)
       ON CONFLICT(word) DO UPDATE SET
         category = excluded.category,
         action = excluded.action,
         is_enabled = 1,
         updated_at = excluded.updated_at`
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

    const nextEnabled = typeof body.isEnabled === 'boolean' ? (body.isEnabled ? 1 : 0) : existing.is_enabled;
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
    purgeApiCache({ ctx: ctx.ctx });
    return ok({
      id,
      word: existing.word,
      category: nextCategory,
      action: nextAction,
      isEnabled: nextEnabled === 1,
      updatedAt: now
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
    purgeApiCache({ ctx: ctx.ctx });
    return ok({ deleted: true, id });
  }

  if (path === '/api/admin/forbidden-words/test' && method === 'POST') {
    if (!user) return fail('UNAUTHORIZED', '请先登录管理员账号', 401);
    if (!hasPerm(user.permissions, PERM.ACCESS_ADMIN)) {
      return fail('FORBIDDEN', '当前账号无后台访问权限', 403);
    }
    const body = await readBody(request);
    const rules = await loadEnabledForbiddenWords(db);
    const result = evaluateForbiddenWords(rules, {
      title: String(body.title || '').slice(0, 20000),
      content: String(body.content || '').slice(0, 20000)
    });
    return ok(result);
  }

  return null;
}

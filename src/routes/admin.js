/* ==========================================================================
   Admin Routes · 后台概览统计、帖子审核队列与站点配置
   ========================================================================== */

import { PERM, hasPerm } from '../shared/permissions.js';
import { cleanupExpiredSessions, fail, ok, readBody, writeAudit } from '../shared/http.js';
import { saveSiteConfig } from '../db/config.js';
import { invalidateLoginWallCache } from '../middleware/loginWall.js';
import { purgeApiCache } from '../middleware/cache.js';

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
      recentPostDates
    ] = await Promise.all([
      db.prepare('SELECT COUNT(*) AS c FROM post WHERE parent_id IS NULL AND is_deleted = 0 AND created_at >= ?').bind(todayStartIso).first(),
      db.prepare('SELECT COUNT(*) AS c FROM post WHERE parent_id IS NULL AND is_deleted = 0').first(),
      db.prepare('SELECT COUNT(*) AS c FROM user WHERE created_at >= ?').bind(todayStartIso).first(),
      db.prepare('SELECT COUNT(*) AS c FROM user').first(),
      db.prepare("SELECT COUNT(*) AS c FROM post WHERE parent_id IS NULL AND is_deleted = 0 AND status = 'pending'").first(),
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
      db.prepare('SELECT created_at FROM post WHERE parent_id IS NULL AND is_deleted = 0 AND created_at >= ?').bind(monthAgo).all()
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
      queue: (queueRows.results || []).map((p) => ({
        id: p.id,
        title: p.title,
        authorName: p.is_anonymous === 1 ? '匿名同学' : p.author_name || '未知',
        authorColor: p.is_anonymous === 1 ? null : p.author_color || '#8A5A00',
        isAnonymous: p.is_anonymous === 1,
        blockName: p.block_name || '未分类',
        status: p.status,
        isArchived: p.is_archived === 1,
        isPinned: p.is_pinned === 1,
        createdAt: p.created_at,
        updatedAt: p.updated_at
      }))
    });
  }

  if (path === '/api/admin/post-status' && method === 'POST') {
    if (!user || !hasPerm(user.permissions, PERM.MODERATE_POST)) {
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

    const now = new Date().toISOString();
    if (action === 'approve') {
      await db.prepare("UPDATE post SET status = 'published', is_archived = 0, updated_at = ? WHERE id = ?").bind(now, id).run();
    } else if (action === 'reject') {
      await db.prepare("UPDATE post SET status = 'rejected', is_pinned = 0, updated_at = ? WHERE id = ?").bind(now, id).run();
    } else if (action === 'archive') {
      await db.prepare('UPDATE post SET is_archived = 1, is_pinned = 0, updated_at = ? WHERE id = ?').bind(now, id).run();
    } else if (action === 'delete') {
      await db.prepare('UPDATE post SET is_deleted = 1, is_pinned = 0, updated_at = ? WHERE id = ?').bind(now, id).run();
    } else {
      return fail('INVALID_ACTION', '未知审核动作', 400);
    }

    await writeAudit(db, user, `moderate_${action}`, 'post', id, `对《${postRow.title.slice(0, 20)}》执行 ${action}`);
    purgeApiCache();
    return ok({ id, action });
  }

  if (path === '/api/admin/config' && (method === 'PUT' || method === 'POST')) {
    if (!user || !hasPerm(user.permissions, PERM.MANAGE_CONFIG)) {
      return fail('FORBIDDEN', '需要超级管理员权限', 403);
    }
    const body = await readBody(request);
    const saved = await saveSiteConfig(db, body, true);
    invalidateLoginWallCache();
    purgeApiCache();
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

  return null;
}

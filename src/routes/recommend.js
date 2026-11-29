/* ==========================================================================
   Recommend Routes · 推荐流与置顶管理（docs/recommend.md & docs/pinning.md）
   ========================================================================== */

import { BLOCK_PERM, PERM, hasBlockPerm, hasPerm } from '../shared/permissions.js';
import { isValidNumericId, randomId } from '../shared/crypto.js';
import { checkWriteRateLimit, fail, ok, readBody, writeAudit } from '../shared/http.js';
import { canUserSeePost } from '../db/pinned.js';
import { listRecommendations } from '../db/recommend.js';
import { purgeApiCache } from '../middleware/cache.js';

export async function handleRecommendRoutes(ctx) {
  const { db, request, url, path, method, user } = ctx;

  if (path === '/api/recommend' && method === 'GET') {
    const cursor = url.searchParams.get('cursor') || '';
    const limit = url.searchParams.get('limit') || '';
    const blockSlug = url.searchParams.get('block') || '';
    const data = await listRecommendations(db, user, { cursor, limit, blockSlug });
    return ok(data);
  }

  if (path === '/api/recommend/pin' && method === 'POST') {
    if (!user) return fail('UNAUTHORIZED', '请先登录', 401);
    if (!hasPerm(user.permissions, PERM.PIN_POST)) {
      return fail('FORBIDDEN', '无置顶权限', 403);
    }
    if (!checkWriteRateLimit(user.id, 'recommend_pin', 30)) {
      return fail('RATE_LIMITED', '操作过于频繁，请稍后再试', 429);
    }
    const body = await readBody(request);
    const targetType = String(body.targetType || '').trim();
    const targetId = String(body.targetId || '').trim();
    const { expiresAt } = body;

    if (targetType === 'post') {
      return fail('USE_POST_PIN', '帖子置顶请调用 POST /api/post/pin', 400);
    }
    if (targetType !== 'timeline' && targetType !== 'vote') {
      return fail('INVALID_TYPE', 'targetType 仅支持 timeline 或 vote', 400);
    }
    if (!targetId) {
      return fail('INVALID_INPUT', '缺少 targetId', 400);
    }

    let expIso = null;
    if (expiresAt !== undefined && expiresAt !== null && expiresAt !== '') {
      const ts = Date.parse(expiresAt);
      if (!Number.isFinite(ts) || ts <= Date.now()) {
        return fail('INVALID_EXPIRES_AT', 'expiresAt 必须是未来的有效 ISO 时间', 400);
      }
      expIso = new Date(ts).toISOString();
    }

    const nowIso = new Date().toISOString();
    const target =
      targetType === 'timeline'
        ? await db.prepare("SELECT id FROM timeline WHERE id = ? AND status = 'approved' AND is_archived = 0").bind(targetId).first()
        : await db
            .prepare('SELECT id FROM vote WHERE id = ? AND is_deleted = 0 AND is_archived = 0 AND (expires_at IS NULL OR expires_at > ?)')
            .bind(targetId, nowIso)
            .first();

    if (!target) return fail('NOT_FOUND', '置顶目标不存在或不可置顶', 404);

    const exists = await db
      .prepare('SELECT id FROM pinned_item WHERE target_type = ? AND target_id = ? AND (expires_at IS NULL OR expires_at > ?)')
      .bind(targetType, targetId, nowIso)
      .first();
    if (exists) return fail('ALREADY_PINNED', '该内容已处于置顶状态', 409);

    await db
      .prepare(
        `INSERT INTO pinned_item (id, target_type, target_id, pinned_by, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?) AS new_row
         ON DUPLICATE KEY UPDATE
           pinned_by = new_row.pinned_by,
           expires_at = new_row.expires_at,
           created_at = new_row.created_at`
      )
      .bind(randomId('pin'), targetType, targetId, user.id, expIso, nowIso)
      .run();

    await writeAudit(db, user, 'pin_item', targetType, targetId, `置顶 ${targetType}:${targetId}`);
    purgeApiCache({ ctx: ctx.ctx });
    return ok({ pinned: true, targetType, targetId, expiresAt: expIso });
  }

  if (path === '/api/recommend/pin' && method === 'DELETE') {
    if (!user) return fail('UNAUTHORIZED', '请先登录', 401);
    if (!checkWriteRateLimit(user.id, 'recommend_unpin', 30)) {
      return fail('RATE_LIMITED', '操作过于频繁，请稍后再试', 429);
    }
    let targetType = String(url.searchParams.get('targetType') || '').trim();
    let targetId = String(url.searchParams.get('targetId') || '').trim();
    if (!targetType || !targetId) {
      const body = await readBody(request);
      targetType = targetType || String(body.targetType || '').trim();
      targetId = targetId || String(body.targetId || '').trim();
    }
    if (!targetType || !targetId) return fail('INVALID_INPUT', '缺少 targetType 或 targetId', 400);
    if (targetType !== 'post' && targetType !== 'timeline' && targetType !== 'vote') {
      return fail('INVALID_TYPE', 'targetType 仅支持 post、timeline 或 vote', 400);
    }

    if (targetType === 'post') {
      if (!isValidNumericId(targetId)) {
        return fail('INVALID_ID', '无效的帖子 ID', 400);
      }
      const postRow = await db
        .prepare(
          `SELECT p.id, p.author_id, p.block_id, p.parent_id, p.visibility, p.status, p.is_deleted, p.is_archived,
                  b.is_private AS block_is_private
           FROM post p
           LEFT JOIN block b ON b.id = p.block_id
           WHERE p.id = ? AND p.parent_id IS NULL AND p.is_deleted = 0 AND p.is_archived = 0 AND p.status = 'published'`
        )
        .bind(targetId)
        .first();
      if (!postRow || postRow.visibility === 'private' || !(await canUserSeePost(db, postRow, user))) {
        return fail('NOT_FOUND', '未找到目标帖子', 404);
      }
      let canUnpin = hasPerm(user.permissions, PERM.PIN_POST);
      if (!canUnpin && postRow.block_id) {
        const bm = await db
          .prepare('SELECT permissions FROM block_member WHERE block_id = ? AND user_id = ?')
          .bind(postRow.block_id, user.id)
          .first();
        canUnpin = Boolean(bm && hasBlockPerm(bm.permissions, BLOCK_PERM.PIN_POST));
      }
      if (!canUnpin) {
        return fail('NOT_FOUND', '未找到目标帖子', 404);
      }
      const delRes = await db.prepare('DELETE FROM pinned_item WHERE target_type = ? AND target_id = ?').bind(targetType, targetId).run();
      const postUpd = await db.prepare('UPDATE post SET is_pinned = 0 WHERE id = ? AND is_pinned = 1').bind(targetId).run();
      if (Number(delRes.meta?.changes || 0) > 0 || Number(postUpd.meta?.changes || 0) > 0) {
        await writeAudit(db, user, 'unpin_item', targetType, targetId, `取消置顶 ${targetType}:${targetId}`);
        purgeApiCache({ ctx: ctx.ctx });
      }
      return ok({ pinned: false });
    }

    if (!hasPerm(user.permissions, PERM.PIN_POST)) {
      return fail('FORBIDDEN', '无置顶权限', 403);
    }
    const delRes = await db.prepare('DELETE FROM pinned_item WHERE target_type = ? AND target_id = ?').bind(targetType, targetId).run();
    if (Number(delRes.meta?.changes || 0) > 0) {
      await writeAudit(db, user, 'unpin_item', targetType, targetId, `取消置顶 ${targetType}:${targetId}`);
      purgeApiCache({ ctx: ctx.ctx });
    }
    return ok({ pinned: false });
  }

  return null;
}

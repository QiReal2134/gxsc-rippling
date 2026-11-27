/* ==========================================================================
   Block Routes · 板块列表与详情查询
   ========================================================================== */

import { PERM, hasPerm } from '../shared/permissions.js';
import { fail, ok } from '../shared/http.js';

export async function handleBlockRoutes(ctx) {
  const { db, url, path, method, user } = ctx;

  if (path === '/api/block/list' && method === 'GET') {
    const rows = await db
      .prepare(
        `SELECT b.*,
                (SELECT COUNT(*) FROM post p WHERE p.block_id = b.id AND p.parent_id IS NULL AND p.is_deleted = 0 AND p.is_archived = 0 AND p.status = 'published') AS post_count
         FROM block b
         ORDER BY b.sort_order ASC, b.created_at ASC`
      )
      .all();

    let items = rows.results || [];
    const canManageAll = user && hasPerm(user.permissions, PERM.MANAGE_BLOCK);
    if (!canManageAll) {
      const memberSet = new Set();
      if (user) {
        const memRows = await db.prepare('SELECT block_id FROM block_member WHERE user_id = ?').bind(user.id).all();
        for (const m of memRows.results || []) memberSet.add(m.block_id);
      }
      items = items.filter((b) => b.is_private !== 1 || memberSet.has(b.id));
    }
    return ok({ items });
  }

  if (path === '/api/block' && method === 'GET') {
    const id = url.searchParams.get('id') || url.searchParams.get('slug');
    if (!id) return fail('MISSING_ID', '缺少板块标识', 400);
    const row = await db
      .prepare('SELECT * FROM block WHERE id = ? OR slug = ?')
      .bind(id, id)
      .first();
    if (!row) return fail('NOT_FOUND', '板块不存在', 404);
    if (row.is_private === 1) {
      if (!user) return fail('NOT_FOUND', '板块不存在', 404);
      if (!hasPerm(user.permissions, PERM.MANAGE_BLOCK)) {
        const mem = await db
          .prepare('SELECT 1 AS ok FROM block_member WHERE block_id = ? AND user_id = ?')
          .bind(row.id, user.id)
          .first();
        if (!mem) return fail('NOT_FOUND', '板块不存在', 404);
      }
    }
    return ok(row);
  }

  return null;
}

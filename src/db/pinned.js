/* ==========================================================================
   DB Pinned · 置顶读取与去重（严格遵循 docs/pinning.md）
   - 帖子置顶唯一真相：post.is_pinned = 1
   - 大事记 / 投票置顶：pinned_item 表未过期行
   ========================================================================== */

import { hasPerm, PERM } from '../shared/permissions.js';

const IN_CHUNK = 80;

export async function queryByIds(db, ids, buildSql, extraBinds = []) {
  const unique = [...new Set((ids || []).filter(Boolean))];
  if (!unique.length) return [];
  const allRows = [];
  for (let i = 0; i < unique.length; i += IN_CHUNK) {
    const chunk = unique.slice(i, i + IN_CHUNK);
    const placeholders = chunk.map(() => '?').join(',');
    const res = await db.prepare(buildSql(placeholders)).bind(...extraBinds, ...chunk).all();
    if (res.results && res.results.length) allRows.push(...res.results);
  }
  return allRows;
}

export function formatPostAuthor(row) {
  if (row.is_anonymous === 1) {
    return {
      id: null,
      name: '匿名同学',
      nameColor: null,
      badge: null,
      isAnonymous: true
    };
  }
  return {
    id: row.author_id,
    name: row.author_name || '校园用户',
    nameColor: row.author_color || '#8A5A00',
    badge: row.author_badge || null,
    isAnonymous: false
  };
}

export async function preloadVisibilityContext(db, postRows, user, preloadedMemberBlocks = null) {
  const ctx = {
    allowPostIds: new Set(),
    memberBlockIds: preloadedMemberBlocks instanceof Set ? preloadedMemberBlocks : new Set()
  };
  if (!user || !Array.isArray(postRows) || !postRows.length) return ctx;

  const selectedIds = postRows
    .filter((r) => r.visibility === 'selected' && r.author_id !== user.id)
    .map((r) => r.id);
  const needPrivateBlock =
    !(preloadedMemberBlocks instanceof Set) &&
    !hasPerm(user.permissions, PERM.MANAGE_BLOCK) &&
    postRows.some((r) => r.block_is_private === 1 && r.block_id);

  const tasks = [];
  if (selectedIds.length) {
    tasks.push(
      queryByIds(
        db,
        selectedIds,
        (ph) => `SELECT post_id FROM post_visibility_allow WHERE user_id = ? AND post_id IN (${ph})`,
        [user.id]
      ).then((rows) => {
        for (const r of rows) ctx.allowPostIds.add(r.post_id);
      })
    );
  }
  if (needPrivateBlock) {
    tasks.push(
      db.prepare('SELECT block_id FROM block_member WHERE user_id = ?').bind(user.id).all().then((res) => {
        for (const r of res.results || []) ctx.memberBlockIds.add(r.block_id);
      })
    );
  }
  if (tasks.length) await Promise.all(tasks);
  return ctx;
}

export async function canUserSeePost(db, postRow, user, ctx = null) {
  if (!postRow || postRow.is_deleted === 1 || postRow.is_archived === 1) return false;
  if (postRow.status !== 'published') {
    if (!user) return false;
    if (user.id !== postRow.author_id && !hasPerm(user.permissions, PERM.MODERATE_POST)) return false;
  }

  if (postRow.visibility === 'private') {
    return !!user && user.id === postRow.author_id;
  }

  if (postRow.visibility === 'selected') {
    if (!user) return false;
    if (user.id !== postRow.author_id) {
      if (ctx && ctx.allowPostIds) {
        if (!ctx.allowPostIds.has(postRow.id)) return false;
      } else {
        const allow = await db
          .prepare('SELECT 1 AS ok FROM post_visibility_allow WHERE post_id = ? AND user_id = ?')
          .bind(postRow.id, user.id)
          .first();
        if (!allow) return false;
      }
    }
  }

  if (postRow.block_is_private === 1) {
    if (!user) return false;
    if (!hasPerm(user.permissions, PERM.MANAGE_BLOCK)) {
      if (ctx && ctx.memberBlockIds) {
        if (!ctx.memberBlockIds.has(postRow.block_id)) return false;
      } else {
        const mem = await db
          .prepare('SELECT 1 AS ok FROM block_member WHERE block_id = ? AND user_id = ?')
          .bind(postRow.block_id, user.id)
          .first();
        if (!mem) return false;
      }
    }
  }

  return true;
}

/* 首页第一页置顶列表（合并 post.is_pinned + pinned_item，按可见性过滤，上限 30） */
export async function listActivePinned(db, user, preloadedMemberBlocks = null, opts = {}) {
  const now = new Date().toISOString();
  const seen = new Set();
  const out = [];

  const pinnedPosts = await db
    .prepare(
      `SELECT p.*,
              u.name AS author_name, u.student_id AS author_student_id,
              u.name_color AS author_color, u.badge AS author_badge,
              b.name AS block_name, b.slug AS block_slug, b.is_private AS block_is_private
       FROM post p
       LEFT JOIN user u ON u.id = p.author_id
       LEFT JOIN block b ON b.id = p.block_id
       WHERE p.is_pinned = 1 AND p.parent_id IS NULL AND p.is_deleted = 0 AND p.is_archived = 0
         AND p.status = 'published' AND p.visibility != 'private'
       ORDER BY p.created_at DESC
       LIMIT 100`
    )
    .all();

  const postRows = pinnedPosts.results || [];
  const visCtx = await preloadVisibilityContext(db, postRows, user, preloadedMemberBlocks);

  for (const row of postRows) {
    if (row.visibility === 'private') continue; // docs/pinning.md：private 不进置顶区
    if (!(await canUserSeePost(db, row, user, visCtx))) continue;
    const key = `post:${row.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(serializePostItem(row, {}, opts));
    if (out.length >= 30) return out;
  }

  const extraRows = await db
    .prepare(
      `SELECT * FROM pinned_item
       WHERE expires_at IS NULL OR expires_at > ?
       ORDER BY created_at DESC
       LIMIT 100`
    )
    .bind(now)
    .all();

  const extraList = extraRows.results || [];
  const tlIds = extraList.filter((i) => i.target_type === 'timeline').map((i) => i.target_id);
  const vtIds = extraList.filter((i) => i.target_type === 'vote').map((i) => i.target_id);

  const tlMap = new Map();
  const vtMap = new Map();
  if (tlIds.length) {
    const res = await queryByIds(
      db,
      tlIds,
      (ph) => `SELECT * FROM timeline WHERE id IN (${ph}) AND status = 'approved' AND is_archived = 0`
    );
    for (const r of res) tlMap.set(r.id, r);
  }
  if (vtIds.length) {
    const res = await queryByIds(
      db,
      vtIds,
      (ph) => `SELECT * FROM vote WHERE (expires_at IS NULL OR expires_at > ?) AND id IN (${ph}) AND is_deleted = 0 AND is_archived = 0`,
      [now]
    );
    for (const r of res) vtMap.set(r.id, r);
  }

  for (const item of extraList) {
    const key = `${item.target_type}:${item.target_id}`;
    if (seen.has(key)) continue;

    if (item.target_type === 'timeline') {
      const tl = tlMap.get(item.target_id);
      if (!tl) continue;
      seen.add(key);
      const tlContent = String(tl.content || '');
      const limit = Number(opts.excerptLimit || 0);
      out.push({
        type: 'timeline',
        targetType: 'timeline',
        targetId: tl.id,
        id: tl.id,
        title: tl.title,
        content: limit > 0 && tlContent.length > limit ? tlContent.slice(0, limit) + '…' : tlContent,
        eventDate: tl.event_date,
        isPinned: true,
        likeCount: tl.like_count,
        commentCount: tl.comment_count,
        createdAt: tl.created_at
      });
    } else if (item.target_type === 'vote') {
      const vt = vtMap.get(item.target_id);
      if (!vt) continue;
      seen.add(key);
      out.push({
        type: 'vote',
        targetType: 'vote',
        targetId: vt.id,
        id: vt.id,
        title: vt.title,
        options: safeJson(vt.options_json, []),
        expiresAt: vt.expires_at || null,
        isPinned: true,
        createdAt: vt.created_at
      });
    }
    if (out.length >= 30) break;
  }

  return out;
}

function safeJson(raw, fallback) {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(fallback)) {
      return Array.isArray(parsed) ? parsed : fallback;
    }
    if (fallback === null || typeof fallback === 'object') {
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
    }
    return parsed;
  } catch {
    return fallback;
  }
}

export function serializePostItem(row, userState = {}, opts = {}) {
  const rawContent = String(row.content || '');
  const limit = Number(opts.excerptLimit || 0);
  const contentTruncated = limit > 0 && rawContent.length > limit;
  const content = contentTruncated ? rawContent.slice(0, limit) + '…' : rawContent;
  return {
    type: 'post',
    targetType: 'post',
    targetId: row.id,
    id: row.id,
    title: row.title || '',
    content,
    ...(contentTruncated ? { contentTruncated: true } : {}),
    media: safeJson(row.media_json, []),
    poll: safeJson(row.poll_json, null),
    block: row.block_id
      ? { id: row.block_id, name: row.block_name || '未分类', slug: row.block_slug || '' }
      : null,
    author: formatPostAuthor(row),
    isPinned: row.is_pinned === 1,
    isArchived: row.is_archived === 1,
    status: row.status,
    reviewReason: row.status !== 'published' ? (row.review_reason || null) : null,
    likeCount: Number(row.like_count || 0),
    commentCount: Number(row.comment_count || 0),
    liked: !!userState.liked,
    bookmarked: !!userState.bookmarked,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

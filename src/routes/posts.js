/* ==========================================================================
   Post Routes · 帖子、评论、置顶、点赞、收藏、投票、搜索与用户资料
   ========================================================================== */

import { BLOCK_PERM, PERM, hasPerm, parsePerm } from '../shared/permissions.js';
import { randomId } from '../shared/crypto.js';
import { checkWriteRateLimit, escapeLike, fail, ok, readBody, writeAudit } from '../shared/http.js';
import { getSiteConfigRow } from '../db/config.js';
import {
  canUserSeePost,
  formatPostAuthor,
  preloadVisibilityContext,
  queryByIds,
  serializePostItem
} from '../db/pinned.js';
import { purgeApiCache } from '../middleware/cache.js';

async function preloadUserPostFlags(db, rowsList, user) {
  const likedSet = new Set();
  const bmSet = new Set();
  if (!user || !rowsList.length) return { likedSet, bmSet };

  const postIds = rowsList.map((r) => r.id);
  const [lks, bms] = await Promise.all([
    queryByIds(
      db,
      postIds,
      (ph) => `SELECT target_id FROM post_like WHERE user_id = ? AND target_type = 'post' AND target_id IN (${ph})`,
      [user.id]
    ),
    queryByIds(
      db,
      postIds,
      (ph) => `SELECT post_id FROM bookmark WHERE user_id = ? AND post_id IN (${ph})`,
      [user.id]
    )
  ]);
  for (const r of lks) likedSet.add(r.target_id);
  for (const r of bms) bmSet.add(r.post_id);
  return { likedSet, bmSet };
}

export async function handlePostRoutes(ctx) {
  const { db, request, url, path, method, user } = ctx;

  if (path === '/api/post' && method === 'GET') {
    const id = url.searchParams.get('id');
    if (id) {
      const row = await db
        .prepare(
          `SELECT p.*,
                  u.name AS author_name, u.student_id AS author_student_id,
                  u.name_color AS author_color, u.badge AS author_badge,
                  b.name AS block_name, b.slug AS block_slug, b.is_private AS block_is_private
           FROM post p
           LEFT JOIN user u ON u.id = p.author_id
           LEFT JOIN block b ON b.id = p.block_id
           WHERE p.id = ? AND p.parent_id IS NULL`
        )
        .bind(id)
        .first();

      if (!row || !(await canUserSeePost(db, row, user))) {
        return fail('NOT_FOUND', '帖子不存在或无权查看', 404);
      }

      let liked = false;
      let bookmarked = false;
      let canPin = false;
      let hasVoted = false;
      if (user) {
        const queries = [
          db.prepare("SELECT 1 AS ok FROM post_like WHERE user_id = ? AND target_type = 'post' AND target_id = ?").bind(user.id, id).first(),
          db.prepare('SELECT 1 AS ok FROM bookmark WHERE user_id = ? AND post_id = ?').bind(user.id, id).first(),
          row.poll_json
            ? db.prepare("SELECT 1 AS ok FROM post_like WHERE user_id = ? AND target_type = 'poll' AND target_id = ?").bind(user.id, id).first()
            : Promise.resolve(null)
        ];
        canPin = hasPerm(user.permissions, PERM.PIN_POST);
        if (!canPin && row.block_id) {
          queries.push(
            db.prepare('SELECT permissions FROM block_member WHERE block_id = ? AND user_id = ?').bind(row.block_id, user.id).first()
          );
        }
        const [lk, bm, vk, blockMem] = await Promise.all(queries);
        liked = Boolean(lk);
        bookmarked = Boolean(bm);
        hasVoted = Boolean(vk);
        if (!canPin && blockMem && (parsePerm(blockMem.permissions) & BLOCK_PERM.PIN_POST) === BLOCK_PERM.PIN_POST) {
          canPin = true;
        }
      }
      return ok({ ...serializePostItem(row, { liked, bookmarked }), canPin, hasVoted });
    }

    /* 个人收藏或我的发帖列表 */
    const savedOnly = url.searchParams.get('saved') === '1';
    const mineOnly = url.searchParams.get('mine') === '1';
    if ((savedOnly || mineOnly) && !user) {
      return fail('UNAUTHORIZED', '请先登录校园账号', 401);
    }

    let listSql = `
      SELECT p.*,
             u.name AS author_name, u.student_id AS author_student_id,
             u.name_color AS author_color, u.badge AS author_badge,
             b.name AS block_name, b.slug AS block_slug, b.is_private AS block_is_private
      FROM post p
      LEFT JOIN user u ON u.id = p.author_id
      LEFT JOIN block b ON b.id = p.block_id
    `;
    const binds = [];
    if (savedOnly) {
      listSql += ' JOIN bookmark bm ON bm.post_id = p.id AND bm.user_id = ?';
      binds.push(user.id);
    }
    listSql += ' WHERE p.parent_id IS NULL AND p.is_deleted = 0 AND p.is_archived = 0';
    if (mineOnly) {
      listSql += ' AND p.author_id = ?';
      binds.push(user.id);
    } else {
      listSql += " AND p.status = 'published'";
    }
    listSql += savedOnly ? ' ORDER BY bm.created_at DESC LIMIT 50' : ' ORDER BY p.is_pinned DESC, p.created_at DESC LIMIT 50';

    const rows = await db.prepare(listSql).bind(...binds).all();
    const rowsList = rows.results || [];
    const [{ likedSet, bmSet }, visCtx] = await Promise.all([
      preloadUserPostFlags(db, rowsList, user),
      preloadVisibilityContext(db, rowsList, user)
    ]);

    const items = [];
    for (const r of rowsList) {
      if (await canUserSeePost(db, r, user, visCtx)) {
        items.push(serializePostItem(r, { liked: likedSet.has(r.id), bookmarked: bmSet.has(r.id) }));
      }
    }
    return ok({ items });
  }

  if (path === '/api/post' && method === 'POST') {
    if (!user) return fail('UNAUTHORIZED', '请先登录后再发帖', 401);
    if (!hasPerm(user.permissions, PERM.CREATE_POST)) return fail('FORBIDDEN', '账号暂无发帖权限', 403);
    if (!checkWriteRateLimit(user.id, 'create_post', 10)) {
      return fail('RATE_LIMITED', '发帖过于频繁，请稍后再试', 429);
    }

    const body = await readBody(request);
    const title = String(body.title || '').trim();
    const content = String(body.content || '').trim();
    const blockSlugOrId = String(body.block || body.blockId || 'discussion').trim();

    if (!title || title.length > 80) return fail('INVALID_TITLE', '标题需为 1–80 个字符', 400);
    if (!content || content.length > 5000) return fail('INVALID_CONTENT', '正文需为 1–5000 个字符', 400);

    const { config } = await getSiteConfigRow(db);
    const block = await db
      .prepare('SELECT * FROM block WHERE slug = ? OR id = ?')
      .bind(blockSlugOrId, blockSlugOrId)
      .first();
    if (!block) return fail('INVALID_BLOCK', '指定的版块不存在', 400);

    if (block.is_private === 1 && !hasPerm(user.permissions, PERM.MANAGE_BLOCK)) {
      const bm = await db
        .prepare('SELECT permissions FROM block_member WHERE block_id = ? AND user_id = ?')
        .bind(block.id, user.id)
        .first();
      if (!bm || (parsePerm(bm.permissions) & BLOCK_PERM.POST) !== BLOCK_PERM.POST) {
        return fail('FORBIDDEN', '无权在该私密板块发帖', 403);
      }
    }

    /* 重大事件（event）必须经管理员审核通过后才能公开发布 */
    const isMajorEvent = block.slug === 'event';
    const isModerator = hasPerm(user.permissions, PERM.MODERATE_POST);
    const postStatus = isMajorEvent && !isModerator ? 'pending' : 'published';

    const wantAnon = typeof body.isAnonymous === 'boolean' ? body.isAnonymous : block.is_anonymous === 1;
    const isAnon = config.allowAnonymous && !isMajorEvent && wantAnon ? 1 : 0;
    const pid = randomId('p');
    const now = new Date().toISOString();

    let pollJson = null;
    if (Array.isArray(body.pollOptions) && body.pollOptions.length >= 2) {
      if (!hasPerm(user.permissions, PERM.CREATE_VOTE)) {
        return fail('FORBIDDEN', '账号暂无发起投票权限', 403);
      }
      const cleanOpts = body.pollOptions
        .map((s) => String(s || '').trim().slice(0, 60))
        .filter(Boolean)
        .slice(0, 6)
        .map((label) => ({ label, votes: 0 }));
      if (cleanOpts.length >= 2) {
        pollJson = JSON.stringify({ question: title, options: cleanOpts });
      }
    }

    await db
      .prepare(
        `INSERT INTO post
         (id, author_id, block_id, title, content, poll_json, is_anonymous, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(pid, user.id, block.id, title, content, pollJson, isAnon, postStatus, now, now)
      .run();

    if (postStatus === 'pending') {
      await writeAudit(db, user, 'submit_event_pending', 'post', pid, `提交重大事件《${title.slice(0, 24)}》，等待审核`);
    } else {
      await writeAudit(db, isAnon ? { id: null, name: '匿名同学' } : user, 'create_post', 'post', pid, `发布帖子《${title.slice(0, 24)}》`);
    }
    purgeApiCache();

    const created = await db
      .prepare(
        `SELECT p.*, u.name AS author_name, u.student_id AS author_student_id,
                u.name_color AS author_color, u.badge AS author_badge,
                b.name AS block_name, b.slug AS block_slug
         FROM post p
         LEFT JOIN user u ON u.id = p.author_id
         LEFT JOIN block b ON b.id = p.block_id
         WHERE p.id = ?`
      )
      .bind(pid)
      .first();

    return ok({
      ...serializePostItem(created),
      needsReview: postStatus === 'pending'
    });
  }

  /* docs/pinning.md：帖子置顶唯一切换入口，无权限或不存在统一回 404 */
  if (path === '/api/post/pin' && method === 'POST') {
    const body = await readBody(request);
    const id = String(body.id || '').trim();
    if (!id || !user) return fail('NOT_FOUND', '未找到目标帖子', 404);

    const row = await db
      .prepare("SELECT id, block_id, is_pinned, title FROM post WHERE id = ? AND parent_id IS NULL AND is_deleted = 0 AND is_archived = 0 AND status = 'published'")
      .bind(id)
      .first();
    if (!row) return fail('NOT_FOUND', '未找到目标帖子', 404);

    let allowed = hasPerm(user.permissions, PERM.PIN_POST);
    if (!allowed && row.block_id) {
      const bm = await db
        .prepare('SELECT permissions FROM block_member WHERE block_id = ? AND user_id = ?')
        .bind(row.block_id, user.id)
        .first();
      if (bm && (parsePerm(bm.permissions) & BLOCK_PERM.PIN_POST) === BLOCK_PERM.PIN_POST) allowed = true;
    }
    if (!allowed) return fail('NOT_FOUND', '未找到目标帖子', 404);

    const nextPinned = row.is_pinned === 1 ? 0 : 1;
    await db
      .prepare('UPDATE post SET is_pinned = ?, updated_at = ? WHERE id = ?')
      .bind(nextPinned, new Date().toISOString(), id)
      .run();

    await writeAudit(
      db,
      user,
      nextPinned ? 'pin_post' : 'unpin_post',
      'post',
      id,
      `${nextPinned ? '置顶' : '取消置顶'}《${row.title.slice(0, 24)}》`
    );
    purgeApiCache();
    return ok({ pinned: nextPinned === 1 });
  }

  if (path === '/api/post/comments' && method === 'GET') {
    const postId = url.searchParams.get('postId') || url.searchParams.get('id');
    if (!postId) return fail('MISSING_ID', '缺少 postId', 400);

    const parent = await db
      .prepare(
        `SELECT p.*, b.is_private AS block_is_private
         FROM post p
         LEFT JOIN block b ON b.id = p.block_id
         WHERE p.id = ? AND p.parent_id IS NULL`
      )
      .bind(postId)
      .first();
    if (!parent || !(await canUserSeePost(db, parent, user))) {
      return fail('NOT_FOUND', '原帖不存在或无权查看', 404);
    }

    const rawLimit = Number(url.searchParams.get('limit'));
    const rawOffset = Number(url.searchParams.get('offset'));
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, Math.floor(rawLimit)) : 20;
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;

    const [countRow, rows] = await Promise.all([
      db.prepare('SELECT COUNT(*) AS c FROM post WHERE parent_id = ? AND is_deleted = 0').bind(postId).first(),
      db
        .prepare(
          `SELECT c.*, u.name AS author_name, u.student_id AS author_student_id,
                  u.name_color AS author_color, u.badge AS author_badge
           FROM post c
           LEFT JOIN user u ON u.id = c.author_id
           WHERE c.parent_id = ? AND c.is_deleted = 0
           ORDER BY c.created_at ASC
           LIMIT ? OFFSET ?`
        )
        .bind(postId, limit + 1, offset)
        .all()
    ]);

    const allFetched = rows.results || [];
    const hasMore = allFetched.length > limit;
    const sliced = hasMore ? allFetched.slice(0, limit) : allFetched;
    const total = Number(countRow?.c || 0);

    const items = sliced.map((r) => ({
      id: r.id,
      content: r.content,
      author: formatPostAuthor(r),
      createdAt: r.created_at
    }));
    return ok({
      items,
      total,
      hasMore,
      nextOffset: hasMore ? offset + sliced.length : null
    });
  }

  if (path === '/api/post/comments' && method === 'POST') {
    if (!user) return fail('UNAUTHORIZED', '请先登录后再发表评论', 401);
    if (!hasPerm(user.permissions, PERM.CREATE_COMMENT)) return fail('FORBIDDEN', '暂无评论权限', 403);
    if (!checkWriteRateLimit(user.id, 'create_comment', 20)) {
      return fail('RATE_LIMITED', '评论过于频繁，请稍后再试', 429);
    }

    const body = await readBody(request);
    const postId = String(body.postId || '').trim();
    const content = String(body.content || '').trim();
    if (!postId || !content || content.length > 1000) {
      return fail('INVALID_COMMENT', '评论内容需为 1–1000 个字符', 400);
    }

    const parent = await db
      .prepare(
        `SELECT p.*, b.is_private AS block_is_private
         FROM post p
         LEFT JOIN block b ON b.id = p.block_id
         WHERE p.id = ? AND p.parent_id IS NULL AND p.is_deleted = 0 AND p.is_archived = 0 AND p.status = 'published'`
      )
      .bind(postId)
      .first();
    if (!parent || !(await canUserSeePost(db, parent, user))) {
      return fail('NOT_FOUND', '原帖不存在或不可评论', 404);
    }

    const { config } = await getSiteConfigRow(db);
    const cid = randomId('c');
    const now = new Date().toISOString();
    const isAnon = config.allowAnonymous && body.isAnonymous === true ? 1 : 0;

    await db.batch([
      db
        .prepare(
          `INSERT INTO post (id, author_id, parent_id, title, content, is_anonymous, status, created_at, updated_at)
           VALUES (?, ?, ?, '', ?, ?, 'published', ?, ?)`
        )
        .bind(cid, user.id, postId, content, isAnon, now, now),
      db.prepare('UPDATE post SET comment_count = comment_count + 1, updated_at = ? WHERE id = ?').bind(now, postId)
    ]);

    purgeApiCache();
    return ok({
      id: cid,
      content,
      createdAt: now,
      author: isAnon
        ? { id: null, name: '匿名同学', nameColor: null, isAnonymous: true }
        : { id: user.id, name: user.name, nameColor: user.nameColor, badge: user.badge, isAnonymous: false }
    });
  }

  if (path === '/api/like' && method === 'POST') {
    if (!user) return fail('UNAUTHORIZED', '请先登录', 401);
    if (!hasPerm(user.permissions, PERM.LIKE_CONTENT)) return fail('FORBIDDEN', '暂无点赞权限', 403);
    if (!checkWriteRateLimit(user.id, 'like', 60)) {
      return fail('RATE_LIMITED', '操作过于频繁，请稍后再试', 429);
    }
    const body = await readBody(request);
    const postId = String(body.id || body.targetId || '').trim();
    if (!postId) return fail('MISSING_ID', '缺少目标 ID', 400);

    const targetPost = await db
      .prepare(
        `SELECT p.*, b.is_private AS block_is_private
         FROM post p
         LEFT JOIN block b ON b.id = p.block_id
         WHERE p.id = ? AND p.parent_id IS NULL AND p.is_deleted = 0 AND p.is_archived = 0 AND p.status = 'published'`
      )
      .bind(postId)
      .first();
    if (!targetPost || !(await canUserSeePost(db, targetPost, user))) {
      return fail('NOT_FOUND', '目标帖子不存在或无权操作', 404);
    }

    /* 先原子删除，未命中则原子插入，避免并发双击导致 like_count 漂移 */
    const delRes = await db
      .prepare("DELETE FROM post_like WHERE user_id = ? AND target_type = 'post' AND target_id = ?")
      .bind(user.id, postId)
      .run();

    let liked = false;
    if (Number(delRes.meta?.changes || 0) > 0) {
      await db.prepare('UPDATE post SET like_count = MAX(0, like_count - 1) WHERE id = ?').bind(postId).run();
      liked = false;
    } else {
      const insRes = await db
        .prepare("INSERT OR IGNORE INTO post_like (user_id, target_type, target_id, created_at) VALUES (?, 'post', ?, ?)")
        .bind(user.id, postId, new Date().toISOString())
        .run();
      if (Number(insRes.meta?.changes || 0) > 0) {
        await db.prepare('UPDATE post SET like_count = like_count + 1 WHERE id = ?').bind(postId).run();
      }
      liked = true;
    }

    const updated = await db.prepare('SELECT like_count FROM post WHERE id = ?').bind(postId).first();
    purgeApiCache();
    return ok({ liked, likeCount: Number(updated?.like_count || 0) });
  }

  if (path === '/api/bookmark' && method === 'POST') {
    if (!user) return fail('UNAUTHORIZED', '请先登录', 401);
    if (!checkWriteRateLimit(user.id, 'bookmark', 60)) {
      return fail('RATE_LIMITED', '操作过于频繁，请稍后再试', 429);
    }
    const body = await readBody(request);
    const postId = String(body.id || body.postId || '').trim();
    if (!postId) return fail('MISSING_ID', '缺少帖子 ID', 400);

    const targetPost = await db
      .prepare(
        `SELECT p.*, b.is_private AS block_is_private
         FROM post p
         LEFT JOIN block b ON b.id = p.block_id
         WHERE p.id = ? AND p.parent_id IS NULL AND p.is_deleted = 0 AND p.is_archived = 0 AND p.status = 'published'`
      )
      .bind(postId)
      .first();
    if (!targetPost || !(await canUserSeePost(db, targetPost, user))) {
      return fail('NOT_FOUND', '目标帖子不存在或无权收藏', 404);
    }

    const exists = await db
      .prepare('SELECT 1 AS ok FROM bookmark WHERE user_id = ? AND post_id = ?')
      .bind(user.id, postId)
      .first();

    if (exists) {
      await db.prepare('DELETE FROM bookmark WHERE user_id = ? AND post_id = ?').bind(user.id, postId).run();
    } else {
      await db
        .prepare('INSERT OR IGNORE INTO bookmark (user_id, post_id, created_at) VALUES (?, ?, ?)')
        .bind(user.id, postId, new Date().toISOString())
        .run();
    }
    purgeApiCache();
    return ok({ bookmarked: !exists });
  }

  if (path === '/api/vote/cast' && method === 'POST') {
    if (!user) return fail('UNAUTHORIZED', '请先登录后参与投票', 401);
    if (!hasPerm(user.permissions, PERM.CREATE_VOTE)) return fail('FORBIDDEN', '账号暂无投票权限', 403);
    if (!checkWriteRateLimit(user.id, 'vote', 60)) {
      return fail('RATE_LIMITED', '投票过于频繁，请稍后再试', 429);
    }
    const body = await readBody(request);
    const postId = String(body.postId || '').trim();
    const optionIndex = Number(body.optionIndex);

    const row = await db
      .prepare(
        `SELECT p.*, b.is_private AS block_is_private
         FROM post p
         LEFT JOIN block b ON b.id = p.block_id
         WHERE p.id = ? AND p.parent_id IS NULL AND p.is_deleted = 0 AND p.is_archived = 0 AND p.status = 'published'`
      )
      .bind(postId)
      .first();
    if (!row || !row.poll_json || !(await canUserSeePost(db, row, user))) {
      return fail('NOT_FOUND', '投票不存在', 404);
    }

    let poll;
    try {
      poll = JSON.parse(row.poll_json);
    } catch {
      return fail('INVALID_POLL', '投票数据损坏', 500);
    }
    if (!poll || !Array.isArray(poll.options) || !Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= poll.options.length) {
      return fail('INVALID_OPTION', '选项无效', 400);
    }

    /* 先原子写入投票占位记录，防止并发重复投票；若后续更新失败则回滚占位 */
    const votedKey = `${postId}`;
    const insertRes = await db
      .prepare("INSERT OR IGNORE INTO post_like (user_id, target_type, target_id, created_at) VALUES (?, 'poll', ?, ?)")
      .bind(user.id, votedKey, new Date().toISOString())
      .run();
    if (!insertRes.meta || Number(insertRes.meta.changes || 0) === 0) {
      return fail('ALREADY_VOTED', '你已经参与过该投票', 409);
    }

    /* 使用 SQLite JSON1 原子递增，防止多用户并发投票丢失更新 */
    const votePath = `$.options[${optionIndex}].votes`;
    try {
      await db
        .prepare(
          `UPDATE post
           SET poll_json = json_set(poll_json, ?, COALESCE(CAST(json_extract(poll_json, ?) AS INTEGER), 0) + 1)
           WHERE id = ?`
        )
        .bind(votePath, votePath, postId)
        .run();
    } catch (voteErr) {
      try {
        await db
          .prepare("DELETE FROM post_like WHERE user_id = ? AND target_type = 'poll' AND target_id = ?")
          .bind(user.id, votedKey)
          .run();
      } catch {
        /* 回滚尽力而为 */
      }
      throw voteErr;
    }

    const refreshed = await db.prepare('SELECT poll_json FROM post WHERE id = ?').bind(postId).first();
    let nextPoll = poll;
    try {
      nextPoll = JSON.parse(refreshed?.poll_json || row.poll_json);
    } catch {
      /* 使用原投票对象兜底 */
    }

    purgeApiCache();
    return ok({ poll: nextPoll, votedIndex: optionIndex });
  }

  if (path === '/api/search' && method === 'GET') {
    const q = String(url.searchParams.get('q') || '').trim().slice(0, 100);
    if (!q) return ok({ items: [] });

    const kw = `%${escapeLike(q)}%`;
    const rows = await db
      .prepare(
        `SELECT p.*, u.name AS author_name, u.student_id AS author_student_id,
                u.name_color AS author_color, u.badge AS author_badge,
                b.name AS block_name, b.slug AS block_slug, b.is_private AS block_is_private
         FROM post p
         LEFT JOIN user u ON u.id = p.author_id
         LEFT JOIN block b ON b.id = p.block_id
         WHERE p.parent_id IS NULL AND p.is_deleted = 0 AND p.is_archived = 0 AND p.status = 'published'
           AND (p.title LIKE ? ESCAPE '\\' OR p.content LIKE ? ESCAPE '\\')
         ORDER BY p.is_pinned DESC, p.created_at DESC
         LIMIT 30`
      )
      .bind(kw, kw)
      .all();

    const rowsList = rows.results || [];
    const [{ likedSet, bmSet }, visCtx] = await Promise.all([
      preloadUserPostFlags(db, rowsList, user),
      preloadVisibilityContext(db, rowsList, user)
    ]);

    const items = [];
    for (const r of rowsList) {
      if (await canUserSeePost(db, r, user, visCtx)) {
        items.push(serializePostItem(r, { liked: likedSet.has(r.id), bookmarked: bmSet.has(r.id) }));
      }
    }
    return ok({ items });
  }

  if (path === '/api/user/profile' && method === 'GET') {
    const uid = url.searchParams.get('id') || (user && user.id);
    if (!uid) return fail('NOT_FOUND', '未指定用户', 404);
    const u = await db
      .prepare('SELECT id, name, role, level, name_color, badge, created_at FROM user WHERE id = ?')
      .bind(uid)
      .first();
    if (!u) return fail('NOT_FOUND', '用户不存在', 404);
    return ok({
      id: u.id,
      name: u.name,
      role: u.role,
      level: u.level,
      nameColor: u.name_color,
      badge: u.badge,
      createdAt: u.created_at
    });
  }

  return null;
}

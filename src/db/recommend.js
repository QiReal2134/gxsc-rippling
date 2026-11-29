/* ==========================================================================
   DB Recommend · 推荐流评分与游标分页（严格遵循 docs/recommend.md）
   公式：
     score = like * w_like + comment * w_comment + follow * w_follow
           + block * w_block + time_decay * w_time + random(id) * w_random
           + typeBonus
   ========================================================================== */

import { getSiteConfigRow } from './config.js';
import { canUserSeePost, listActivePinned, loadViewableBlockIds, preloadVisibilityContext, queryByIds, serializePostItem } from './pinned.js';
import { stableHashUnit } from '../shared/crypto.js';
import { PERM, hasPerm } from '../shared/permissions.js';

const FETCH_LIMIT = 300;
const CURSOR_WINDOW_MS = 3600_000;

export async function listRecommendations(db, user, opts = {}) {
  const { config } = await getSiteConfigRow(db);
  const w = config.recommendWeights;
  const bonus = config.recommendTypeBonus;
  const hasLimit = opts.limit !== undefined && opts.limit !== null && String(opts.limit).trim() !== '';
  const rawLimit = hasLimit ? Number(opts.limit) : NaN;
  const limit = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(50, Math.floor(rawLimit)))
    : Math.max(1, Math.min(50, Number(config.perPage) || 20));
  const blockFilter = String(opts.blockSlug || '').trim();
  const isBlockFiltered = Boolean(blockFilter && blockFilter !== 'all');

  /* 解析游标（首页：snapshotMs:score:id；单版块：pin:snapshotMs:score:id；兼容旧游标格式） */
  let cursorPinned = null;
  let cursorNowMs = null;
  let cursorScore = null;
  let cursorId = null;
  if (opts.cursor && typeof opts.cursor === 'string' && opts.cursor.includes(':')) {
    const parts = opts.cursor.split(':');
    if (isBlockFiltered && parts.length >= 4 && (parts[0] === '0' || parts[0] === '1') && /^\d{12,}$/.test(parts[1])) {
      const ts = Number(parts[1]);
      const sc = Number(parts[2]);
      const cid = parts.slice(3).join(':');
      if (Number.isFinite(ts) && Number.isFinite(sc) && cid) {
        cursorPinned = parts[0] === '1';
        cursorNowMs = ts;
        cursorScore = sc;
        cursorId = cid;
      }
    } else if (isBlockFiltered && parts.length >= 3 && (parts[0] === '0' || parts[0] === '1')) {
      const sc = Number(parts[1]);
      const cid = parts.slice(2).join(':');
      if (Number.isFinite(sc) && cid) {
        cursorPinned = parts[0] === '1';
        cursorScore = sc;
        cursorId = cid;
      }
    } else if (!isBlockFiltered && parts.length >= 3 && /^\d{12,}$/.test(parts[0])) {
      const ts = Number(parts[0]);
      const sc = Number(parts[1]);
      const cid = parts.slice(2).join(':');
      if (Number.isFinite(ts) && Number.isFinite(sc) && cid) {
        cursorNowMs = ts;
        cursorScore = sc;
        cursorId = cid;
      }
    } else {
      const idx = opts.cursor.indexOf(':');
      const sc = Number(opts.cursor.slice(0, idx));
      const cid = opts.cursor.slice(idx + 1);
      if (Number.isFinite(sc) && cid) {
        cursorScore = sc;
        cursorId = cid;
      }
    }
  }

  const currentMs = Date.now();
  const nowMs = (
    cursorNowMs !== null &&
    cursorNowMs >= currentMs - CURSOR_WINDOW_MS &&
    cursorNowMs <= currentMs + 60_000
  )
    ? cursorNowMs
    : currentMs;

  /* 1. 候选池查询（板块模式下优先拉取置顶帖，避免老置顶帖超出 LIMIT 300 消失） */
  let sql = `
    SELECT p.id, p.author_id, p.block_id, p.parent_id, p.title,
           SUBSTR(p.content, 1, 300) AS content,
           p.media_json, p.poll_json, p.is_anonymous, p.visibility, p.is_pinned,
           p.status, p.review_reason, p.like_count, p.comment_count,
           p.is_deleted, p.is_archived, p.created_at, p.updated_at,
           u.name AS author_name,
           u.name_color AS author_color, u.badge AS author_badge,
           u.level AS author_level, u.role AS author_role,
           u.special_title AS author_special_title, u.is_banned AS author_is_banned,
           b.name AS block_name, b.slug AS block_slug, b.is_private AS block_is_private
    FROM post p
    LEFT JOIN user u ON u.id = p.author_id
    LEFT JOIN block b ON b.id = p.block_id
    WHERE p.parent_id IS NULL AND p.is_deleted = 0 AND p.is_archived = 0 AND p.status = 'published'
      AND COALESCE(u.is_banned, 0) = 0
  `;
  const binds = [];
  if (!user) {
    sql += " AND p.visibility = 'public' AND COALESCE(b.is_private, 0) = 0";
  } else {
    sql += " AND (p.visibility = 'public' OR p.author_id = ? OR (p.visibility = 'selected' AND EXISTS (SELECT 1 FROM post_visibility_allow pva WHERE pva.post_id = p.id AND pva.user_id = ?)))";
    binds.push(user.id, user.id);
    if (!hasPerm(user.permissions, PERM.MANAGE_BLOCK)) {
      sql += ' AND (COALESCE(b.is_private, 0) = 0 OR EXISTS (SELECT 1 FROM block_member bm WHERE bm.block_id = b.id AND bm.user_id = ? AND (CAST(bm.permissions AS SIGNED) & 1) = 1))';
      binds.push(user.id);
    }
  }
  if (isBlockFiltered) {
    sql += ' AND b.slug = ?';
    binds.push(blockFilter);
    sql += ` ORDER BY p.is_pinned DESC, p.created_at DESC LIMIT ${FETCH_LIMIT}`;
  } else {
    sql += ` ORDER BY p.created_at DESC LIMIT ${FETCH_LIMIT}`;
  }

  const [postRes, myBlockSet] = await Promise.all([
    db.prepare(sql).bind(...binds).all(),
    user ? loadViewableBlockIds(db, user.id) : Promise.resolve(new Set()),
  ]);

  const postRows = postRes.results || [];

  /* 首页第一页拉取完整置顶区；第 2+ 页仅需剔除已置顶帖子 ID，避免重复查询 timeline/vote */
  let pinned = [];
  const excludeRefs = new Set();
  if (!isBlockFiltered) {
    if (cursorScore === null) {
      pinned = await listActivePinned(db, user, myBlockSet, { excerptLimit: 600 });
      for (const p of pinned) excludeRefs.add(`${p.targetType || p.type}:${p.targetId || p.id}`);
    } else {
      const nowIso = new Date(currentMs).toISOString();
      const [pinnedPostsRes, extraPinnedRes] = await Promise.all([
        db
          .prepare(
            `SELECT p.id, p.author_id, p.block_id, p.parent_id, p.is_deleted, p.is_archived,
                    p.status, p.visibility, b.is_private AS block_is_private
             FROM post p
             LEFT JOIN block b ON b.id = p.block_id
             WHERE p.is_pinned = 1 AND p.parent_id IS NULL AND p.is_deleted = 0 AND p.is_archived = 0
               AND p.status = 'published' AND p.visibility != 'private'
             ORDER BY p.created_at DESC
             LIMIT 100`
          )
          .all(),
        db
          .prepare(
            `SELECT target_id FROM pinned_item
             WHERE target_type = 'post' AND (expires_at IS NULL OR expires_at > ?)
             ORDER BY created_at DESC
             LIMIT 100`
          )
          .bind(nowIso)
          .all(),
      ]);

      const pinnedRows = pinnedPostsRes.results || [];
      const pinnedVisCtx = await preloadVisibilityContext(db, pinnedRows, user, myBlockSet);
      let visibleCount = 0;
      for (const r of pinnedRows) {
        if (!(await canUserSeePost(db, r, user, pinnedVisCtx))) continue;
        excludeRefs.add(`post:${r.id}`);
        visibleCount += 1;
        if (visibleCount >= 30) break;
      }
      for (const r of extraPinnedRes.results || []) {
        excludeRefs.add(`post:${r.target_id}`);
      }
    }
  }

  /* 2. 按候选帖子与作者 ID 批量查询关注/点赞/收藏（避免扫描用户全历史表） */
  const followedSet = new Set();
  const likedSet = new Set();
  const bookmarkedSet = new Set();

  if (user) {
    const candidatePostIds = [
      ...postRows.map((r) => r.id),
      ...pinned.filter((p) => p.type === 'post').map((p) => p.id),
    ];
    const candidateAuthorIds = postRows
      .filter((r) => r.is_anonymous === 0 && r.author_id)
      .map((r) => r.author_id);

    const [follows, likes, bookmarks] = await Promise.all([
      queryByIds(
        db,
        candidateAuthorIds,
        (ph) => `SELECT following_id FROM follow WHERE follower_id = ? AND following_id IN (${ph})`,
        [user.id],
      ),
      queryByIds(
        db,
        candidatePostIds,
        (ph) => `SELECT target_id FROM post_like WHERE user_id = ? AND target_type = 'post' AND target_id IN (${ph})`,
        [user.id],
      ),
      queryByIds(
        db,
        candidatePostIds,
        (ph) => `SELECT post_id FROM bookmark WHERE user_id = ? AND post_id IN (${ph})`,
        [user.id],
      ),
    ]);
    for (const r of follows) followedSet.add(r.following_id);
    for (const r of likes) likedSet.add(r.target_id);
    for (const r of bookmarks) bookmarkedSet.add(r.post_id);
  }

  const visCtx = await preloadVisibilityContext(db, postRows, user, myBlockSet);
  const scored = [];

  for (const row of postRows) {
    if (!isBlockFiltered && excludeRefs.has(`post:${row.id}`)) continue;
    if (!(await canUserSeePost(db, row, user, visCtx))) continue;

    const parsedMs = Date.parse(row.created_at);
    const createdMs = Number.isFinite(parsedMs) ? parsedMs : nowMs;
    const hours = Math.max(0, (nowMs - createdMs) / 3600000);
    const timeDecay = 1 / (1 + hours / 24);
    const isFollowed = row.is_anonymous === 0 && followedSet.has(row.author_id) ? 1 : 0;
    const isSameBlock = row.block_id && myBlockSet.has(row.block_id) ? 1 : 0;
    let typeBonus = bonus.post;
    if (row.poll_json) {
      typeBonus = bonus.vote;
    } else if (row.block_slug === 'confession') {
      typeBonus = bonus.confession;
    }

    const rawScore =
      Number(row.like_count || 0) * w.like +
      Number(row.comment_count || 0) * w.comment +
      isFollowed * w.follow +
      isSameBlock * w.block +
      timeDecay * w.time +
      stableHashUnit(row.id) * w.random +
      typeBonus;

    const score = Math.round(rawScore * 1e6) / 1e6;
    const item = serializePostItem(
      row,
      {
        liked: likedSet.has(row.id),
        bookmarked: bookmarkedSet.has(row.id),
      },
      { excerptLimit: 600 },
    );
    item.score = score;
    scored.push(item);
  }

  /* 板块筛选模式下：板块内置顶优先（docs/pinning.md） */
  const cmpId = (a, b) => {
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  };
  if (isBlockFiltered) {
    scored.sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      if (b.score !== a.score) return b.score - a.score;
      return cmpId(a, b);
    });
  } else {
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return cmpId(a, b);
    });
  }

  let filtered = scored;
  if (cursorScore !== null && cursorId !== null) {
    if (isBlockFiltered && cursorPinned !== null) {
      const cPin = cursorPinned ? 1 : 0;
      filtered = scored.filter((it) => {
        const itPin = it.isPinned ? 1 : 0;
        if (itPin !== cPin) return itPin < cPin;
        return it.score < cursorScore || (it.score === cursorScore && it.id > cursorId);
      });
    } else {
      filtered = scored.filter(
        (it) => it.score < cursorScore || (it.score === cursorScore && it.id > cursorId)
      );
    }
  }

  const pageItems = filtered.slice(0, limit);
  const last = pageItems[pageItems.length - 1];
  let nextCursor = null;
  if (filtered.length > limit && last) {
    nextCursor = isBlockFiltered
      ? `${last.isPinned ? 1 : 0}:${nowMs}:${last.score}:${last.id}`
      : `${nowMs}:${last.score}:${last.id}`;
  }

  for (const p of pinned) {
    if (p.type === 'post') {
      p.liked = likedSet.has(p.id);
      p.bookmarked = bookmarkedSet.has(p.id);
    }
  }

  return { pinned, items: pageItems, nextCursor };
}


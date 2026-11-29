/* ==========================================================================
   Post Routes · 帖子、评论、置顶、点赞、收藏、投票、搜索与用户资料
   ========================================================================== */

import { BLOCK_PERM, PERM, hasBlockPerm, hasPerm, parsePerm } from '../shared/permissions.js';
import {
  COMMENT_EXP_REWARD,
  POST_EXP_REWARD,
  awardUserExp,
  computeLevelInfo,
  resolveUserTitles
} from '../shared/levels.js';
import { isValidNumericId, randomId, randomNumericId } from '../shared/crypto.js';
import {
  checkWriteRateLimit,
  escapeLike,
  fail,
  isUniqueConstraintError,
  ok,
  readBody,
  sanitizeTextInput,
  writeAudit
} from '../shared/http.js';
import { evaluateForbiddenWords, loadEnabledForbiddenWords } from '../shared/moderation.js';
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

/**
 * 批量预加载可见性上下文与用户互动状态，并序列化当前用户可见的帖子列表。
 */
async function serializeVisiblePosts(db, rowsList, user) {
  const [{ likedSet, bmSet }, visCtx] = await Promise.all([
    preloadUserPostFlags(db, rowsList, user),
    preloadVisibilityContext(db, rowsList, user)
  ]);

  const items = [];
  for (const r of rowsList) {
    if (await canUserSeePost(db, r, user, visCtx)) {
      items.push(
        serializePostItem(r, { liked: likedSet.has(r.id), bookmarked: bmSet.has(r.id) }, { excerptLimit: 600 })
      );
    }
  }
  return items;
}

async function findVisiblePublishedPost(db, postId, user) {
  if (!isValidNumericId(postId)) return null;
  const row = await db
    .prepare(
      `SELECT p.id, p.author_id, p.block_id, p.parent_id, p.title, p.visibility, p.is_pinned,
              p.status, p.is_deleted, p.is_archived, p.poll_json, b.is_private AS block_is_private
       FROM post p
       LEFT JOIN block b ON b.id = p.block_id
       WHERE p.id = ? AND p.parent_id IS NULL AND p.is_deleted = 0 AND p.is_archived = 0 AND p.status = 'published'`
    )
    .bind(postId)
    .first();
  if (!row || !(await canUserSeePost(db, row, user))) return null;
  return row;
}

async function canPinPost(db, user, blockId) {
  if (!user) return false;
  if (hasPerm(user.permissions, PERM.PIN_POST)) return true;
  if (!blockId) return false;
  const bm = await db
    .prepare('SELECT permissions FROM block_member WHERE block_id = ? AND user_id = ?')
    .bind(blockId, user.id)
    .first();
  return Boolean(bm && (parsePerm(bm.permissions) & BLOCK_PERM.PIN_POST) === BLOCK_PERM.PIN_POST);
}

/**
 * 统一评估帖子标题、正文及投票选项的违禁词策略（拦截 / 转审 / 脱敏）。
 */
async function moderatePostPayload(db, user, { title, content, pollLabels }) {
  const forbiddenRules = await loadEnabledForbiddenWords(db);
  const allHitWords = [];
  let hasReviewHit = false;
  let hasReplaceHit = false;

  const mergeWords = (words) => {
    for (const w of words) {
      if (!allHitWords.includes(w)) allHitWords.push(w);
    }
  };

  const modResult = evaluateForbiddenWords(forbiddenRules, { title, content });
  if (modResult.decision === 'block') {
    await writeAudit(
      db,
      user,
      'block_forbidden_post',
      'post',
      null,
      `发帖《${title.slice(0, 20)}》触发违禁词拦截：${modResult.words.slice(0, 5).join('、')}`
    );
    return {
      error: fail('FORBIDDEN_WORD', `内容包含违禁词（${modResult.words.slice(0, 5).join('、')}），禁止发布`, 400)
    };
  }
  if (modResult.decision === 'review') hasReviewHit = true;
  mergeWords(modResult.words);

  let nextTitle = title;
  let nextContent = content;
  if (modResult.hits.some((h) => h.action === 'replace')) {
    hasReplaceHit = true;
    nextTitle = modResult.sanitizedTitle.trim();
    nextContent = modResult.sanitizedContent.trim();
    if (!nextTitle || !nextContent) {
      return { error: fail('FORBIDDEN_WORD', '内容包含违禁词', 400) };
    }
  }

  const nextPollLabels = [...pollLabels];
  for (let i = 0; i < nextPollLabels.length; i += 1) {
    const optMod = evaluateForbiddenWords(forbiddenRules, { content: nextPollLabels[i] });
    if (optMod.decision === 'block') {
      await writeAudit(
        db,
        user,
        'block_forbidden_post',
        'post',
        null,
        `发帖投票选项触发违禁词拦截：${optMod.words.slice(0, 5).join('、')}`
      );
      return {
        error: fail('FORBIDDEN_WORD', `投票选项包含违禁词（${optMod.words.slice(0, 5).join('、')}），禁止发布`, 400)
      };
    }
    if (optMod.decision === 'review') hasReviewHit = true;
    if (optMod.hits.some((h) => h.action === 'replace')) {
      hasReplaceHit = true;
      const cleanedOpt = optMod.sanitizedContent.trim();
      if (!cleanedOpt) {
        return { error: fail('FORBIDDEN_WORD', '内容包含违禁词', 400) };
      }
      nextPollLabels[i] = cleanedOpt;
    }
    mergeWords(optMod.words);
  }

  return {
    title: nextTitle,
    content: nextContent,
    pollLabels: nextPollLabels,
    allHitWords,
    hasReviewHit,
    hasReplaceHit
  };
}

async function handleGetPost({ db, url, user }) {
  if (url.searchParams.has('id')) {
    const id = String(url.searchParams.get('id') || '').trim();
    if (!isValidNumericId(id)) {
      return fail('INVALID_ID', '无效的帖子 ID', 400);
    }
    const row = await db
      .prepare(
        `SELECT p.id, p.author_id, p.block_id, p.parent_id, p.title, p.content,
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
         WHERE p.id = ? AND p.parent_id IS NULL`
      )
      .bind(id)
      .first();

    const canBypassBan = Boolean(user && (user.id === row?.author_id || hasPerm(user.permissions, PERM.MODERATE_POST)));
    if (!row || (row.author_is_banned === 1 && !canBypassBan) || !(await canUserSeePost(db, row, user))) {
      return fail('NOT_FOUND', '帖子不存在或无权查看', 404);
    }

    let liked = false;
    let bookmarked = false;
    let canPin = false;
    let hasVoted = false;
    if (user) {
      const [lk, bm, vk, userCanPin] = await Promise.all([
        db.prepare("SELECT 1 AS ok FROM post_like WHERE user_id = ? AND target_type = 'post' AND target_id = ?").bind(user.id, id).first(),
        db.prepare('SELECT 1 AS ok FROM bookmark WHERE user_id = ? AND post_id = ?').bind(user.id, id).first(),
        row.poll_json
          ? db.prepare("SELECT 1 AS ok FROM post_like WHERE user_id = ? AND target_type = 'poll' AND target_id = ?").bind(user.id, id).first()
          : Promise.resolve(null),
        canPinPost(db, user, row.block_id)
      ]);
      liked = Boolean(lk);
      bookmarked = Boolean(bm);
      hasVoted = Boolean(vk);
      canPin = userCanPin;
    }
    return ok({ ...serializePostItem(row, { liked, bookmarked }), canPin, hasVoted });
  }

  /* 个人收藏或我的发帖列表 */
  const savedOnly = url.searchParams.get('saved') === '1';
  const mineOnly = url.searchParams.get('mine') === '1';
  if ((savedOnly || mineOnly) && !user) {
    return fail('UNAUTHORIZED', '请先登录校园账号', 401);
  }

  const rawLimit = Number(url.searchParams.get('limit'));
  const rawOffset = Number(url.searchParams.get('offset'));
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, Math.floor(rawLimit)) : 50;
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.min(2000, Math.floor(rawOffset)) : 0;

  let listSql = `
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
    listSql += " AND p.status = 'published' AND COALESCE(u.is_banned, 0) = 0";
  }

  if (!user) {
    listSql += " AND p.visibility = 'public' AND COALESCE(b.is_private, 0) = 0";
  } else {
    listSql +=
      " AND (p.visibility = 'public' OR p.author_id = ? OR (p.visibility = 'selected' AND EXISTS (SELECT 1 FROM post_visibility_allow pva WHERE pva.post_id = p.id AND pva.user_id = ?)))";
    binds.push(user.id, user.id);
    if (!hasPerm(user.permissions, PERM.MANAGE_BLOCK)) {
      listSql +=
        ' AND (COALESCE(b.is_private, 0) = 0 OR EXISTS (SELECT 1 FROM block_member bm WHERE bm.block_id = b.id AND bm.user_id = ? AND (CAST(bm.permissions AS SIGNED) & 1) = 1))';
      binds.push(user.id);
    }
  }

  listSql += savedOnly
    ? ' ORDER BY bm.created_at DESC LIMIT ? OFFSET ?'
    : ' ORDER BY p.is_pinned DESC, p.created_at DESC LIMIT ? OFFSET ?';

  const rows = await db.prepare(listSql).bind(...binds, limit + 1, offset).all();
  const rawList = rows.results || [];
  const hasMore = rawList.length > limit;
  const sliced = hasMore ? rawList.slice(0, limit) : rawList;
  const nextOffset = hasMore && offset + limit <= 2000 ? offset + limit : null;
  const items = await serializeVisiblePosts(db, sliced, user);
  return ok({ items, hasMore: nextOffset !== null, nextOffset });
}

async function handleCreatePost(ctx) {
  const { db, request, user } = ctx;
  if (!user) return fail('UNAUTHORIZED', '请先登录后再发帖', 401);
  if (!hasPerm(user.permissions, PERM.CREATE_POST)) return fail('FORBIDDEN', '账号暂无发帖权限', 403);
  if (!checkWriteRateLimit(user.id, 'create_post', 10)) {
    return fail('RATE_LIMITED', '发帖过于频繁，请稍后再试', 429);
  }

  const body = await readBody(request);
  const rawTitle = sanitizeTextInput(body.title, { singleLine: true });
  const rawContent = sanitizeTextInput(body.content);
  const blockSlugOrId = String(body.block || body.blockId || 'discussion').trim();

  if (!rawTitle || rawTitle.length > 80) return fail('INVALID_TITLE', '标题需为 1–80 个字符', 400);
  if (!rawContent || rawContent.length > 20000) return fail('INVALID_CONTENT', '正文需为 1–20000 个字符', 400);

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

  let rawPollLabels = [];
  if (Array.isArray(body.pollOptions) && body.pollOptions.length > 0) {
    rawPollLabels = body.pollOptions
      .slice(0, 20)
      .map((s) => sanitizeTextInput(s, { singleLine: true }).slice(0, 60))
      .filter(Boolean)
      .slice(0, 6);
    if (rawPollLabels.length < 2) {
      return fail('INVALID_POLL', '投票至少需要 2 个有效选项', 400);
    }
    if (!hasPerm(user.permissions, PERM.CREATE_VOTE)) {
      return fail('FORBIDDEN', '账号暂无发起投票权限', 403);
    }
  }

  const mod = await moderatePostPayload(db, user, {
    title: rawTitle,
    content: rawContent,
    pollLabels: rawPollLabels
  });
  if (mod.error) return mod.error;

  const { title, content, pollLabels, allHitWords, hasReviewHit, hasReplaceHit } = mod;

  /* 命中转审违禁词必须经管理员审核通过后才能公开发布 */
  const isModerator = hasPerm(user.permissions, PERM.MODERATE_POST);
  const needsWordReview = hasReviewHit && !isModerator;
  const postStatus = needsWordReview ? 'pending' : 'published';
  const wordReason = allHitWords.length
    ? `命中违禁词：${allHitWords.slice(0, 5).join('、')}${allHitWords.length > 5 ? ' 等' : ''}`
    : null;
  const reviewReason = needsWordReview && wordReason ? wordReason : null;

  const wantAnon = typeof body.isAnonymous === 'boolean' ? body.isAnonymous : block.is_anonymous === 1;
  const isAnon = config.allowAnonymous && wantAnon ? 1 : 0;
  const now = new Date().toISOString();

  const pollJson = pollLabels.length >= 2
    ? JSON.stringify({
        question: title,
        options: pollLabels.map((label) => ({ label, votes: 0 }))
      })
    : null;

  let pid = '';
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const candidate = randomNumericId(12);
    try {
      await db
        .prepare(
          `INSERT INTO post
           (id, author_id, block_id, title, content, poll_json, is_anonymous, status, review_reason, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(candidate, user.id, block.id, title, content, pollJson, isAnon, postStatus, reviewReason, now, now)
        .run();
      pid = candidate;
      break;
    } catch (err) {
      if (!isUniqueConstraintError(err) || attempt === 2) throw err;
    }
  }

  const auditActor = isAnon ? { id: null, name: '匿名同学' } : user;
  if (postStatus === 'pending') {
    const auditDetail = `提交帖子《${title.slice(0, 24)}》进入人工审核（${reviewReason}）`;
    await writeAudit(db, auditActor, 'submit_review_forbidden', 'post', pid, auditDetail);
  } else {
    await awardUserExp(db, user.id, POST_EXP_REWARD);
    await writeAudit(db, auditActor, 'create_post', 'post', pid, `发布帖子《${title.slice(0, 24)}》`);
  }
  purgeApiCache({ ctx: ctx.ctx });

  const created = await db
    .prepare(
      `SELECT p.id, p.author_id, p.block_id, p.parent_id, p.title, p.content,
              p.media_json, p.poll_json, p.is_anonymous, p.visibility, p.is_pinned,
              p.status, p.review_reason, p.like_count, p.comment_count,
              p.is_deleted, p.is_archived, p.created_at, p.updated_at,
              u.name AS author_name,
              u.name_color AS author_color, u.badge AS author_badge,
              u.level AS author_level, u.role AS author_role,
              u.special_title AS author_special_title, u.is_banned AS author_is_banned,
              b.name AS block_name, b.slug AS block_slug
       FROM post p
       LEFT JOIN user u ON u.id = p.author_id
       LEFT JOIN block b ON b.id = p.block_id
       WHERE p.id = ?`
    )
    .bind(pid)
    .first();

  if (!created) return fail('INTERNAL_ERROR', '帖子创建后读取失败', 500);
  return ok({
    ...serializePostItem(created),
    needsReview: postStatus === 'pending',
    reviewReason,
    sanitized: hasReplaceHit
  });
}

/* docs/pinning.md：帖子置顶唯一切换入口，无权限或不存在统一回 404 */
async function handlePinPost(ctx) {
  const { db, request, user } = ctx;
  const body = await readBody(request);
  const id = String(body.id || '').trim();
  if (!isValidNumericId(id) || !user) return fail('NOT_FOUND', '未找到目标帖子', 404);
  if (!checkWriteRateLimit(user.id, 'pin_post', 30)) {
    return fail('RATE_LIMITED', '操作过于频繁，请稍后再试', 429);
  }

  const row = await findVisiblePublishedPost(db, id, user);
  if (!row || row.visibility === 'private' || !(await canPinPost(db, user, row.block_id))) {
    return fail('NOT_FOUND', '未找到目标帖子', 404);
  }

  const prevPinned = row.is_pinned === 1 ? 1 : 0;
  const nextPinned = prevPinned === 1 ? 0 : 1;
  const updRes = await db
    .prepare(
      "UPDATE post SET is_pinned = ?, updated_at = ? WHERE id = ? AND is_pinned = ? AND is_deleted = 0 AND is_archived = 0 AND status = 'published'"
    )
    .bind(nextPinned, new Date().toISOString(), id, prevPinned)
    .run();
  if (Number(updRes.meta?.changes || 0) === 0) {
    return fail('CONFLICT', '帖子状态已变更，请刷新后重试', 409);
  }

  await writeAudit(
    db,
    user,
    nextPinned ? 'pin_post' : 'unpin_post',
    'post',
    id,
    `${nextPinned ? '置顶' : '取消置顶'}《${String(row.title || '').slice(0, 24)}》`
  );
  purgeApiCache({ ctx: ctx.ctx });
  return ok({ pinned: nextPinned === 1 });
}

async function handleGetComments({ db, url, user }) {
  const postId = String(url.searchParams.get('postId') || url.searchParams.get('id') || '').trim();
  if (!postId) return fail('MISSING_ID', '缺少 postId', 400);
  if (!isValidNumericId(postId)) return fail('INVALID_ID', '无效的帖子 ID', 400);

  const parent = await db
    .prepare(
      `SELECT p.id, p.author_id, p.block_id, p.parent_id, p.visibility, p.status,
              p.is_deleted, p.is_archived,
              b.is_private AS block_is_private, u.is_banned AS author_is_banned
       FROM post p
       LEFT JOIN user u ON u.id = p.author_id
       LEFT JOIN block b ON b.id = p.block_id
       WHERE p.id = ? AND p.parent_id IS NULL`
    )
    .bind(postId)
    .first();
  const canBypassBan = Boolean(user && (user.id === parent?.author_id || hasPerm(user.permissions, PERM.MODERATE_POST)));
  if (!parent || (parent.author_is_banned === 1 && !canBypassBan) || !(await canUserSeePost(db, parent, user))) {
    return fail('NOT_FOUND', '原帖不存在或无权查看', 404);
  }

  const rawLimit = Number(url.searchParams.get('limit'));
  const rawOffset = Number(url.searchParams.get('offset'));
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, Math.floor(rawLimit)) : 20;
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.min(2000, Math.floor(rawOffset)) : 0;

  const [countRow, rows] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS c
         FROM post c
         LEFT JOIN user u ON u.id = c.author_id
         WHERE c.parent_id = ? AND c.is_deleted = 0 AND COALESCE(u.is_banned, 0) = 0`
      )
      .bind(postId)
      .first(),
    db
      .prepare(
        `SELECT c.id, c.author_id, c.content, c.is_anonymous, c.created_at,
                u.name AS author_name,
                u.name_color AS author_color, u.badge AS author_badge,
                u.level AS author_level, u.role AS author_role,
                u.special_title AS author_special_title, u.is_banned AS author_is_banned
         FROM post c
         LEFT JOIN user u ON u.id = c.author_id
         WHERE c.parent_id = ? AND c.is_deleted = 0 AND COALESCE(u.is_banned, 0) = 0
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

async function handleCreateComment(ctx) {
  const { db, request, user } = ctx;
  if (!user) return fail('UNAUTHORIZED', '请先登录后再发表评论', 401);
  if (!hasPerm(user.permissions, PERM.CREATE_COMMENT)) return fail('FORBIDDEN', '暂无评论权限', 403);
  if (!checkWriteRateLimit(user.id, 'create_comment', 20)) {
    return fail('RATE_LIMITED', '评论过于频繁，请稍后再试', 429);
  }

  const body = await readBody(request);
  const postId = String(body.postId || '').trim();
  if (!isValidNumericId(postId)) {
    return fail('INVALID_ID', '无效的帖子 ID', 400);
  }
  let content = sanitizeTextInput(body.content);
  if (!content || content.length > 1000) {
    return fail('INVALID_COMMENT', '评论内容需为 1–1000 个字符', 400);
  }

  const forbiddenRules = await loadEnabledForbiddenWords(db);
  const modResult = evaluateForbiddenWords(forbiddenRules, { content });
  if (modResult.decision === 'block' || modResult.decision === 'review') {
    return fail('FORBIDDEN_WORD', `评论包含违禁词（${modResult.words.slice(0, 5).join('、')}），无法发布`, 400);
  }
  if (modResult.hits.some((h) => h.action === 'replace')) {
    const cleanedContent = modResult.sanitizedContent.trim();
    if (!cleanedContent) {
      return fail('FORBIDDEN_WORD', '内容包含违禁词', 400);
    }
    content = cleanedContent;
  }

  const parent = await findVisiblePublishedPost(db, postId, user);
  if (!parent) {
    return fail('NOT_FOUND', '原帖不存在或不可评论', 404);
  }
  if (parent.block_is_private === 1 && !hasPerm(user.permissions, PERM.MANAGE_BLOCK)) {
    const bm = await db
      .prepare('SELECT permissions FROM block_member WHERE block_id = ? AND user_id = ?')
      .bind(parent.block_id, user.id)
      .first();
    if (!bm || !hasBlockPerm(bm.permissions, BLOCK_PERM.POST)) {
      return fail('FORBIDDEN', '无权在该私密板块发表评论', 403);
    }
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
    db
      .prepare("UPDATE post SET comment_count = comment_count + 1, updated_at = ? WHERE id = ? AND is_deleted = 0 AND is_archived = 0 AND status = 'published'")
      .bind(now, postId)
  ]);

  await awardUserExp(db, user.id, COMMENT_EXP_REWARD);
  purgeApiCache({ ctx: ctx.ctx });
  const cmtLevelInfo = computeLevelInfo((user.exp || 0) + COMMENT_EXP_REWARD, user.level);
  const cmtTitles = resolveUserTitles({
    level: cmtLevelInfo.level,
    role: user.role,
    isBanned: 0,
    specialTitle: user.specialTitle,
    badge: user.badge
  });
  return ok({
    id: cid,
    content,
    createdAt: now,
    author: isAnon
      ? { id: null, name: '匿名同学', nameColor: null, level: null, levelTitle: null, specialTitle: null, titles: [], isAnonymous: true }
      : {
          id: user.id,
          name: user.name,
          nameColor: user.nameColor,
          badge: user.badge,
          level: cmtTitles.level,
          levelTitle: cmtTitles.levelTitle,
          specialTitle: cmtTitles.specialTitle,
          titles: cmtTitles.titles,
          isAnonymous: false
        }
  });
}

async function handleToggleLike(ctx) {
  const { db, request, user } = ctx;
  if (!user) return fail('UNAUTHORIZED', '请先登录', 401);
  if (!hasPerm(user.permissions, PERM.LIKE_CONTENT)) return fail('FORBIDDEN', '暂无点赞权限', 403);
  if (!checkWriteRateLimit(user.id, 'like', 60)) {
    return fail('RATE_LIMITED', '操作过于频繁，请稍后再试', 429);
  }
  const body = await readBody(request);
  const postId = String(body.id || body.targetId || '').trim();
  if (!postId) return fail('MISSING_ID', '缺少目标 ID', 400);
  if (!isValidNumericId(postId)) return fail('INVALID_ID', '无效的目标 ID', 400);

  const targetPost = await findVisiblePublishedPost(db, postId, user);
  if (!targetPost) {
    return fail('NOT_FOUND', '目标帖子不存在或无权操作', 404);
  }

  /* 单事务原子切换点赞并利用 ROW_COUNT() 同步计数，杜绝无锁预读竞态与并发双击导致的计数漂移 */
  const delBatch = await db.batch([
    db
      .prepare("DELETE FROM post_like WHERE user_id = ? AND target_type = 'post' AND target_id = ?")
      .bind(user.id, postId),
    db
      .prepare('UPDATE post SET like_count = GREATEST(0, like_count - 1) WHERE id = ? AND ROW_COUNT() > 0')
      .bind(postId),
    db.prepare('SELECT like_count FROM post WHERE id = ?').bind(postId)
  ]);

  let liked = false;
  let updated = delBatch?.[2]?.results?.[0] || null;
  if (Number(delBatch?.[0]?.meta?.changes || 0) === 0) {
    const insBatch = await db.batch([
      db
        .prepare("INSERT IGNORE INTO post_like (user_id, target_type, target_id, created_at) VALUES (?, 'post', ?, ?)")
        .bind(user.id, postId, new Date().toISOString()),
      db
        .prepare('UPDATE post SET like_count = like_count + 1 WHERE id = ? AND ROW_COUNT() > 0')
        .bind(postId),
      db.prepare('SELECT like_count FROM post WHERE id = ?').bind(postId)
    ]);
    liked = true;
    updated = insBatch?.[2]?.results?.[0] || updated;
  }

  purgeApiCache({ ctx: ctx.ctx });
  return ok({ liked, likeCount: Number(updated?.like_count || 0) });
}

async function handleToggleBookmark(ctx) {
  const { db, request, user } = ctx;
  if (!user) return fail('UNAUTHORIZED', '请先登录', 401);
  if (!checkWriteRateLimit(user.id, 'bookmark', 60)) {
    return fail('RATE_LIMITED', '操作过于频繁，请稍后再试', 429);
  }
  const body = await readBody(request);
  const postId = String(body.id || body.postId || '').trim();
  if (!postId) return fail('MISSING_ID', '缺少帖子 ID', 400);
  if (!isValidNumericId(postId)) return fail('INVALID_ID', '无效的帖子 ID', 400);

  const targetPost = await findVisiblePublishedPost(db, postId, user);
  if (!targetPost) {
    return fail('NOT_FOUND', '目标帖子不存在或无权收藏', 404);
  }

  const delRes = await db
    .prepare('DELETE FROM bookmark WHERE user_id = ? AND post_id = ?')
    .bind(user.id, postId)
    .run();

  let bookmarked = false;
  if (Number(delRes.meta?.changes || 0) === 0) {
    await db
      .prepare('INSERT IGNORE INTO bookmark (user_id, post_id, created_at) VALUES (?, ?, ?)')
      .bind(user.id, postId, new Date().toISOString())
      .run();
    bookmarked = true;
  }
  purgeApiCache({ ctx: ctx.ctx });
  return ok({ bookmarked });
}

async function handleCastVote(ctx) {
  const { db, request, user } = ctx;
  if (!user) return fail('UNAUTHORIZED', '请先登录后参与投票', 401);
  if (!hasPerm(user.permissions, PERM.CREATE_VOTE)) return fail('FORBIDDEN', '账号暂无投票权限', 403);
  if (!checkWriteRateLimit(user.id, 'vote', 60)) {
    return fail('RATE_LIMITED', '投票过于频繁，请稍后再试', 429);
  }
  const body = await readBody(request);
  const postId = String(body.postId || '').trim();
  if (!isValidNumericId(postId)) {
    return fail('INVALID_ID', '无效的帖子 ID', 400);
  }
  const rawOpt = body.optionIndex;
  const optionIndex = typeof rawOpt === 'number'
    ? rawOpt
    : (typeof rawOpt === 'string' && rawOpt.trim() !== '' ? Number(rawOpt) : NaN);

  const row = await findVisiblePublishedPost(db, postId, user);
  if (!row || !row.poll_json) {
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

  /* 单事务原子记录投票占位并执行 JSON1 递增，杜绝并发重复投票、计数丢失与半失败孤儿占位 */
  const votedKey = `${postId}`;
  const votePath = `$.options[${optionIndex}].votes`;
  const batchRes = await db.batch([
    db
      .prepare("INSERT IGNORE INTO post_like (user_id, target_type, target_id, created_at) VALUES (?, 'poll', ?, ?)")
      .bind(user.id, votedKey, new Date().toISOString()),
    db
      .prepare(
        `UPDATE post
         SET poll_json = JSON_SET(poll_json, ?, COALESCE(CAST(JSON_EXTRACT(poll_json, ?) AS SIGNED), 0) + 1)
         WHERE id = ? AND ROW_COUNT() > 0`
      )
      .bind(votePath, votePath, postId),
    db.prepare('SELECT poll_json FROM post WHERE id = ?').bind(postId)
  ]);

  if (Number(batchRes?.[0]?.meta?.changes || 0) === 0) {
    return fail('ALREADY_VOTED', '你已经参与过该投票', 409);
  }

  const refreshed = batchRes?.[2]?.results?.[0] || null;
  let nextPoll = poll;
  try {
    nextPoll = JSON.parse(refreshed?.poll_json || row.poll_json);
  } catch {
    /* 使用原投票对象兜底 */
  }

  purgeApiCache({ ctx: ctx.ctx });
  return ok({ poll: nextPoll, votedIndex: optionIndex });
}

async function handleSearchPosts({ db, url, user }) {
  const q = String(url.searchParams.get('q') || '').trim().slice(0, 100);
  if (!q) return ok({ items: [], hasMore: false, nextOffset: null });

  const blockSlug = String(url.searchParams.get('block') || '').trim();
  const rawLimit = Number(url.searchParams.get('limit'));
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(30, Math.floor(rawLimit)) : 20;
  const rawOffset = Number(url.searchParams.get('offset'));
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.min(300, Math.floor(rawOffset)) : 0;

  const terms = [...new Set(q.split(/\s+/).filter(Boolean))].slice(0, 5);
  const whereClauses = [
    'p.parent_id IS NULL',
    'p.is_deleted = 0',
    'p.is_archived = 0',
    "p.status = 'published'",
    'COALESCE(u.is_banned, 0) = 0'
  ];
  const whereBinds = [];

  if (!user) {
    whereClauses.push("p.visibility = 'public' AND COALESCE(b.is_private, 0) = 0");
  } else {
    whereClauses.push(
      "(p.visibility = 'public' OR p.author_id = ? OR (p.visibility = 'selected' AND EXISTS (SELECT 1 FROM post_visibility_allow pva WHERE pva.post_id = p.id AND pva.user_id = ?)))"
    );
    whereBinds.push(user.id, user.id);
    if (!hasPerm(user.permissions, PERM.MANAGE_BLOCK)) {
      whereClauses.push(
        '(COALESCE(b.is_private, 0) = 0 OR EXISTS (SELECT 1 FROM block_member bm WHERE bm.block_id = b.id AND bm.user_id = ? AND (CAST(bm.permissions AS SIGNED) & 1) = 1))'
      );
      whereBinds.push(user.id);
    }
  }

  if (blockSlug && blockSlug !== 'all') {
    whereClauses.push('b.slug = ?');
    whereBinds.push(blockSlug);
  }

  for (const term of terms) {
    const pat = `%${escapeLike(term)}%`;
    whereClauses.push(
      "(p.title LIKE ? ESCAPE '!' OR p.content LIKE ? ESCAPE '!' OR (p.is_anonymous = 0 AND u.name LIKE ? ESCAPE '!') OR b.name LIKE ? ESCAPE '!')"
    );
    whereBinds.push(pat, pat, pat, pat);
  }

  const fullPat = `%${escapeLike(q)}%`;
  const firstPat = `%${escapeLike(terms[0])}%`;
  const scoreExpr = `(
    (CASE WHEN p.title LIKE ? ESCAPE '!' THEN 100 ELSE 0 END) +
    (CASE WHEN p.content LIKE ? ESCAPE '!' THEN 40 ELSE 0 END) +
    (CASE WHEN p.title LIKE ? ESCAPE '!' THEN 25 ELSE 0 END) +
    (CASE WHEN p.is_pinned = 1 THEN 10 ELSE 0 END)
  )`;

  const rows = await db
    .prepare(
      `SELECT p.id, p.author_id, p.block_id, p.parent_id, p.title,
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
       WHERE ${whereClauses.join(' AND ')}
       ORDER BY ${scoreExpr} DESC, p.created_at DESC
       LIMIT ? OFFSET ?`
    )
    .bind(...whereBinds, fullPat, fullPat, firstPat, limit + 1, offset)
    .all();

  const rawList = rows.results || [];
  const hasMore = rawList.length > limit;
  const rowsList = hasMore ? rawList.slice(0, limit) : rawList;
  const nextOffset = hasMore && offset + limit <= 300 ? offset + limit : null;

  const items = await serializeVisiblePosts(db, rowsList, user);
  return ok({ items, hasMore: nextOffset !== null, nextOffset });
}

async function handleGetUserProfile({ db, url, user }) {
  const uid = String(url.searchParams.get('id') || (user && user.id) || '').trim();
  if (!uid || uid.length > 64) return fail('NOT_FOUND', '未指定用户', 404);
  const u = await db
    .prepare(
      `SELECT id, name, role, level, exp, name_color, badge, special_title, is_banned,
              checkin_streak, total_checkins, last_checkin_date, created_at
       FROM user WHERE id = ?`
    )
    .bind(uid)
    .first();
  if (!u) return fail('NOT_FOUND', '用户不存在', 404);
  const canSeeRole = user && (user.id === u.id || hasPerm(user.permissions, PERM.ACCESS_ADMIN));
  if (u.is_banned === 1 && !canSeeRole) {
    return fail('NOT_FOUND', '用户不存在', 404);
  }
  const levelInfo = computeLevelInfo(u.exp, u.level);
  const titleInfo = resolveUserTitles({
    level: levelInfo.level,
    role: u.role,
    isBanned: u.is_banned,
    specialTitle: u.special_title,
    badge: u.badge
  });
  return ok({
    id: u.id,
    name: u.name,
    ...(canSeeRole ? { role: u.role } : {}),
    level: levelInfo.level,
    exp: levelInfo.exp,
    levelInfo,
    nameColor: u.name_color,
    badge: u.badge,
    specialTitle: titleInfo.specialTitle,
    levelTitle: titleInfo.levelTitle,
    titles: titleInfo.titles,
    isBanned: u.is_banned === 1,
    checkinStreak: Number(u.checkin_streak || 0),
    totalCheckins: Number(u.total_checkins || 0),
    lastCheckinDate: u.last_checkin_date || null,
    createdAt: u.created_at
  });
}

const POST_ROUTE_TABLE = {
  'GET /api/post': handleGetPost,
  'POST /api/post': handleCreatePost,
  'POST /api/post/pin': handlePinPost,
  'GET /api/post/comments': handleGetComments,
  'POST /api/post/comments': handleCreateComment,
  'POST /api/like': handleToggleLike,
  'POST /api/bookmark': handleToggleBookmark,
  'POST /api/vote/cast': handleCastVote,
  'GET /api/search': handleSearchPosts,
  'GET /api/user/profile': handleGetUserProfile
};

export async function handlePostRoutes(ctx) {
  const handler = POST_ROUTE_TABLE[`${ctx.method} ${ctx.path}`];
  return handler ? handler(ctx) : null;
}

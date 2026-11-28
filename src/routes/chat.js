/* ==========================================================================
   Chat Routes · 公共聊天室（房间列表、实时轮询拉取、发送、引用回复与撤回）
   ========================================================================== */

import { PERM, hasPerm } from '../shared/permissions.js';
import { randomId } from '../shared/crypto.js';
import { checkWriteRateLimit, fail, ok, readBody, writeAudit } from '../shared/http.js';
import { evaluateForbiddenWords, loadEnabledForbiddenWords } from '../shared/moderation.js';

export const CHAT_ROOMS = [
  { id: 'public', name: '公共大厅', description: '全校实时闲聊与即时动态' },
  { id: 'study', name: '学习互助', description: '选课、作业、考研与竞赛交流' },
  { id: 'life', name: '校园生活', description: '美食、社团、拼车与日常分享' }
];

const ROOM_SET = new Set(CHAT_ROOMS.map((r) => r.id));
const MAX_MSG_LEN = 500;

function normalizeRoom(raw) {
  const id = String(raw || 'public').trim().toLowerCase();
  return ROOM_SET.has(id) ? id : null;
}

function serializeChatMessage(row, includeStudentId = false) {
  const name = row.author_name || '同学';
  const msg = {
    id: row.id,
    roomId: row.room_id,
    authorId: row.author_id,
    authorName: name,
    authorColor: row.author_color || '#8A5A00',
    authorBadge: row.author_badge || null,
    authorRole: row.author_role || 'user',
    content: row.content,
    replyTo: row.reply_to_id
      ? {
          id: row.reply_to_id,
          authorName: row.reply_is_deleted ? '已撤回' : (row.reply_author_name || '同学'),
          content: row.reply_is_deleted ? '原消息已撤回' : String(row.reply_content || '').slice(0, 80)
        }
      : null,
    createdAt: row.created_at
  };
  if (includeStudentId) {
    msg.authorStudentId = row.author_student_id || '';
  }
  return msg;
}

const MESSAGE_SELECT = `
  SELECT m.id, m.room_id, m.author_id, m.reply_to_id, m.content, m.created_at,
         u.name AS author_name, u.student_id AS author_student_id,
         u.name_color AS author_color, u.badge AS author_badge, u.role AS author_role,
         r.content AS reply_content, r.is_deleted AS reply_is_deleted,
         ru.name AS reply_author_name
  FROM chat_message m
  LEFT JOIN user u ON u.id = m.author_id
  LEFT JOIN chat_message r ON r.id = m.reply_to_id
  LEFT JOIN user ru ON ru.id = r.author_id
`;

async function queryChatMessages(db, { room, limit, after, afterId, before, beforeId }) {
  const conditions = ['m.room_id = ?', 'm.is_deleted = 0'];
  const binds = [room];
  let isAsc = false;

  if (after) {
    isAsc = true;
    if (afterId) {
      conditions.push('(m.created_at > ? OR (m.created_at = ? AND m.id > ?))');
      binds.push(after, after, afterId);
    } else {
      conditions.push('m.created_at > ?');
      binds.push(after);
    }
  } else if (before) {
    if (beforeId) {
      conditions.push('(m.created_at < ? OR (m.created_at = ? AND m.id < ?))');
      binds.push(before, before, beforeId);
    } else {
      conditions.push('m.created_at < ?');
      binds.push(before);
    }
  }

  const orderDir = isAsc ? 'ASC' : 'DESC';
  const res = await db
    .prepare(
      `${MESSAGE_SELECT}
       WHERE ${conditions.join(' AND ')}
       ORDER BY m.created_at ${orderDir}, m.id ${orderDir}
       LIMIT ?`
    )
    .bind(...binds, limit + 1)
    .all();

  const list = res.results || [];
  const hasMore = list.length > limit;
  const sliced = list.slice(0, limit);
  return {
    rows: isAsc ? sliced : sliced.reverse(),
    hasMore
  };
}

export async function handleChatRoutes(ctx) {
  const { db, request, url, path, method, user } = ctx;

  if (path === '/api/chat/rooms' && method === 'GET') {
    const sinceIso = new Date(Date.now() - 10 * 60_000).toISOString();
    const statsRes = await db
      .prepare(
        `SELECT room_id,
                COUNT(*) AS recent_count,
                COUNT(DISTINCT author_id) AS active_users
         FROM chat_message
         WHERE is_deleted = 0 AND created_at >= ?
         GROUP BY room_id`
      )
      .bind(sinceIso)
      .all();

    const statsMap = new Map();
    for (const r of statsRes.results || []) {
      statsMap.set(r.room_id, {
        recentCount: Number(r.recent_count || 0),
        activeUsers: Number(r.active_users || 0)
      });
    }

    return ok({
      rooms: CHAT_ROOMS.map((room) => ({
        ...room,
        recentCount: statsMap.get(room.id)?.recentCount || 0,
        activeUsers: statsMap.get(room.id)?.activeUsers || 0
      }))
    });
  }

  if (path === '/api/chat/messages' && method === 'GET') {
    const room = normalizeRoom(url.searchParams.get('room') || 'public');
    if (!room) return fail('INVALID_ROOM', '聊天室频道不存在', 404);

    const rawLimit = Number(url.searchParams.get('limit') || 50);
    const limit = Math.max(1, Math.min(100, Number.isFinite(rawLimit) ? rawLimit : 50));
    const after = String(url.searchParams.get('after') || '').trim();
    const afterId = String(url.searchParams.get('afterId') || '').trim();
    const before = String(url.searchParams.get('before') || '').trim();
    const beforeId = String(url.searchParams.get('beforeId') || '').trim();

    const { rows, hasMore } = await queryChatMessages(db, {
      room,
      limit,
      after,
      afterId,
      before,
      beforeId
    });

    const activeSince = new Date(Date.now() - 5 * 60_000).toISOString();
    const activeRow = await db
      .prepare(
        `SELECT COUNT(DISTINCT author_id) AS cnt
         FROM chat_message
         WHERE room_id = ? AND is_deleted = 0 AND created_at >= ?`
      )
      .bind(room, activeSince)
      .first();

    const isAdminViewer = Boolean(
      user && (hasPerm(user.permissions, PERM.MANAGE_USER) || hasPerm(user.permissions, PERM.ACCESS_ADMIN))
    );
    return ok({
      room,
      messages: rows.map((r) => serializeChatMessage(r, isAdminViewer || Boolean(user && r.author_id === user.id))),
      hasMore,
      onlineCount: Number(activeRow?.cnt || 0),
      serverTime: new Date().toISOString()
    });
  }

  if (path === '/api/chat/messages' && method === 'POST') {
    if (!user) return fail('UNAUTHORIZED', '请先登录校园账号后再发言', 401);
    if (!hasPerm(user.permissions, PERM.CREATE_COMMENT)) {
      return fail('FORBIDDEN', '当前账号无发言权限', 403);
    }
    if (!checkWriteRateLimit(user.id, 'chat_send', 20, 60_000)) {
      return fail('RATE_LIMITED', '发言过于频繁，请稍后再试', 429);
    }

    const body = await readBody(request);
    const room = normalizeRoom(body.room || body.roomId || 'public');
    if (!room) return fail('INVALID_ROOM', '聊天室频道不存在', 400);

    const rawContent = String(body.content || '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!rawContent) return fail('INVALID_INPUT', '消息内容不能为空', 400);
    if (rawContent.length > MAX_MSG_LEN) {
      return fail('INVALID_INPUT', `单条消息最多 ${MAX_MSG_LEN} 字`, 400);
    }

    const words = await loadEnabledForbiddenWords(db);
    const mod = evaluateForbiddenWords(words, { content: rawContent });
    if (mod.decision === 'block' || mod.decision === 'review') {
      return fail('FORBIDDEN_WORD', mod.reason || '消息包含敏感词，无法发送', 400);
    }
    const finalContent = mod.decision === 'replace' ? String(mod.sanitizedContent || '').trim() : rawContent;
    if (!finalContent) return fail('INVALID_INPUT', '消息内容不能为空', 400);

    let replyToId = body.replyToId ? String(body.replyToId).trim() : null;
    if (replyToId) {
      const target = await db
        .prepare('SELECT id, room_id, is_deleted FROM chat_message WHERE id = ?')
        .bind(replyToId)
        .first();
      if (!target || target.is_deleted || target.room_id !== room) {
        replyToId = null;
      }
    }

    const id = randomId('chat');
    const now = new Date().toISOString();
    await db
      .prepare(
        `INSERT INTO chat_message (id, room_id, author_id, reply_to_id, content, is_deleted, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)`
      )
      .bind(id, room, user.id, replyToId, finalContent, now)
      .run();

    const created = await db
      .prepare(`${MESSAGE_SELECT} WHERE m.id = ?`)
      .bind(id)
      .first();

    if (!created) return fail('INTERNAL_ERROR', '消息发送后读取失败', 500);
    return ok({ message: serializeChatMessage(created, true) });
  }

  if (path === '/api/chat/messages' && method === 'DELETE') {
    if (!user) return fail('UNAUTHORIZED', '请先登录', 401);
    const body = await readBody(request);
    const id = String(url.searchParams.get('id') || body.id || '').trim();
    if (!id) return fail('INVALID_INPUT', '缺少消息 ID', 400);

    const existing = await db
      .prepare('SELECT id, room_id, author_id, is_deleted FROM chat_message WHERE id = ?')
      .bind(id)
      .first();
    if (!existing || existing.is_deleted) {
      return fail('NOT_FOUND', '消息不存在或已撤回', 404);
    }

    const isOwner = existing.author_id === user.id;
    const isMod = hasPerm(user.permissions, PERM.MODERATE_POST);
    if (!isOwner && !isMod) {
      return fail('FORBIDDEN', '仅可撤回自己的消息或由管理员删除', 403);
    }

    await db.prepare('UPDATE chat_message SET is_deleted = 1 WHERE id = ?').bind(id).run();
    if (!isOwner && isMod) {
      await writeAudit(db, user, 'chat_delete', 'chat_message', id, `撤回/删除聊天室(${existing.room_id})消息`);
    }

    return ok({ deleted: true, id });
  }

  return null;
}

-- ============================================================================
-- 005_chatroom.sql · 公共聊天室消息表（Cloudflare D1 / SQLite）
-- ============================================================================

CREATE TABLE IF NOT EXISTS chat_message (
  id          TEXT PRIMARY KEY,
  room_id     TEXT NOT NULL DEFAULT 'public',
  author_id   TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  reply_to_id TEXT DEFAULT NULL,
  content     TEXT NOT NULL,
  is_deleted  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_message_room_time
  ON chat_message (room_id, is_deleted, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_message_author
  ON chat_message (author_id);

CREATE INDEX IF NOT EXISTS idx_chat_message_active_time
  ON chat_message (is_deleted, created_at DESC, room_id, author_id);

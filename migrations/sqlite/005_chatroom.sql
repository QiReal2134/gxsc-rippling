-- ---------------------------------------------------------------
-- 自动生成文件，请勿手动修改。
-- 来源: migrations/  生成器: scripts/gen-sqlite-migrations.mjs
-- 方言: SQLite / Cloudflare D1
-- ---------------------------------------------------------------
-- ============================================================================
-- 005_chatroom.sql · 公共聊天室消息表（MySQL 8.4 LTS）
-- ============================================================================

CREATE TABLE IF NOT EXISTS chat_message (
  id          VARCHAR(64) PRIMARY KEY,
  room_id     VARCHAR(64) NOT NULL DEFAULT 'public',
  author_id   VARCHAR(64) NOT NULL,
  reply_to_id VARCHAR(64) DEFAULT NULL,
  content     TEXT NOT NULL,
  is_deleted  TINYINT(1) NOT NULL DEFAULT 0,
  created_at  VARCHAR(64) NOT NULL,
  CONSTRAINT fk_chat_author FOREIGN KEY (author_id) REFERENCES user(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_chat_message_room_time
  ON chat_message (room_id, is_deleted, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_message_author
  ON chat_message (author_id);

CREATE INDEX IF NOT EXISTS idx_chat_message_active_time
  ON chat_message (is_deleted, created_at DESC, room_id, author_id);

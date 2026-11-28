-- ============================================================================
-- 004_forbidden_words.sql · 违禁词库与帖子审核原因字段
-- ============================================================================

CREATE TABLE IF NOT EXISTS forbidden_word (
  id         TEXT PRIMARY KEY,
  word       TEXT NOT NULL UNIQUE,
  category   TEXT NOT NULL DEFAULT 'general',
  action     TEXT NOT NULL DEFAULT 'review',
  is_enabled INTEGER NOT NULL DEFAULT 1,
  created_by TEXT REFERENCES user(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_forbidden_word_enabled ON forbidden_word (is_enabled, action);

ALTER TABLE post ADD COLUMN review_reason TEXT DEFAULT NULL;

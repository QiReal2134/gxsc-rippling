-- ---------------------------------------------------------------
-- 自动生成文件，请勿手动修改。
-- 来源: migrations/  生成器: scripts/gen-sqlite-migrations.mjs
-- 方言: SQLite / Cloudflare D1
-- ---------------------------------------------------------------
-- ============================================================================
-- 004_forbidden_words.sql · 违禁词库与帖子审核原因字段（MySQL 8.4 LTS）
-- ============================================================================

CREATE TABLE IF NOT EXISTS forbidden_word (
  id         VARCHAR(64) PRIMARY KEY,
  word       VARCHAR(128) NOT NULL UNIQUE,
  category   VARCHAR(32) NOT NULL DEFAULT 'general',
  action     VARCHAR(32) NOT NULL DEFAULT 'review',
  is_enabled TINYINT(1) NOT NULL DEFAULT 1,
  created_by VARCHAR(64) DEFAULT NULL,
  created_at VARCHAR(64) NOT NULL,
  updated_at VARCHAR(64) NOT NULL,
  CONSTRAINT fk_fw_creator FOREIGN KEY (created_by) REFERENCES user(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_forbidden_word_enabled ON forbidden_word (is_enabled, action);

ALTER TABLE post ADD COLUMN review_reason TEXT DEFAULT NULL;

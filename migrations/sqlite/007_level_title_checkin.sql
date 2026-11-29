-- ---------------------------------------------------------------
-- 自动生成文件，请勿手动修改。
-- 来源: migrations/  生成器: scripts/gen-sqlite-migrations.mjs
-- 方言: SQLite / Cloudflare D1
-- ---------------------------------------------------------------
-- ============================================================================
-- 007_level_title_checkin.sql · 等级经验、共存称号与每日签到系统（MySQL 8.4 LTS）
-- ============================================================================

ALTER TABLE user ADD COLUMN exp INT NOT NULL DEFAULT 0;
ALTER TABLE user ADD COLUMN special_title VARCHAR(64) DEFAULT NULL;
ALTER TABLE user ADD COLUMN last_checkin_date VARCHAR(32) DEFAULT NULL;
ALTER TABLE user ADD COLUMN checkin_streak INT NOT NULL DEFAULT 0;
ALTER TABLE user ADD COLUMN total_checkins INT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS user_checkin (
  id           VARCHAR(64) PRIMARY KEY,
  user_id      VARCHAR(64) NOT NULL,
  checkin_date VARCHAR(32) NOT NULL,
  streak       INT NOT NULL DEFAULT 1,
  exp_gained   INT NOT NULL DEFAULT 15,
  created_at   VARCHAR(64) NOT NULL,
  UNIQUE (user_id, checkin_date),
  CONSTRAINT fk_checkin_user FOREIGN KEY (user_id) REFERENCES user(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_checkin_user_date
  ON user_checkin (user_id, checkin_date DESC);

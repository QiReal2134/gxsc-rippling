-- ---------------------------------------------------------------
-- 自动生成文件，请勿手动修改。
-- 来源: migrations/  生成器: scripts/gen-sqlite-migrations.mjs
-- 方言: SQLite / Cloudflare D1
-- ---------------------------------------------------------------
-- ============================================================================
-- 008_checkin_quote_luck.sql · 每日签到新增幸运值与每日一言字段（MySQL 8.4 LTS）
-- ============================================================================

ALTER TABLE user_checkin ADD COLUMN luck_value INT DEFAULT NULL;
ALTER TABLE user_checkin ADD COLUMN daily_quote TEXT DEFAULT NULL;

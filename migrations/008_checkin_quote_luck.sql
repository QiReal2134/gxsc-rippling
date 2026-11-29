-- ============================================================================
-- 008_checkin_quote_luck.sql · 每日签到新增幸运值与每日一言字段（MySQL 8.4 LTS）
-- ============================================================================

ALTER TABLE user_checkin ADD COLUMN luck_value INT DEFAULT NULL;
ALTER TABLE user_checkin ADD COLUMN daily_quote TEXT DEFAULT NULL;

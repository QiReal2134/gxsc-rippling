-- ---------------------------------------------------------------
-- 自动生成文件，请勿手动修改。
-- 来源: migrations/  生成器: scripts/gen-sqlite-migrations.mjs
-- 方言: SQLite / Cloudflare D1
-- ---------------------------------------------------------------
-- ============================================================================
-- 006_ip_access_log.sql · 访问 IP 归纳日志表（MySQL 8.4 LTS）
-- ============================================================================

CREATE TABLE IF NOT EXISTS ip_access_log (
  ip              VARCHAR(64) PRIMARY KEY,
  hit_count       INT NOT NULL DEFAULT 1,
  blocked_count   INT NOT NULL DEFAULT 0,
  last_method     VARCHAR(16) NOT NULL DEFAULT 'GET',
  last_path       VARCHAR(255) NOT NULL DEFAULT '/',
  last_user_agent VARCHAR(255) NOT NULL DEFAULT '',
  first_seen_at   VARCHAR(64) NOT NULL,
  last_seen_at    VARCHAR(64) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ip_access_log_last_seen
  ON ip_access_log (last_seen_at DESC);

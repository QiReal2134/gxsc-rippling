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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_ip_access_log_last_seen
  ON ip_access_log (last_seen_at DESC);

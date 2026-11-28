-- ============================================================================
-- 006_ip_access_log.sql · 访问 IP 归纳日志表（Cloudflare D1 / SQLite）
-- ============================================================================

CREATE TABLE IF NOT EXISTS ip_access_log (
  ip              TEXT PRIMARY KEY,
  hit_count       INTEGER NOT NULL DEFAULT 1,
  blocked_count   INTEGER NOT NULL DEFAULT 0,
  last_method     TEXT NOT NULL DEFAULT 'GET',
  last_path       TEXT NOT NULL DEFAULT '/',
  last_user_agent TEXT NOT NULL DEFAULT '',
  first_seen_at   TEXT NOT NULL,
  last_seen_at    TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ip_access_log_last_seen
  ON ip_access_log (last_seen_at DESC);

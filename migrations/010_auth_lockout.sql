-- ============================================================================
-- 010_auth_lockout.sql · 认证失败计数与退避锁定持久化表（MySQL 8.4 / SQLite / D1 兼容）
-- ============================================================================

CREATE TABLE IF NOT EXISTS auth_lockout (
  lock_key   VARCHAR(128) PRIMARY KEY,
  failures   INT NOT NULL DEFAULT 0,
  lock_until BIGINT NOT NULL DEFAULT 0,
  reset_at   BIGINT NOT NULL DEFAULT 0,
  updated_at VARCHAR(64) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_auth_lockout_reset_at
  ON auth_lockout (reset_at ASC);

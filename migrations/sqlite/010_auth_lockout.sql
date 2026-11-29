-- ---------------------------------------------------------------
-- 自动生成文件，请勿手动修改。
-- 来源: migrations/  生成器: scripts/gen-sqlite-migrations.mjs
-- 方言: SQLite / Cloudflare D1
-- ---------------------------------------------------------------
-- ============================================================================
-- 010_auth_lockout.sql · 认证失败计数与退避锁定持久化表（MySQL 8.4 / SQLite / D1 兼容）
-- ============================================================================

CREATE TABLE IF NOT EXISTS auth_lockout (
  lock_key   VARCHAR(128) PRIMARY KEY,
  failures   INT NOT NULL DEFAULT 0,
  lock_until BIGINT NOT NULL DEFAULT 0,
  reset_at   BIGINT NOT NULL DEFAULT 0,
  updated_at VARCHAR(64) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_lockout_reset_at
  ON auth_lockout (reset_at ASC);

-- ---------------------------------------------------------------
-- 自动生成文件，请勿手动修改。
-- 来源: migrations/  生成器: scripts/gen-sqlite-migrations.mjs
-- 方言: SQLite / Cloudflare D1
-- ---------------------------------------------------------------
-- ============================================================================
-- 003_audit_indexes.sql · 补充后台统计、板块信息流与评论计数复合索引（MySQL 8.4 LTS）
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_user_created ON user(created_at);
CREATE INDEX IF NOT EXISTS idx_post_admin_created ON post(parent_id, is_deleted, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_post_pending ON post(status, parent_id, is_deleted, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_post_block_feed ON post(block_id, parent_id, is_deleted, is_archived, status, is_pinned DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_post_parent_live ON post(parent_id, is_deleted, created_at ASC);

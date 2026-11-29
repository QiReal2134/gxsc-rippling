-- ---------------------------------------------------------------
-- 自动生成文件，请勿手动修改。
-- 来源: migrations/  生成器: scripts/gen-sqlite-migrations.mjs
-- 方言: SQLite / Cloudflare D1
-- ---------------------------------------------------------------
-- ============================================================================
-- 011_extra_indexes.sql · 补充高频关联查询索引（MySQL 8.4 / SQLite / D1 兼容）
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_post_like_target ON post_like (target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_follow_following ON follow (following_id);
CREATE INDEX IF NOT EXISTS idx_bookmark_post ON bookmark (post_id);

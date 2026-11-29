-- ============================================================================
-- 011_extra_indexes.sql · 补充高频关联查询索引（MySQL 8.4 / SQLite / D1 兼容）
-- ============================================================================

CREATE INDEX idx_post_like_target ON post_like (target_type, target_id);
CREATE INDEX idx_follow_following ON follow (following_id);
CREATE INDEX idx_bookmark_post ON bookmark (post_id);

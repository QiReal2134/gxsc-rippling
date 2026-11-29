-- ============================================================================
-- 002_indexes.sql · 核心查询索引（MySQL 8.4 LTS）
-- ============================================================================

CREATE INDEX idx_session_user ON session(user_id);
CREATE INDEX idx_session_expires ON session(expires_at);
CREATE INDEX idx_post_feed ON post(parent_id, is_deleted, is_archived, status, created_at DESC);
CREATE INDEX idx_post_block ON post(block_id, is_pinned DESC, created_at DESC);
CREATE INDEX idx_post_pinned ON post(is_pinned, created_at DESC);
CREATE INDEX idx_post_parent ON post(parent_id, created_at ASC);
CREATE INDEX idx_post_author ON post(author_id, created_at DESC);
CREATE INDEX idx_bookmark_user ON bookmark(user_id, created_at DESC);
CREATE INDEX idx_block_member_user ON block_member(user_id);
CREATE INDEX idx_post_vis_user ON post_visibility_allow(user_id);
CREATE INDEX idx_pinned_item_exp ON pinned_item(expires_at, created_at DESC);
CREATE INDEX idx_audit_created ON audit_log(created_at DESC);

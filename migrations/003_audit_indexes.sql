-- ============================================================================
-- 003_audit_indexes.sql · 补充后台统计、板块信息流与评论计数复合索引
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_user_created ON user(created_at);
CREATE INDEX IF NOT EXISTS idx_post_admin_created ON post(parent_id, is_deleted, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_post_pending ON post(created_at DESC)
  WHERE parent_id IS NULL AND is_deleted = 0 AND status = 'pending';
CREATE INDEX IF NOT EXISTS idx_post_block_feed ON post(block_id, parent_id, is_deleted, is_archived, status, is_pinned DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_post_parent_live ON post(parent_id, is_deleted, created_at ASC);

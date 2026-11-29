-- ---------------------------------------------------------------
-- 自动生成文件，请勿手动修改。
-- 来源: migrations/  生成器: scripts/gen-sqlite-migrations.mjs
-- 方言: SQLite / Cloudflare D1
-- ---------------------------------------------------------------
-- 删除“重大事件”版块并将“讨论帖”重命名为“讨论”（兼顾存量外键安全）
INSERT OR IGNORE INTO block (id, slug, name, description, is_anonymous, sort_order, created_at)
SELECT 'b_discussion', 'discussion', '讨论', '学习交流、校园生活与自由讨论', 0, 1, '2026-01-01T00:00:00.000Z'

WHERE EXISTS (SELECT 1 FROM block WHERE id = 'b_event' OR slug = 'event')
  AND NOT EXISTS (SELECT 1 FROM block WHERE id = 'b_discussion' OR slug = 'discussion');

UPDATE block
SET name = '讨论'
WHERE id = 'b_discussion' OR slug = 'discussion';

UPDATE post
SET block_id = (SELECT id FROM block WHERE id = 'b_discussion' OR slug = 'discussion' LIMIT 1)
WHERE block_id IN (SELECT id FROM block WHERE id = 'b_event' OR slug = 'event');

DELETE FROM block
WHERE id = 'b_event' OR slug = 'event';

UPDATE block
SET sort_order = 2
WHERE id = 'b_confession' OR slug = 'confession';

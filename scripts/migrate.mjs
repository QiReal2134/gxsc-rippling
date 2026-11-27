import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeD1Database, applyMigrations } from '../src/db/node-d1.js';
import { ensureSeeded } from '../src/db/seed.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = process.env.SQLITE_PATH || path.join(ROOT, '.data', 'rippling.sqlite');

const db = new NodeD1Database(dbPath);
try {
  const applied = applyMigrations(db, path.join(ROOT, 'migrations'));
  const seeded = await ensureSeeded(db);
  console.log(`[db:migrate] 已应用迁移: ${applied.join(', ') || '无新增'} | 初始化种子数据: ${seeded ? '已写入' : '已存在'} (${dbPath})`);
} finally {
  db.close();
}

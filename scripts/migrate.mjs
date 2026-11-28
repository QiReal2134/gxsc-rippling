import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeD1Database, applyMigrations } from '../src/db/node-d1.js';
import { ensureSeeded } from '../src/db/seed.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = process.env.SQLITE_PATH || path.join(ROOT, '.data', 'rippling.sqlite');
const forceSeed = process.argv.includes('--force-seed') || process.env.FORCE_SEED === 'true';
const isProd = process.env.NODE_ENV === 'production';
const skipSeed = process.argv.includes('--no-seed') || process.env.AUTO_SEED === 'false' || (isProd && !forceSeed);

const db = new NodeD1Database(dbPath);
try {
  const applied = applyMigrations(db, path.join(ROOT, 'migrations'));
  const seeded = skipSeed ? false : await ensureSeeded(db, { force: forceSeed });
  const seedMsg = skipSeed
    ? (isProd && !forceSeed ? '已跳过 (NODE_ENV=production)' : '已跳过 (AUTO_SEED=false)')
    : (seeded ? '已写入' : '已存在');
  console.log(`[db:migrate] 已应用迁移: ${applied.join(', ') || '无新增'} | 初始化种子数据: ${seedMsg} (${dbPath})`);
} finally {
  db.close();
}

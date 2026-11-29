import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureSeeded } from '../src/db/seed.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const forceSeed = process.argv.includes('--force-seed') || process.env.FORCE_SEED === 'true';
const isProd = process.env.NODE_ENV === 'production';
const skipSeed = process.argv.includes('--no-seed') || process.env.AUTO_SEED === 'false' || (isProd && !forceSeed);
const useSqlite = process.env.DB_DRIVER === 'sqlite' || Boolean(process.env.SQLITE_PATH);

let db;
let applied = [];
let targetLabel = '';

if (useSqlite) {
  const { NodeD1Database, applyMigrations } = await import('../src/db/node-d1.js');
  const rawSqlitePath = process.env.SQLITE_PATH || '.data/rippling.sqlite';
  const sqlitePath = rawSqlitePath === ':memory:' ? ':memory:' : path.resolve(ROOT, rawSqlitePath);
  db = new NodeD1Database(sqlitePath);
  targetLabel = `SQLite: ${sqlitePath}`;
  try {
    applied = applyMigrations(db, path.join(ROOT, 'migrations'));
    const seeded = skipSeed ? false : await ensureSeeded(db, { force: forceSeed });
    const seedMsg = skipSeed
      ? (isProd && !forceSeed ? '已跳过 (NODE_ENV=production)' : '已跳过 (AUTO_SEED=false)')
      : (seeded ? '已写入' : '已存在');
    console.log(`[db:migrate] 已应用迁移: ${applied.join(', ') || '无新增'} | 初始化种子数据: ${seedMsg} (${targetLabel})`);
  } finally {
    await db.close();
  }
} else {
  const {
    MySQLD1Database,
    applyMysqlMigrations,
    ensureMysqlDatabaseExists,
    resolveMysqlConfig,
  } = await import('../src/db/mysql-d1.js');
  const mysqlConfig = resolveMysqlConfig();
  await ensureMysqlDatabaseExists(mysqlConfig);
  db = new MySQLD1Database(mysqlConfig);
  const targetDesc = mysqlConfig.uri ? 'MYSQL_URL' : `${mysqlConfig.host}:${mysqlConfig.port}/${mysqlConfig.database}`;
  targetLabel = `MySQL 8.4: ${targetDesc}`;
  try {
    applied = await applyMysqlMigrations(db, path.join(ROOT, 'migrations'));
    const seeded = skipSeed ? false : await ensureSeeded(db, { force: forceSeed });
    const seedMsg = skipSeed
      ? (isProd && !forceSeed ? '已跳过 (NODE_ENV=production)' : '已跳过 (AUTO_SEED=false)')
      : (seeded ? '已写入' : '已存在');
    console.log(`[db:migrate] 已应用迁移: ${applied.join(', ') || '无新增'} | 初始化种子数据: ${seedMsg} (${targetLabel})`);
  } finally {
    await db.close();
  }
}

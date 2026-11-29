#!/usr/bin/env node
/* ==========================================================================
   gen-sqlite-migrations.mjs · 由 MySQL 方言迁移生成 SQLite / D1 方言迁移
   --------------------------------------------------------------------------
   migrations/*.sql 使用 MySQL 8.4 方言书写，本地 Node 运行时通过
   translateMysqlToSqlite() 在内存中转译；但 `wrangler d1 migrations apply`
   不做任何转译，会原样执行 SQL —— ENGINE=InnoDB / FROM DUAL / INSERT IGNORE
   直接语法报错，远程 D1 建表失败。

   本脚本把转译结果落盘到 migrations/sqlite/，供 wrangler 使用。
   wrangler.worker.jsonc 的 d1_databases[].migrations_dir 指向该目录。

   用法：
     node scripts/gen-sqlite-migrations.mjs          重新生成
     node scripts/gen-sqlite-migrations.mjs --check  仅校验是否过期（CI / npm run check 用）
   ========================================================================== */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { translateMysqlToSqlite } from '../src/db/sql-compat.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SRC_DIR = path.join(ROOT, 'migrations');
export const OUT_DIR = path.join(SRC_DIR, 'sqlite');

const HEADER = [
  '-- ---------------------------------------------------------------',
  '-- 自动生成文件，请勿手动修改。',
  '-- 来源: migrations/  生成器: scripts/gen-sqlite-migrations.mjs',
  '-- 方言: SQLite / Cloudflare D1',
  '-- ---------------------------------------------------------------',
  '',
].join('\n');

/* SQLite 支持 CREATE [UNIQUE] INDEX IF NOT EXISTS。
   DDL 中途失败后重跑不会因索引重名而永久卡死（对应迁移幂等性问题）。 */
function makeIdempotent(sql) {
  return sql.replace(
    /\bCREATE\s+(UNIQUE\s+)?INDEX\s+(?!IF\s+NOT\s+EXISTS\b)/gi,
    (_m, uniq) => `CREATE ${uniq || ''}INDEX IF NOT EXISTS `
  );
}

export function buildMigration(file) {
  const raw = fs.readFileSync(path.join(SRC_DIR, file), 'utf8');
  const translated = makeIdempotent(translateMysqlToSqlite(raw));
  return `${HEADER}${translated.replace(/\r\n/g, '\n').trimEnd()}\n`;
}

export function listSourceMigrations() {
  return fs
    .readdirSync(SRC_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

/** 返回与源迁移不同步的生成文件列表（含应删除的残留文件） */
export function collectStale() {
  const files = listSourceMigrations();
  const stale = [];
  for (const file of files) {
    const target = path.join(OUT_DIR, file);
    const actual = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
    if (actual !== buildMigration(file)) stale.push(file);
  }
  const orphans = fs.existsSync(OUT_DIR)
    ? fs
        .readdirSync(OUT_DIR)
        .filter((f) => f.endsWith('.sql') && !files.includes(f))
    : [];
  return { stale, orphans, files };
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const { files, stale, orphans } = collectStale();

  if (!files.length) {
    console.error('migrations/ 下没有找到 .sql 文件');
    process.exit(1);
  }

  if (checkOnly) {
    if (stale.length || orphans.length) {
      console.error('migrations/sqlite/ 已过期，请执行 npm run db:gen-sqlite');
      for (const f of stale) console.error(`  需要重新生成: ${f}`);
      for (const f of orphans) console.error(`  需要删除: ${f}`);
      process.exit(1);
    }
    console.log(`[migrations] migrations/sqlite/ 已是最新（${files.length} 个文件）`);
    return;
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const file of files) {
    fs.writeFileSync(path.join(OUT_DIR, file), buildMigration(file), 'utf8');
  }
  for (const f of orphans) fs.unlinkSync(path.join(OUT_DIR, f));

  console.log(`已生成 ${files.length} 个 SQLite 迁移到 migrations/sqlite/`);
  console.log(stale.length ? `   更新: ${stale.join(', ')}` : '   内容无变化');
  if (orphans.length) console.log(`   清理: ${orphans.join(', ')}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

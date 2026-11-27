/* ==========================================================================
   Node D1 Adapter · 基于 Node 24 内置 node:sqlite 完整模拟 Cloudflare D1 API
   支持 db.prepare(sql).bind(...).first() / .all() / .run() / .batch() 与 db.exec(sql)
   ========================================================================== */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function stripLeadingSqlComments(sql) {
  let s = String(sql || '');
  while (true) {
    s = s.trimStart();
    if (s.startsWith('--')) {
      const nl = s.indexOf('\n');
      s = nl === -1 ? '' : s.slice(nl + 1);
    } else if (s.startsWith('/*')) {
      const end = s.indexOf('*/');
      s = end === -1 ? '' : s.slice(end + 2);
    } else {
      break;
    }
  }
  return s;
}

function isQueryStatement(stmt, sql) {
  if (typeof stmt.columns === 'function') {
    try {
      return stmt.columns().length > 0;
    } catch {}
  }
  const clean = stripLeadingSqlComments(sql);
  if (/\bRETURNING\b/i.test(clean)) return true;
  return /^(SELECT|PRAGMA)\b/i.test(clean);
}

class D1PreparedStatement {
  constructor(sqlite, sql, params = []) {
    this.sqlite = sqlite;
    this.sql = sql;
    this.params = params;
  }

  bind(...values) {
    const normalized = values.map((v, idx) => {
      if (v === undefined) {
        throw new TypeError(`D1_TYPE_ERROR: Type 'undefined' not supported for bind parameter #${idx + 1}`);
      }
      if (typeof v === 'boolean') return v ? 1 : 0;
      return v;
    });
    return new D1PreparedStatement(this.sqlite, this.sql, normalized);
  }

  async first(colName) {
    const stmt = this.sqlite.prepare(this.sql);
    const row = stmt.get(...this.params) ?? null;
    if (!row) return null;
    if (colName !== undefined) {
      if (!(colName in row)) {
        throw new Error(`D1_COLUMN_NOTFOUND: Column '${colName}' not found`);
      }
      return row[colName];
    }
    return row;
  }

  async all() {
    const stmt = this.sqlite.prepare(this.sql);
    const results = stmt.all(...this.params);
    return { success: true, results, meta: { changes: 0, last_row_id: 0 } };
  }

  async run() {
    const stmt = this.sqlite.prepare(this.sql);
    const info = stmt.run(...this.params);
    return {
      success: true,
      results: [],
      meta: {
        changes: Number(info.changes || 0),
        last_row_id: Number(info.lastInsertRowid || 0)
      }
    };
  }
}

export class NodeD1Database {
  constructor(dbFilePath) {
    if (dbFilePath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbFilePath), { recursive: true });
    }
    this.sqlite = new DatabaseSync(dbFilePath);
    this.sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  }

  prepare(sql) {
    return new D1PreparedStatement(this.sqlite, sql);
  }

  async batch(statements) {
    const out = [];
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      for (const st of statements) {
        const stmt = this.sqlite.prepare(st.sql);
        if (isQueryStatement(stmt, st.sql)) {
          const results = stmt.all(...st.params);
          out.push({ success: true, results, meta: { changes: 0, last_row_id: 0 } });
        } else {
          const info = stmt.run(...st.params);
          out.push({
            success: true,
            results: [],
            meta: {
              changes: Number(info.changes || 0),
              last_row_id: Number(info.lastInsertRowid || 0)
            }
          });
        }
      }
      this.sqlite.exec('COMMIT');
      return out;
    } catch (e) {
      try { this.sqlite.exec('ROLLBACK'); } catch {}
      throw e;
    }
  }

  async exec(sql) {
    this.sqlite.exec(sql);
    return { count: 1 };
  }

  close() {
    this.sqlite.close();
  }
}

export function applyMigrations(d1, migrationsDir) {
  d1.sqlite.exec(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       name TEXT PRIMARY KEY,
       applied_at TEXT NOT NULL
     )`
  );
  const existingRows = d1.sqlite.prepare('SELECT name FROM schema_migrations').all();
  const appliedSet = new Set(existingRows.map((r) => r.name));

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const newlyApplied = [];
  for (const file of files) {
    if (appliedSet.has(file)) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    d1.sqlite.exec('BEGIN IMMEDIATE');
    try {
      d1.sqlite.exec(sql);
      d1.sqlite
        .prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)')
        .run(file, new Date().toISOString());
      d1.sqlite.exec('COMMIT');
      newlyApplied.push(file);
    } catch (e) {
      try { d1.sqlite.exec('ROLLBACK'); } catch {}
      throw e;
    }
  }
  return newlyApplied;
}

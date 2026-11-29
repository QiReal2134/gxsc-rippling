/* ==========================================================================
   MySQL D1 Adapter · 基于 mysql2/promise 适配 Cloudflare D1 API（MySQL 8.4 LTS）
   支持 db.prepare(sql).bind(...).first() / .all() / .run() / .batch() 与 db.exec(sql)
   ========================================================================== */

import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';

function stripLeadingSqlComments(sql) {
  let s = String(sql || '');
  while (s.length > 0) {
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

function isQueryStatement(sql) {
  const clean = stripLeadingSqlComments(sql);
  return /^(SELECT|WITH|SHOW|DESCRIBE|EXPLAIN)\b/i.test(clean);
}

export function resolveMysqlConfig(options = {}, env = process.env) {
  const uri = options.mysqlUrl ?? env.MYSQL_URL ?? env.DATABASE_URL ?? '';
  if (uri) {
    return {
      uri,
      waitForConnections: true,
      connectionLimit: Number(options.connectionLimit ?? env.MYSQL_POOL_SIZE ?? 10) || 10,
      queueLimit: 0,
      charset: 'utf8mb4',
      timezone: 'Z',
      enableKeepAlive: true,
      keepAliveInitialDelay: 10000,
      multipleStatements: false,
    };
  }
  return {
    host: options.host ?? env.MYSQL_HOST ?? '127.0.0.1',
    port: Number(options.port ?? env.MYSQL_PORT ?? 3306) || 3306,
    user: options.user ?? env.MYSQL_USER ?? 'root',
    password: options.password ?? env.MYSQL_PASSWORD ?? '',
    database: options.database ?? env.MYSQL_DATABASE ?? 'rippling',
    waitForConnections: true,
    connectionLimit: Number(options.connectionLimit ?? env.MYSQL_POOL_SIZE ?? 10) || 10,
    queueLimit: 0,
    charset: 'utf8mb4',
    timezone: 'Z',
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    multipleStatements: false,
  };
}

class MySQLD1PreparedStatement {
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...values) {
    const normalized = values.map((v, idx) => {
      if (v === undefined) {
        throw new TypeError(`D1_TYPE_ERROR: Type 'undefined' not supported for bind parameter #${idx + 1}`);
      }
      if (typeof v === 'number' && !Number.isFinite(v)) {
        throw new TypeError(`D1_TYPE_ERROR: Non-finite number not supported for bind parameter #${idx + 1}`);
      }
      if (typeof v === 'boolean') return v ? 1 : 0;
      return v;
    });
    return new MySQLD1PreparedStatement(this.db, this.sql, normalized);
  }

  async first(colName) {
    const [rows] = await this.db.pool.execute(this.sql, this.params);
    const row = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
    if (!row) return null;
    if (colName !== undefined) {
      if (!Object.hasOwn(row, colName)) {
        throw new Error(`D1_COLUMN_NOTFOUND: Column '${colName}' not found`);
      }
      return row[colName];
    }
    return row;
  }

  async all() {
    const [rows] = await this.db.pool.execute(this.sql, this.params);
    const results = Array.isArray(rows) ? rows : [];
    return { success: true, results, meta: { changes: 0, last_row_id: 0 } };
  }

  async run() {
    const [result] = await this.db.pool.execute(this.sql, this.params);
    return {
      success: true,
      results: [],
      meta: {
        changes: Number(result?.affectedRows || 0),
        last_row_id: Number(result?.insertId || 0),
      },
    };
  }
}

export class MySQLD1Database {
  constructor(configOrPool = {}) {
    this.dialect = 'mysql';
    this._closed = false;
    if (configOrPool && typeof configOrPool.getConnection === 'function' && typeof configOrPool.execute === 'function') {
      this.pool = configOrPool;
      this.config = {};
      this._ownsPool = false;
    } else {
      this.config = resolveMysqlConfig(configOrPool);
      this.pool = mysql.createPool(this.config);
      this._ownsPool = true;
    }
  }

  prepare(sql) {
    return new MySQLD1PreparedStatement(this, sql);
  }

  async batch(statements) {
    if (!Array.isArray(statements) || statements.length === 0) return [];
    const conn = await this.pool.getConnection();
    const out = [];
    try {
      await conn.beginTransaction();
      for (const st of statements) {
        if (isQueryStatement(st.sql)) {
          const [rows] = await conn.execute(st.sql, st.params);
          out.push({
            success: true,
            results: Array.isArray(rows) ? rows : [],
            meta: { changes: 0, last_row_id: 0 },
          });
        } else {
          const [result] = await conn.execute(st.sql, st.params);
          out.push({
            success: true,
            results: [],
            meta: {
              changes: Number(result?.affectedRows || 0),
              last_row_id: Number(result?.insertId || 0),
            },
          });
        }
      }
      await conn.commit();
      return out;
    } catch (e) {
      try { await conn.rollback(); } catch {}
      throw e;
    } finally {
      conn.release();
    }
  }

  async exec(sql) {
    const conn = await this.pool.getConnection();
    try {
      const statements = splitSqlStatements(sql);
      for (const stmt of statements) {
        await conn.query(stmt);
      }
      return { count: statements.length || 1 };
    } finally {
      conn.release();
    }
  }

  async close() {
    if (this._closed) return;
    this._closed = true;
    if (this.pool && typeof this.pool.end === 'function') {
      await this.pool.end();
    }
  }
}

export function splitSqlStatements(sql) {
  const statements = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inLineComment = false;
  let inBlockComment = false;

  const src = String(sql || '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    const next = src[i + 1];

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      current += ch;
      continue;
    }
    if (inBlockComment) {
      current += ch;
      if (ch === '*' && next === '/') {
        current += next;
        i += 1;
        inBlockComment = false;
      }
      continue;
    }
    if (!inSingle && !inDouble && !inBacktick) {
      if (ch === '-' && next === '-') {
        inLineComment = true;
        current += ch;
        continue;
      }
      if (ch === '/' && next === '*') {
        inBlockComment = true;
        current += ch;
        continue;
      }
    }

    if (ch === '\\' && (inSingle || inDouble)) {
      current += `${ch}${next || ''}`;
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble && !inBacktick) {
      if (inSingle && next === "'") {
        current += "''";
        i += 1;
        continue;
      }
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle && !inBacktick) {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (ch === '`' && !inSingle && !inDouble) {
      inBacktick = !inBacktick;
      current += ch;
      continue;
    }

    if (ch === ';' && !inSingle && !inDouble && !inBacktick) {
      const trimmed = stripLeadingSqlComments(current).trim();
      if (trimmed) statements.push(trimmed);
      current = '';
      continue;
    }
    current += ch;
  }

  const tail = stripLeadingSqlComments(current).trim();
  if (tail) statements.push(tail);
  return statements;
}

export async function ensureMysqlDatabaseExists(config = {}) {
  if (config.uri || !config.database) return;
  const { database, ...connConfig } = config;
  const conn = await mysql.createConnection({ ...connConfig, multipleStatements: false });
  try {
    const safeDb = String(database).replace(/`/g, '``');
    await conn.query(
      `CREATE DATABASE IF NOT EXISTS \`${safeDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await conn.end();
  }
}

export async function applyMysqlMigrations(db, migrationsDir) {
  const lockConn = db.pool && typeof db.pool.getConnection === 'function'
    ? await db.pool.getConnection()
    : null;
  if (lockConn) {
    const [lockRows] = await lockConn.query("SELECT GET_LOCK('gxsc_migrations', 30) AS acquired");
    const acquired = Array.isArray(lockRows) ? Number(lockRows[0]?.acquired) : 0;
    if (acquired !== 1) {
      lockConn.release();
      throw new Error('Failed to acquire MySQL migration advisory lock: gxsc_migrations');
    }
  }

  try {
    await db.exec(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         name VARCHAR(255) PRIMARY KEY,
         applied_at VARCHAR(64) NOT NULL
       ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );
    const existing = await db.prepare('SELECT name FROM schema_migrations').all();
    const appliedSet = new Set((existing.results || []).map((r) => r.name));

    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    const newlyApplied = [];
    for (const file of files) {
      if (appliedSet.has(file)) continue;
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      await db.exec(sql);
      await db
        .prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)')
        .bind(file, new Date().toISOString())
        .run();
      newlyApplied.push(file);
    }
    return newlyApplied;
  } finally {
    if (lockConn) {
      try {
        await lockConn.query("SELECT RELEASE_LOCK('gxsc_migrations')");
      } catch {}
      lockConn.release();
    }
  }
}

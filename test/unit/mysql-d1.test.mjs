import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MySQLD1Database,
  applyMysqlMigrations,
  resolveMysqlConfig,
  splitSqlStatements
} from '../../src/db/mysql-d1.js';
import { isUniqueConstraintError } from '../../src/shared/http.js';

function createMockPool() {
  const executed = [];
  const queried = [];
  const txState = [];

  const mockConn = {
    async beginTransaction() {
      txState.push('BEGIN');
    },
    async commit() {
      txState.push('COMMIT');
    },
    async rollback() {
      txState.push('ROLLBACK');
    },
    release() {
      txState.push('RELEASE');
    },
    async execute(sql, params) {
      executed.push({ sql, params });
      if (/THROW_ERR/.test(sql)) {
        throw new Error('Mock execution error');
      }
      if (/^SELECT/i.test(sql.trim())) {
        return [[{ id: '1', name: 'ok' }]];
      }
      return [{ affectedRows: 2, insertId: 9 }];
    },
    async query(sql) {
      queried.push(sql);
      return [[]];
    }
  };

  const pool = {
    executed,
    queried,
    txState,
    async getConnection() {
      return mockConn;
    },
    async execute(sql, params) {
      return mockConn.execute(sql, params);
    },
    async end() {
      txState.push('END');
    }
  };

  return pool;
}

describe('db/mysql-d1.js', () => {
  it('resolves MySQL config from options and environment variables', () => {
    const cfg = resolveMysqlConfig(
      {},
      { MYSQL_HOST: 'db.local', MYSQL_PORT: '3307', MYSQL_USER: 'app', MYSQL_PASSWORD: 'secret', MYSQL_DATABASE: 'campus', MYSQL_POOL_SIZE: '20' }
    );
    assert.equal(cfg.host, 'db.local');
    assert.equal(cfg.port, 3307);
    assert.equal(cfg.user, 'app');
    assert.equal(cfg.password, 'secret');
    assert.equal(cfg.database, 'campus');
    assert.equal(cfg.connectionLimit, 20);
    assert.equal(cfg.charset, 'utf8mb4');

    const uriCfg = resolveMysqlConfig({}, { MYSQL_URL: 'mysql://u:p@host:3306/db' });
    assert.equal(uriCfg.uri, 'mysql://u:p@host:3306/db');
  });

  it('splits multi-statement SQL scripts cleanly while respecting strings and comments', () => {
    const sql = `
      -- comment with ; semicolon
      CREATE TABLE t (id VARCHAR(64), note VARCHAR(64) DEFAULT 'a;b');
      /* block ; comment */
      INSERT INTO t VALUES ('1', 'hello;world');
    `;
    const stmts = splitSqlStatements(sql);
    assert.equal(stmts.length, 2);
    assert.match(stmts[0], /^CREATE TABLE t/);
    assert.match(stmts[1], /^INSERT INTO t/);
  });

  it('supports prepare, bind, first, all, run, batch, exec, and close on MySQLD1Database', async () => {
    const pool = createMockPool();
    const db = new MySQLD1Database(pool);

    const row = await db.prepare('SELECT id, name FROM user WHERE id = ?').bind('1').first();
    assert.deepEqual(row, { id: '1', name: 'ok' });

    const nameVal = await db.prepare('SELECT id, name FROM user WHERE id = ?').bind('1').first('name');
    assert.equal(nameVal, 'ok');

    const allRes = await db.prepare('SELECT id, name FROM user').all();
    assert.equal(allRes.success, true);
    assert.equal(allRes.results.length, 1);

    const runRes = await db.prepare('UPDATE user SET is_banned = ? WHERE id = ?').bind(true, '1').run();
    assert.equal(runRes.meta.changes, 2);
    assert.equal(runRes.meta.last_row_id, 9);
    assert.equal(pool.executed.at(-1).params[0], 1);

    const batchRes = await db.batch([
      db.prepare('INSERT INTO user (id) VALUES (?)').bind('2'),
      db.prepare('SELECT id FROM user WHERE id = ?').bind('2')
    ]);
    assert.equal(batchRes.length, 2);
    assert.equal(batchRes[0].meta.changes, 2);
    assert.equal(batchRes[1].results.length, 1);
    assert.deepEqual(pool.txState.slice(0, 3), ['BEGIN', 'COMMIT', 'RELEASE']);

    await assert.rejects(
      () => db.batch([db.prepare('THROW_ERR')]),
      /Mock execution error/
    );
    assert.ok(pool.txState.includes('ROLLBACK'));

    await db.exec('CREATE TABLE a (id INT); CREATE TABLE b (id INT);');
    assert.equal(pool.queried.length, 2);

    await db.close();
    assert.ok(pool.txState.includes('END'));
  });

  it('detects MySQL duplicate entry errors in isUniqueConstraintError', () => {
    const err1 = Object.assign(new Error("Duplicate entry '20240001' for key 'user.student_id'"), {
      code: 'ER_DUP_ENTRY',
      errno: 1062
    });
    assert.equal(isUniqueConstraintError(err1), true);
    assert.equal(isUniqueConstraintError(new Error('Duplicate entry foo')), true);
    assert.equal(isUniqueConstraintError(new Error('Column cannot be null')), false);
  });

  it('applies SQL migrations idempotently via applyMysqlMigrations', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gxsc-mysql-mig-'));
    try {
      fs.writeFileSync(path.join(tmpDir, '001_init.sql'), 'CREATE TABLE t1 (id INT PRIMARY KEY);', 'utf8');
      fs.writeFileSync(path.join(tmpDir, '002_idx.sql'), 'CREATE INDEX idx_t1 ON t1(id);', 'utf8');

      const appliedRows = [];
      const execSqls = [];
      const fakeDb = {
        async exec(sql) {
          execSqls.push(sql);
          return { count: 1 };
        },
        prepare(sql) {
          return {
            bind(...params) {
              return {
                async run() {
                  if (sql.startsWith('INSERT INTO schema_migrations')) {
                    appliedRows.push({ name: params[0], applied_at: params[1] });
                  }
                  return { success: true, meta: { changes: 1, last_row_id: 0 } };
                }
              };
            },
            async all() {
              return { success: true, results: appliedRows.map((r) => ({ name: r.name })) };
            }
          };
        }
      };

      const first = await applyMysqlMigrations(fakeDb, tmpDir);
      assert.deepEqual(first, ['001_init.sql', '002_idx.sql']);
      const second = await applyMysqlMigrations(fakeDb, tmpDir);
      assert.deepEqual(second, []);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

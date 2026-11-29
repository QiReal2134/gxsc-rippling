/* ==========================================================================
   Unit Tests · CDN Config, Node D1 Adapter & HTTP Audit/Lockout Helpers
   ========================================================================== */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CDN_PRESETS,
  buildCspHeader,
  getStaticCachePolicy,
  parseCdnDomains,
  resolveCdnConfig
} from '../../src/shared/cdn.js';
import { NodeD1Database, applyMigrations } from '../../src/db/node-d1.js';
import { translateMysqlToSqlite, wrapD1WithMysqlCompat } from '../../src/db/sql-compat.js';
import { getSiteConfigRow, saveSiteConfig } from '../../src/db/config.js';
import { awardUserExp } from '../../src/shared/levels.js';
import {
  checkAccountLockout,
  cleanupExpiredSessions,
  clearAuthFailure,
  getClientIp,
  recordAuthFailure,
  writeAudit
} from '../../src/shared/http.js';

describe('cdn.js', () => {
  it('parses valid CDN domains, deduplicates origins/hosts, and ignores invalid entries', () => {
    const res = parseCdnDomains('cdn.example.com, https://cdn.example.com/assets, http://static.test:8080, ftp://bad.test, ://invalid');
    assert.deepEqual(res.origins, ['https://cdn.example.com', 'http://static.test:8080']);
    assert.deepEqual(res.hosts, ['cdn.example.com', 'static.test:8080']);
  });

  it('resolves CDN config presets, custom IP headers, and clamps TTLs', () => {
    const cfg = resolveCdnConfig({
      CDN_PROVIDER: 'aliyun',
      CDN_IP_HEADER: 'X-Custom_IP!',
      CDN_DOMAIN: 'cdn.campus.edu.cn',
      CDN_STATIC_TTL: '999999999',
      CDN_VENDOR_TTL: '-10'
    });
    assert.equal(cfg.provider, 'aliyun');
    assert.equal(cfg.label, CDN_PRESETS.aliyun.label);
    assert.equal(cfg.enabled, true);
    assert.deepEqual(cfg.ipHeaders, ['x-customip', 'ali-cdn-real-ip', 'x-forwarded-for', 'x-real-ip']);
    assert.equal(cfg.staticTtl, 31_536_000);
    assert.equal(cfg.vendorTtl, 604800);

    // Idempotent when passed an already-resolved config
    assert.equal(resolveCdnConfig(cfg), cfg);

    // Unknown provider falls back to none
    const fallback = resolveCdnConfig({ CDN_PROVIDER: 'unknown_vendor' });
    assert.equal(fallback.provider, 'none');
    assert.equal(fallback.enabled, false);
  });

  it('builds CSP header with extra CDN origins and computes static cache policies', () => {
    const csp = buildCspHeader(['https://cdn.example.com']);
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self' 'sha256-[^']+' .*https:\/\/cdn\.example\.com/);
    assert.equal(csp.includes("'unsafe-inline'"), true); // only in style-src
    const scriptDirective = csp.split(';').find((d) => d.trim().startsWith('script-src')) || '';
    assert.equal(scriptDirective.includes("'unsafe-inline'"), false);
    assert.equal(scriptDirective.includes("'unsafe-eval'"), false);
    assert.match(csp, /object-src 'none'/);

    const cfg = resolveCdnConfig({ CDN_STATIC_TTL: '120', CDN_VENDOR_TTL: '86400' });
    assert.deepEqual(getStaticCachePolicy('/vendor/vue.global.prod.js', cfg), {
      cacheControl: 'public, max-age=86400, stale-while-revalidate=86400',
      cdnCacheControl: 'public, max-age=86400'
    });
    assert.deepEqual(getStaticCachePolicy('/ds.css', cfg), {
      cacheControl: 'public, max-age=120, must-revalidate',
      cdnCacheControl: 'public, max-age=120, stale-while-revalidate=60'
    });
    assert.deepEqual(getStaticCachePolicy('/index.html', cfg), {
      cacheControl: 'no-cache',
      cdnCacheControl: 'no-store'
    });
  });
});

describe('db/node-d1.js', () => {
  it('supports prepare, bind, first, all, run, batch, and exec on :memory:', async () => {
    const db = new NodeD1Database(':memory:');
    await db.exec('CREATE TABLE items (id TEXT PRIMARY KEY, name TEXT, active INTEGER);');

    const ins = await db
      .prepare('INSERT INTO items (id, name, active) VALUES (?, ?, ?)')
      .bind('i1', 'Alpha', true)
      .run();
    assert.equal(ins.success, true);
    assert.equal(ins.meta.changes, 1);

    const row = await db.prepare('SELECT id, name, active FROM items WHERE id = ?').bind('i1').first();
    assert.deepEqual({ ...row }, { id: 'i1', name: 'Alpha', active: 1 });

    const nameOnly = await db.prepare('SELECT name FROM items WHERE id = ?').bind('i1').first('name');
    assert.equal(nameOnly, 'Alpha');

    await assert.rejects(
      () => db.prepare('SELECT name FROM items WHERE id = ?').bind('i1').first('missing_col'),
      /D1_COLUMN_NOTFOUND/
    );

    const batchRes = await db.batch([
      db.prepare('INSERT INTO items (id, name, active) VALUES (?, ?, ?)').bind('i2', 'Beta', false),
      db.prepare('SELECT id, name, active FROM items ORDER BY id ASC')
    ]);
    assert.equal(batchRes.length, 2);
    assert.equal(batchRes[0].meta.changes, 1);
    assert.equal(batchRes[1].results.length, 2);
  });

  it('rejects undefined and non-finite numbers in bind()', () => {
    const db = new NodeD1Database(':memory:');
    assert.throws(() => db.prepare('SELECT ?').bind(undefined), /D1_TYPE_ERROR/);
    assert.throws(() => db.prepare('SELECT ?').bind(Number.NaN), /D1_TYPE_ERROR/);
    assert.throws(() => db.prepare('SELECT ?').bind(Infinity), /D1_TYPE_ERROR/);
    db.close();
    db.close(); // idempotent close
  });

  it('checkpoints WAL to disk on close(), merges concurrent site_config patches, awards EXP atomically, and migrates legacy event block safely', async () => {
    const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rippling-persist-'));
    const dbFile = path.join(tmpDir, 'test.sqlite');
    const db = new NodeD1Database(dbFile);
    try {
      // Simulate a pre-009 database containing only b_event and a post referencing it
      const pre009Dir = path.join(tmpDir, 'migrations-pre009');
      fs.mkdirSync(pre009Dir, { recursive: true });
      for (const f of fs.readdirSync(migrationsDir).filter((n) => n.endsWith('.sql') && !n.startsWith('009_'))) {
        fs.copyFileSync(path.join(migrationsDir, f), path.join(pre009Dir, f));
      }
      applyMigrations(db, pre009Dir);

      const now = '2026-11-28T00:00:00.000Z';
      await db
        .prepare(
          `INSERT INTO user (id, student_id, email, name, password_hash, role, level, exp, name_color, permissions, created_at, updated_at)
           VALUES ('u1', '20260001', '20260001@rippling.local', '测试同学', 'hash', 'user', 1, 40, '#8A5A00', '31', ?, ?)`
        )
        .bind(now, now)
        .run();
      await db
        .prepare("INSERT INTO block (id, slug, name, description, is_anonymous, sort_order, created_at) VALUES ('b_event', 'event', '重大事件', '', 0, 1, ?)")
        .bind(now)
        .run();
      await db
        .prepare(
          `INSERT INTO post (id, author_id, block_id, title, content, status, created_at, updated_at)
           VALUES ('123456789012', 'u1', 'b_event', '旧事件帖', '测试外键安全迁移', 'published', ?, ?)`
        )
        .bind(now, now)
        .run();

      // Apply 009 migration on top of legacy data with foreign_keys = ON
      const newlyApplied = applyMigrations(db, migrationsDir);
      assert.deepEqual(newlyApplied, ['009_remove_event_rename_discussion.sql']);
      const migratedPost = await db.prepare('SELECT block_id FROM post WHERE id = ?').bind('123456789012').first();
      assert.equal(migratedPost.block_id, 'b_discussion');

      // Concurrent awardUserExp calls must accumulate all EXP without lost updates
      await Promise.all([
        awardUserExp(db, 'u1', 5),
        awardUserExp(db, 'u1', 10),
        awardUserExp(db, 'u1', 5)
      ]);
      const uAfter = await db.prepare('SELECT exp, level, name_color FROM user WHERE id = ?').bind('u1').first();
      assert.equal(uAfter.exp, 60);
      assert.equal(uAfter.level, 2);
      assert.equal(uAfter.name_color, '#008858');

      // Concurrent partial saveSiteConfig calls must preserve independent fields via json_patch
      await saveSiteConfig(db, { siteName: '初始名', siteTheme: 'light', loginWall: 'none' }, true);
      await Promise.all([
        saveSiteConfig(db, { siteName: '并发站名更新', recommendWeights: { like: 9 } }, true),
        saveSiteConfig(db, { siteTheme: 'dark', recommendWeights: { comment: 7 } }, true)
      ]);
      const finalCfg = await getSiteConfigRow(db);
      assert.equal(finalCfg.config.siteName, '并发站名更新');
      assert.equal(finalCfg.config.siteTheme, 'dark');
      assert.equal(finalCfg.config.recommendWeights.like, 9);
      assert.equal(finalCfg.config.recommendWeights.comment, 7);

      // Closing file-backed DB checkpoints WAL and is safe to call repeatedly
      db.close();
      db.close();

      // Reopen and verify persisted data survived cleanly in main SQLite file
      const reopened = new NodeD1Database(dbFile);
      try {
        const checkCfg = await getSiteConfigRow(reopened);
        assert.equal(checkCfg.config.siteName, '并发站名更新');
        assert.equal(checkCfg.config.siteTheme, 'dark');
        const checkUser = await reopened.prepare('SELECT exp, level FROM user WHERE id = ?').bind('u1').first();
        assert.equal(checkUser.exp, 60);
        assert.equal(checkUser.level, 2);
      } finally {
        reopened.close();
      }
    } finally {
      try { db.close(); } catch {}
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
  });
});

describe('shared/http.js additional helpers', () => {
  it('extracts client IP using CDN headers when env is provided', () => {
    const req = new Request('http://127.0.0.1/api/test', {
      headers: {
        'ali-cdn-real-ip': '203.0.113.9, 10.0.0.1',
        'x-rippling-client-ip': '127.0.0.1'
      }
    });
    assert.equal(getClientIp(req, { CDN_PROVIDER: 'aliyun' }), '203.0.113.9');
  });

  it('locks account after 5 consecutive auth failures and resets on clear', () => {
    const acc = '20249999';
    clearAuthFailure('login', acc);
    for (let i = 0; i < 4; i += 1) {
      recordAuthFailure('login', acc);
      assert.equal(checkAccountLockout('login', acc), true);
    }
    recordAuthFailure('login', acc);
    assert.equal(checkAccountLockout('login', acc), false);
    clearAuthFailure('login', acc);
    assert.equal(checkAccountLockout('login', acc), true);
  });

  it('writes audit logs and cleans up expired sessions via D1 adapter', async () => {
    const db = new NodeD1Database(':memory:');
    await db.exec(`
      CREATE TABLE audit_log (
        id TEXT PRIMARY KEY,
        actor_id TEXT,
        actor_name TEXT NOT NULL,
        action TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT,
        detail TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE session (
        id TEXT PRIMARY KEY,
        expires_at TEXT NOT NULL
      );
    `);
    await writeAudit(db, { id: 'u1', name: 'Tester' }, 'test_action', 'post', 'p1', 'ok');
    const log = await db.prepare('SELECT actor_id, actor_name, action FROM audit_log').first();
    assert.deepEqual({ ...log }, { actor_id: 'u1', actor_name: 'Tester', action: 'test_action' });

    await db.prepare('INSERT INTO session (id, expires_at) VALUES (?, ?)').bind('s_old', '2000-01-01T00:00:00.000Z').run();
    await db.prepare('INSERT INTO session (id, expires_at) VALUES (?, ?)').bind('s_new', '2099-01-01T00:00:00.000Z').run();
    await cleanupExpiredSessions(db);
    const remaining = await db.prepare('SELECT id FROM session').all();
    assert.deepEqual(remaining.results.map((r) => ({ ...r })), [{ id: 's_new' }]);
  });

  it('translates MySQL syntax for Cloudflare D1 compat wrapper idempotently', async () => {
    const translated = translateMysqlToSqlite(
      'SELECT CAST(permissions AS SIGNED), GREATEST(1, 2), LEAST(3, 4) FROM DUAL'
    );
    assert.match(translated, /CAST\(permissions AS INTEGER\)/);
    assert.match(translated, /MAX\(1, 2\)/);
    assert.match(translated, /MIN\(3, 4\)/);
    assert.doesNotMatch(translated, /\bFROM\s+DUAL\b/i);

    const seenSql = [];
    const fakeD1 = {
      prepare(sql) {
        seenSql.push(sql);
        return { bind: () => ({ first: async () => null }) };
      },
      batch: async () => [],
      exec: async (sql) => {
        seenSql.push(sql);
        return { count: 1 };
      }
    };
    const wrapped = wrapD1WithMysqlCompat(fakeD1);
    assert.equal(wrapD1WithMysqlCompat(wrapped), wrapped);
    wrapped.prepare('INSERT IGNORE INTO t (id) VALUES (?)');
    await wrapped.exec('SELECT GREATEST(1, 2)');
    assert.equal(seenSql[0], 'INSERT OR IGNORE INTO t (id) VALUES (?)');
    assert.equal(seenSql[1], 'SELECT MAX(1, 2)');
  });
});

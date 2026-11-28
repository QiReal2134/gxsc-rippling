/* ==========================================================================
   Unit Tests · CDN Config, Node D1 Adapter & HTTP Audit/Lockout Helpers
   ========================================================================== */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  CDN_PRESETS,
  buildCspHeader,
  getStaticCachePolicy,
  parseCdnDomains,
  resolveCdnConfig
} from '../../src/shared/cdn.js';
import { NodeD1Database } from '../../src/db/node-d1.js';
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
    assert.match(csp, /script-src 'self' 'unsafe-inline' 'unsafe-eval' https:\/\/cdn\.example\.com/);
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
});

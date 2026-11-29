/* ==========================================================================
   Security Regression Tests · 专项安全审查修复回归测试
   覆盖：Markdown 属性逃逸 XSS / 图片限流 DoS、免令牌初始化 Host 欺骗防护、
         反代真实 IP 与非法 IP 过滤、429 洪泛写合并、Vary: Cookie 防串流、
         7+ 分隔符违禁词脱敏、保留/零宽昵称防冒充、越权封禁站长拦截、静态服务防护
   ========================================================================== */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { createCampusServer } from '../../server.mjs';
import workerEntry from '../../src/worker.js';
import { handleApiRequest } from '../../src/app.js';
import { evaluateForbiddenWords } from '../../src/shared/moderation.js';
import {
  checkAccountLockout,
  checkAccountLockoutDb,
  clearAuthFailure,
  clearAuthFailureDb,
  getClientIp,
  isLoopbackClient,
  readBody,
  recordAuthFailure,
  recordAuthFailureDb,
  recordIpAccess,
  sanitizeNickname,
  sanitizeTextInput
} from '../../src/shared/http.js';
import { ALL_PERMISSIONS, PERM } from '../../src/shared/permissions.js';
import { hashPassword, verifyPassword } from '../../src/shared/crypto.js';
import { resolveSession, SESSION_COOKIE } from '../../src/middleware/auth.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function loadMarkdownRenderer() {
  const code = fs.readFileSync(path.join(ROOT, 'js', 'markdown.js'), 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(code, sandbox);
  return sandbox.window.Markdown;
}

describe('Markdown XSS & Stored Rate-Limit DoS Hardening', () => {
  const Markdown = loadMarkdownRenderer();

  it('prevents Stored XSS via nested image placeholder inside link title attribute', () => {
    const payload = '[click](/p "![a](/onclick=alert(1)/onfocus=alert(1)/autofocus//)")';
    const html = Markdown.render(payload);
    assert.equal(/onclick\s*=/i.test(html), false, `Must not inject onclick attribute: ${html}`);
    assert.equal(/onfocus\s*=/i.test(html), false, `Must not inject onfocus attribute: ${html}`);
    assert.equal(/title="<img/i.test(html), false, `Must not expand <img> inside title="": ${html}`);
  });

  it('prevents code token expansion inside URL or title attributes', () => {
    const payload = '[test](/path/`onload=alert(1)` "title `code`")';
    const html = Markdown.render(payload);
    assert.equal(html.includes('href="/path/<code>'), false);
    assert.equal(html.includes('title="title <code>'), false);
  });

  it('blocks http:// and /api/* URLs in Markdown images while keeping https:// and static paths', () => {
    const apiImg = Markdown.render('![dos](/api/health?1)');
    assert.equal(apiImg.includes('<img'), false, 'Markdown image must not auto-request /api/*');

    const httpImg = Markdown.render('![cleartext](http://127.0.0.1:8080/probe.png)');
    assert.equal(httpImg.includes('<img'), false, 'Markdown image must reject cleartext http://');

    const httpsImg = Markdown.render('![ok](https://example.com/pic.png)');
    assert.equal(httpsImg.includes('<img src="https://example.com/pic.png"'), true);
  });

  it('eliminates quadratic O(N^2) backtracking on repeated unclosed brackets', () => {
    const start = performance.now();
    const out = Markdown.render('['.repeat(20_000));
    const elapsed = performance.now() - start;
    assert.ok(out.startsWith('<p>['));
    assert.ok(elapsed < 50, `Markdown.render('['.repeat(20000)) took too long: ${elapsed.toFixed(1)}ms`);
  });
});

describe('Setup Tokenless Loopback Check & Input Sanitization', () => {
  it('blocks remote attackers spoofing Host: 127.0.0.1 on /api/setup/initialize', async () => {
    const { db } = createCampusServer({ dbPath: ':memory:', autoSeed: false });
    try {
      const spoofReq = new Request('http://127.0.0.1:8788/api/setup/initialize', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-rippling-client-ip': '203.0.113.55'
        },
        body: JSON.stringify({
          adminStudentId: '20269999',
          adminPassword: ' AttackerPass123! '
        })
      });
      const res = await handleApiRequest(spoofReq, { DB: db, AUTO_SEED: 'false', NODE_ENV: 'development' });
      assert.equal(res.status, 403, 'Remote IP spoofing Host: 127.0.0.1 must be rejected');

      const localReq = new Request('http://127.0.0.1:8788/api/setup/initialize', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-rippling-client-ip': '127.0.0.1'
        },
        body: JSON.stringify({
          adminStudentId: '20260001',
          adminPassword: 'LocalAdminPass123!'
        })
      });
      const okRes = await handleApiRequest(localReq, { DB: db, AUTO_SEED: 'false', NODE_ENV: 'development' });
      assert.equal(okRes.status, 200);

      const audit = await db.prepare("SELECT action FROM audit_log WHERE action = 'setup_initialize'").first();
      assert.equal(audit?.action, 'setup_initialize', 'Initialization must write audit_log');
    } finally {
      db.close();
    }
  });

  it('validates IP formats and rejects malformed or injected IP headers', () => {
    const badReq = new Request('http://localhost/api/health', {
      headers: {
        'cf-connecting-ip': "127.0.0.1'; DROP TABLE ip_access_log;--",
        'x-rippling-client-ip': '198.51.100.7'
      }
    });
    assert.equal(getClientIp(badReq), '198.51.100.7');
    assert.equal(isLoopbackClient(badReq), false);

    // Malformed IP header without valid fallback must NOT be treated as loopback
    const allBadIpReq = new Request('http://127.0.0.1:8788/api/setup/initialize', {
      headers: { 'x-rippling-client-ip': 'invalid-garbage' }
    });
    assert.equal(getClientIp(allBadIpReq), 'unknown');
    assert.equal(isLoopbackClient(allBadIpReq), false, 'Malformed IP header yielding unknown must never pass loopback check');

    // X-Forwarded-For in CDN presets must extract rightmost non-loopback IP to defeat client left-hand spoofing
    const xffSpoofReq = new Request('https://example.com/api/health', {
      headers: { 'x-forwarded-for': '8.8.8.8, 203.0.113.77' }
    });
    assert.equal(getClientIp(xffSpoofReq, { CDN_PROVIDER: 'tencent' }), '203.0.113.77');
  });

  it('protects active account lockouts from FIFO eviction and persists lockouts in SQLite/D1', async () => {
    const targetAcc = '20240001_lock_target';
    clearAuthFailure('login', targetAcc);
    for (let i = 0; i < 5; i += 1) recordAuthFailure('login', targetAcc);
    assert.equal(checkAccountLockout('login', targetAcc), false);

    // Flood 2,200 single-attempt nonexistent accounts to trigger MAX_RATE_BUCKETS eviction
    for (let i = 0; i < 2200; i += 1) {
      recordAuthFailure('login', `ghost_flood_${i}`);
    }
    assert.equal(checkAccountLockout('login', targetAcc), false, 'Active lockout must survive 2,200-account FIFO flood');
    clearAuthFailure('login', targetAcc);

    // Verify DB-backed lockout survives in-memory Map clear
    const { db } = createCampusServer({ dbPath: ':memory:', autoSeed: false });
    try {
      const dbAcc = '20240001_db_persist';
      await clearAuthFailureDb(db, 'login', dbAcc);
      for (let i = 0; i < 5; i += 1) {
        await recordAuthFailureDb(db, 'login', dbAcc);
      }
      clearAuthFailure('login', dbAcc); // simulate Worker isolate cold start / restart
      assert.equal(await checkAccountLockoutDb(db, 'login', dbAcc), false, 'DB lockout must block login even after memory reset');
      await clearAuthFailureDb(db, 'login', dbAcc);
      assert.equal(await checkAccountLockoutDb(db, 'login', dbAcc), true);
    } finally {
      db.close();
    }
  });

  it('coalesces excessive 429 flood writes in recordIpAccess', async () => {
    const { db } = createCampusServer({ dbPath: ':memory:', autoSeed: false });
    try {
      const floodReq = new Request('http://127.0.0.1/api/bootstrap', {
        headers: { 'x-rippling-client-ip': '192.0.2.250' }
      });
      for (let i = 0; i < 20; i += 1) {
        await recordIpAccess(db, floodReq, { path: '/api/bootstrap', method: 'GET', isBlocked: true });
      }
      const rowMid = await db.prepare('SELECT hit_count, blocked_count FROM ip_access_log WHERE ip = ?').bind('192.0.2.250').first();
      assert.equal(rowMid.blocked_count, 5, 'Excess blocked hits beyond 5 per window should be coalesced in memory');

      await recordIpAccess(db, floodReq, { path: '/api/bootstrap', method: 'GET', isBlocked: false });
      const rowAfter = await db.prepare('SELECT hit_count, blocked_count FROM ip_access_log WHERE ip = ?').bind('192.0.2.250').first();
      assert.equal(rowAfter.hit_count, 21, 'Pending flood hits flush accurately on next write');
      assert.equal(rowAfter.blocked_count, 20);
    } finally {
      db.close();
    }
  });

  it('strips BiDi overrides, zero-width spoofing chars, and enforces password/cookie bounds', async () => {
    assert.equal(sanitizeNickname('  站\u200B长\u202E  '), '站长');
    assert.equal(sanitizeNickname('\u200B\uFEFF\u3164'), '');
    assert.equal(sanitizeTextInput('hello\x00\u202Eworld', { singleLine: true }), 'helloworld');

    assert.equal(await verifyPassword('abc', 'pbkdf2$100000xyz$aabb$' + '0'.repeat(64)), false);
    assert.equal(await verifyPassword('a'.repeat(1025), 'pbkdf2$100000$aabb$' + '0'.repeat(64)), false);

    const hugeCookieReq = new Request('http://localhost/', {
      headers: { cookie: `${SESSION_COOKIE}=${'a'.repeat(500)}` }
    });
    const sess = await resolveSession({}, hugeCookieReq);
    assert.equal(sess.user, null);
  });
});

describe('Moderation, Nickname Impersonation, Admin Privilege Escalation & Static/Cache Hardening', () => {
  it('replaces forbidden words even when separated by more than 6 spaces/symbols', () => {
    const rules = [{ word: '代考', category: 'spam', action: 'replace' }];
    const res = evaluateForbiddenWords(rules, {
      title: '找人代          考',
      content: '联系代---===---考机构'
    });
    assert.equal(res.decision, 'replace');
    assert.equal(res.sanitizedTitle.includes('考'), false);
    assert.equal(res.sanitizedContent.includes('考'), false);
    assert.equal(res.sanitizedTitle, '找人***');
    assert.equal(res.sanitizedContent, '联系***机构');
  });

  it('enforces Vary: Cookie, blocks reserved/invisible nicknames, protects super_admin, and hardens static server', async () => {
    const { server, db } = createCampusServer({ dbPath: ':memory:', ipRateLimit: 0, trustProxy: true });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. Static HTTP method & root JSON blocking
      const postStatic = await fetch(`${base}/index.html`, { method: 'POST' });
      assert.equal(postStatic.status, 405);
      const rootJson = await fetch(`${base}/tsconfig.json`);
      assert.equal(rootJson.status, 403);

      // 2. Per-user cached endpoint must carry Vary: Cookie (even with gzip/br)
      const recRes = await fetch(`${base}/api/recommend`, {
        headers: { 'Accept-Encoding': 'gzip' }
      });
      assert.equal(recRes.status, 200);
      const vary = (recRes.headers.get('vary') || '').toLowerCase();
      assert.ok(vary.includes('cookie'), `Expected Vary header to include Cookie, got: ${vary}`);

      // 3. TrustProxy extracts X-Real-IP instead of collapsing to 127.0.0.1
      await fetch(`${base}/api/health`, {
        headers: { 'X-Real-IP': '198.51.100.42' }
      });
      const proxyIpLog = await db.prepare('SELECT ip FROM ip_access_log WHERE ip = ?').bind('198.51.100.42').first();
      assert.equal(proxyIpLog?.ip, '198.51.100.42');

      // 4. Reserved & invisible nicknames rejected on register
      for (const badNick of ['站长', '站\u200B长', 'Ownner', '\u200B\u200C', '代考达人']) {
        const regBad = await fetch(`${base}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nickname: badNick, account: `stu_${Math.random().toString(36).slice(2, 8)}`, password: 'password123' })
        });
        assert.equal(regBad.status, 400, `Nickname should be rejected: ${JSON.stringify(badNick)}`);
      }

      // 5. Sub-admin with MANAGE_USER cannot ban super_admin or grant Ownner title
      const now = new Date().toISOString();
      const subAdminPerms = (PERM.ENTER_SITE | PERM.ACCESS_ADMIN | PERM.MANAGE_USER).toString();
      const pwdHash = await hashPassword('subadmin123');
      await db
        .prepare(
          `INSERT INTO user (id, student_id, email, name, password_hash, role, level, name_color, permissions, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'admin', 4, '#B45309', ?, ?, ?)`
        )
        .bind('u_subadmin', '20248888', '20248888@rippling.local', '协管员', pwdHash, subAdminPerms, now, now)
        .run();

      const subLogin = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: '20248888', password: 'subadmin123' })
      });
      assert.equal(subLogin.status, 200);
      const subCookie = subLogin.headers.get('set-cookie').split(';')[0];

      const banOwnerRes = await fetch(`${base}/api/admin/users`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: subCookie },
        body: JSON.stringify({ id: 'u_admin', isBanned: true, specialTitle: 'Banned' })
      });
      assert.equal(banOwnerRes.status, 403, 'Sub-admin must not be able to ban super_admin');

      const grantOwnerRes = await fetch(`${base}/api/admin/users`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: subCookie },
        body: JSON.stringify({ id: 'u_stu_lin', specialTitle: 'Ownner' })
      });
      assert.equal(grantOwnerRes.status, 403, 'Sub-admin must not be able to grant Ownner title');

      const overflowExpRes = await fetch(`${base}/api/admin/users`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: subCookie },
        body: JSON.stringify({ id: 'u_stu_lin', exp: 1e20 })
      });
      assert.equal(overflowExpRes.status, 400, 'Overflow EXP must be rejected');

      // Ensure super_admin is still intact with full permissions
      const ownerRow = await db.prepare('SELECT is_banned, permissions FROM user WHERE id = ?').bind('u_admin').first();
      assert.equal(ownerRow.is_banned, 0);
      assert.equal(ownerRow.permissions, ALL_PERMISSIONS.toString());
    } finally {
      await new Promise((r) => server.close(r));
      db.close();
    }
  });

  it('blocks /admin and /admin.html for guests (401) and non-admin users (403), allowing admin+ (200)', async () => {
    const { server, db } = createCampusServer({ dbPath: ':memory:', ipRateLimit: 0 });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // Trigger auto-seed so seeded student & super_admin exist
      const healthRes = await fetch(`${base}/api/health`);
      assert.equal(healthRes.status, 200);

      // 1. Guest cannot access /admin or /admin.html
      for (const p of ['/admin', '/admin.html']) {
        const guestRes = await fetch(`${base}${p}`);
        assert.equal(guestRes.status, 401, `Guest ${p} must return 401`);
        const body = await guestRes.text();
        assert.equal(body.includes('kpiTodayPosts'), false, `Guest ${p} must not receive admin HTML`);
      }

      // 2. Normal student cannot access /admin or /admin.html
      const stuLogin = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: '20240108', password: '123456' })
      });
      assert.equal(stuLogin.status, 200);
      const stuCookie = stuLogin.headers.get('set-cookie').split(';')[0];

      for (const p of ['/admin', '/admin.html']) {
        const stuRes = await fetch(`${base}${p}`, { headers: { Cookie: stuCookie } });
        assert.equal(stuRes.status, 403, `Normal user ${p} must return 403`);
        const body = await stuRes.text();
        assert.equal(body.includes('kpiTodayPosts'), false, `Normal user ${p} must not receive admin HTML`);
      }

      // 3. Super admin can access /admin and /admin.html with private no-store & Vary: Cookie
      const adminLogin = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: '20240001', password: 'admin123456' })
      });
      assert.equal(adminLogin.status, 200);
      const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];

      for (const p of ['/admin', '/admin.html']) {
        const adminRes = await fetch(`${base}${p}`, { headers: { Cookie: adminCookie } });
        assert.equal(adminRes.status, 200, `Admin ${p} must return 200`);
        assert.equal(adminRes.headers.get('cache-control'), 'private, no-store');
        assert.ok((adminRes.headers.get('vary') || '').toLowerCase().includes('cookie'));
        const body = await adminRes.text();
        assert.ok(body.includes('kpiTodayPosts'), `Admin ${p} must receive admin HTML`);
      }

      // 4. Cloudflare Worker entry enforces the same gate
      const mockEnv = {
        DB: db,
        ASSETS: {
          fetch: async () => new Response('<html>admin-ok</html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
        }
      };
      const wGuest = await workerEntry.fetch(new Request('https://example.com/admin'), mockEnv);
      assert.equal(wGuest.status, 401);
      const wStu = await workerEntry.fetch(new Request('https://example.com/admin.html', { headers: { Cookie: stuCookie } }), mockEnv);
      assert.equal(wStu.status, 403);
      const wAdmin = await workerEntry.fetch(new Request('https://example.com/admin', { headers: { Cookie: adminCookie } }), mockEnv);
      assert.equal(wAdmin.status, 200);
      assert.equal(wAdmin.headers.get('cache-control'), 'private, no-store');

      // 5. Percent-encoded /%61dmin.html & /%61dmin must NOT bypass Worker gate, and /test/* is blocked
      for (const encPath of ['/%61dmin', '/%61dmin.html', '/ADMIN.html/', '/admin.%68tml']) {
        const wEncGuest = await workerEntry.fetch(new Request(`https://example.com${encPath}`), mockEnv);
        assert.equal(wEncGuest.status, 401, `Worker must gate ${encPath} for guests`);
        const wEncStu = await workerEntry.fetch(
          new Request(`https://example.com${encPath}`, { headers: { Cookie: stuCookie } }),
          mockEnv
        );
        assert.equal(wEncStu.status, 403, `Worker must gate ${encPath} for non-admin users`);
      }
      const wTestAsset = await workerEntry.fetch(new Request('https://example.com/test/unit/security.test.mjs'), mockEnv);
      assert.equal(wTestAsset.status, 403, 'Worker must block /test/* paths');

      const wPostStatic = await workerEntry.fetch(new Request('https://example.com/index.html', { method: 'POST' }), mockEnv);
      assert.equal(wPostStatic.status, 405, 'Worker must reject non-GET/HEAD on static routes');

      const wranglerRaw = fs.readFileSync(path.join(ROOT, 'wrangler.worker.jsonc'), 'utf8');
      const wranglerClean = wranglerRaw.replace(/^\s*\/\/.*$/gm, '');
      const wranglerCfg = JSON.parse(wranglerClean);
      assert.equal(wranglerCfg.assets?.run_worker_first, true, 'wrangler.worker.jsonc must enforce run_worker_first: true');
    } finally {
      await new Promise((r) => server.close(r));
      db.close();
    }
  });

  it('prevents horizontal admin ban, enforces BLOCK_PERM.VIEW/POST, scopes unpin/moderation, enforces email domain & chat privacy', async () => {
    const { server, db } = createCampusServer({
      dbPath: ':memory:',
      ipRateLimit: 0,
      allowedEmailDomains: 'campus.edu.cn'
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;

    try {
      await fetch(`${base}/api/health`);
      const now = new Date().toISOString();
      const pwdHash = await hashPassword('password123');

      // 1. Plain studentId must NOT bypass ALLOWED_EMAIL_DOMAINS
      const bypassReg = await fetch(`${base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nickname: '绕过测试', account: '20249111', password: 'password123' })
      });
      assert.equal(bypassReg.status, 400, 'Plain studentId must not bypass ALLOWED_EMAIL_DOMAINS');

      const validDomainReg = await fetch(`${base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nickname: '合规邮箱', account: '20249111@campus.edu.cn', password: 'password123' })
      });
      assert.equal(validDomainReg.status, 200);
      const stuCookie = validDomainReg.headers.get('set-cookie').split(';')[0];
      const stuUser = (await validDomainReg.json()).data.user;

      // 2. Peer sub-admin protection & Admin title escalation prevention
      const subAdminPerms = (PERM.ENTER_SITE | PERM.ACCESS_ADMIN | PERM.MANAGE_USER).toString();
      const modPerms = (PERM.ENTER_SITE | PERM.ACCESS_ADMIN | PERM.MODERATE_POST | PERM.PIN_POST).toString();
      await db.batch([
        db.prepare(
          `INSERT INTO user (id, student_id, email, name, password_hash, role, level, name_color, permissions, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'admin', 3, '#B45309', ?, ?, ?)`
        ).bind('u_sub1', 'subadmin01', 'subadmin01@campus.edu.cn', '协管甲', pwdHash, subAdminPerms, now, now),
        db.prepare(
          `INSERT INTO user (id, student_id, email, name, password_hash, role, level, name_color, permissions, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'admin', 4, '#B45309', ?, ?, ?)`
        ).bind('u_sub2', 'subadmin02', 'subadmin02@campus.edu.cn', '协管乙', pwdHash, subAdminPerms, now, now),
        db.prepare(
          `INSERT INTO user (id, student_id, email, name, password_hash, role, level, name_color, permissions, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'user', 3, '#2563EB', ?, ?, ?)`
        ).bind('u_mod1', 'moduser01', 'moduser01@campus.edu.cn', '普通版主', pwdHash, modPerms, now, now)
      ]);

      const loginAs = async (account, password = 'password123') => {
        const r = await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ account, password })
        });
        assert.equal(r.status, 200);
        return r.headers.get('set-cookie').split(';')[0];
      };

      const sub1Cookie = await loginAs('subadmin01');
      const modCookie = await loginAs('moduser01');
      const superCookie = await loginAs('20240001', 'admin123456');

      // Peer admin ban & self-level edit & granting Admin title to regular user must all return 403
      const peerBan = await fetch(`${base}/api/admin/users`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: sub1Cookie },
        body: JSON.stringify({ id: 'u_sub2', isBanned: true })
      });
      assert.equal(peerBan.status, 403, 'Sub-admin must not ban peer admin');

      const selfBoost = await fetch(`${base}/api/admin/users`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: sub1Cookie },
        body: JSON.stringify({ id: 'u_sub1', level: 6 })
      });
      assert.equal(selfBoost.status, 403, 'Sub-admin must not boost own level');

      const grantAdminTitle = await fetch(`${base}/api/admin/users`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: sub1Cookie },
        body: JSON.stringify({ id: stuUser.id, specialTitle: 'Admin' })
      });
      assert.equal(grantAdminTitle.status, 403, 'Sub-admin must not grant Admin title');

      // 3. Private block: BLOCK_PERM.VIEW (0 vs 1), BLOCK_PERM.POST on comments, cache invalidation, and scoped moderation/unpin
      await db.batch([
        db.prepare(
          `INSERT INTO block (id, slug, name, description, is_anonymous, is_private, sort_order, created_at)
           VALUES ('b_secret', 'secret-lab', '保密实验室', '内部研讨', 0, 1, 9, ?)`
        ).bind(now),
        db.prepare(
          `INSERT INTO post (id, author_id, block_id, title, content, is_pinned, status, created_at, updated_at)
           VALUES ('777888999001', 'u_admin', 'b_secret', '内部机密置顶帖', '绝密实验进展', 1, 'published', ?, ?)`
        ).bind(now, now),
        db.prepare(
          `INSERT INTO post (id, author_id, block_id, title, content, visibility, status, created_at, updated_at)
           VALUES ('777888999002', ?, 'b_discussion', '个人私密日记', '仅自己可见', 'private', 'published', ?, ?)`
        ).bind(stuUser.id, now, now),
        // Grant view-only (1) to stuUser initially
        db.prepare(
          `INSERT INTO block_member (block_id, user_id, permissions, created_at) VALUES ('b_secret', ?, '1', ?)`
        ).bind(stuUser.id, now)
      ]);

      // View-only member can view block & post, warm cache, but CANNOT comment without BLOCK_PERM.POST
      const canSeeRes = await fetch(`${base}/api/block/list`, { headers: { Cookie: stuCookie } });
      assert.equal((await canSeeRes.json()).data.items.some((b) => b.id === 'b_secret'), true);

      const cmtDenied = await fetch(`${base}/api/post/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: stuCookie },
        body: JSON.stringify({ postId: '777888999001', content: '只读成员尝试评论' })
      });
      assert.equal(cmtDenied.status, 403, 'View-only private block member must not post comments');

      // Revoke BLOCK_PERM.VIEW (permissions = '0'): cache & all read endpoints must immediately hide b_secret
      await db.prepare("UPDATE block_member SET permissions = '0' WHERE block_id = 'b_secret' AND user_id = ?").bind(stuUser.id).run();
      const afterRevokeList = await fetch(`${base}/api/block/list`, { headers: { Cookie: stuCookie } });
      assert.equal((await afterRevokeList.json()).data.items.some((b) => b.id === 'b_secret'), false, 'Revoked VIEW bit must immediately hide private block even with warm cache');
      assert.equal((await fetch(`${base}/api/block?id=b_secret`, { headers: { Cookie: stuCookie } })).status, 404);
      assert.equal((await fetch(`${base}/api/post?id=777888999001`, { headers: { Cookie: stuCookie } })).status, 404);
      const searchSecret = await fetch(`${base}/api/search?q=` + encodeURIComponent('绝密实验'), { headers: { Cookie: stuCookie } });
      assert.equal((await searchSecret.json()).data.items.length, 0);

      // Moderator without MANAGE_BLOCK and not in b_secret cannot unpin, moderate, or read IP logs / private posts in overview
      const modUnpin = await fetch(`${base}/api/recommend/pin?targetType=post&targetId=777888999001`, {
        method: 'DELETE',
        headers: { Cookie: modCookie }
      });
      assert.equal(modUnpin.status, 404, 'Moderator outside private block must not unpin its post via /api/recommend/pin');

      const modIpLogs = await fetch(`${base}/api/admin/ip-logs`, { headers: { Cookie: modCookie } });
      assert.equal(modIpLogs.status, 403, 'Moderator without MANAGE_CONFIG/MANAGE_USER must not access /api/admin/ip-logs');

      const modOverview = await (await fetch(`${base}/api/admin/overview`, { headers: { Cookie: modCookie } })).json();
      assert.equal(modOverview.data.ipLogs.length, 0, 'Moderator overview must redact ipLogs');
      const queueIds = modOverview.data.queue.map((q) => q.id);
      assert.equal(queueIds.includes('777888999001'), false, 'Moderator overview must exclude unauthorized private-block posts');
      assert.equal(queueIds.includes('777888999002'), false, 'Moderator overview must exclude author-only private posts');

      const modTouchSecret = await fetch(`${base}/api/admin/post-status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: modCookie },
        body: JSON.stringify({ id: '777888999001', action: 'delete' })
      });
      assert.equal(modTouchSecret.status, 404);

      const modTouchPrivate = await fetch(`${base}/api/admin/post-status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: modCookie },
        body: JSON.stringify({ id: '777888999002', action: 'approve' })
      });
      assert.equal(modTouchPrivate.status, 404);

      // 4. Chat: MANAGE_USER without ACCESS_ADMIN does not leak studentId, and banned user's quoted reply is redacted
      const chatSendStu = await fetch(`${base}/api/chat/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: stuCookie },
        body: JSON.stringify({ room: 'public', content: '即将被封禁用户的原始发言' })
      });
      const stuMsgId = (await chatSendStu.json()).data.message.id;

      await fetch(`${base}/api/chat/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: superCookie },
        body: JSON.stringify({ room: 'public', content: '引用回复消息', replyToId: stuMsgId })
      });

      // User with MANAGE_USER only (no ACCESS_ADMIN) must NOT receive other users' authorStudentId
      await db.prepare(
        `INSERT INTO user (id, student_id, email, name, password_hash, role, level, name_color, permissions, created_at, updated_at)
         VALUES ('u_only_mu', 'onlymu01', 'onlymu01@campus.edu.cn', '残缺权限号', ?, 'user', 1, '#8A5A00', ?, ?, ?)`
      ).bind(pwdHash, (PERM.ENTER_SITE | PERM.MANAGE_USER).toString(), now, now).run();
      const onlyMuCookie = await loginAs('onlymu01');
      const muChatRes = await (await fetch(`${base}/api/chat/messages?room=public`, { headers: { Cookie: onlyMuCookie } })).json();
      const otherMsg = muChatRes.data.messages.find((m) => m.authorId !== 'u_only_mu');
      assert.equal('authorStudentId' in otherMsg, false, 'MANAGE_USER without ACCESS_ADMIN must not see other users studentId');

      // Ban stuUser -> quoted reply content must be redacted
      await fetch(`${base}/api/admin/users`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: superCookie },
        body: JSON.stringify({ id: stuUser.id, isBanned: true })
      });
      const afterBanChat = await (await fetch(`${base}/api/chat/messages?room=public`, { headers: { Cookie: modCookie } })).json();
      const replyMsg = afterBanChat.data.messages.find((m) => m.replyTo && m.replyTo.id === stuMsgId);
      assert.equal(replyMsg.replyTo.authorName, '已撤回');
      assert.equal(replyMsg.replyTo.content, '原消息已撤回');

      // 5. Soft login wall blocks unauthenticated historical chat scraping (?before=...) while allowing first-screen preview
      await fetch(`${base}/api/admin/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: superCookie },
        body: JSON.stringify({ loginWall: 'soft' })
      });
      const guestPreviewChat = await fetch(`${base}/api/chat/messages?room=public&limit=100`);
      assert.equal(guestPreviewChat.status, 200);
      const guestHistoryScrape = await fetch(`${base}/api/chat/messages?room=public&before=2099-01-01T00:00:00.000Z`);
      assert.equal(guestHistoryScrape.status, 401, 'Soft wall must block guest historical chat pagination');
    } finally {
      await new Promise((r) => server.close(r));
      db.close();
    }
  });

  it('strips prototype pollution keys in readBody, rejects non-hex session cookies, enforces CORP/API CSP, and blocks spoofed Host in production', async () => {
    // 1. Prototype pollution defense in readBody
    const protoReq = new Request('http://localhost/api/post', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"title":"ok","__proto__":{"isAdmin":true},"constructor":{"prototype":{"x":1}},"nested":{"prototype":{"y":2}}}'
    });
    const parsedBody = await readBody(protoReq);
    assert.equal(parsedBody.title, 'ok');
    assert.equal(Object.hasOwn(parsedBody, '__proto__'), false);
    assert.equal(Object.hasOwn(parsedBody, 'constructor'), false);
    assert.equal(Object.hasOwn(parsedBody.nested, 'prototype'), false);

    // 2. Malformed session token rejected before hitting DB
    let dbTouched = false;
    const mockDb = {
      prepare() {
        dbTouched = true;
        throw new Error('DB should not be queried for malformed session token');
      }
    };
    const badTokenReq = new Request('http://localhost/api/health', {
      headers: { cookie: `${SESSION_COOKIE}=bad token with spaces!` }
    });
    const badSess = await resolveSession(mockDb, badTokenReq);
    assert.equal(badSess.user, null);
    assert.equal(dbTouched, false);

    // 3. Concurrent recordAuthFailureDb atomically locks out after 5 failures
    const { db: lockDb } = createCampusServer({ dbPath: ':memory:', autoSeed: false });
    try {
      const concurrentAcc = 'concurrent_lock_user';
      await clearAuthFailureDb(lockDb, 'login', concurrentAcc);
      await Promise.all(
        Array.from({ length: 6 }, () => recordAuthFailureDb(lockDb, 'login', concurrentAcc))
      );
      clearAuthFailure('login', concurrentAcc);
      assert.equal(await checkAccountLockoutDb(lockDb, 'login', concurrentAcc), false);
    } finally {
      lockDb.close();
    }

    // 4. Production Host header validation & security headers (CORP, X-DNS-Prefetch-Control, API CSP)
    const { server, db } = createCampusServer({
      dbPath: ':memory:',
      nodeEnv: 'production',
      trustProxy: false,
      ipRateLimit: 0,
      trustedOrigins: 'https://campus.example.edu'
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;
    try {
      const spoofStatus = await new Promise((resolve, reject) => {
        const req = http.request(
          { host: '127.0.0.1', port, path: '/api/health', method: 'GET', headers: { Host: 'evil.attacker.example' } },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          }
        );
        req.on('error', reject);
        req.end();
      });
      assert.equal(spoofStatus, 400, 'Production server must reject untrusted Host header');

      const apiRes = await fetch(`${base}/api/health`);
      assert.equal(apiRes.status, 200);
      assert.equal(apiRes.headers.get('cross-origin-resource-policy'), 'same-origin');
      assert.equal(apiRes.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'");

      const staticRes = await fetch(`${base}/index.html`);
      assert.equal(staticRes.status, 200);
      assert.equal(staticRes.headers.get('cross-origin-resource-policy'), 'same-origin');
      assert.equal(staticRes.headers.get('x-dns-prefetch-control'), 'off');
    } finally {
      await new Promise((r) => server.close(r));
      db.close();
    }
  });
});

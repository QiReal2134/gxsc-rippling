import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { checkLoginWall, invalidateLoginWallCache } from '../../src/middleware/loginWall.js';

import {
  PERM,
  BLOCK_PERM,
  ALL_PERMISSIONS,
  DEFAULT_USER_PERMISSIONS,
  MODERATOR_PERMISSIONS,
  parsePerm,
  hasPerm,
  computeNameColor
} from '../../src/shared/permissions.js';

import {
  normalizeWord,
  evaluateForbiddenWords,
  loadEnabledForbiddenWords
} from '../../src/shared/moderation.js';

import {
  randomId,
  randomNumericId,
  isValidNumericId,
  randomToken,
  sha256Hex,
  hashPassword,
  verifyPassword,
  safeTokenEqual,
  stableHashUnit
} from '../../src/shared/crypto.js';

import {
  DEFAULT_WEIGHTS,
  DEFAULT_TYPE_BONUS,
  DEFAULT_SITE_CONFIG,
  normalizeWeights,
  normalizeTypeBonus,
  normalizeConfig,
  getSiteConfigRow,
  saveSiteConfig
} from '../../src/db/config.js';

import {
  SESSION_COOKIE,
  hashSessionToken,
  parseCookies,
  isSecureRequest,
  makeSessionCookie,
  clearSessionCookie,
  normalizeStudentEmail,
  resolveSession
} from '../../src/middleware/auth.js';

import {
  json,
  ok,
  fail,
  readBody,
  getClientIp,
  checkAuthRateLimit,
  checkIpRateLimit,
  checkWriteRateLimit,
  checkAccountLockout,
  recordAuthFailure,
  clearAuthFailure,
  isUniqueConstraintError,
  escapeLike
} from '../../src/shared/http.js';

function createMockDb({ firstResult = null, allResults = [], onRun = null } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return {
        bind(...args) {
          calls.push({ sql, args });
          return {
            async first() {
              return typeof firstResult === 'function' ? firstResult(sql, args) : firstResult;
            },
            async all() {
              const results = typeof allResults === 'function' ? allResults(sql, args) : allResults;
              return { results };
            },
            async run() {
              if (onRun) return onRun(sql, args);
              return { success: true };
            }
          };
        },
        async all() {
          calls.push({ sql, args: [] });
          const results = typeof allResults === 'function' ? allResults(sql, []) : allResults;
          return { results };
        }
      };
    }
  };
}

describe('permissions.js', () => {
  it('defines bitmask constants and presets', () => {
    assert.equal(ALL_PERMISSIONS, (1n << 38n) - 1n);
    assert.equal(hasPerm(DEFAULT_USER_PERMISSIONS, PERM.CREATE_POST), true);
    assert.equal(hasPerm(DEFAULT_USER_PERMISSIONS, PERM.ACCESS_ADMIN), false);
    assert.equal(hasPerm(MODERATOR_PERMISSIONS, PERM.PIN_POST), true);
    assert.equal(hasPerm(MODERATOR_PERMISSIONS, PERM.MANAGE_CONFIG), false);
    assert.equal(BLOCK_PERM.VIEW, 1n);
    assert.equal(BLOCK_PERM.PIN_POST, 8n);
  });

  it('parsePerm handles bigint, strings, negative values, and invalid inputs', () => {
    assert.equal(parsePerm(5n), 5n);
    assert.equal(parsePerm(-1n), 0n);
    assert.equal(parsePerm('31'), 31n);
    assert.equal(parsePerm('-10'), 0n);
    assert.equal(parsePerm('not-a-number'), 0n);
    assert.equal(parsePerm(null), 0n);
    assert.equal(parsePerm(undefined), 0n);
    assert.equal(parsePerm(''), 0n);
  });

  it('hasPerm checks combined flags and rejects invalid flags', () => {
    const combo = PERM.ENTER_SITE | PERM.CREATE_POST;
    assert.equal(hasPerm(String(combo), combo), true);
    assert.equal(hasPerm(String(PERM.ENTER_SITE), combo), false);
    assert.equal(hasPerm(combo, 0n), false);
    assert.equal(hasPerm(combo, -1n), false);
    assert.equal(hasPerm(combo, 1), false);
  });

  it('computeNameColor maps admin roles and clamps levels 1..5', () => {
    assert.equal(computeNameColor('super_admin', 1), '#946600');
    assert.equal(computeNameColor('admin', 3), '#C93E37');
    assert.equal(computeNameColor('user', 1), '#5E5E5E');
    assert.equal(computeNameColor('user', 2), '#008858');
    assert.equal(computeNameColor('user', 3), '#0052D9');
    assert.equal(computeNameColor('user', 4), '#366EF4');
    assert.equal(computeNameColor('user', 5), '#BE5A00');
    assert.equal(computeNameColor('user', 0), '#5E5E5E');
    assert.equal(computeNameColor('user', 99), '#BE5A00');
    assert.equal(computeNameColor('user', Number.NaN), '#5E5E5E');
  });
});

describe('moderation.js', () => {
  it('normalizeWord strips zero-width chars, NFKC normalizes, trims and lowercases', () => {
    assert.equal(normalizeWord('  ＡＢ\u200BC  '), 'abc');
    assert.equal(normalizeWord(null), '');
  });

  it('returns pass when no rules match or inputs are empty', () => {
    const res = evaluateForbiddenWords([{ word: '违禁词', action: 'block' }], {
      title: '正常标题',
      content: '正常内容'
    });
    assert.equal(res.decision, 'pass');
    assert.deepEqual(res.hits, []);
    assert.deepEqual(res.words, []);
    assert.equal(res.reason, null);
  });

  it('enforces action priority block > review > replace and sanitizes replaced text', () => {
    const rules = [
      { word: '代考', category: 'spam', action: 'replace' },
      { word: '刷单', category: 'spam', action: 'review' },
      { word: '涉政', category: 'sensitive', action: 'block' }
    ];

    const resReplace = evaluateForbiddenWords(rules, {
      title: '找人代 考一下',
      content: '联系方式代-考'
    });
    assert.equal(resReplace.decision, 'replace');
    assert.equal(resReplace.sanitizedTitle, '找人***一下');
    assert.equal(resReplace.sanitizedContent, '联系方式***');

    const resBlock = evaluateForbiddenWords(rules, {
      title: '代考与刷单',
      content: '包含涉\u200B政内容'
    });
    assert.equal(resBlock.decision, 'block');
    assert.equal(resBlock.words.length, 3);
    assert.ok(resBlock.reason.startsWith('命中违禁词：'));
  });

  it('respects short ASCII word boundaries and falls back invalid category/action', () => {
    const rules = [{ word: 'sb', category: 'unknown_cat', action: 'unknown_act' }];
    const safeRes = evaluateForbiddenWords(rules, { content: 'usb interface' });
    assert.equal(safeRes.decision, 'pass');

    const hitRes = evaluateForbiddenWords(rules, { content: 'you s.b!' });
    assert.equal(hitRes.decision, 'review');
    assert.equal(hitRes.hits[0].category, 'general');
    assert.equal(hitRes.hits[0].action, 'review');
  });

  it('truncates reason after 5 unique words and loads enabled words from db', async () => {
    const rules = ['词一词', '词二词', '词三词', '词四词', '词五词', '词六词'].map((w) => ({
      word: w,
      action: 'review'
    }));
    const res = evaluateForbiddenWords(rules, { content: rules.map((r) => r.word).join(' ') });
    assert.equal(res.words.length, 6);
    assert.ok(res.reason.endsWith(' 等'));

    const db = createMockDb({ allResults: [{ id: '1', word: 'test', category: 'general', action: 'block' }] });
    const loaded = await loadEnabledForbiddenWords(db);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].word, 'test');
  });
});

describe('crypto.js', () => {
  it('generates prefixed randomId and 64-char hex randomToken', () => {
    const id1 = randomId('usr');
    const id2 = randomId();
    assert.match(id1, /^usr_[0-9a-f]{20}$/);
    assert.match(id2, /^[0-9a-f]{32}$/);

    const t1 = randomToken();
    const t2 = randomToken();
    assert.match(t1, /^[0-9a-f]{64}$/);
    assert.notEqual(t1, t2);
  });

  it('generates randomNumericId and rejects non-numeric injection strings', () => {
    const num1 = randomNumericId();
    const num2 = randomNumericId(12);
    assert.match(num1, /^[1-9][0-9]{11}$/);
    assert.match(num2, /^[1-9][0-9]{11}$/);
    assert.notEqual(num1, num2);
    assert.equal(isValidNumericId(num1), true);

    assert.equal(isValidNumericId("1' OR '1'='1"), false);
    assert.equal(isValidNumericId('<script>alert(1)</script>'), false);
    assert.equal(isValidNumericId('../123456'), false);
    assert.equal(isValidNumericId('012345678901'), false);
    assert.equal(isValidNumericId('12345'), false);
    assert.equal(isValidNumericId('p_1234567890'), false);
  });

  it('computes known sha256Hex digests', async () => {
    const emptyHash = await sha256Hex('');
    assert.equal(emptyHash, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    const abcHash = await sha256Hex('abc');
    assert.equal(abcHash, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('hashes and verifies passwords and rejects malformed stored strings', async () => {
    const stored = await hashPassword('Campus#2026');
    assert.ok(stored.startsWith('pbkdf2$100000$'));
    assert.equal(await verifyPassword('Campus#2026', stored), true);
    assert.equal(await verifyPassword('WrongPass', stored), false);

    assert.equal(await verifyPassword('abc', null), false);
    assert.equal(await verifyPassword('abc', 'sha256$100000$aa$bb'), false);
    assert.equal(await verifyPassword('abc', 'pbkdf2$999$aabb$' + '0'.repeat(64)), false);
    assert.equal(await verifyPassword('abc', 'pbkdf2$100000$zz$' + '0'.repeat(64)), false);
    assert.equal(await verifyPassword('abc', 'pbkdf2$100000$aabb$short'), false);
  });

  it('safeTokenEqual and stableHashUnit behave deterministically', async () => {
    assert.equal(await safeTokenEqual('secret-token', 'secret-token'), true);
    assert.equal(await safeTokenEqual('secret-token', 'other-token'), false);
    assert.equal(await safeTokenEqual('', 'secret-token'), false);

    const u1 = stableHashUnit('post_123');
    const u2 = stableHashUnit('post_123');
    assert.equal(u1, u2);
    assert.ok(u1 >= 0 && u1 < 1);
    const uEmpty = stableHashUnit('');
    assert.ok(uEmpty >= 0 && uEmpty < 1);
  });
});

describe('db/config.js', () => {
  it('normalizes weights and type bonuses with clamping and fallbacks', () => {
    const w = normalizeWeights({ like: -5, comment: 2000, follow: true, block: '', time: null, random: 7 });
    assert.deepEqual(w, {
      like: DEFAULT_WEIGHTS.like,
      comment: 1000,
      follow: DEFAULT_WEIGHTS.follow,
      block: DEFAULT_WEIGHTS.block,
      time: DEFAULT_WEIGHTS.time,
      random: 7
    });

    const b = normalizeTypeBonus({ post: 10, confession: -1 });
    assert.equal(b.post, 10);
    assert.equal(b.confession, DEFAULT_TYPE_BONUS.confession);
    assert.equal(b.timeline, DEFAULT_TYPE_BONUS.timeline);
  });

  it('normalizes site config and protects studentIdPattern against ReDoS', () => {
    const cfg = normalizeConfig({
      loginWall: 'invalid',
      siteTheme: 'dark',
      perPage: 30,
      allowAnonymous: false,
      archiveDays: 3,
      studentIdPattern: '^[0-9]{8}$'
    });
    assert.equal(cfg.loginWall, 'hard');
    assert.equal(cfg.siteTheme, 'dark');
    assert.equal(cfg.perPage, 30);
    assert.equal(cfg.allowAnonymous, false);
    assert.equal(cfg.archiveDays, 365);
    assert.equal(normalizeConfig({ archiveDays: 5000 }).archiveDays, 3650);
    assert.equal(cfg.studentIdPattern, '^[0-9]{8}$');

    const unsafePatterns = [
      '(a+)+',
      '((a))',
      '(abc)+',
      'a++',
      '.*.*',
      '(?=abc)',
      '(a)\\1',
      '[unclosed',
      'a'.repeat(121)
    ];
    for (const pat of unsafePatterns) {
      const normalized = normalizeConfig({ studentIdPattern: pat });
      assert.equal(normalized.studentIdPattern, DEFAULT_SITE_CONFIG.studentIdPattern, `Pattern should be rejected: ${pat}`);
    }
  });

  it('reads and saves site config via db adapter', async () => {
    const emptyDb = createMockDb({ firstResult: null });
    const row = await getSiteConfigRow(emptyDb);
    assert.equal(row.initialized, false);
    assert.equal(row.config.siteName, DEFAULT_SITE_CONFIG.siteName);

    const existingDb = createMockDb({
      firstResult: {
        initialized: 1,
        updated_at: '2026-01-01T00:00:00.000Z',
        value: JSON.stringify({ siteName: '测试站', loginWall: 'soft', recommendWeights: { like: 9 } })
      }
    });
    const saved = await saveSiteConfig(existingDb, { perPage: 50, recommendWeights: { comment: 8 } }, true);
    assert.equal(saved.initialized, true);
    assert.equal(saved.config.siteName, '测试站');
    assert.equal(saved.config.loginWall, 'soft');
    assert.equal(saved.config.perPage, 50);
    assert.equal(saved.config.recommendWeights.like, 9);
    assert.equal(saved.config.recommendWeights.comment, 8);
  });
});

describe('middleware/auth.js', () => {
  it('parses cookies including URI-encoded and malformed values', () => {
    assert.deepEqual(parseCookies(''), {});
    const parsed = parseCookies('a=1; rippling_session=tok%2B1%3D2; bad=%E0%A4%A; empty=');
    assert.equal(parsed.a, '1');
    assert.equal(parsed[SESSION_COOKIE], 'tok+1=2');
    assert.equal(parsed.bad, '%E0%A4%A');
    assert.equal(parsed.empty, '');
  });

  it('detects https requests and builds/clears session cookies', () => {
    assert.equal(isSecureRequest(new Request('https://example.com/api/me')), true);
    assert.equal(
      isSecureRequest(new Request('http://example.com/api/me', { headers: { 'x-forwarded-proto': 'https, http' } })),
      true
    );
    assert.equal(isSecureRequest(new Request('http://example.com/api/me')), false);

    const setCookie = makeSessionCookie('abc+123', 3600, true);
    assert.ok(setCookie.includes(`${SESSION_COOKIE}=abc%2B123`));
    assert.ok(setCookie.includes('HttpOnly'));
    assert.ok(setCookie.includes('SameSite=Lax'));
    assert.ok(setCookie.includes('; Secure'));
    assert.ok(setCookie.includes('Max-Age=3600'));

    const clearCookie = clearSessionCookie(false);
    assert.ok(clearCookie.includes(`${SESSION_COOKIE}=;`));
    assert.ok(clearCookie.includes('Max-Age=0'));
    assert.equal(clearCookie.includes('; Secure'), false);
  });

  it('normalizes student IDs and campus emails', () => {
    assert.deepEqual(normalizeStudentEmail('  '), { studentId: '', email: '', isEmail: false, valid: false });
    assert.deepEqual(normalizeStudentEmail('20260001'), {
      studentId: '20260001',
      email: '20260001@rippling.local',
      isEmail: false,
      valid: true
    });
    assert.deepEqual(normalizeStudentEmail('ab'), {
      studentId: 'ab',
      email: 'ab@rippling.local',
      isEmail: false,
      valid: false
    });
    assert.deepEqual(normalizeStudentEmail('Alice_01@Campus.EDU.CN'), {
      studentId: 'alice_01',
      email: 'alice_01@campus.edu.cn',
      isEmail: true,
      valid: true
    });
    assert.equal(normalizeStudentEmail('bad@localhost').valid, false);
  });

  it('resolves session from db and rejects banned users or missing cookies', async () => {
    const noCookie = await resolveSession(createMockDb(), new Request('http://localhost/'));
    assert.equal(noCookie.session, null);

    const token = 'raw-session-token';
    const expectedHash = await hashSessionToken(token);
    const dbValid = createMockDb({
      firstResult: (_sql, args) => {
        assert.equal(args[0], expectedHash);
        return {
          session_id: 'ses_1',
          token: expectedHash,
          expires_at: '2099-01-01T00:00:00.000Z',
          id: 'usr_1',
          student_id: '20260001',
          email: '20260001@rippling.local',
          name: 'Alice',
          role: 'user',
          level: 2,
          name_color: '#1E7A4B',
          badge: null,
          permissions: '31',
          is_banned: 0
        };
      }
    });
    const req = new Request('http://localhost/', { headers: { cookie: `${SESSION_COOKIE}=${token}` } });
    const resolved = await resolveSession(dbValid, req);
    assert.equal(resolved.token, token);
    assert.equal(resolved.user.id, 'usr_1');
    assert.equal(resolved.session.id, 'ses_1');

    const dbBanned = createMockDb({
      firstResult: { id: 'usr_2', is_banned: 1 }
    });
    const bannedRes = await resolveSession(dbBanned, req);
    assert.equal(bannedRes.session, null);
    assert.equal(bannedRes.user, null);
  });
});

describe('shared/http.js', () => {
  it('builds json, ok, and fail responses with security headers', async () => {
    const rOk = ok({ hello: 'world' }, { 'X-Custom': '1' });
    assert.equal(rOk.status, 200);
    assert.equal(rOk.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(rOk.headers.get('Cache-Control'), 'no-store');
    assert.equal(rOk.headers.get('X-Custom'), '1');
    assert.deepEqual(await rOk.json(), { success: true, data: { hello: 'world' } });

    const rFail = fail('BAD_INPUT', '参数错误', 422);
    assert.equal(rFail.status, 422);
    assert.deepEqual(await rFail.json(), { success: false, error: { code: 'BAD_INPUT', message: '参数错误' } });

    const rRaw = json({ ping: 'pong' }, 201);
    assert.equal(rRaw.status, 201);
  });

  it('readBody parses objects safely and rejects oversized payloads with 413', async () => {
    const valid = await readBody(new Request('http://localhost/', { method: 'POST', body: '{"a":1}' }));
    assert.deepEqual(valid, { a: 1 });

    const arr = await readBody(new Request('http://localhost/', { method: 'POST', body: '[1,2]' }));
    assert.deepEqual(arr, {});

    const invalid = await readBody(new Request('http://localhost/', { method: 'POST', body: '{bad' }));
    assert.deepEqual(invalid, {});

    await assert.rejects(
      readBody(
        new Request('http://localhost/', {
          method: 'POST',
          headers: { 'content-length': String(2 * 1024 * 1024) },
          body: '{}'
        })
      ),
      (err) => err.status === 413 && err.code === 'PAYLOAD_TOO_LARGE'
    );
  });

  it('extracts client IP and enforces rate limits and account lockouts', () => {
    const req1 = new Request('http://localhost/', {
      headers: { 'cf-connecting-ip': '::ffff:203.0.113.5, 10.0.0.1' }
    });
    assert.equal(getClientIp(req1), '203.0.113.5');

    const req2 = new Request('http://localhost/', {
      headers: { 'x-rippling-client-ip': '198.51.100.2' }
    });
    assert.equal(getClientIp(req2), '198.51.100.2');
    assert.equal(getClientIp(new Request('http://localhost/')), 'unknown');

    const ipReq = new Request('http://localhost/', { headers: { 'cf-connecting-ip': '192.0.2.77' } });
    assert.equal(checkAuthRateLimit(ipReq, 'unit_test_auth', 2), true);
    assert.equal(checkAuthRateLimit(ipReq, 'unit_test_auth', 2), true);
    assert.equal(checkAuthRateLimit(ipReq, 'unit_test_auth', 2), false);

    assert.equal(checkIpRateLimit(ipReq, 1, 60_000), true);
    assert.equal(checkIpRateLimit(ipReq, 1, 60_000), false);

    assert.equal(checkWriteRateLimit('', 'post', 1), false);
    assert.equal(checkWriteRateLimit('usr_rate_1', 'post', 1), true);
    assert.equal(checkWriteRateLimit('usr_rate_1', 'post', 1), false);

    const acc = 'lockout_user_1';
    assert.equal(checkAccountLockout('login', acc), true);
    for (let i = 0; i < 5; i++) recordAuthFailure('login', acc);
    assert.equal(checkAccountLockout('login', acc), false);
    clearAuthFailure('login', acc);
    assert.equal(checkAccountLockout('login', acc), true);
  });

  it('detects unique constraint errors without misclassifying FK/NOT NULL and escapes LIKE wildcards', () => {
    assert.equal(isUniqueConstraintError(new Error('SQLITE_CONSTRAINT_UNIQUE: failed')), true);
    assert.equal(isUniqueConstraintError(new Error('UNIQUE constraint failed: user.student_id')), true);
    assert.equal(isUniqueConstraintError(new Error('SQLITE_CONSTRAINT_PRIMARYKEY: failed')), true);
    assert.equal(isUniqueConstraintError(new Error('FOREIGN KEY constraint failed')), false);
    assert.equal(isUniqueConstraintError(new Error('NOT NULL constraint failed: post.content')), false);
    assert.equal(isUniqueConstraintError(new Error('network timeout')), false);
    /* 统一用 '!' 作为 LIKE 转义符，与 SQL 中的 ESCAPE '!' 保持一致：
       只转义 ! % _ 三个字符，反斜杠按普通字符保留 */
    assert.equal(escapeLike('100%_\\test'), '100!%!_\\test');
    assert.equal(escapeLike('a!b'), 'a!!b');
  });
});

describe('js/markdown.js', () => {
  const mdPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../js/markdown.js');
  const mdCode = fs.readFileSync(mdPath, 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(mdCode, sandbox);
  const { render, strip } = sandbox.window.Markdown;

  it('renders === lines without infinite loop and supports hr/XSS safety', () => {
    assert.equal(render('==='), '<p>===</p>');
    assert.equal(render('title\n===\nnext'), '<p>title<br>===<br>next</p>');
    assert.equal(render('---'), '<hr>');
    const xss = render('[click](javascript:alert(1)) <script>alert(1)</script>');
    assert.equal(xss.includes('<script>'), false);
    assert.equal(xss.includes('javascript:'), false);
    assert.equal(strip('# Title\n**bold**'), 'Title bold');
  });
});

describe('middleware/loginWall.js', () => {
  it('isolates wall cache per db instance and invalidates cleanly', async () => {
    invalidateLoginWallCache();
    const dbHard = createMockDb({
      firstResult: { initialized: 1, value: JSON.stringify({ loginWall: 'hard' }), updated_at: '1' }
    });
    const dbNone = createMockDb({
      firstResult: { initialized: 1, value: JSON.stringify({ loginWall: 'none' }), updated_at: '1' }
    });
    const req = new Request('http://localhost/api/recommend');
    const rHard = await checkLoginWall(dbHard, req, null);
    assert.equal(rHard.status, 401);
    const rNone = await checkLoginWall(dbNone, req, null);
    assert.equal(rNone, null);
  });
});

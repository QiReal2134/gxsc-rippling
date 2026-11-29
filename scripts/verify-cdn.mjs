/* ==========================================================================
   CDN Config Verification · 校验 CDN 预设、真实 IP 提取、CSP、缓存头与服务端集成
   ========================================================================== */

import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createCampusServer } from '../server.mjs';
import { buildCspHeader, getStaticCachePolicy, parseCdnDomains, resolveCdnConfig } from '../src/shared/cdn.js';
import { getClientIp } from '../src/shared/http.js';

/* 1. 域名解析与预设校验 */
const parsed = parseCdnDomains('cdn.example.com, https://static.example.com:8443/path');
assert.deepEqual(parsed.origins, ['https://cdn.example.com', 'https://static.example.com:8443']);
assert.deepEqual(parsed.hosts, ['cdn.example.com', 'static.example.com:8443']);

const aliCdn = resolveCdnConfig({ CDN_PROVIDER: 'aliyun', CDN_DOMAIN: 'cdn.example.com' });
assert.equal(aliCdn.enabled, true);
assert.equal(aliCdn.ipHeaders[0], 'ali-cdn-real-ip');

const customCdn = resolveCdnConfig({ CDN_PROVIDER: 'custom', CDN_IP_HEADER: 'X-Custom-IP' });
assert.equal(customCdn.ipHeaders[0], 'x-custom-ip');

/* 2. 真实 IP 提取 */
const aliReq = new Request('https://cdn.example.com/api/health', {
  headers: { 'ali-cdn-real-ip': '203.0.113.10, 10.0.0.1' },
});
assert.equal(getClientIp(aliReq, aliCdn), '203.0.113.10');

const eoCdn = resolveCdnConfig({ CDN_PROVIDER: 'edgeone' });
const eoReq = new Request('https://example.com/api/health', {
  headers: { 'eo-connecting-ip': '::ffff:198.51.100.22' },
});
assert.equal(getClientIp(eoReq, eoCdn), '198.51.100.22');

/* 3. CSP 与缓存头策略 */
const csp = buildCspHeader(['https://cdn.example.com']);
const scriptCsp = csp.split(';').find((d) => d.trim().startsWith('script-src')) || '';
assert.ok(scriptCsp.includes("'self'") && scriptCsp.includes("'sha256-") && scriptCsp.includes('https://cdn.example.com'));
assert.equal(scriptCsp.includes("'unsafe-inline'"), false, 'script-src 不得启用 unsafe-inline');
assert.equal(scriptCsp.includes("'unsafe-eval'"), false, 'script-src 不得启用 unsafe-eval');
assert.equal(getStaticCachePolicy('/index.html', aliCdn).cdnCacheControl, 'no-store');
assert.equal(getStaticCachePolicy('/ds.css', aliCdn).cdnCacheControl, 'public, max-age=300, stale-while-revalidate=60');
assert.equal(getStaticCachePolicy('/vendor/vue.global.prod.js', aliCdn).cdnCacheControl, 'public, max-age=604800');

/* 4. 服务端集成测试（Host 白名单 + CSP + CDN-Cache-Control + CSRF 放行） */
const tmpDb = path.join(os.tmpdir(), `rippling-cdn-${Date.now()}.sqlite`);
let server;
let db;
try {
  ({ server, db } = createCampusServer({
    dbPath: tmpDb,
    ipRateLimit: 0,
    cdnProvider: 'aliyun',
    cdnDomain: 'cdn.example.com',
  }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const cssRes = await fetch(`${base}/ds.css`, {
    headers: { Host: 'cdn.example.com' },
  });
  assert.equal(cssRes.status, 200);
  assert.ok(cssRes.headers.get('content-security-policy')?.includes('https://cdn.example.com'));
  assert.equal(cssRes.headers.get('cdn-cache-control'), 'public, max-age=300, stale-while-revalidate=60');

  const htmlRes = await fetch(`${base}/`, {
    headers: { Host: 'cdn.example.com' },
  });
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers.get('cdn-cache-control'), 'no-store');

  const csrfRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: {
      Host: 'cdn.example.com',
      Origin: 'https://cdn.example.com',
      'Content-Type': 'application/json',
      'Ali-CDN-Real-IP': '203.0.113.88',
    },
    body: JSON.stringify({ account: 'nonexistent', password: 'wrongpassword' }),
  });
  assert.notEqual(csrfRes.status, 403, 'CDN_DOMAIN 应自动通过 CSRF Origin 校验');

  const logged = await db.prepare('SELECT ip FROM ip_access_log WHERE ip = ?').bind('203.0.113.88').first();
  assert.equal(logged?.ip, '203.0.113.88', '应通过 Ali-CDN-Real-IP 记录真实访客 IP');

  console.log('[verify-cdn] 全部 CDN 配置与集成测试通过。');
} finally {
  if (server) await new Promise((r) => server.close(r));
  try {
    db?.close?.();
  } catch {
    // ignore close error
  }
  try {
    fs.rmSync(tmpDb, { force: true });
  } catch {
    // ignore cleanup error
  }
}

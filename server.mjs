/* ==========================================================================
   Local Full-Stack Server · 静态资源 + /api/* 统一服务（默认 http://127.0.0.1:8788）
   基于 Node 24 原生 http + MySQL 8.4 LTS（mysql2/promise）
   ========================================================================== */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { NodeD1Database, applyMigrations } from './src/db/node-d1.js';
import {
  MySQLD1Database,
  applyMysqlMigrations,
  ensureMysqlDatabaseExists,
  resolveMysqlConfig,
} from './src/db/mysql-d1.js';
import { handleApiRequest } from './src/app.js';
import { getSiteConfigRow } from './src/db/config.js';
import { buildAdminDeniedHtml, checkAdminPageAccess } from './src/middleware/auth.js';
import { buildCspHeader, getStaticCachePolicy, resolveCdnConfig } from './src/shared/cdn.js';
import { extractRightmostIp, normalizeValidIp } from './src/shared/http.js';

const brotliAsync = promisify(zlib.brotliCompress);
const gzipAsync = promisify(zlib.gzip);
const COMPRESS_MIN_BYTES = 256;
const COMPRESSIBLE_RE = /^(text\/|application\/(json|javascript|xml)|image\/svg\+xml)/i;

function negotiateEncoding(req) {
  const raw = String(req.headers['accept-encoding'] || '').toLowerCase();
  if (raw.includes('br')) return 'br';
  if (raw.includes('gzip')) return 'gzip';
  return '';
}

function computeHtmlInlineScriptHashes(buf) {
  const html = buf.toString('utf8');
  const hashes = [];
  const re = /<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = re.exec(html)) !== null) {
    const tagOpen = match[0].slice(0, match[0].indexOf('>') + 1);
    if (/\bsrc\s*=/i.test(tagOpen)) continue;
    const body = match[1] || '';
    if (!body.trim()) continue;
    const digest = createHash('sha256').update(body, 'utf8').digest('base64');
    hashes.push(`'sha256-${digest}'`);
  }
  return hashes;
}

async function compressIfBeneficial(buf, contentType, encoding) {
  if (!encoding || !buf || buf.length < COMPRESS_MIN_BYTES || !COMPRESSIBLE_RE.test(String(contentType || ''))) {
    return { body: buf, encoding: '' };
  }
  try {
    const out =
      encoding === 'br'
        ? await brotliAsync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } })
        : await gzipAsync(buf, { level: 6 });
    if (out.length < buf.length) return { body: out, encoding };
  } catch {
    /* 压缩失败时回退原始响应体 */
  }
  return { body: buf, encoding: '' };
}

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const REAL_ROOT = fs.realpathSync(ROOT);
const MAX_BODY_BYTES = 1024 * 1024; // 1 MB
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};
const ALLOWED_STATIC_EXTS = new Set(Object.keys(MIME));
const BLOCKED_PREFIXES = ['/.data', '/.git', '/.agents', '/.workbuddy', '/.wrangler', '/migrations', '/src', '/scripts', '/docs', '/test'];
const BLOCKED_FILES = new Set([
  '/server.mjs',
  '/package.json',
  '/package-lock.json',
  '/wrangler.worker.jsonc',
  '/wrangler.jsonc',
  '/wrangler.json',
  '/tsconfig.json',
  '/jsconfig.json',
  '/.gitignore',
  '/.assetsignore',
  '/.env',
]);
const KNOWN_PROXY_IP_HEADERS = new Set([
  'x-forwarded-for',
  'x-real-ip',
  'cf-connecting-ip',
  'true-client-ip',
  'ali-cdn-real-ip',
  'eo-connecting-ip',
]);

function isLoopbackAddress(addr) {
  const clean = String(addr || '').trim().replace(/^::ffff:/i, '');
  return clean === '127.0.0.1' || clean === '::1';
}

function appendVary(res, value) {
  const existing = String(res.getHeader('Vary') || '');
  if (!existing) {
    res.setHeader('Vary', value);
    return;
  }
  const parts = existing.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!parts.includes(value.toLowerCase())) {
    res.setHeader('Vary', `${existing}, ${value}`);
  }
}

function isAllowedHost(host, trustedOrigins, trustProxy, cdnHosts = [], socketIsLoopback = false, hasForwardedHost = false, nodeEnv = process.env.NODE_ENV) {
  if (!host || !/^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(host)) return false;
  const hostLower = host.toLowerCase();
  if (cdnHosts.includes(hostLower)) return true;
  const envAllowed = String(process.env.ALLOWED_HOSTS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (envAllowed.length) return envAllowed.includes(hostLower);
  const hostname = host.split(':')[0].toLowerCase();
  if ((hostname === '127.0.0.1' || hostname === 'localhost') && socketIsLoopback && !hasForwardedHost) return true;
  if (!trustProxy && nodeEnv !== 'production') return true;
  return String(trustedOrigins || '')
    .split(',')
    .some((origin) => {
      try {
        return new URL(origin.trim()).host.toLowerCase() === hostLower;
      } catch {
        return false;
      }
    });
}

function resolveAutoSeed(options = {}) {
  if (options.autoSeed !== undefined) return String(options.autoSeed);
  if (process.env.AUTO_SEED !== undefined) return process.env.AUTO_SEED;
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV;
  return nodeEnv === 'production' ? 'false' : 'true';
}

export function createCampusServer(options = {}) {
  /* 与 scripts/migrate.mjs 保持同一判定：DB_DRIVER=sqlite 或显式给出 SQLITE_PATH 都走 SQLite。
     deploy-linux.sh 只写入 SQLITE_PATH，此前这里只认 DB_DRIVER，导致 VPS 部署去连
     MySQL 127.0.0.1:3306 并直接启动失败。 */
  const useSqlite = Boolean(options.dbPath) || process.env.DB_DRIVER === 'sqlite' || Boolean(process.env.SQLITE_PATH);
  let db;
  let dbReady = Promise.resolve();
  if (options.db) {
    db = options.db;
  } else if (useSqlite) {
    const dbPath = options.dbPath || process.env.SQLITE_PATH || path.join(ROOT, '.data', 'rippling.sqlite');
    db = new NodeD1Database(dbPath);
    applyMigrations(db, path.join(ROOT, 'migrations'));
  } else {
    const mysqlConfig = resolveMysqlConfig(options.mysql || options);
    db = new MySQLD1Database(mysqlConfig);
    dbReady = (async () => {
      await ensureMysqlDatabaseExists(mysqlConfig);
      await applyMysqlMigrations(db, path.join(ROOT, 'migrations'));
    })();
  }

  const cdnEnv = {
    CDN_PROVIDER: options.cdnProvider ?? process.env.CDN_PROVIDER ?? 'none',
    CDN_DOMAIN: options.cdnDomain ?? process.env.CDN_DOMAIN ?? process.env.CDN_ORIGINS ?? '',
    CDN_IP_HEADER: options.cdnIpHeader ?? process.env.CDN_IP_HEADER ?? '',
    CDN_STATIC_TTL: options.cdnStaticTtl ?? process.env.CDN_STATIC_TTL ?? '',
    CDN_VENDOR_TTL: options.cdnVendorTtl ?? process.env.CDN_VENDOR_TTL ?? '',
  };
  const cdnConfig = resolveCdnConfig(cdnEnv);
  const cdnTrustedHeaders = new Set(cdnConfig.ipHeaders);
  const cspHeader = buildCspHeader(cdnConfig.origins);
  const isDevServer = (options.nodeEnv ?? process.env.NODE_ENV) !== 'production';
  const hasExplicitStaticTtl = options.cdnStaticTtl !== undefined || process.env.CDN_STATIC_TTL !== undefined;

  const trustProxy = options.trustProxy ?? (
    process.env.TRUST_PROXY !== undefined
      ? process.env.TRUST_PROXY === 'true'
      : cdnConfig.enabled
  );
  const trustCfProxy = options.trustCfProxy ?? (process.env.TRUST_CF_PROXY === 'true' || cdnConfig.provider === 'cloudflare');
  const trustedOrigins = options.trustedOrigins || process.env.TRUSTED_ORIGINS || 'http://127.0.0.1:8788,http://localhost:8788';

  const env = {
    DB: db,
    NODE_ENV: options.nodeEnv ?? process.env.NODE_ENV ?? '',
    AUTO_SEED: resolveAutoSeed(options),
    TRUSTED_ORIGINS: trustedOrigins,
    SETUP_TOKEN: options.setupToken ?? process.env.SETUP_TOKEN ?? '',
    REGISTER_INVITE_CODE: options.registerInviteCode ?? process.env.REGISTER_INVITE_CODE ?? '',
    ALLOWED_EMAIL_DOMAINS: options.allowedEmailDomains ?? process.env.ALLOWED_EMAIL_DOMAINS ?? '',
    IP_RATE_LIMIT: options.ipRateLimit ?? process.env.IP_RATE_LIMIT ?? '',
    ...cdnEnv,
  };

  const server = http.createServer(async (req, res) => {
    try {
      const socketAddr = req.socket?.remoteAddress || '127.0.0.1';
      const socketIsLoopback = isLoopbackAddress(socketAddr);
      const hasForwardedHost = Boolean(req.headers['x-forwarded-host']);
      const hostHeader = String(req.headers.host || '127.0.0.1:8788').trim();
      if (!isAllowedHost(hostHeader, trustedOrigins, trustProxy, cdnConfig.hosts, socketIsLoopback, hasForwardedHost, env.NODE_ENV)) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
        res.end('Bad Request');
        return;
      }
      const allowProxyHeaders = trustProxy && (socketIsLoopback || cdnConfig.enabled || process.env.ALLOW_REMOTE_PROXY === 'true');
      const fwdProto = allowProxyHeaders ? String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() : '';
      const proto = fwdProto === 'https' ? 'https' : 'http';
      let parsed;
      try {
        parsed = new URL(`${proto}://${hostHeader}${req.url || '/'}`);
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
        res.end('Bad Request');
        return;
      }
      const fullUrl = parsed.href;

      /* 1. /api/* 交由统一 Worker 路由处理 */
      if (parsed.pathname === '/api' || parsed.pathname.startsWith('/api/')) {
        try {
          const chunks = [];
          let totalBytes = 0;
          for await (const chunk of req) {
            totalBytes += chunk.length;
            if (totalBytes > MAX_BODY_BYTES) {
              res.writeHead(413, {
                'Content-Type': 'application/json; charset=utf-8',
                'X-Content-Type-Options': 'nosniff',
                Connection: 'close',
              });
              res.end(JSON.stringify({ success: false, error: { code: 'PAYLOAD_TOO_LARGE', message: '请求体过大（上限 1MB）' } }));
              req.destroy();
              return;
            }
            chunks.push(chunk);
          }
          const bodyBuf = chunks.length ? Buffer.concat(chunks) : undefined;

          const validSocketIp = normalizeValidIp(socketAddr) || '127.0.0.1';
          const headers = new Headers();
          for (const [k, v] of Object.entries(req.headers)) {
            const low = k.toLowerCase();
            if (low === 'x-rippling-client-ip') continue;
            if (!allowProxyHeaders && (low === 'x-forwarded-proto' || low === 'x-forwarded-host')) continue;
            if (KNOWN_PROXY_IP_HEADERS.has(low) || cdnTrustedHeaders.has(low)) {
              if (cdnTrustedHeaders.has(low) && allowProxyHeaders) {
                /* 允许受信任 CDN 真实 IP 头 */
              } else if (trustCfProxy && allowProxyHeaders && (low === 'cf-connecting-ip' || low === 'true-client-ip')) {
                /* 允许受信任 Cloudflare 代理头 */
              } else if (allowProxyHeaders && (low === 'x-real-ip' || low === 'x-forwarded-for')) {
                /* 允许受信任本地反代头 */
              } else {
                continue;
              }
            }
            if (Array.isArray(v)) v.forEach((item) => headers.append(k, item));
            else if (v !== undefined) headers.set(k, v);
          }
          const validRealIp = allowProxyHeaders
            ? normalizeValidIp(String(req.headers['x-real-ip'] || '').split(',')[0])
            : '';
          const validXffIp = allowProxyHeaders
            ? extractRightmostIp(req.headers['x-forwarded-for'])
            : '';
          const realIpFromProxy = validRealIp || validXffIp || validSocketIp;
          headers.set('x-rippling-client-ip', realIpFromProxy);

          const webReq = new Request(fullUrl, {
            method: req.method || 'GET',
            headers,
            body: req.method === 'GET' || req.method === 'HEAD' ? undefined : bodyBuf,
          });

          const webRes = await handleApiRequest(webReq, env);
          res.statusCode = webRes.status;
          webRes.headers.forEach((val, key) => {
            const low = key.toLowerCase();
            if (low !== 'set-cookie' && low !== 'content-length') res.setHeader(key, val);
          });
          const setCookies = typeof webRes.headers.getSetCookie === 'function'
            ? webRes.headers.getSetCookie()
            : (webRes.headers.get('set-cookie') ? [webRes.headers.get('set-cookie')] : []);
          if (setCookies.length) {
            res.setHeader('Set-Cookie', setCookies);
          }
          const rawBuf = Buffer.from(await webRes.arrayBuffer());
          const alreadyEncoded = webRes.headers.has('content-encoding');
          const { body: outBuf, encoding } = alreadyEncoded
            ? { body: rawBuf, encoding: '' }
            : await compressIfBeneficial(rawBuf, webRes.headers.get('content-type'), negotiateEncoding(req));
          if (encoding) {
            res.setHeader('Content-Encoding', encoding);
            appendVary(res, 'Accept-Encoding');
          }
          res.end(req.method === 'HEAD' ? undefined : outBuf);
        } catch (err) {
          if (err?.code !== 'ECONNRESET' && err?.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
            console.error('[Server API Error]', err);
          }
          if (!res.headersSent && !res.writableEnded && !res.destroyed) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
            res.end(JSON.stringify({ success: false, error: { code: 'SERVER_ERROR', message: '服务器内部错误' } }));
          }
        }
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, {
          'Content-Type': 'text/plain; charset=utf-8',
          Allow: 'GET, HEAD',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end('Method Not Allowed');
        return;
      }

      /* 2. favicon 静音响应，避免浏览器控制台报 404 */
      if (parsed.pathname === '/favicon.ico') {
        res.writeHead(204, {
          'Cache-Control': 'public, max-age=86400',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end();
        return;
      }

      /* 3. 静态文件服务（大小写无关拦截隐藏目录、数据库与服务端源码 + 严格边界及软链校验） */
      let relPath;
      try {
        relPath = decodeURIComponent(parsed.pathname);
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
        res.end('Bad Request');
        return;
      }
      if (relPath === '/') relPath = '/index.html';
      if (/^\/admin(\.html)?\/?$/i.test(relPath)) relPath = '/admin.html';
      if (relPath === '/tokens') relPath = '/tokens.html';
      if (relPath === '/chat') relPath = '/chat.html';
      if (relPath === '/compose') relPath = '/compose.html';
      if (relPath === '/post' || relPath.startsWith('/post/')) relPath = '/post.html';

      const normalizedPosix = path.posix.normalize(relPath.replace(/\\/g, '/'));
      const lowerPosix = normalizedPosix.toLowerCase();
      const isHiddenSegment = lowerPosix.split('/').some((seg) => seg.startsWith('.'));
      const isRootJsonConfig = /^\/[^/]+\.json$/i.test(lowerPosix);
      if (
        isHiddenSegment ||
        isRootJsonConfig ||
        BLOCKED_FILES.has(lowerPosix) ||
        BLOCKED_PREFIXES.some((p) => lowerPosix === p || lowerPosix.startsWith(`${p}/`))
      ) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
        res.end('Forbidden');
        return;
      }

      const filePath = path.resolve(ROOT, `.${normalizedPosix}`);
      const relFromRoot = path.relative(ROOT, filePath);
      if (!relFromRoot || relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
        res.end('Forbidden');
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      if (!ALLOWED_STATIC_EXTS.has(ext)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
        res.end('Forbidden');
        return;
      }

      const isAdminPage = lowerPosix === '/admin.html';
      if (isAdminPage) {
        const gateReq = new Request(fullUrl, {
          method: req.method || 'GET',
          headers: req.headers.cookie ? { cookie: String(req.headers.cookie) } : {},
        });
        const gate = await checkAdminPageAccess(db, gateReq);
        if (!gate.allowed) {
          const deniedHeaders = {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'private, no-store',
            'CDN-Cache-Control': 'no-store',
            Vary: 'Cookie',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'SAMEORIGIN',
            'Referrer-Policy': 'same-origin',
            'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Content-Security-Policy': cspHeader,
          };
          if (proto === 'https') {
            deniedHeaders['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
          }
          res.writeHead(gate.status, deniedHeaders);
          res.end(req.method === 'HEAD' ? undefined : buildAdminDeniedHtml(gate.status, gate.message));
          return;
        }
      }

      fs.realpath(filePath, (realErr, realFilePath) => {
        if (realErr) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
          res.end('Not Found');
          return;
        }
        const relReal = path.relative(REAL_ROOT, realFilePath);
        if (!relReal || relReal.startsWith('..') || path.isAbsolute(relReal)) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
          res.end('Forbidden');
          return;
        }

        fs.stat(realFilePath, (statErr, stat) => {
          if (statErr || !stat.isFile()) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
            res.end('Not Found');
            return;
          }

          const contentType = MIME[ext] || 'application/octet-stream';
          const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
          const normalizedEtag = etag.replace(/^W\//i, '');
          const { cacheControl, cdnCacheControl } = getStaticCachePolicy(lowerPosix, cdnConfig);
          const devCacheControl = (isDevServer && !hasExplicitStaticTtl && !lowerPosix.startsWith('/vendor/'))
            ? 'no-cache, must-revalidate'
            : cacheControl;
          const effectiveCacheControl = isAdminPage ? 'private, no-store' : devCacheControl;
          const isNoStore = effectiveCacheControl.toLowerCase().includes('no-store');

          const corpPolicy = cdnConfig.enabled ? 'same-site' : 'same-origin';
          const staticHeaders = {
            'Content-Type': contentType,
            'Cache-Control': effectiveCacheControl,
            'CDN-Cache-Control': isAdminPage ? 'no-store' : cdnCacheControl,
            'Last-Modified': stat.mtime.toUTCString(),
            Vary: isAdminPage ? 'Cookie, Accept-Encoding' : 'Accept-Encoding',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'SAMEORIGIN',
            'Referrer-Policy': 'same-origin',
            'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Resource-Policy': corpPolicy,
            'X-DNS-Prefetch-Control': 'off',
            'Content-Security-Policy': cspHeader,
          };
          if (!isNoStore) {
            staticHeaders.ETag = etag;
          }
          if (proto === 'https') {
            staticHeaders['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
          }

          if (!isNoStore) {
            const ifNoneMatch = String(req.headers['if-none-match'] || '');
            const etagMatched = ifNoneMatch && ifNoneMatch.split(',').some((tag) => {
              const t = tag.trim();
              if (!t) return false;
              return t === '*' || t.replace(/^W\//i, '') === normalizedEtag;
            });
            const ifModifiedSince = req.headers['if-modified-since'];
            let modifiedSinceMatched = false;
            if (!ifNoneMatch && ifModifiedSince) {
              const imsMs = Date.parse(String(ifModifiedSince));
              if (Number.isFinite(imsMs) && Math.floor(stat.mtimeMs / 1000) * 1000 <= imsMs) {
                modifiedSinceMatched = true;
              }
            }
            if (etagMatched || modifiedSinceMatched) {
              res.writeHead(304, staticHeaders);
              res.end();
              return;
            }
          }

          fs.readFile(realFilePath, async (err, buf) => {
            try {
              if (res.writableEnded || res.destroyed) return;
              if (err) {
                res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
                res.end('Not Found');
                return;
              }
              if (isDevServer && ext === '.html') {
                const dynamicHashes = computeHtmlInlineScriptHashes(buf);
                if (dynamicHashes.length) {
                  staticHeaders['Content-Security-Policy'] = buildCspHeader(cdnConfig.origins, dynamicHashes);
                }
              }
              const { body: outBuf, encoding } = await compressIfBeneficial(buf, contentType, negotiateEncoding(req));
              if (res.writableEnded || res.destroyed) return;
              if (encoding) staticHeaders['Content-Encoding'] = encoding;
              staticHeaders['Content-Length'] = outBuf.length;
              res.writeHead(200, staticHeaders);
              res.end(req.method === 'HEAD' ? undefined : outBuf);
            } catch (staticErr) {
              console.error('[Server Static Error]', staticErr);
              if (!res.headersSent && !res.writableEnded && !res.destroyed) {
                res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
                res.end('Internal Server Error');
              }
            }
          });
        });
      });
    } catch (err) {
      console.error('[Server Unhandled Error]', err);
      if (!res.headersSent && !res.writableEnded && !res.destroyed) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
        res.end('Internal Server Error');
      }
    }
  });

  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  server.on('clientError', (err, socket) => {
    if (err?.code === 'ECONNRESET' || !socket.writable) return;
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  });

  return { server, db, dbReady };
}

/* ==========================================================================
   启动自检：生产模式 + 未初始化 + 无 SETUP_TOKEN + 无超管
   ==========================================================================
   这四个条件同时成立时，/api/setup/initialize 会固定 403，而站点又没有管理员可登录，
   表现为「服务活着、端口通、但永远进不去」的死锁。这里在启动阶段就诊断并退出，
   把问题暴露在部署日志里，而不是留到运维去猜。
   ========================================================================== */
async function assertSetupReadiness(db) {
  if ((process.env.NODE_ENV || '') !== 'production') return;
  if (String(process.env.SETUP_TOKEN || '').trim()) return;

  let initialized = false;
  let hasSuperAdmin = false;
  try {
    ({ initialized } = await getSiteConfigRow(db));
    if (!initialized) {
      hasSuperAdmin = Boolean(
        await db.prepare("SELECT id FROM user WHERE role = 'super_admin' LIMIT 1").first()
      );
    }
  } catch (err) {
    console.warn('[Rippling] 初始化自检跳过（数据库暂不可用）：', err?.message || err);
    return;
  }
  if (initialized || hasSuperAdmin) return;

  console.error('');
  console.error('================================================================');
  console.error(' 启动中止：站点尚未初始化，但生产模式缺少 SETUP_TOKEN');
  console.error('================================================================');
  console.error(` NODE_ENV=production 且 SETUP_TOKEN 为空，当前站点既没有管理员账号，`);
  console.error(` 初始化接口又会固定返回 403 SETUP_TOKEN_REQUIRED —— 无法完成首次部署。`);
  console.error('');
  console.error(' 任选其一修复：');
  console.error('   1) 设置初始化令牌（推荐）：');
  console.error('        export SETUP_TOKEN=$(openssl rand -hex 24)');
  console.error('        # 写入 .env 后重启，再用 x-setup-token 请求头调用 /api/setup/initialize');
  console.error('   2) 若确为本机调试：');
  console.error('        NODE_ENV=development 或 ALLOW_LOCAL_SETUP=true');
  console.error('================================================================');
  console.error('');
  process.exit(1);
}

/* 直接执行 node server.mjs 时启动监听，并在退出信号时排空请求且安全关闭数据库连接池 */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8788);
  const host = process.env.HOST || '127.0.0.1';
  const { server, db, dbReady } = createCampusServer();
  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Rippling] 收到 ${signal}，正在等待在途请求完成并关闭数据库连接...`);
    const forceTimer = setTimeout(async () => {
      try { await db.close(); } catch {}
      process.exit(1);
    }, 5000);
    forceTimer.unref();
    server.close(async () => {
      clearTimeout(forceTimer);
      try { await db.close(); } catch {}
      process.exit(0);
    });
    server.closeIdleConnections?.();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  await dbReady;
  await assertSetupReadiness(db);
  server.listen(port, host, () => {
    console.log(`[Rippling] 校园论坛全栈服务已启动 (MySQL 8.4 LTS): http://${host}:${port}`);
    if (process.env.NODE_ENV !== 'production' && process.env.AUTO_SEED !== 'false') {
      console.log('           默认管理员账号: 20240001 (或 admin) / 密码: admin123456');
    }
  });
}

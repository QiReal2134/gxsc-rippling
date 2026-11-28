/* ==========================================================================
   Local Full-Stack Server · 静态资源 + /api/* 统一服务（默认 http://127.0.0.1:8788）
   基于 Node 24 原生 http + node:sqlite，无需第三方依赖即可一键启动全栈
   ========================================================================== */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { NodeD1Database, applyMigrations } from './src/db/node-d1.js';
import { handleApiRequest } from './src/app.js';
import { buildCspHeader, getStaticCachePolicy, resolveCdnConfig } from './src/shared/cdn.js';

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
const MAX_BODY_BYTES = 1024 * 1024; // 1 MB
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};
const ALLOWED_STATIC_EXTS = new Set(Object.keys(MIME));
const BLOCKED_PREFIXES = ['/.data', '/.git', '/.agents', '/.workbuddy', '/.wrangler', '/migrations', '/src', '/scripts', '/docs'];
const BLOCKED_FILES = new Set(['/server.mjs', '/package.json', '/package-lock.json', '/wrangler.worker.jsonc', '/.gitignore', '/.assetsignore', '/.env']);

function isAllowedHost(host, trustedOrigins, trustProxy, cdnHosts = []) {
  if (!host || !/^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(host)) return false;
  const hostLower = host.toLowerCase();
  if (cdnHosts.includes(hostLower)) return true;
  const envAllowed = String(process.env.ALLOWED_HOSTS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (envAllowed.length) return envAllowed.includes(hostLower);
  if (!trustProxy) return true;
  const hostname = host.split(':')[0].toLowerCase();
  if (hostname === '127.0.0.1' || hostname === 'localhost') return true;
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
  const dbPath = options.dbPath || process.env.SQLITE_PATH || path.join(ROOT, '.data', 'rippling.sqlite');
  const db = new NodeD1Database(dbPath);
  applyMigrations(db, path.join(ROOT, 'migrations'));

  const cdnEnv = {
    CDN_PROVIDER: options.cdnProvider ?? process.env.CDN_PROVIDER ?? 'none',
    CDN_DOMAIN: options.cdnDomain ?? process.env.CDN_DOMAIN ?? process.env.CDN_ORIGINS ?? '',
    CDN_IP_HEADER: options.cdnIpHeader ?? process.env.CDN_IP_HEADER ?? '',
    CDN_STATIC_TTL: options.cdnStaticTtl ?? process.env.CDN_STATIC_TTL ?? '',
    CDN_VENDOR_TTL: options.cdnVendorTtl ?? process.env.CDN_VENDOR_TTL ?? ''
  };
  const cdnConfig = resolveCdnConfig(cdnEnv);
  const cdnTrustedHeaders = new Set(cdnConfig.ipHeaders);
  const cspHeader = buildCspHeader(cdnConfig.origins);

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
    ...cdnEnv
  };

  const server = http.createServer(async (req, res) => {
    const hostHeader = String(req.headers.host || '127.0.0.1:8788').trim();
    if (!isAllowedHost(hostHeader, trustedOrigins, trustProxy, cdnConfig.hosts)) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }
    const fwdProto = trustProxy ? String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() : '';
    const proto = fwdProto === 'https' ? 'https' : 'http';
    let parsed;
    try {
      parsed = new URL(`${proto}://${hostHeader}${req.url || '/'}`);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }
    const fullUrl = parsed.href;

    /* 1. /api/* 交由统一 Worker 路由处理 */
    if (parsed.pathname.startsWith('/api/')) {
      try {
        const chunks = [];
        let totalBytes = 0;
        for await (const chunk of req) {
          totalBytes += chunk.length;
          if (totalBytes > MAX_BODY_BYTES) {
            res.writeHead(413, {
              'Content-Type': 'application/json; charset=utf-8',
              'Connection': 'close'
            });
            res.end(JSON.stringify({ success: false, error: { code: 'PAYLOAD_TOO_LARGE', message: '请求体过大（上限 1MB）' } }));
            req.destroy();
            return;
          }
          chunks.push(chunk);
        }
        const bodyBuf = chunks.length ? Buffer.concat(chunks) : undefined;

        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          const low = k.toLowerCase();
          if (low === 'x-rippling-client-ip') continue;
          if (!trustProxy && (low === 'x-forwarded-proto' || low === 'x-forwarded-host')) continue;
          if (!cdnTrustedHeaders.has(low)) {
            if (!trustCfProxy && (low === 'cf-connecting-ip' || low === 'true-client-ip')) continue;
            if (!trustProxy && !trustCfProxy && low === 'x-forwarded-for') continue;
          }
          if (Array.isArray(v)) v.forEach((item) => headers.append(k, item));
          else if (v !== undefined) headers.set(k, v);
        }
        headers.set('x-rippling-client-ip', req.socket?.remoteAddress || '127.0.0.1');

        const webReq = new Request(fullUrl, {
          method: req.method || 'GET',
          headers,
          body: req.method === 'GET' || req.method === 'HEAD' ? undefined : bodyBuf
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
          res.setHeader('Vary', 'Accept-Encoding');
        }
        res.end(req.method === 'HEAD' ? undefined : outBuf);
      } catch (err) {
        console.error('[Server API Error]', err);
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, error: { code: 'SERVER_ERROR', message: '服务器内部错误' } }));
      }
      return;
    }

    /* 2. favicon 静音响应，避免浏览器控制台报 404 */
    if (parsed.pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }

    /* 3. 静态文件服务（大小写无关拦截隐藏目录、数据库与服务端源码 + 严格边界校验） */
    let relPath;
    try {
      relPath = decodeURIComponent(parsed.pathname);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }
    if (relPath === '/') relPath = '/index.html';
    if (relPath === '/admin') relPath = '/admin.html';
    if (relPath === '/tokens') relPath = '/tokens.html';
    if (relPath === '/chat') relPath = '/chat.html';
    if (relPath === '/post' || relPath.startsWith('/post/')) relPath = '/post.html';

    const normalizedPosix = path.posix.normalize(relPath.replace(/\\/g, '/'));
    const lowerPosix = normalizedPosix.toLowerCase();
    const isHiddenSegment = lowerPosix.split('/').some((seg) => seg.startsWith('.'));
    if (
      isHiddenSegment ||
      BLOCKED_FILES.has(lowerPosix) ||
      BLOCKED_PREFIXES.some((p) => lowerPosix === p || lowerPosix.startsWith(p + '/'))
    ) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    const filePath = path.resolve(ROOT, '.' + normalizedPosix);
    const relFromRoot = path.relative(ROOT, filePath);
    if (!relFromRoot || relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    if (!ALLOWED_STATIC_EXTS.has(ext)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    fs.stat(filePath, (statErr, stat) => {
      if (statErr || !stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      const contentType = MIME[ext] || 'application/octet-stream';
      const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
      const { cacheControl, cdnCacheControl } = getStaticCachePolicy(lowerPosix, cdnConfig);

      const staticHeaders = {
        'Content-Type': contentType,
        'Cache-Control': cacheControl,
        'CDN-Cache-Control': cdnCacheControl,
        'ETag': etag,
        'Vary': 'Accept-Encoding',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Referrer-Policy': 'same-origin',
        'Content-Security-Policy': cspHeader
      };
      if (proto === 'https') {
        staticHeaders['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
      }

      const ifNoneMatch = String(req.headers['if-none-match'] || '');
      if (ifNoneMatch && ifNoneMatch.split(',').some((tag) => tag.trim() === etag || tag.trim() === '*')) {
        res.writeHead(304, staticHeaders);
        res.end();
        return;
      }

      fs.readFile(filePath, async (err, buf) => {
        if (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        const { body: outBuf, encoding } = await compressIfBeneficial(buf, contentType, negotiateEncoding(req));
        if (encoding) staticHeaders['Content-Encoding'] = encoding;
        res.writeHead(200, staticHeaders);
        res.end(req.method === 'HEAD' ? undefined : outBuf);
      });
    });
  });

  return { server, db };
}

/* 直接执行 node server.mjs 时启动监听 */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8788);
  const host = process.env.HOST || '127.0.0.1';
  const { server } = createCampusServer();
  server.listen(port, host, () => {
    console.log(`[Rippling] 校园论坛全栈服务已启动: http://${host}:${port}`);
    if (process.env.NODE_ENV !== 'production' && process.env.AUTO_SEED !== 'false') {
      console.log(`           默认管理员账号: 20240001 (或 admin) / 密码: admin123456`);
    }
  });
}

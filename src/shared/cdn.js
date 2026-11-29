/* ==========================================================================
   CDN Config Helper · 统一 CDN 预设、真实 IP 提取、CSP 与缓存头策略
   支持：none / cloudflare / aliyun / tencent / edgeone / qiniu / custom
   ========================================================================== */

export const CDN_PRESETS = {
  none: { label: '直连（无 CDN）', ipHeaders: [] },
  cloudflare: { label: 'Cloudflare', ipHeaders: ['cf-connecting-ip', 'true-client-ip'] },
  aliyun: { label: '阿里云 CDN / DCDN', ipHeaders: ['ali-cdn-real-ip', 'x-forwarded-for', 'x-real-ip'] },
  tencent: { label: '腾讯云 CDN', ipHeaders: ['x-forwarded-for', 'x-real-ip'] },
  edgeone: { label: '腾讯云 EdgeOne', ipHeaders: ['eo-connecting-ip', 'x-forwarded-for', 'x-real-ip'] },
  qiniu: { label: '七牛云 CDN', ipHeaders: ['x-forwarded-for', 'x-real-ip'] },
  custom: { label: '自定义 CDN / 代理', ipHeaders: ['x-forwarded-for', 'x-real-ip', 'true-client-ip', 'cf-connecting-ip'] }
};

function clampTtl(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(31_536_000, Math.floor(n));
}

export function parseCdnDomains(raw) {
  const origins = [];
  const hosts = [];
  const seenOrigins = new Set();
  const seenHosts = new Set();

  for (const item of String(raw || '').split(',')) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) && !/^https?:\/\//i.test(trimmed)) continue;
    const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed.replace(/^\/+/, '')}`;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      if (!seenOrigins.has(parsed.origin)) {
        seenOrigins.add(parsed.origin);
        origins.push(parsed.origin);
      }
      const hostLower = parsed.host.toLowerCase();
      if (!seenHosts.has(hostLower)) {
        seenHosts.add(hostLower);
        hosts.push(hostLower);
      }
    } catch {
      /* 忽略非法域名条目 */
    }
  }
  return { origins, hosts };
}

export function resolveCdnConfig(env = {}) {
  if (env && Array.isArray(env.ipHeaders) && typeof env.provider === 'string' && Array.isArray(env.origins)) {
    return env;
  }
  const rawProvider = String(env?.CDN_PROVIDER || 'none').trim().toLowerCase();
  const provider = Object.prototype.hasOwnProperty.call(CDN_PRESETS, rawProvider) ? rawProvider : 'none';
  const preset = CDN_PRESETS[provider];
  const customHeader = String(env?.CDN_IP_HEADER || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '');

  const ipHeaders = [];
  if (customHeader) ipHeaders.push(customHeader);
  for (const h of preset.ipHeaders) {
    if (!ipHeaders.includes(h)) ipHeaders.push(h);
  }

  const { origins, hosts } = parseCdnDomains(env?.CDN_DOMAIN || env?.CDN_ORIGINS || '');
  return {
    provider,
    label: preset.label,
    enabled: provider !== 'none' || origins.length > 0 || Boolean(customHeader),
    origins,
    hosts,
    ipHeaders,
    staticTtl: clampTtl(env?.CDN_STATIC_TTL, 300),
    vendorTtl: clampTtl(env?.CDN_VENDOR_TTL, 604800)
  };
}

export const INLINE_SCRIPT_HASHES = [
  "'sha256-mQKRpTuOESQsD0vmhvLKt9vG0Po6gcxmPjp9s9HJLKg='", // admin.html#1
  "'sha256-uaPU89fNYm7g3HtkphcsbcP3zpWotOSJwiYq5TdTUT8='", // admin.html#2
  "'sha256-RRRUYdPUXAH11/DvF4e860AETte+cMz0KHy2vg680H8='", // chat.html#1
  "'sha256-ypLYRor6ZgzJG/34I843rc/dx6t2VC/OMHNR9cSjc8A='", // compose.html#1
  "'sha256-o8hsCf4JC3ojyDaDa8+iqicMf5btkRqefQyBxfCjqbU='", // index.html#1
  "'sha256-EX/eeOGWxNfyTdc3omX5sxxfwjzMDJf+ZT73u7EM6DY='", // post.html#1
  "'sha256-LivnWOvM6Xm+LrwdPdRP4W/ohxI8j54Tn7JeRfqV5Xw='", // toast-preview.html#1
  "'sha256-KYrCf3h4BaXyB8Iv9SIQj9UXQ396WT9UyWawjvY+f2o='"  // tokens.html#1
];

export function buildCspHeader(cdnOrigins = [], scriptHashes = INLINE_SCRIPT_HASHES) {
  const extra = cdnOrigins.length ? ` ${cdnOrigins.join(' ')}` : '';
  const hashes = (Array.isArray(scriptHashes) && scriptHashes.length ? scriptHashes : INLINE_SCRIPT_HASHES).join(' ');
  return [
    "default-src 'self'",
    `script-src 'self' ${hashes}${extra}`,
    `style-src 'self' 'unsafe-inline'${extra}`,
    `img-src 'self' https: data:${extra}`,
    `font-src 'self' data:${extra}`,
    `connect-src 'self'${extra}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'"
  ].join('; ');
}

export function getStaticCachePolicy(pathname, cdnConfig) {
  const pathLower = String(pathname || '').toLowerCase();
  const staticTtl = cdnConfig?.staticTtl ?? 300;
  const vendorTtl = cdnConfig?.vendorTtl ?? 604800;

  if (pathLower.startsWith('/vendor/')) {
    return {
      cacheControl: `public, max-age=${vendorTtl}, stale-while-revalidate=86400`,
      cdnCacheControl: `public, max-age=${vendorTtl}`
    };
  }
  if (/\.(css|js|svg|png|ico)$/i.test(pathLower)) {
    return {
      cacheControl: `public, max-age=${staticTtl}, must-revalidate`,
      cdnCacheControl: `public, max-age=${staticTtl}, stale-while-revalidate=60`
    };
  }
  return {
    cacheControl: 'no-cache',
    cdnCacheControl: 'no-store'
  };
}

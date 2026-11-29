/* ==========================================================================
   Cache Buster · 自动为 HTML 引用的本地 CSS/JS 资源写入内容哈希 ?v=<hash8>
   防止修改前端静态资源后因浏览器或 CDN 缓存导致页面无变化
   ========================================================================== */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML_FILES = ['index.html', 'post.html', 'compose.html', 'admin.html', 'chat.html', 'tokens.html', 'toast-preview.html'];

function computeAssetHash(relUrl) {
  const clean = relUrl.split('?')[0].split('#')[0].replace(/^\/+/, '');
  if (!clean || /^https?:\/\//i.test(relUrl) || clean.startsWith('vendor/')) return null;
  if (!/\.(css|js)$/i.test(clean)) return null;
  const fullPath = path.join(ROOT, clean);
  if (!fs.existsSync(fullPath)) return null;
  const buf = fs.readFileSync(fullPath);
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 8);
}

function rewriteTagUrl(url) {
  const hash = computeAssetHash(url);
  if (!hash) return url;
  const hashIdx = url.indexOf('#');
  const withoutFragment = hashIdx === -1 ? url : url.slice(0, hashIdx);
  const fragment = hashIdx === -1 ? '' : url.slice(hashIdx);
  const base = withoutFragment.split('?')[0];
  return `${base}?v=${hash}${fragment}`;
}

let changedFiles = 0;

for (const htmlName of HTML_FILES) {
  const htmlPath = path.join(ROOT, htmlName);
  if (!fs.existsSync(htmlPath)) continue;
  const orig = fs.readFileSync(htmlPath, 'utf8');
  let next = orig.replace(
    /(<link\b[^>]*\bhref\s*=\s*)(["'])([^"']+\.css(?:[?#][^"']*)?)\2/gi,
    (m, prefix, quote, url) => `${prefix}${quote}${rewriteTagUrl(url)}${quote}`
  );
  next = next.replace(
    /(<script\b[^>]*\bsrc\s*=\s*)(["'])([^"']+\.js(?:[?#][^"']*)?)\2/gi,
    (m, prefix, quote, url) => `${prefix}${quote}${rewriteTagUrl(url)}${quote}`
  );
  if (next !== orig) {
    fs.writeFileSync(htmlPath, next, 'utf8');
    changedFiles += 1;
    console.log(`[cache:bump] 已更新 ${htmlName}`);
  }
}

console.log(`[cache:bump] 完成，共更新 ${changedFiles} 个 HTML 文件的静态资源版本号。`);

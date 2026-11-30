/* ==========================================================================
   Code Hygiene & Syntax Check · 零依赖静态检查（语法校验 + 规范门禁）
   ========================================================================== */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { INLINE_SCRIPT_HASHES } from '../src/shared/cdn.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JS_DIRS = ['src', 'js', 'components', 'scripts', 'test'];
const ROOT_JS = ['server.mjs'];
const HTML_FILES = ['index.html', 'post.html', 'compose.html', 'admin.html', 'chat.html', 'tokens.html', 'toast-preview.html'];
const registeredCspHashes = new Set(INLINE_SCRIPT_HASHES);

function collectJsFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectJsFiles(full));
    else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

const files = [
  ...ROOT_JS.map((f) => path.join(ROOT, f)).filter((f) => fs.existsSync(f)),
  ...JS_DIRS.flatMap((d) => collectJsFiles(path.join(ROOT, d))),
];

const errors = [];
let inlineScriptCount = 0;

function checkInlineScript(rel, idx, code, isModule) {
  if (!isModule) {
    try {
      new vm.Script(code, { filename: `${rel}#script-${idx}` });
    } catch (err) {
      errors.push(`[内联脚本语法错误] ${rel}#script-${idx}: ${err.message}`);
    }
    return;
  }

  const tmpFile = path.join(os.tmpdir(), `gxsc-check-${process.pid}-${Date.now()}-${idx}.mjs`);
  fs.writeFileSync(tmpFile, code, 'utf8');
  try {
    execFileSync(process.execPath, ['--check', tmpFile], { stdio: 'pipe' });
  } catch (err) {
    errors.push(`[内联模块脚本语法错误] ${rel}#script-${idx}: ${String(err.stderr || err.message).trim()}`);
  } finally {
    try {
      fs.rmSync(tmpFile, { force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

for (const file of files) {
  const rel = path.relative(ROOT, file);
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    errors.push(`[语法错误] ${rel}: ${String(err.stderr || err.message).trim()}`);
  }

  const content = fs.readFileSync(file, 'utf8');
  const lines = content.split(/\r?\n/);
  lines.forEach((line, idx) => {
    if (/^\s*var\s+/.test(line)) {
      errors.push(`[规范告警] ${rel}:${idx + 1} 禁止使用 var，请改用 const 或 let`);
    }
  });
}

for (const htmlName of HTML_FILES) {
  const htmlPath = path.join(ROOT, htmlName);
  if (!fs.existsSync(htmlPath)) continue;
  const html = fs.readFileSync(htmlPath, 'utf8');
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match;
  let idx = 0;
  while ((match = scriptRe.exec(html)) !== null) {
    const attrs = match[1] || '';
    const code = match[2] || '';
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const typeMatch = attrs.match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const scriptType = typeMatch ? (typeMatch[1] || typeMatch[2] || typeMatch[3] || '').trim().toLowerCase() : '';
    const isJs = !scriptType || scriptType === 'text/javascript' || scriptType === 'application/javascript' || scriptType === 'module';
    if (!isJs || !code.trim()) continue;
    idx += 1;
    inlineScriptCount += 1;
    checkInlineScript(htmlName, idx, code, scriptType === 'module');
    const normalizedCode = code.replace(/\r\n/g, '\n');
    const sha256Token = `'sha256-${crypto.createHash('sha256').update(normalizedCode, 'utf8').digest('base64')}'`;
    if (!registeredCspHashes.has(sha256Token)) {
      errors.push(`[CSP 哈希未同步] ${htmlName}#script-${idx} 缺少 INLINE_SCRIPT_HASHES 条目: ${sha256Token}`);
    }
  }

  const assetRe = /(?:<link\b[^>]*\bhref|<script\b[^>]*\bsrc)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
  let assetMatch;
  while ((assetMatch = assetRe.exec(html)) !== null) {
    const rawUrl = assetMatch[1] || assetMatch[2] || '';
    if (!rawUrl || /^(?:https?:)?\/\//i.test(rawUrl)) continue;
    const [cleanPath, query = ''] = rawUrl.split('?');
    const relAsset = cleanPath.replace(/^\/+/, '');
    if (!relAsset || relAsset.startsWith('vendor/') || !/\.(css|js)$/i.test(relAsset)) continue;
    const fullAsset = path.join(ROOT, relAsset);
    if (!fs.existsSync(fullAsset)) continue;
    const expectedHash = crypto.createHash('sha256').update(fs.readFileSync(fullAsset)).digest('hex').slice(0, 8);
    const vMatch = query.match(/(?:^|&)v=([^&]+)/);
    if (!vMatch || vMatch[1] !== expectedHash) {
      errors.push(`[缓存版本未更新] ${htmlName} 引用的 ${relAsset} 需要 ?v=${expectedHash}（请运行 npm run cache:bump）`);
    }
  }
}

/* D1 部署使用 migrations/sqlite/ 的 SQLite 方言迁移，必须与 migrations/*.sql 保持同步。
   一旦源迁移被修改却忘记重新生成，远程 D1 的建表结果就会与 MySQL 路径分叉。 */
try {
  const { collectStale } = await import('./gen-sqlite-migrations.mjs');
  const { stale, orphans } = collectStale();
  if (stale.length) {
    errors.push(`[SQLite 迁移未同步] 需要重新生成: ${stale.join(', ')}（请运行 npm run db:gen-sqlite）`);
  }
  if (orphans.length) {
    errors.push(`[SQLite 迁移残留] 源迁移已删除但生成文件仍存在: ${orphans.join(', ')}`);
  }
} catch (err) {
  errors.push(`[SQLite 迁移检查失败] ${err.message}`);
}

if (errors.length > 0) {
  console.error(`代码规范与语法检查未通过：\n${errors.join('\n')}`);
  process.exit(1);
}

console.log(`[check] 已通过 ${files.length} 个 JS/MJS 文件及 ${inlineScriptCount} 个 HTML 内联脚本的语法与规范检查。`);

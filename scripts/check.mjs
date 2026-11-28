/* ==========================================================================
   Code Hygiene & Syntax Check · 零依赖静态检查（语法校验 + 规范门禁）
   ========================================================================== */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JS_DIRS = ['src', 'js', 'components', 'scripts'];
const ROOT_JS = ['server.mjs'];
const HTML_FILES = ['index.html', 'post.html', 'admin.html', 'chat.html', 'tokens.html'];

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
  ...JS_DIRS.flatMap((d) => collectJsFiles(path.join(ROOT, d)))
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
    try { fs.rmSync(tmpFile, { force: true }); } catch {}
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
  }
}

if (errors.length > 0) {
  console.error('代码规范与语法检查未通过：\n' + errors.join('\n'));
  process.exit(1);
}

console.log(`[check] 已通过 ${files.length} 个 JS/MJS 文件及 ${inlineScriptCount} 个 HTML 内联脚本的语法与规范检查。`);

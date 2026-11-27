/* ==========================================================================
   Code Hygiene & Syntax Check · 零依赖静态检查（语法校验 + 规范门禁）
   ========================================================================== */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JS_DIRS = ['src', 'js', 'components', 'scripts'];
const ROOT_JS = ['server.mjs'];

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

if (errors.length > 0) {
  console.error('代码规范与语法检查未通过：\n' + errors.join('\n'));
  process.exit(1);
}

console.log(`[check] 已通过 ${files.length} 个 JS/MJS 文件的语法与规范检查。`);

/* ==========================================================================
   SQL Compat · MySQL 8.4 -> SQLite / Cloudflare D1 语法转译与轻量包装器
   ========================================================================== */

function replaceMysqlIfCalls(sql) {
  let out = sql;
  let safety = 0;
  while (safety < 32) {
    safety += 1;
    const match = /\bIF\s*\(/i.exec(out);
    if (!match) break;
    const start = match.index;
    const argsStart = start + match[0].length;
    let depth = 1;
    let inSingle = false;
    let i = argsStart;
    const parts = [];
    let partStart = argsStart;
    for (; i < out.length && depth > 0; i += 1) {
      const ch = out[i];
      if (ch === "'" && out[i - 1] !== '\\') {
        inSingle = !inSingle;
      } else if (!inSingle) {
        if (ch === '(') depth += 1;
        else if (ch === ')') {
          depth -= 1;
          if (depth === 0) {
            parts.push(out.slice(partStart, i).trim());
            break;
          }
        } else if (ch === ',' && depth === 1 && parts.length < 2) {
          parts.push(out.slice(partStart, i).trim());
          partStart = i + 1;
        }
      }
    }
    if (depth !== 0 || parts.length !== 3) break;
    const replacement = `CASE WHEN ${parts[0]} THEN ${parts[1]} ELSE ${parts[2]} END`;
    out = `${out.slice(0, start)}${replacement}${out.slice(i + 1)}`;
  }
  return out;
}

export function translateMysqlToSqlite(sql) {
  let out = String(sql || '');
  out = out.replace(/\s+ENGINE\s*=\s*InnoDB(?:\s+DEFAULT\s+CHARSET\s*=\s*\w+)?(?:\s+COLLATE\s*=\s*\w+)?/gi, '');
  out = out.replace(/\bUNIQUE\s+KEY\s+\w+\s*\(/gi, 'UNIQUE (');
  out = out.replace(/\bINSERT\s+IGNORE\s+INTO\b/gi, 'INSERT OR IGNORE INTO');
  out = out.replace(/\bFROM\s+DUAL\b/gi, '');
  out = out.replace(/\bGREATEST\s*\(/gi, 'MAX(');
  out = out.replace(/\bLEAST\s*\(/gi, 'MIN(');
  out = out.replace(/\bROW_COUNT\s*\(\s*\)/gi, 'changes()');
  out = out.replace(/\bJSON_MERGE_PATCH\s*\(/gi, 'json_patch(');
  out = out.replace(/\bJSON_VALID\s*\(/gi, 'json_valid(');
  out = out.replace(/\bJSON_TYPE\s*\(/gi, 'json_type(');
  out = out.replace(/=\s*'OBJECT'/g, "= 'object'");
  out = out.replace(/\bJSON_SET\s*\(/gi, 'json_set(');
  out = out.replace(/\bJSON_EXTRACT\s*\(/gi, 'json_extract(');
  out = out.replace(/\bAS\s+SIGNED\b/gi, 'AS INTEGER');

  if (/\bON\s+DUPLICATE\s+KEY\s+UPDATE\b/i.test(out)) {
    let conflictTarget = 'id';
    const isSiteConfig = /INSERT\s+INTO\s+site_config\b/i.test(out);
    if (isSiteConfig) conflictTarget = '`key`';
    else if (/INSERT\s+INTO\s+pinned_item\b/i.test(out)) conflictTarget = 'target_type, target_id';
    else if (/INSERT\s+INTO\s+forbidden_word\b/i.test(out)) conflictTarget = 'word';
    else if (/INSERT\s+INTO\s+ip_access_log\b/i.test(out)) conflictTarget = 'ip';
    else if (/INSERT\s+INTO\s+auth_lockout\b/i.test(out)) conflictTarget = 'lock_key';

    out = out.replace(/\)\s*AS\s+new_row\s+ON\s+DUPLICATE\s+KEY\s+UPDATE\b/i, `) ON CONFLICT(${conflictTarget}) DO UPDATE SET`);
    out = out.replace(/\bnew_row\./g, 'excluded.');
    if (isSiteConfig && /site_config\.initialized\s*=\s*0/i.test(out) && !/\bWHERE\s+site_config\.initialized\s*=\s*0\b/i.test(out)) {
      out = `${out.trimEnd()} WHERE site_config.initialized = 0`;
    }
  }
  out = replaceMysqlIfCalls(out);
  return out;
}

const wrappedCache = new WeakMap();

export function wrapD1WithMysqlCompat(db) {
  if (!db || typeof db.prepare !== 'function' || db.__mysqlCompatWrapped) return db;
  const cached = wrappedCache.get(db);
  if (cached) return cached;

  const compatDb = {
    __mysqlCompatWrapped: true,
    prepare(sql) {
      return db.prepare(translateMysqlToSqlite(sql));
    },
    batch(statements) {
      return db.batch(statements);
    },
    exec(sql) {
      return db.exec(translateMysqlToSqlite(sql));
    },
    dump: typeof db.dump === 'function' ? () => db.dump() : undefined,
  };
  wrappedCache.set(db, compatDb);
  return compatDb;
}

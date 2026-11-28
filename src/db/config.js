/* ==========================================================================
   DB Config · 站点配置读写与校验兜底（docs/theme.md, docs/recommend.md, docs/login-wall.md）
   ========================================================================== */

export const DEFAULT_WEIGHTS = {
  like: 2,
  comment: 3,
  follow: 4,
  block: 2,
  time: 5,
  random: 1
};

export const DEFAULT_TYPE_BONUS = {
  post: 0,
  confession: 5,
  timeline: 8,
  vote: 6
};

export const DEFAULT_SITE_CONFIG = {
  siteName: '西街口',
  siteIntro: '本校同学自己的灌水、捞人、避雷与二手集散地',
  siteTheme: 'light',
  loginWall: 'hard',
  allowAnonymous: true,
  perPage: 20,
  studentIdPattern: '^[A-Za-z0-9._@-]{4,32}$',
  studentIdHint: '请输入 4–32 位学号、工号或校园邮箱',
  archiveDays: 365,
  recommendWeights: { ...DEFAULT_WEIGHTS },
  recommendTypeBonus: { ...DEFAULT_TYPE_BONUS }
};

function clampNum(val, fallback, min = 0, max = 1000) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return fallback;
  const n = Number(val);
  if (!Number.isFinite(n) || n < min) return fallback;
  return Math.min(max, n);
}

export function normalizeWeights(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    like: clampNum(src.like, DEFAULT_WEIGHTS.like),
    comment: clampNum(src.comment, DEFAULT_WEIGHTS.comment),
    follow: clampNum(src.follow, DEFAULT_WEIGHTS.follow),
    block: clampNum(src.block, DEFAULT_WEIGHTS.block),
    time: clampNum(src.time, DEFAULT_WEIGHTS.time),
    random: clampNum(src.random, DEFAULT_WEIGHTS.random)
  };
}

export function normalizeTypeBonus(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    post: clampNum(src.post, DEFAULT_TYPE_BONUS.post),
    confession: clampNum(src.confession, DEFAULT_TYPE_BONUS.confession),
    timeline: clampNum(src.timeline, DEFAULT_TYPE_BONUS.timeline),
    vote: clampNum(src.vote, DEFAULT_TYPE_BONUS.vote)
  };
}

function sanitizeRegexPattern(raw, fallback) {
  const s = String(raw || '').trim();
  if (!s || s.length > 120) return fallback;
  /* 拒绝嵌套分组、带量词分组、连续量词、连续通配量词、反向引用与环视，防范 ReDoS */
  let depth = 0;
  let inCharClass = false;
  let prevWasQuantifier = false;
  let prevWasQuantifiedWildcard = false;
  let lastAtomWasWildcard = false;

  const resetAtomFlags = () => {
    prevWasQuantifier = false;
    prevWasQuantifiedWildcard = false;
    lastAtomWasWildcard = false;
  };

  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '\\') {
      if (i + 1 >= s.length) return fallback;
      const next = s[i + 1];
      if (!inCharClass && next >= '1' && next <= '9') return fallback;
      i += 1;
      if (!inCharClass) resetAtomFlags();
      continue;
    }

    if (inCharClass) {
      if (ch === ']') {
        inCharClass = false;
        resetAtomFlags();
      }
      continue;
    }

    if (ch === '[') {
      inCharClass = true;
      resetAtomFlags();
      continue;
    }

    if (ch === '(') {
      if (s[i + 1] === '?' && (s[i + 2] === '=' || s[i + 2] === '!' || s[i + 2] === '<')) {
        return fallback;
      }
      depth += 1;
      if (depth > 1) return fallback;
      resetAtomFlags();
      continue;
    }

    if (ch === ')') {
      depth -= 1;
      if (depth < 0) return fallback;
      const next = s[i + 1];
      if (next === '*' || next === '+' || next === '?' || (next === '{' && /^\{\d+(?:,\d*)?\}/.test(s.slice(i + 1)))) {
        return fallback;
      }
      resetAtomFlags();
      continue;
    }

    let isQuantifier = false;
    if (ch === '*' || ch === '+' || ch === '?') {
      isQuantifier = true;
    } else if (ch === '{') {
      const m = /^\{\d+(?:,\d*)?\}/.exec(s.slice(i));
      if (m) {
        isQuantifier = true;
        i += m[0].length - 1;
      }
    }

    if (isQuantifier) {
      if (prevWasQuantifier) return fallback;
      if (lastAtomWasWildcard && prevWasQuantifiedWildcard) return fallback;
      prevWasQuantifier = true;
      prevWasQuantifiedWildcard = lastAtomWasWildcard;
      lastAtomWasWildcard = false;
      continue;
    }

    prevWasQuantifier = false;
    if (ch === '.') {
      lastAtomWasWildcard = true;
    } else {
      lastAtomWasWildcard = false;
      prevWasQuantifiedWildcard = false;
    }
  }

  if (depth !== 0 || inCharClass) return fallback;
  try {
    new RegExp(s);
    return s;
  } catch {
    return fallback;
  }
}

export function normalizeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const wall = src.loginWall === 'none' || src.loginWall === 'soft' || src.loginWall === 'hard'
    ? src.loginWall
    : 'hard'; // docs/login-wall.md：缺省按 hard 处理
  const theme = src.siteTheme === 'dark' ? 'dark' : 'light';
  const perPage = [10, 20, 30, 50].includes(Number(src.perPage)) ? Number(src.perPage) : 20;

  return {
    siteName: String(src.siteName || DEFAULT_SITE_CONFIG.siteName).slice(0, 40),
    siteIntro: String(src.siteIntro ?? DEFAULT_SITE_CONFIG.siteIntro).slice(0, 160),
    siteTheme: theme,
    loginWall: wall,
    allowAnonymous: src.allowAnonymous !== false,
    perPage,
    studentIdPattern: sanitizeRegexPattern(src.studentIdPattern, DEFAULT_SITE_CONFIG.studentIdPattern),
    studentIdHint: String(src.studentIdHint || DEFAULT_SITE_CONFIG.studentIdHint).slice(0, 120),
    archiveDays: clampNum(src.archiveDays, 365, 7, 3650),
    recommendWeights: normalizeWeights(src.recommendWeights),
    recommendTypeBonus: normalizeTypeBonus(src.recommendTypeBonus)
  };
}

export async function getSiteConfigRow(db) {
  const row = await db
    .prepare('SELECT value, initialized, updated_at FROM site_config WHERE key = ?')
    .bind('site_config')
    .first();

  if (!row) {
    return {
      initialized: false,
      updatedAt: '0',
      config: normalizeConfig(DEFAULT_SITE_CONFIG)
    };
  }

  let parsed = {};
  try {
    const raw = JSON.parse(row.value);
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) parsed = raw;
  } catch {}
  return {
    initialized: row.initialized === 1,
    updatedAt: row.updated_at || '0',
    config: normalizeConfig(parsed)
  };
}

export async function saveSiteConfig(db, partial, markInitialized = true) {
  const current = await getSiteConfigRow(db);
  const merged = normalizeConfig({
    ...current.config,
    ...partial,
    recommendWeights: partial?.recommendWeights
      ? { ...current.config.recommendWeights, ...partial.recommendWeights }
      : current.config.recommendWeights,
    recommendTypeBonus: partial?.recommendTypeBonus
      ? { ...current.config.recommendTypeBonus, ...partial.recommendTypeBonus }
      : current.config.recommendTypeBonus
  });
  const now = new Date().toISOString();
  const initVal = markInitialized ? 1 : (current.initialized ? 1 : 0);

  await db
    .prepare(
      `INSERT INTO site_config (key, value, initialized, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         initialized = excluded.initialized,
         updated_at = excluded.updated_at`
    )
    .bind('site_config', JSON.stringify(merged), initVal, now)
    .run();

  return { initialized: initVal === 1, updatedAt: now, config: merged };
}

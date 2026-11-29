/* ==========================================================================
   DB Config · 站点配置读写与校验兜底（docs/ui.md, docs/recommend.md, docs/login-wall.md）
   ========================================================================== */

import { sanitizeTextInput } from '../shared/http.js';

export const DEFAULT_WEIGHTS = {
  like: 2,
  comment: 3,
  follow: 4,
  block: 2,
  time: 5,
  random: 1,
};

export const DEFAULT_TYPE_BONUS = {
  post: 0,
  confession: 5,
  timeline: 8,
  vote: 6,
};

export const DEFAULT_SITE_CONFIG = {
  siteName: '三初校园墙',
  siteIntro: '三初同学自己的日常交流、表白、寻物与校园动态墙',
  siteTheme: 'light',
  loginWall: 'hard',
  allowAnonymous: true,
  perPage: 20,
  posterEnabled: true,
  posterSlides: [{ url: '/poster-default.png', link: '' }],
  studentIdPattern: '^[A-Za-z0-9._@-]{4,32}$',
  studentIdHint: '请输入 4–32 位学号、工号或校园邮箱',
  archiveDays: 365,
  recommendWeights: { ...DEFAULT_WEIGHTS },
  recommendTypeBonus: { ...DEFAULT_TYPE_BONUS },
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
    random: clampNum(src.random, DEFAULT_WEIGHTS.random),
  };
}

export function normalizeTypeBonus(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    post: clampNum(src.post, DEFAULT_TYPE_BONUS.post),
    confession: clampNum(src.confession, DEFAULT_TYPE_BONUS.confession),
    timeline: clampNum(src.timeline, DEFAULT_TYPE_BONUS.timeline),
    vote: clampNum(src.vote, DEFAULT_TYPE_BONUS.vote),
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

function sanitizePosterUrl(raw, fallback = '') {
  const s = String(raw || '').trim().slice(0, 500);
  if (!s) return fallback;
  if (/^\/[^/\s\\]/.test(s)) return s;
  try {
    const parsed = new URL(s);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.href;
  } catch {}
  return fallback;
}

function normalizePosterSlides(rawSlides, legacyUrl, legacyLink) {
  if (Array.isArray(rawSlides)) {
    const out = [];
    for (const item of rawSlides) {
      if (!item || typeof item !== 'object') continue;
      const url = sanitizePosterUrl(item.url, '');
      if (!url) continue;
      const link = sanitizePosterUrl(item.link, '');
      out.push({ url, link });
      if (out.length >= 10) break;
    }
    return out;
  }
  if (legacyUrl !== undefined && legacyUrl !== null) {
    const url = sanitizePosterUrl(legacyUrl, '');
    return url ? [{ url, link: sanitizePosterUrl(legacyLink, '') }] : [];
  }
  return DEFAULT_SITE_CONFIG.posterSlides.map((s) => ({ ...s }));
}

export function normalizeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const wall = src.loginWall === 'none' || src.loginWall === 'soft' || src.loginWall === 'hard'
    ? src.loginWall
    : 'hard'; // docs/login-wall.md：缺省按 hard 处理
  const theme = src.siteTheme === 'dark' ? 'dark' : 'light';
  const perPage = [10, 20, 30, 50].includes(Number(src.perPage)) ? Number(src.perPage) : 20;

  const cleanName = sanitizeTextInput(src.siteName || '', { singleLine: true });
  const cleanIntro = src.siteIntro !== undefined && src.siteIntro !== null
    ? sanitizeTextInput(src.siteIntro)
    : DEFAULT_SITE_CONFIG.siteIntro;
  const cleanHint = sanitizeTextInput(src.studentIdHint || '', { singleLine: true });
  const posterSlides = normalizePosterSlides(src.posterSlides, src.posterUrl, src.posterLink);

  return {
    siteName: (cleanName || DEFAULT_SITE_CONFIG.siteName).slice(0, 40),
    siteIntro: cleanIntro.slice(0, 160),
    siteTheme: theme,
    loginWall: wall,
    allowAnonymous: src.allowAnonymous !== false,
    perPage,
    posterEnabled: src.posterEnabled !== false,
    posterSlides,
    studentIdPattern: sanitizeRegexPattern(src.studentIdPattern, DEFAULT_SITE_CONFIG.studentIdPattern),
    studentIdHint: (cleanHint || DEFAULT_SITE_CONFIG.studentIdHint).slice(0, 120),
    archiveDays: clampNum(src.archiveDays, 365, 7, 3650),
    recommendWeights: normalizeWeights(src.recommendWeights),
    recommendTypeBonus: normalizeTypeBonus(src.recommendTypeBonus),
  };
}

function buildConfigPatch(partial, merged) {
  const src = partial && typeof partial === 'object' && !Array.isArray(partial) ? partial : {};
  const patch = {};
  const scalarKeys = [
    'siteName',
    'siteIntro',
    'siteTheme',
    'loginWall',
    'allowAnonymous',
    'perPage',
    'posterEnabled',
    'posterSlides',
    'studentIdPattern',
    'studentIdHint',
    'archiveDays',
  ];
  for (const k of scalarKeys) {
    if (Object.hasOwn(src, k) && src[k] !== undefined) {
      patch[k] = merged[k];
    }
  }
  if (src.recommendWeights && typeof src.recommendWeights === 'object' && !Array.isArray(src.recommendWeights)) {
    const rw = {};
    for (const k of Object.keys(DEFAULT_WEIGHTS)) {
      if (Object.hasOwn(src.recommendWeights, k) && src.recommendWeights[k] !== undefined) {
        rw[k] = merged.recommendWeights[k];
      }
    }
    if (Object.keys(rw).length) patch.recommendWeights = rw;
  }
  if (src.recommendTypeBonus && typeof src.recommendTypeBonus === 'object' && !Array.isArray(src.recommendTypeBonus)) {
    const rtb = {};
    for (const k of Object.keys(DEFAULT_TYPE_BONUS)) {
      if (Object.hasOwn(src.recommendTypeBonus, k) && src.recommendTypeBonus[k] !== undefined) {
        rtb[k] = merged.recommendTypeBonus[k];
      }
    }
    if (Object.keys(rtb).length) patch.recommendTypeBonus = rtb;
  }
  return patch;
}

export async function getSiteConfigRow(db) {
  const row = await db
    .prepare('SELECT value, initialized, updated_at FROM site_config WHERE `key` = ?')
    .bind('site_config')
    .first();

  if (!row) {
    return {
      initialized: false,
      updatedAt: '0',
      config: normalizeConfig(DEFAULT_SITE_CONFIG),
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
    config: normalizeConfig(parsed),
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
      : current.config.recommendTypeBonus,
  });
  const patchObj = buildConfigPatch(partial, merged);
  const now = new Date().toISOString();
  const initVal = markInitialized || current.initialized ? 1 : 0;

  await db
    .prepare(
      `INSERT INTO site_config (\`key\`, value, initialized, updated_at)
       VALUES (?, ?, ?, ?) AS new_row
       ON DUPLICATE KEY UPDATE
         value = JSON_MERGE_PATCH(
           CASE WHEN JSON_VALID(site_config.value) AND JSON_TYPE(site_config.value) = 'OBJECT'
                THEN site_config.value
                ELSE '{}'
           END,
           ?
         ),
         initialized = new_row.initialized,
         updated_at = new_row.updated_at`
    )
    .bind('site_config', JSON.stringify(merged), initVal, now, JSON.stringify(patchObj))
    .run();

  return { initialized: initVal === 1, updatedAt: now, config: merged };
}

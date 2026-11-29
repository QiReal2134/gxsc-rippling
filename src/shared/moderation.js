/* ==========================================================================
   Content Moderation · 违禁词检测、脱敏与审核策略引擎
   - 支持三种处理策略：
     * block   : 直接拦截，拒绝发布
     * review  : 命中后转入人工审核（status = 'pending'）
     * replace : 自动替换为 *** 后放行
   ========================================================================== */

const ZERO_WIDTH_RE = /(?![\n\r\t])[\u200B-\u200D\uFEFF\p{Cf}\p{Mn}\p{Cc}\p{Co}\p{Mc}\p{Me}]/gu;
const STRIP_SEP_CLASS = '[\\s\\p{P}\\p{S}\\p{Z}]';
const STRIP_SEP_RE = /[\s\p{P}\p{S}\p{Z}]+/gu;
const FORBIDDEN_WORDS_CACHE_TTL_MS = 60_000;
let forbiddenWordsCache = new WeakMap();

export function invalidateForbiddenWordsCache(db) {
  if (db) {
    forbiddenWordsCache.delete(db);
  } else {
    forbiddenWordsCache = new WeakMap();
  }
}

export const VALID_CATEGORIES = new Set(['general', 'spam', 'abuse', 'sensitive']);
export const VALID_ACTIONS = new Set(['block', 'review', 'replace']);

const ACTION_PRIORITY = {
  pass: 0,
  replace: 1,
  review: 2,
  block: 3
};

export function normalizeWord(raw) {
  return String(raw || '')
    .normalize('NFKC')
    .replace(ZERO_WIDTH_RE, '')
    .trim()
    .toLowerCase();
}

function normalizeText(raw) {
  return String(raw || '')
    .normalize('NFKC')
    .replace(ZERO_WIDTH_RE, '');
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isPureShortAscii(word) {
  return /^[a-z0-9_-]{1,3}$/i.test(word);
}

function matchWordInText(normText, lowerText, collapsedText, word) {
  if (!word) return false;
  if (isPureShortAscii(word)) {
    const re = new RegExp(`(^|[^a-z0-9])${escapeRegExp(word)}($|[^a-z0-9])`, 'i');
    if (re.test(normText)) return true;

    const chars = [...word.replace(STRIP_SEP_RE, '')];
    if (chars.length >= 2 && collapsedText.includes(chars.join(''))) {
      const gap = `${STRIP_SEP_CLASS}*`;
      const fuzzyRe = new RegExp(`(^|[^a-z0-9])${chars.map(escapeRegExp).join(gap)}($|[^a-z0-9])`, 'iu');
      return fuzzyRe.test(normText);
    }
    return false;
  }
  if (lowerText.includes(word)) return true;

  /* 对非短英文词，额外检测去空格与常见分隔符后的变形（如 "代 考" / "代-考"） */
  const collapsedWord = word.replace(STRIP_SEP_RE, '');
  if (collapsedWord.length >= 2 && collapsedText.includes(collapsedWord)) {
    return true;
  }
  return false;
}

function replaceWordInText(text, word) {
  const norm = normalizeText(text);
  if (!word || !norm) return norm;
  const gap = `${STRIP_SEP_CLASS}*`;
  if (isPureShortAscii(word)) {
    const re = new RegExp(`(^|[^a-z0-9])${escapeRegExp(word)}(?=$|[^a-z0-9])`, 'gi');
    let out = norm.replace(re, (_, prefix) => `${prefix}***`);
    const chars = [...word.replace(STRIP_SEP_RE, '')];
    if (chars.length >= 2) {
      const fuzzyRe = new RegExp(`(^|[^a-z0-9])${chars.map(escapeRegExp).join(gap)}(?=$|[^a-z0-9])`, 'giu');
      out = out.replace(fuzzyRe, (_, prefix) => `${prefix}***`);
    }
    return out;
  }
  const exactRe = new RegExp(escapeRegExp(word), 'gi');
  let out = norm.replace(exactRe, '***');

  /* 若存在插空变形（如 "代 考" / "代@考"），构造与 STRIP_SEP_RE 对齐的无上限分隔符正则做脱敏 */
  const chars = [...word.replace(STRIP_SEP_RE, '')];
  if (chars.length >= 2 && chars.length <= 40) {
    const fuzzyRe = new RegExp(chars.map(escapeRegExp).join(gap), 'giu');
    out = out.replace(fuzzyRe, '***');
  }
  return out;
}

export async function loadEnabledForbiddenWords(db) {
  const now = Date.now();
  const cached = db ? forbiddenWordsCache.get(db) : null;
  if (cached && now - cached.ts < FORBIDDEN_WORDS_CACHE_TTL_MS) {
    return cached.rules;
  }
  const res = await db
    .prepare('SELECT id, word, category, action FROM forbidden_word WHERE is_enabled = 1 ORDER BY LENGTH(word) DESC, created_at ASC')
    .all();
  const rules = (res.results || []).map((r) => ({
    ...r,
    normalizedWord: normalizeWord(r.word),
  }));
  if (db) {
    forbiddenWordsCache.set(db, { ts: now, rules });
  }
  return rules;
}

/**
 * 对标题与正文执行违禁词审核
 * @param {Array<{word: string, normalizedWord?: string, category?: string, action?: string}>} rules
 * @param {{ title?: string, content?: string }} [payload]
 */
export function evaluateForbiddenWords(rules, { title = '', content = '' } = {}) {
  const normTitle = normalizeText(title);
  const normContent = normalizeText(content);
  const lowerTitle = normTitle.toLowerCase();
  const lowerContent = normContent.toLowerCase();
  const collapsedTitle = lowerTitle.replace(STRIP_SEP_RE, '');
  const collapsedContent = lowerContent.replace(STRIP_SEP_RE, '');

  const hits = [];
  let decision = 'pass';
  let sanitizedTitle = String(title || '');
  let sanitizedContent = String(content || '');

  for (const rule of rules || []) {
    const word = rule.normalizedWord ?? normalizeWord(rule.word);
    if (!word) continue;
    const hitTitle = normTitle ? matchWordInText(normTitle, lowerTitle, collapsedTitle, word) : false;
    const hitContent = normContent ? matchWordInText(normContent, lowerContent, collapsedContent, word) : false;
    if (!hitTitle && !hitContent) continue;

    const action = VALID_ACTIONS.has(rule.action) ? rule.action : 'review';
    const category = VALID_CATEGORIES.has(rule.category) ? rule.category : 'general';
    hits.push({ word, category, action });

    if (ACTION_PRIORITY[action] > ACTION_PRIORITY[decision]) {
      decision = action;
    }
    if (action === 'replace') {
      if (hitTitle) sanitizedTitle = replaceWordInText(sanitizedTitle, word);
      if (hitContent) sanitizedContent = replaceWordInText(sanitizedContent, word);
    }
  }

  const uniqueWords = [...new Set(hits.map((h) => h.word))];
  const reason = uniqueWords.length
    ? `命中违禁词：${uniqueWords.slice(0, 5).join('、')}${uniqueWords.length > 5 ? ' 等' : ''}`
    : null;

  return {
    decision,
    hits,
    words: uniqueWords,
    reason,
    sanitizedTitle,
    sanitizedContent
  };
}

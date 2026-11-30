/* ==========================================================================
   Levels & Titles · 等级经验（Lv1~Lv6）、共存称号（Lv1~Lv6 + Admin/Ownner/Banned）与签到日期工具
   ========================================================================== */

import { DAILY_QUOTES } from './daily-quotes.js';
import { computeNameColor } from './permissions.js';

export { DAILY_QUOTES };

export const MIN_LEVEL = 1;
export const MAX_LEVEL = 6;
export const LEVEL_THRESHOLDS = [0, 50, 150, 350, 700, 1200];
export const SPECIAL_TITLES = new Set(['Admin', 'Ownner']);

export function pickRandomDailyQuote() {
  return DAILY_QUOTES[Math.floor(Math.random() * DAILY_QUOTES.length)];
}

export function drawDailyLuck() {
  return Math.floor(Math.random() * 100) + 1;
}

export function getLuckTier(luck) {
  const v = Number(luck);
  if (!Number.isFinite(v) || v <= 0) return '';
  if (v >= 85) return '大吉';
  if (v >= 65) return '中吉';
  if (v >= 45) return '小吉';
  if (v >= 20) return '平';
  return '末吉';
}

export const CHECKIN_BASE_EXP = 15;
export const CHECKIN_STREAK_STEP_EXP = 2;
export const CHECKIN_MAX_STREAK_BONUS_DAYS = 7;

export const POST_EXP_REWARD = 10;
export const COMMENT_EXP_REWARD = 5;

const TZ_OFFSET_MS = 8 * 3600_000;

export function clampLevel(raw) {
  const n = Math.floor(Number(raw) || MIN_LEVEL);
  return Math.max(MIN_LEVEL, Math.min(MAX_LEVEL, n));
}

export function computeLevelFromExp(exp) {
  const safeExp = Math.max(0, Math.floor(Number(exp) || 0));
  let level = 1;
  for (let i = LEVEL_THRESHOLDS.length - 1; i >= 0; i -= 1) {
    if (safeExp >= LEVEL_THRESHOLDS[i]) {
      level = i + 1;
      break;
    }
  }
  return level;
}

export function computeLevelInfo(exp, minLevel = MIN_LEVEL) {
  const safeExp = Math.max(0, Math.floor(Number(exp) || 0));
  const byExp = computeLevelFromExp(safeExp);
  const level = Math.max(byExp, clampLevel(minLevel));
  const currentLevelExp = LEVEL_THRESHOLDS[level - 1] ?? 0;
  const isMax = level >= MAX_LEVEL;
  const nextLevelExp = isMax ? currentLevelExp : LEVEL_THRESHOLDS[level];
  let progressPct = 100;
  if (!isMax && nextLevelExp > currentLevelExp) {
    const span = nextLevelExp - currentLevelExp;
    progressPct = Math.max(0, Math.min(100, Math.round(((safeExp - currentLevelExp) / span) * 100)));
  }
  return {
    level,
    exp: safeExp,
    levelTitle: `Lv${level}`,
    currentLevelExp,
    nextLevelExp,
    progressPct,
    isMax
  };
}

export function normalizeSpecialTitle(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const s = String(raw).trim();
  if (s === 'Owner') return 'Ownner';
  return SPECIAL_TITLES.has(s) ? s : null;
}

/**
 * 解析用户的双称号结构：等级称号 (Lv1~Lv6) 与 特殊称号 (Admin / Ownner) 可共存
 */
export function resolveUserTitles({ level = 1, role = 'user', specialTitle = null, badge = null } = {}) {
  const lv = clampLevel(level);
  const levelTitle = `Lv${lv}`;

  let resolvedSpecial = null;
  const explicit = normalizeSpecialTitle(specialTitle);
  if (explicit) {
    resolvedSpecial = explicit;
  } else if (role === 'super_admin') {
    resolvedSpecial = 'Ownner';
  } else if (role === 'admin') {
    resolvedSpecial = 'Admin';
  } else {
    const fromBadge = normalizeSpecialTitle(badge);
    if (fromBadge) resolvedSpecial = fromBadge;
  }

  const titles = resolvedSpecial ? [levelTitle, resolvedSpecial] : [levelTitle];
  return {
    level: lv,
    levelTitle,
    specialTitle: resolvedSpecial,
    titles
  };
}

export function getShanghaiDateKey(nowMs = Date.now()) {
  const d = new Date(nowMs + TZ_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getShanghaiYesterdayKey(nowMs = Date.now()) {
  return getShanghaiDateKey(nowMs - 86400_000);
}

export function computeCheckinExp(streak) {
  const s = Math.max(1, Math.floor(Number(streak) || 1));
  const bonusDays = Math.min(s - 1, CHECKIN_MAX_STREAK_BONUS_DAYS);
  return CHECKIN_BASE_EXP + bonusDays * CHECKIN_STREAK_STEP_EXP;
}

export async function awardUserExp(db, userId, deltaExp) {
  const delta = Math.floor(Number(deltaExp) || 0);
  if (!userId || delta <= 0) return null;

  const nowIso = new Date().toISOString();
  /* MySQL 的单表 UPDATE 赋值自左向右求值：若 exp 先被赋值，后面的 level/name_color
     读到的就是「已累加」的 exp，等于按 oldExp + 2×delta 判定阈值（提前升级）。
     SQLite 则始终按原始行快照计算。把 exp 放到 SET 列表最后，两种引擎都按
     oldExp + delta 判定，结果一致。 */
  const batchRes = await db.batch([
    db
      .prepare(
        `UPDATE user
         SET level = GREATEST(
               LEAST(6, GREATEST(1, COALESCE(level, 1))),
               CASE
                 WHEN COALESCE(exp, 0) + ? >= 1200 THEN 6
                 WHEN COALESCE(exp, 0) + ? >= 700 THEN 5
                 WHEN COALESCE(exp, 0) + ? >= 350 THEN 4
                 WHEN COALESCE(exp, 0) + ? >= 150 THEN 3
                 WHEN COALESCE(exp, 0) + ? >= 50 THEN 2
                 ELSE 1
               END
             ),
             name_color = CASE
               WHEN role = 'super_admin' THEN ?
               WHEN role = 'admin' THEN ?
               ELSE CASE LEAST(5, GREATEST(
                 LEAST(6, GREATEST(1, COALESCE(level, 1))),
                 CASE
                   WHEN COALESCE(exp, 0) + ? >= 1200 THEN 6
                   WHEN COALESCE(exp, 0) + ? >= 700 THEN 5
                   WHEN COALESCE(exp, 0) + ? >= 350 THEN 4
                   WHEN COALESCE(exp, 0) + ? >= 150 THEN 3
                   WHEN COALESCE(exp, 0) + ? >= 50 THEN 2
                   ELSE 1
                 END
               ))
                 WHEN 1 THEN ?
                 WHEN 2 THEN ?
                 WHEN 3 THEN ?
                 WHEN 4 THEN ?
                 ELSE ?
               END
             END,
             exp = GREATEST(0, COALESCE(exp, 0) + ?),
             updated_at = ?
         WHERE id = ?`
      )
      .bind(
        delta, delta, delta, delta, delta,
        computeNameColor('super_admin', 1),
        computeNameColor('admin', 1),
        delta, delta, delta, delta, delta,
        computeNameColor('user', 1),
        computeNameColor('user', 2),
        computeNameColor('user', 3),
        computeNameColor('user', 4),
        computeNameColor('user', 5),
        delta,
        nowIso,
        userId
      ),
    db.prepare('SELECT level, exp FROM user WHERE id = ?').bind(userId)
  ]);

  const updated = batchRes?.[1]?.results?.[0] || null;
  if (!updated) return null;
  return computeLevelInfo(updated.exp, updated.level);
}

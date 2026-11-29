/* ==========================================================================
   Check-in Routes · 每日签到、连续签到奖励与等级经验查询
   ========================================================================== */

import { randomId } from '../shared/crypto.js';
import { computeNameColor } from '../shared/permissions.js';
import {
  clampLevel,
  computeCheckinExp,
  computeLevelFromExp,
  computeLevelInfo,
  drawDailyLuck,
  getLuckTier,
  getShanghaiDateKey,
  getShanghaiYesterdayKey,
  pickRandomDailyQuote,
  resolveUserTitles
} from '../shared/levels.js';
import { checkWriteRateLimit, fail, isUniqueConstraintError, ok, writeAudit } from '../shared/http.js';
import { purgeApiCache } from '../middleware/cache.js';

async function buildCheckinPayload(db, userId) {
  const row = await db
    .prepare(
      `SELECT id, name, role, level, exp, name_color, badge, special_title, is_banned,
              last_checkin_date, checkin_streak, total_checkins
       FROM user WHERE id = ?`
    )
    .bind(userId)
    .first();

  if (!row) return null;

  const nowMs = Date.now();
  const today = getShanghaiDateKey(nowMs);
  const yesterday = getShanghaiYesterdayKey(nowMs);
  const checkedInToday = Boolean(row.last_checkin_date && row.last_checkin_date >= today);

  /* 若上次签到既不是今天也不是昨天，展示的当前有效连签为 0（下次签到从 1 天起算） */
  const rawStreak = Number(row.checkin_streak || 0);
  const activeStreak =
    checkedInToday || row.last_checkin_date === yesterday ? rawStreak : 0;
  const nextStreak = checkedInToday ? activeStreak : activeStreak + 1;
  const nextRewardExp = computeCheckinExp(nextStreak);

  const levelInfo = computeLevelInfo(row.exp, row.level);
  const titles = resolveUserTitles({
    level: levelInfo.level,
    role: row.role,
    isBanned: row.is_banned,
    specialTitle: row.special_title,
    badge: row.badge
  });

  const historyRes = await db
    .prepare(
      `SELECT checkin_date, streak, exp_gained, luck_value, daily_quote, created_at
       FROM user_checkin
       WHERE user_id = ?
       ORDER BY checkin_date DESC
       LIMIT 14`
    )
    .bind(userId)
    .all();

  const historyRows = historyRes.results || [];
  const latestRow = historyRows[0] || null;
  const lastCheckinAt = latestRow && latestRow.created_at ? String(latestRow.created_at) : null;
  const todayRow = historyRows.find((r) => r.checkin_date >= today) || null;
  const todayLuck =
    todayRow && todayRow.luck_value !== null && todayRow.luck_value !== undefined
      ? Number(todayRow.luck_value)
      : null;
  const todayLuckTier = todayLuck !== null ? getLuckTier(todayLuck) : '';
  const dailyQuote = todayRow && todayRow.daily_quote ? String(todayRow.daily_quote) : null;

  return {
    today,
    checkedInToday,
    lastCheckinDate: row.last_checkin_date || null,
    lastCheckinAt,
    streak: activeStreak,
    totalCheckins: Number(row.total_checkins || 0),
    nextRewardExp,
    todayLuck,
    todayLuckTier,
    dailyQuote,
    levelInfo,
    titles,
    nameColor: row.name_color,
    history: historyRows.map((r) => ({
      date: r.checkin_date,
      streak: Number(r.streak || 1),
      expGained: Number(r.exp_gained || 0),
      luckValue: r.luck_value !== null && r.luck_value !== undefined ? Number(r.luck_value) : null,
      dailyQuote: r.daily_quote || null,
      createdAt: r.created_at
    }))
  };
}

export async function handleCheckinRoutes(ctx) {
  const { db, path, method, user } = ctx;

  if (path === '/api/checkin/status' && method === 'GET') {
    if (!user) return fail('UNAUTHORIZED', '请先登录后查看签到状态', 401);
    const payload = await buildCheckinPayload(db, user.id);
    if (!payload) return fail('NOT_FOUND', '用户不存在', 404);
    return ok(payload);
  }

  if (path === '/api/checkin' && method === 'POST') {
    if (!user) return fail('UNAUTHORIZED', '请先登录后再签到', 401);
    if (!checkWriteRateLimit(user.id, 'checkin', 10)) {
      return fail('RATE_LIMITED', '操作过于频繁，请稍后再试', 429);
    }

    const row = await db
      .prepare(
        `SELECT id, name, role, level, exp, name_color, badge, special_title, is_banned,
                last_checkin_date, checkin_streak, total_checkins
         FROM user WHERE id = ?`
      )
      .bind(user.id)
      .first();

    if (!row) return fail('NOT_FOUND', '用户不存在', 404);

    const nowMs = Date.now();
    const today = getShanghaiDateKey(nowMs);
    const yesterday = getShanghaiYesterdayKey(nowMs);

    if (row.last_checkin_date && row.last_checkin_date >= today) {
      return fail('ALREADY_CHECKED_IN', '今日已签到，明天再来吧', 409);
    }

    const nextStreak =
      row.last_checkin_date === yesterday ? Number(row.checkin_streak || 0) + 1 : 1;
    const expGained = computeCheckinExp(nextStreak);
    const oldLevel = clampLevel(row.level || 1);
    const luckValue = drawDailyLuck();
    const dailyQuote = pickRandomDailyQuote();
    const nowIso = new Date(nowMs).toISOString();

    try {
      await db.batch([
        db
          .prepare(
            `INSERT INTO user_checkin (id, user_id, checkin_date, streak, exp_gained, luck_value, daily_quote, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(randomId('chk'), user.id, today, nextStreak, expGained, luckValue, dailyQuote, nowIso),
        db
          .prepare(
            `UPDATE user
             SET exp = GREATEST(0, COALESCE(exp, 0) + ?),
                 level = GREATEST(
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
                 last_checkin_date = ?,
                 checkin_streak = ?,
                 total_checkins = COALESCE(total_checkins, 0) + 1,
                 updated_at = ?
             WHERE id = ?`
          )
          .bind(
            expGained,
            expGained, expGained, expGained, expGained, expGained,
            computeNameColor('super_admin', 1),
            computeNameColor('admin', 1),
            expGained, expGained, expGained, expGained, expGained,
            computeNameColor('user', 1),
            computeNameColor('user', 2),
            computeNameColor('user', 3),
            computeNameColor('user', 4),
            computeNameColor('user', 5),
            today,
            nextStreak,
            nowIso,
            user.id
          )
      ]);
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        return fail('ALREADY_CHECKED_IN', '今日已签到，明天再来吧', 409);
      }
      throw err;
    }

    const payload = await buildCheckinPayload(db, user.id);
    const finalLevel = payload?.levelInfo?.level ?? Math.max(oldLevel, computeLevelFromExp(Number(row.exp || 0) + expGained));

    await writeAudit(
      db,
      user,
      'daily_checkin',
      'user',
      user.id,
      `每日签到（连续 ${nextStreak} 天，+${expGained} EXP，当前 Lv${finalLevel}）`
    );
    purgeApiCache({ ctx: ctx.ctx });

    return ok({
      ...payload,
      expGained,
      leveledUp: finalLevel > oldLevel
    });
  }

  return null;
}

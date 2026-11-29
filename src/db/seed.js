/* ==========================================================================
   DB Seed · 初始化两大核心版块（讨论 / 表白墙）与演示数据
   默认管理员：20240001 (或 admin) / admin123456
   ========================================================================== */

import { ALL_PERMISSIONS, DEFAULT_USER_PERMISSIONS, computeNameColor } from '../shared/permissions.js';
import { hashPassword } from '../shared/crypto.js';
import { DEFAULT_SITE_CONFIG } from './config.js';

export const DEFAULT_BLOCKS = [
  ['b_discussion', 'discussion', '讨论', '学习交流、校园生活与自由讨论', 0, 1],
  ['b_confession', 'confession', '表白墙', '实名或匿名表达心意与祝福', 1, 2],
];

export async function ensureDefaultBlocks(db, createdAt = new Date().toISOString()) {
  const stmts = DEFAULT_BLOCKS.map((b) =>
    db
      .prepare(
        `INSERT IGNORE INTO block (id, slug, name, description, is_anonymous, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(b[0], b[1], b[2], b[3], b[4], b[5], createdAt),
  );
  await db.batch(stmts);
}

const seedingPromises = new WeakMap();

export async function ensureSeeded(db, envOrOptions = null) {
  const isOptionsObj = envOrOptions && typeof envOrOptions === 'object' && ('force' in envOrOptions || 'env' in envOrOptions);
  const force = isOptionsObj ? Boolean(envOrOptions.force) : false;
  const env = isOptionsObj ? (envOrOptions.env ?? null) : envOrOptions;
  const nodeEnv = (env?.NODE_ENV ?? (typeof process !== 'undefined' ? process.env?.NODE_ENV : undefined)) || '';
  const allowDevSeed = (env?.ALLOW_DEV_SEED ?? (typeof process !== 'undefined' ? process.env?.ALLOW_DEV_SEED : undefined)) === 'true';
  const autoSeed = env?.AUTO_SEED ?? (typeof process !== 'undefined' ? process.env?.AUTO_SEED : undefined);
  const isNodeTestRunner = typeof process !== 'undefined' && Boolean(process.env?.NODE_TEST_CONTEXT);
  if (!force) {
    if (nodeEnv === 'production') {
      return false;
    }
    if (autoSeed !== 'true') {
      return false;
    }
    if (!(allowDevSeed || nodeEnv === '' || nodeEnv === 'development' || nodeEnv === 'test')) {
      return false;
    }
  }
  if (seedingPromises.has(db)) return seedingPromises.get(db);
  const task = runSeed(db).finally(() => seedingPromises.delete(db));
  seedingPromises.set(db, task);
  return task;
}

async function runSeed(db) {
  const existing = await db
    .prepare('SELECT initialized FROM site_config WHERE `key` = ?')
    .bind('site_config')
    .first();

  if (existing && existing.initialized === 1) return false;

  const now = Date.now();
  const iso = (offsetMin = 0) => new Date(now + offsetMin * 60000).toISOString();

  const adminId = 'u_admin';
  const stu1Id = 'u_stu_lin';
  const stu2Id = 'u_stu_zhou';

  const adminHash = await hashPassword('admin123456');
  const userHash = await hashPassword('123456');

  const stmts = [];

  /* 1. 默认账号 */
  const users = [
    [adminId, '20240001', '20240001@rippling.local', '站长', adminHash, 'super_admin', 6, 1200, computeNameColor('super_admin', 6), '站长', 'Ownner', ALL_PERMISSIONS.toString(), iso(-300)],
    [stu1Id, '20240108', '20240108@rippling.local', '三食堂干饭王', userHash, 'user', 3, 160, computeNameColor('user', 3), null, null, DEFAULT_USER_PERMISSIONS.toString(), iso(-240)],
    [stu2Id, '20240219', '20240219@rippling.local', '熬夜写不完论文', userHash, 'user', 2, 60, computeNameColor('user', 2), null, null, DEFAULT_USER_PERMISSIONS.toString(), iso(-200)],
  ];
  for (const u of users) {
    stmts.push(
      db
        .prepare(
          `INSERT IGNORE INTO user
           (id, student_id, email, name, password_hash, role, level, exp, name_color, badge, special_title, permissions, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(u[0], u[1], u[2], u[3], u[4], u[5], u[6], u[7], u[8], u[9], u[10], u[11], u[12], u[12]),
    );
  }

  /* 2. 两大版块：讨论 / 表白墙 */
  for (const b of DEFAULT_BLOCKS) {
    stmts.push(
      db
        .prepare(
          `INSERT IGNORE INTO block (id, slug, name, description, is_anonymous, sort_order, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(b[0], b[1], b[2], b[3], b[4], b[5], iso(-280)),
    );
  }

  /* 3. 初始内容（覆盖讨论、表白墙 + 1 条待审核帖子） */
  const posts = [
    [
      '849201736451', adminId, 'b_discussion',
      '期末周北馆、南馆延时到 23:30，顺便提醒别拿空水瓶占座',
      '下周一起北馆和南馆自习区统一延迟到 23:30 闭馆。另：保洁阿姨每天下午两点会清一次无人占座的书本和空矿泉水瓶，离开超过一小时记得把东西收好。',
      null, null, 0, 1, 'published', 28, 2, iso(-180),
    ],
    [
      '391847261053', stu1Id, 'b_discussion',
      '计组和数据结构期末咋抱佛脚？把近三年大题坑点翻了一遍',
      '这两天刷完前几届的回忆卷，发现 Cache 映射、流水线冒险和 B+ 树删除几乎年年换皮出。我先把易错点列出来了，有选同一位老师课的欢迎楼下补刀。',
      null, null, 0, 0, 'published', 16, 1, iso(-90),
    ],
    [
      '627193845012', stu2Id, 'b_confession',
      '捞一下周三晚在北馆三楼借我 Type-C 充电线的男生',
      '当时电脑只剩 3% 电量，实验报告还没导出差点当场去世……借完线太急了没来得及请喝奶茶，看到的话评论区冒个泡！',
      null, null, 1, 0, 'published', 34, 1, iso(-40),
    ],
    [
      '518293047162', stu1Id, 'b_discussion',
      '周六南区操场校园跑接力赛，我们队还差一个跑最后一棒的',
      '周六上午 9:00 南区田径场检录，不卷配速重在凑齐拿个二课学分，跑完队里请喝冰美式，有意直接留楼。',
      null, null, 0, 0, 'pending', 0, 0, iso(-10),
    ],
  ];
  for (const p of posts) {
    stmts.push(
      db
        .prepare(
          `INSERT IGNORE INTO post
           (id, author_id, block_id, title, content, media_json, poll_json, is_anonymous, is_pinned, status, like_count, comment_count, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], p[8], p[9], p[10], p[11], p[12], p[12]),
    );
  }

  /* 4. 初始评论 */
  const comments = [
    ['c_seed_1', stu1Id, '849201736451', '终于延时了，上礼拜十点就被赶出来回宿舍根本学不进去', 0, iso(-150)],
    ['c_seed_2', stu2Id, '849201736451', '北馆三楼靠窗那排插座有一半是松的，大家带个插排或者避开 14 号桌', 0, iso(-110)],
    ['c_seed_3', stu2Id, '391847261053', '求一份电子版！去年计组大题还考了浮点加减法对阶，别漏了', 0, iso(-65)],
    ['c_seed_4', stu1Id, '627193845012', '先蹲个后续，顺便提醒大家实验报告记得开自动保存（血泪教训）', 1, iso(-25)],
  ];
  for (const c of comments) {
    stmts.push(
      db
        .prepare(
          `INSERT IGNORE INTO post (id, author_id, parent_id, title, content, is_anonymous, status, created_at, updated_at)
           VALUES (?, ?, ?, '', ?, ?, 'published', ?, ?)`,
        )
        .bind(c[0], c[1], c[2], c[3], c[4], c[5], c[5]),
    );
  }

  /* 5. 默认违禁词库 */
  const defaultForbiddenWords = [
    ['fw_1', '代考', 'general', 'block'],
    ['fw_2', '代写论文', 'general', 'block'],
    ['fw_3', '刷单', 'spam', 'review'],
    ['fw_4', '博彩', 'sensitive', 'block'],
    ['fw_5', '违禁测试词', 'general', 'review'],
  ];
  for (const fw of defaultForbiddenWords) {
    stmts.push(
      db
        .prepare(
          `INSERT IGNORE INTO forbidden_word (id, word, category, action, is_enabled, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .bind(fw[0], fw[1], fw[2], fw[3], adminId, iso(-180), iso(-180)),
    );
  }

  /* 6. 审计日志 */
  const logs = [
    ['log_seed_1', adminId, '站长', 'pin_post', 'post', '849201736451', '置顶帖子《期末周北馆、南馆延时到 23:30，顺便提醒别拿空水瓶占座》', iso(-175)],
    ['log_seed_2', stu1Id, '三食堂干饭王', 'submit_review_forbidden', 'post', '518293047162', '提交帖子《周六南区操场校园跑接力赛，我们队还差一个跑最后一棒的》，等待审核', iso(-10)],
  ];
  for (const l of logs) {
    stmts.push(
      db
        .prepare(
          `INSERT IGNORE INTO audit_log (id, actor_id, actor_name, action, target_type, target_id, detail, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(l[0], l[1], l[2], l[3], l[4], l[5], l[6], l[7]),
    );
  }

  /* 7. 最后原子写入初始化标记，避免中途失败导致站点永久停在半初始化态 */
  const initConfig = {
    ...DEFAULT_SITE_CONFIG,
    siteIntro: '',
    loginWall: 'none',
  };
  stmts.push(
    db
      .prepare(
        `INSERT INTO site_config (\`key\`, value, initialized, updated_at)
         VALUES (?, ?, 1, ?) AS new_row
         ON DUPLICATE KEY UPDATE
           value = IF(site_config.initialized = 0, new_row.value, site_config.value),
           initialized = 1,
           updated_at = IF(site_config.initialized = 0, new_row.updated_at, site_config.updated_at)`,
      )
      .bind('site_config', JSON.stringify(initConfig), iso(-120)),
  );

  await db.batch(stmts);
  return true;
}


/* ==========================================================================
   Permissions · 38 位 BigInt 权限位掩码（全站 + 板块级）
   对应 docs/product-implementation.md 第五节与 docs/ui.md 头像颜色规范
   ========================================================================== */

export const PERM = {
  ENTER_SITE:     1n << 0n,
  CREATE_POST:    1n << 1n,
  CREATE_COMMENT: 1n << 2n,
  LIKE_CONTENT:   1n << 3n,
  CREATE_VOTE:    1n << 4n,
  PIN_POST:       1n << 8n,
  MODERATE_POST:  1n << 12n,
  MANAGE_BLOCK:   1n << 16n,
  MANAGE_USER:    1n << 20n,
  ACCESS_ADMIN:   1n << 24n,
  MANAGE_CONFIG:  1n << 28n
};

export const BLOCK_PERM = {
  VIEW:          1n << 0n,
  POST:          1n << 1n,
  MANAGE_MEMBER: 1n << 2n,
  PIN_POST:      1n << 3n
};

export const ALL_PERMISSIONS = (1n << 38n) - 1n;

export const DEFAULT_USER_PERMISSIONS =
  PERM.ENTER_SITE |
  PERM.CREATE_POST |
  PERM.CREATE_COMMENT |
  PERM.LIKE_CONTENT |
  PERM.CREATE_VOTE;

export const MODERATOR_PERMISSIONS =
  DEFAULT_USER_PERMISSIONS |
  PERM.PIN_POST |
  PERM.MODERATE_POST |
  PERM.ACCESS_ADMIN;

export function parsePerm(raw) {
  if (typeof raw === 'bigint') return raw >= 0n ? raw : 0n;
  if (!raw) return 0n;
  try {
    const val = BigInt(String(raw));
    return val >= 0n ? val : 0n;
  } catch {
    return 0n;
  }
}

export function hasPerm(userPerm, flag) {
  if (typeof flag !== 'bigint' || flag <= 0n) return false;
  return (parsePerm(userPerm) & flag) === flag;
}

/* 按等级/角色稳定计算唯一 nameColor（docs/ui.md：所有地方同一份颜色） */
const LEVEL_COLORS = [
  '#8A5A00', // Lv1 暖琥珀
  '#1E7A4B', // Lv2 松石绿
  '#2563EB', // Lv3 学院蓝
  '#9333EA', // Lv4 丁香紫
  '#C2410C', // Lv5 陶土橙
  '#B45309'  // 站长 / 特权金
];

export function computeNameColor(role, level = 1) {
  if (role === 'super_admin' || role === 'admin') return '#B45309';
  const idx = Math.max(0, Math.min(LEVEL_COLORS.length - 2, (Number(level) || 1) - 1));
  return LEVEL_COLORS[idx];
}

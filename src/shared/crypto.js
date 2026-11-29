/* ==========================================================================
   Crypto · Web Crypto 标准工具（Node 24 与 Cloudflare Worker 100% 通用）
   ========================================================================== */

const enc = new TextEncoder();

function toHex(buffer) {
  const bytes = new Uint8Array(buffer);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function fromHex(hex) {
  const clean = String(hex || '');
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error('Invalid hex string');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function randomId(prefix = '') {
  const uuid = crypto.randomUUID().replace(/-/g, '');
  return prefix ? `${prefix}_${uuid.slice(0, 20)}` : uuid;
}

export function randomNumericId(length = 12) {
  const len = Math.max(6, Math.min(24, Math.floor(Number(length) || 12)));
  const digits = new Array(len);
  const buf = new Uint8Array(len * 2);
  let filled = 0;
  while (filled < len) {
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && filled < len; i += 1) {
      const b = buf[i];
      if (filled === 0) {
        if (b < 243) {
          digits[filled] = String((b % 9) + 1);
          filled += 1;
        }
      } else if (b < 250) {
        digits[filled] = String(b % 10);
        filled += 1;
      }
    }
  }
  return digits.join('');
}

export function isValidNumericId(value, { min = 6, max = 24 } = {}) {
  if (typeof value !== 'string') return false;
  if (value.length < min || value.length > max) return false;
  return /^[1-9][0-9]*$/.test(value);
}

export function randomToken() {
  const buf = new Uint8Array(32);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

export async function sha256Hex(input) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(String(input || '')));
  return toHex(digest);
}

export async function hashPassword(password) {
  const raw = String(password ?? '');
  if (raw.length > 1024) throw new Error('Password exceeds maximum length');
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMat = await crypto.subtle.importKey('raw', enc.encode(raw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
    keyMat,
    256
  );
  return `pbkdf2$100000$${toHex(salt)}$${toHex(bits)}`;
}

export async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || password.length > 1024) return false;
  if (!stored || typeof stored !== 'string' || stored.length > 512) return false;
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  if (!/^\d+$/.test(parts[1])) return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 100_000 || iterations > 100_000) return false;
  if (!parts[2] || parts[2].length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(parts[2])) return false;
  if (!parts[3] || parts[3].length !== 64 || !/^[0-9a-fA-F]+$/.test(parts[3])) return false;
  try {
    const salt = fromHex(parts[2]);
    const expected = parts[3].toLowerCase();
    const keyMat = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      keyMat,
      256
    );
    const actual = toHex(bits);
    if (actual.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < actual.length; i++) {
      diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
    }
    return diff === 0;
  } catch {
    return false;
  }
}

export async function safeTokenEqual(a, b) {
  const s1 = String(a || '');
  const s2 = String(b || '');
  if (!s1 || !s2) return false;
  const [h1, h2] = await Promise.all([sha256Hex(s1), sha256Hex(s2)]);
  let diff = 0;
  for (let i = 0; i < h1.length; i += 1) {
    diff |= h1.charCodeAt(i) ^ h2.charCodeAt(i);
  }
  return diff === 0;
}

/* 稳定哈希 random(id) ∈ [0, 1)，用于推荐流游标分页不漂移（docs/recommend.md） */
export function stableHashUnit(id) {
  const s = String(id || '');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

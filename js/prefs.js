/* ==========================================================================
   Prefs & API Client · 两层主题、三态动效与首屏 Bootstrap 状态同步
   - 主题优先级：本地自定义 > 全站默认 (siteTheme) > 兜底明亮 (docs/ui.md)
   - 登出自动清理本地 bootstrap 与 feed 快照，并跨标签页同步 (docs/login-wall.md)
   - 必须在 <head> 同步加载，保证首帧零闪烁
   ========================================================================== */
(() => {
  'use strict';

  const THEME_KEY = 'rippling.theme.v1';
  const MOTION_KEY = 'rippling.motion.v1';
  const BOOTSTRAP_KEY = 'rippling.bootstrap.v1';
  const FEED_KEY = 'rippling.feed.v1';
  const BUST_CACHE_KEY = 'rippling.bust_cache.v1';
  const CHECKIN_CACHE_KEY = 'rippling.checkin.cache.v1';
  const ONE_DAY_MS = 86400_000;

  const DEFAULT_THEME = 'light';
  const motionMedia = window.matchMedia('(prefers-reduced-motion: reduce)');

  function read(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function write(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
      return true;
    } catch {
      /* 若因 FEED_KEY 占满配额导致写关键快照或偏好失败，清理 feed 缓存后重试一次 */
      if (
        (key === BOOTSTRAP_KEY || key === THEME_KEY || key === MOTION_KEY || key === CHECKIN_CACHE_KEY) &&
        value !== null
      ) {
        try {
          localStorage.removeItem(FEED_KEY);
          localStorage.setItem(key, value);
          return true;
        } catch {
          return false;
        }
      }
      return false;
    }
  }

  function readBootstrapSnap() {
    const raw = read(BOOTSTRAP_KEY);
    if (!raw) return null;
    try {
      const v = JSON.parse(raw);
      if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    } catch {
      /* 忽略损坏快照 */
    }
    write(BOOTSTRAP_KEY, null);
    return null;
  }

  function clearUserContentSnapshots(clearComposeDraft = false) {
    write(FEED_KEY, null);
    if (clearComposeDraft) {
      write('rippling.compose.draft.v1', null);
    }
    try {
      for (let i = localStorage.length - 1; i >= 0; i -= 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith('rippling.chat.v1.')) localStorage.removeItem(k);
      }
    } catch {
      /* 忽略存储访问异常 */
    }
  }
  const snap = readBootstrapSnap();
  const SHANGHAI_TZ_OFFSET_MS = 8 * 3600_000;

  function getShanghaiDateKey(nowMs = Date.now()) {
    const d = new Date(nowMs + SHANGHAI_TZ_OFFSET_MS);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function getShanghaiYesterdayKey(nowMs = Date.now()) {
    return getShanghaiDateKey(nowMs - 86400_000);
  }

  function readCheckinCacheMap() {
    const raw = read(CHECKIN_CACHE_KEY);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  function readCheckinCache(userId) {
    if (!userId) return null;
    const map = readCheckinCacheMap();
    const entry = map[userId];
    return entry && typeof entry === 'object' ? entry : null;
  }

  function writeCheckinCache(userId, patch) {
    if (!userId || !patch || typeof patch !== 'object') return null;
    const map = readCheckinCacheMap();
    const prev = map[userId] && typeof map[userId] === 'object' ? map[userId] : {};
    const lastCheckinAt = patch.lastCheckinAt || prev.lastCheckinAt || null;
    const lastMs = lastCheckinAt ? Date.parse(lastCheckinAt) : NaN;
    let lockedUntil = Number.isFinite(patch.lockedUntil) ? Number(patch.lockedUntil) : prev.lockedUntil || null;
    if (Number.isFinite(lastMs)) {
      const plus1d = lastMs + ONE_DAY_MS;
      lockedUntil = lockedUntil ? Math.max(lockedUntil, plus1d) : plus1d;
    }
    const next = {
      ...prev,
      ...patch,
      userId,
      lastCheckinAt,
      lockedUntil,
      updatedAt: Date.now(),
    };
    map[userId] = next;
    write(CHECKIN_CACHE_KEY, JSON.stringify(map));
    return next;
  }

  function clearCheckinCache(userId) {
    if (!userId) {
      write(CHECKIN_CACHE_KEY, null);
      return;
    }
    const map = readCheckinCacheMap();
    if (Object.prototype.hasOwnProperty.call(map, userId)) {
      delete map[userId];
      write(CHECKIN_CACHE_KEY, Object.keys(map).length ? JSON.stringify(map) : null);
    }
  }

  function canCheckinLocally(user) {
    if (!user || !user.id) return { allowed: false, lockedUntil: null, lastCheckinAt: null };
    const cached = readCheckinCache(user.id);
    const lastCheckinAt = user.lastCheckinAt || cached?.lastCheckinAt || null;
    const lastMs = lastCheckinAt ? Date.parse(lastCheckinAt) : NaN;
    const now = Date.now();
    let lockedUntil = null;
    if (Number.isFinite(lastMs)) {
      lockedUntil = lastMs + ONE_DAY_MS;
    }
    if (cached && Number.isFinite(cached.lockedUntil)) {
      lockedUntil = lockedUntil ? Math.max(lockedUntil, Number(cached.lockedUntil)) : Number(cached.lockedUntil);
    }
    if (lockedUntil && now < lockedUntil) {
      return { allowed: false, lockedUntil, lastCheckinAt };
    }
    const today = getShanghaiDateKey(now);
    const lastDate = user.lastCheckinDate || cached?.lastCheckinDate || null;
    if (user.checkedInToday || (lastDate && lastDate >= today)) {
      const fallbackLock = Number.isFinite(lastMs) ? lastMs + ONE_DAY_MS : null;
      return { allowed: false, lockedUntil: fallbackLock, lastCheckinAt };
    }
    return { allowed: true, lockedUntil: null, lastCheckinAt };
  }

  function normalizeAuthUser(user) {
    if (!user || typeof user !== 'object') return null;
    const cached = user.id ? readCheckinCache(user.id) : null;
    const lastCheckinAt = user.lastCheckinAt || cached?.lastCheckinAt || null;
    const lastCheckinDate = user.lastCheckinDate || cached?.lastCheckinDate || null;
    const now = Date.now();
    const today = getShanghaiDateKey(now);
    const yesterday = getShanghaiYesterdayKey(now);
    const lastMs = lastCheckinAt ? Date.parse(lastCheckinAt) : NaN;
    const lockedUntil = Number.isFinite(lastMs)
      ? Math.max(lastMs + ONE_DAY_MS, Number(cached?.lockedUntil || 0))
      : Number(cached?.lockedUntil || 0);
    const isLockedByTime = lockedUntil > now;
    const isToday = Boolean((lastCheckinDate && lastCheckinDate >= today) || isLockedByTime || user.checkedInToday);
    const isStreakValid = Boolean(isToday || lastCheckinDate === yesterday);
    const streakVal = Number(user.checkinStreak || (isStreakValid ? cached?.checkinStreak : 0) || 0);
    const mergedLuck = user.todayLuck !== undefined && user.todayLuck !== null
      ? user.todayLuck
      : (isToday && cached ? cached.todayLuck : null);
    const mergedTier = user.todayLuckTier || (isToday && cached ? cached.todayLuckTier : '') || '';
    const mergedQuote = user.dailyQuote || (isToday && cached ? cached.dailyQuote : null) || null;
    if (
      Boolean(user.checkedInToday) === isToday &&
      user.lastCheckinAt === lastCheckinAt &&
      user.lastCheckinDate === lastCheckinDate &&
      Number(user.checkinStreak || 0) === (isStreakValid ? streakVal : 0) &&
      user.todayLuck === (isToday ? mergedLuck : null) &&
      user.dailyQuote === (isToday ? mergedQuote : null)
    ) {
      return user;
    }
    return {
      ...user,
      checkedInToday: isToday,
      lastCheckinDate,
      lastCheckinAt,
      checkinStreak: isStreakValid ? streakVal : 0,
      totalCheckins: Number(user.totalCheckins ?? cached?.totalCheckins ?? 0),
      todayLuck: isToday ? mergedLuck : null,
      todayLuckTier: isToday ? mergedTier : '',
      dailyQuote: isToday ? mergedQuote : null
    };
  }

  let siteTheme = snap?.config?.siteTheme === 'dark' ? 'dark' : 'light';

  function normalizeTheme(raw) {
    if (raw === null) return null;
    try {
      const v = JSON.parse(raw);
      if (v && typeof v === 'object' && (v.mode === 'light' || v.mode === 'dark')) return v;
    } catch {
      /* 回落清理 */
    }
    console.warn('[theme] 本地主题无法解析，整份丢弃并回落到全站默认：', raw);
    write(THEME_KEY, null);
    return null;
  }

  function normalizeMotion(raw) {
    if (raw === null) return null;
    try {
      const v = JSON.parse(raw);
      if (v && typeof v === 'object' && (v.mode === 'system' || v.mode === 'reduce' || v.mode === 'full')) return v;
    } catch {
      /* 回落清理 */
    }
    console.warn('[motion] 本地动效设置损坏，丢弃并回落到跟随系统：', raw);
    write(MOTION_KEY, null);
    return null;
  }

  let localTheme = normalizeTheme(read(THEME_KEY));
  let localMotion = normalizeMotion(read(MOTION_KEY));
  let themeMode = localTheme?.mode || siteTheme || DEFAULT_THEME;
  let motionMode = localMotion?.mode || 'system';

  function applyTheme(mode) {
    const dark = mode === 'dark';
    document.documentElement.classList.toggle('dark', dark);
    document.documentElement.setAttribute('data-theme', mode);
    document.documentElement.setAttribute('theme-mode', mode);
  }

  function applyMotion(mode) {
    const reduce = mode === 'reduce' || (mode === 'system' && motionMedia.matches);
    document.documentElement.setAttribute('data-motion', reduce ? 'reduce' : mode);
    document.documentElement.classList.toggle('reduce-motion', reduce);
  }

  applyTheme(themeMode);
  applyMotion(motionMode);

  let subs = [];
  function emit() {
    subs.forEach((fn) => {
      try {
        fn();
      } catch {
        /* 隔离订阅者异常 */
      }
    });
  }

  function syncThemeButtons() {
    const dark = document.documentElement.classList.contains('dark');
    const list = document.querySelectorAll('.theme-btn');
    for (let i = 0; i < list.length; i += 1) {
      list[i].setAttribute('aria-pressed', dark ? 'true' : 'false');
      list[i].setAttribute('aria-label', dark ? '切换到浅色模式' : '切换到深色模式');
    }
  }

  const Prefs = {
    THEME_KEY,
    MOTION_KEY,
    BOOTSTRAP_KEY,
    FEED_KEY,
    get siteTheme() { return siteTheme; },
    get theme() { return themeMode; },
    get themeIsCustom() { return Boolean(localTheme); },
    applySiteTheme(mode) {
      if (mode !== 'light' && mode !== 'dark') return;
      siteTheme = mode;
      /* 仅影响“跟随全站”的设备，已自定义本地主题的用户不受影响（docs/ui.md） */
      if (!localTheme) {
        themeMode = siteTheme;
        applyTheme(themeMode);
      }
      emit();
    },
    setTheme(mode) {
      if (mode !== 'light' && mode !== 'dark') return;
      localTheme = { mode };
      write(THEME_KEY, JSON.stringify(localTheme));
      themeMode = mode;
      applyTheme(mode);
      emit();
    },
    resetTheme() {
      localTheme = null;
      write(THEME_KEY, null);
      themeMode = siteTheme || DEFAULT_THEME;
      applyTheme(themeMode);
      emit();
    },
    toggleTheme() {
      this.setTheme(themeMode === 'dark' ? 'light' : 'dark');
    },
    get motion() { return motionMode; },
    setMotion(mode) {
      if (mode !== 'system' && mode !== 'reduce' && mode !== 'full') return;
      motionMode = mode;
      localMotion = { mode };
      write(MOTION_KEY, JSON.stringify(localMotion));
      applyMotion(mode);
      emit();
    },
    subscribe(fn) {
      subs.push(fn);
      return () => {
        subs = subs.filter((f) => f !== fn);
      };
    }
  };

  window.Prefs = Prefs;

  /* ---------- 轻量统一 API 与会话状态（支持离线 file:// 优雅降级） ---------- */
  let authSubs = [];
  let authSeq = 0;
  let bootstrapSeq = 0;
  let bootstrapInflight = null;
  let bustCacheUntil = 0;

  function shouldBypassReadCache() {
    const now = Date.now();
    if (bustCacheUntil > now) return true;
    try {
      const ts = Number(sessionStorage.getItem(BUST_CACHE_KEY) || 0);
      if (Number.isFinite(ts) && ts > now) {
        bustCacheUntil = ts;
        return true;
      }
    } catch {
      /* 忽略存储访问异常 */
    }
    return false;
  }

  function markClientMutation() {
    bustCacheUntil = Date.now() + 35000;
    write(FEED_KEY, null);
    try {
      sessionStorage.setItem(BUST_CACHE_KEY, String(bustCacheUntil));
    } catch {
      /* 忽略存储访问异常 */
    }
  }
  function detectSaveData() {
    try {
      const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      if (!conn) return false;
      return conn.saveData === true || conn.effectiveType === '2g' || conn.effectiveType === 'slow-2g';
    } catch {
      return false;
    }
  }
  const state = {
    online: location.protocol === 'http:' || location.protocol === 'https:',
    ready: false,
    demoMode: snap?.demoMode === true,
    inviteRequired: snap?.inviteRequired === true,
    config: snap?.config || null,
    user: normalizeAuthUser(snap?.session?.user || null),
    permissions: snap?.permissions || '0'
  };

  function emitAuth() {
    authSubs.forEach((fn) => {
      try {
        fn(state);
      } catch {
        /* 隔离订阅者异常 */
      }
    });
  }

  async function requestJson(url, opts) {
    if (!state.online) {
      const offlineErr = new Error('OFFLINE_PREVIEW');
      offlineErr.code = 'OFFLINE_PREVIEW';
      throw offlineErr;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    const reqOpts = opts || {};
    const method = String(reqOpts.method || 'GET').toUpperCase();
    const isRead = method === 'GET' || method === 'HEAD';
    const defaultCache = isRead ? (shouldBypassReadCache() ? 'no-cache' : 'default') : 'no-store';
    try {
      const res = await fetch(url, {
        credentials: 'same-origin',
        cache: reqOpts.cache || defaultCache,
        signal: ctrl.signal,
        ...reqOpts
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.success === false) {
        if (
          res.status === 401 &&
          state.user &&
          !String(url).startsWith('/api/auth/login') &&
          !String(url).startsWith('/api/auth/register')
        ) {
          Api.setAuthUser(null);
        }
        const err = new Error(data.error?.message || `HTTP ${res.status}`);
        err.status = res.status;
        err.code = data.error?.code || 'HTTP_ERROR';
        err.payload = data;
        throw err;
      }
      if (!isRead && !String(url).endsWith('/forbidden-words/test')) {
        markClientMutation();
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  const Api = {
    get state() { return state; },
    get demoMode() { return state.demoMode; },
    get inviteRequired() { return state.inviteRequired; },
    get user() { return state.user; },
    get config() { return state.config; },
    get isOnline() { return state.online; },
    get isSaveData() { return detectSaveData(); },
    hasPermBit(bitIndex) {
      try {
        const p = BigInt(state.permissions || '0');
        const f = 1n << BigInt(bitIndex);
        return (p & f) === f;
      } catch {
        return false;
      }
    },
    get(url) {
      return requestJson(url, { method: 'GET' });
    },
    post(url, body) {
      return requestJson(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {})
      });
    },
    put(url, body) {
      return requestJson(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {})
      });
    },
    patch(url, body) {
      return requestJson(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {})
      });
    },
    delete(url, body) {
      const opts = { method: 'DELETE' };
      if (body !== undefined) {
        opts.headers = { 'Content-Type': 'application/json' };
        opts.body = JSON.stringify(body);
      }
      return requestJson(url, opts);
    },
    request(url, opts) {
      const nextOpts = { ...(opts || {}) };
      if (nextOpts.body && typeof nextOpts.body === 'object' && !(nextOpts.body instanceof FormData)) {
        nextOpts.headers = { 'Content-Type': 'application/json', ...(nextOpts.headers || {}) };
        nextOpts.body = JSON.stringify(nextOpts.body);
      }
      return requestJson(url, nextOpts);
    },
    getShanghaiDateKey,
    getCheckinCache(userId) {
      return readCheckinCache(userId || state.user?.id || null);
    },
    setCheckinCache(userId, patch) {
      return writeCheckinCache(userId || state.user?.id || null, patch);
    },
    canCheckinLocally(user) {
      return canCheckinLocally(user || state.user);
    },
    async bootstrap(opts = {}) {
      const force = Boolean(opts && opts.force);
      if (!state.online) {
        state.user = normalizeAuthUser(state.user);
        state.ready = true;
        emitAuth();
        return state;
      }
      if (bootstrapInflight && !force) return bootstrapInflight;
      const reqAuthSeq = authSeq;
      const myBootSeq = ++bootstrapSeq;
      const p = (async () => {
        try {
          const boot = await requestJson('/api/bootstrap', { method: 'GET', cache: 'no-store' });
          if (myBootSeq !== bootstrapSeq) return state;
          state.ready = true;
          state.bootstrapError = null;
          state.demoMode = boot.demoMode === true;
          state.inviteRequired = boot.inviteRequired === true;
          state.config = boot.config || null;
          if (boot.config?.siteTheme) {
            Prefs.applySiteTheme(boot.config.siteTheme);
          }
          /* 若在请求期间已发生登录/登出，不覆盖较新的会话状态；若服务端会话失效或切换用户，清理旧内容快照 */
          if (reqAuthSeq === authSeq) {
            const prevUid = state.user?.id || null;
            const nextUser = normalizeAuthUser(boot.session?.user || null);
            const nextUid = nextUser?.id || null;
            state.user = nextUser;
            state.permissions = boot.permissions || '0';
            if (prevUid !== nextUid || !nextUser) {
              clearUserContentSnapshots(Boolean(prevUid && prevUid !== nextUid));
            }
            if (nextUser && (nextUser.lastCheckinAt || nextUser.checkedInToday)) {
              writeCheckinCache(nextUser.id, {
                lastCheckinAt: nextUser.lastCheckinAt,
                lastCheckinDate: nextUser.lastCheckinDate,
                checkinStreak: nextUser.checkinStreak,
                totalCheckins: nextUser.totalCheckins,
                todayLuck: nextUser.todayLuck,
                todayLuckTier: nextUser.todayLuckTier,
                dailyQuote: nextUser.dailyQuote
              });
            }
            const normalizedBoot = nextUser && boot.session
              ? { ...boot, session: { ...boot.session, user: nextUser } }
              : boot;
            write(BOOTSTRAP_KEY, JSON.stringify(normalizedBoot));
          } else {
            const merged = readBootstrapSnap() || { initialized: boot.initialized };
            merged.config = state.config;
            merged.session = state.user ? { user: state.user } : null;
            merged.permissions = state.permissions;
            write(BOOTSTRAP_KEY, JSON.stringify(merged));
          }
        } catch (e) {
          if (myBootSeq !== bootstrapSeq) return state;
          state.bootstrapError = e?.message || 'NETWORK_ERROR';
          state.user = normalizeAuthUser(state.user);
          state.ready = true;
        } finally {
          if (myBootSeq === bootstrapSeq) {
            bootstrapInflight = null;
          }
        }
        emitAuth();
        return state;
      })();
      bootstrapInflight = p;
      return p;
    },
    refresh() {
      return this.bootstrap({ force: true });
    },
    setAuthUser(user, options) {
      const normalizedUser = normalizeAuthUser(user);
      const prevUid = state.user?.id || null;
      const nextUid = normalizedUser?.id || null;
      authSeq += 1;
      state.user = normalizedUser;
      state.permissions = normalizedUser?.permissions || '0';
      if (prevUid !== nextUid || !normalizedUser) {
        /* 发帖草稿只在「显式登出」或「切换账号」时丢弃。
           后台轮询偶发 401（重启、会话抖动、多标签登出竞态）也会走到这里，
           此时清草稿等于把用户正在写的正文静默抹掉，且无法恢复。 */
        const dropComposeDraft = Boolean(options && options.logout) || Boolean(prevUid && prevUid !== nextUid);
        clearUserContentSnapshots(dropComposeDraft);
      }
      if (!normalizedUser) {
        /* docs/login-wall.md：登出必须清空本地快照 */
        write(BOOTSTRAP_KEY, null);
        clearCheckinCache(prevUid);
      } else {
        if (normalizedUser.lastCheckinAt || normalizedUser.checkedInToday) {
          writeCheckinCache(normalizedUser.id, {
            lastCheckinAt: normalizedUser.lastCheckinAt,
            lastCheckinDate: normalizedUser.lastCheckinDate,
            checkinStreak: normalizedUser.checkinStreak,
            totalCheckins: normalizedUser.totalCheckins,
            todayLuck: normalizedUser.todayLuck,
            todayLuckTier: normalizedUser.todayLuckTier,
            dailyQuote: normalizedUser.dailyQuote
          });
        }
        const cur = readBootstrapSnap() || { initialized: true, config: state.config };
        cur.session = { user: normalizedUser };
        cur.permissions = state.permissions;
        write(BOOTSTRAP_KEY, JSON.stringify(cur));
      }
      emitAuth();
    },
    async logout() {
      authSeq += 1;
      if (state.online) {
        try {
          await Api.post('/api/auth/logout', {});
        } catch {
          /* 无论服务端是否成功均清理本地会话 */
        }
      }
      Api.setAuthUser(null, { logout: true });
    },
    subscribe(fn) {
      authSubs.push(fn);
      return () => {
        authSubs = authSubs.filter((f) => f !== fn);
      };
    }
  };

  window.Api = Api;

  /* 跨标签页同步主题、动效与登录/登出状态 */
  window.addEventListener('storage', (e) => {
    if (!e) return;
    if (e.storageArea && e.storageArea !== localStorage) return;
    if (e.key === null) {
      localTheme = null;
      themeMode = siteTheme || DEFAULT_THEME;
      applyTheme(themeMode);
      localMotion = null;
      motionMode = 'system';
      applyMotion(motionMode);
      authSeq += 1;
      state.user = null;
      state.permissions = '0';
      emit();
      emitAuth();
      return;
    }
    if (e.key === THEME_KEY) {
      localTheme = normalizeTheme(e.newValue);
      themeMode = localTheme?.mode || siteTheme || DEFAULT_THEME;
      applyTheme(themeMode);
      emit();
    } else if (e.key === MOTION_KEY) {
      localMotion = normalizeMotion(e.newValue);
      motionMode = localMotion?.mode || 'system';
      applyMotion(motionMode);
      emit();
    } else if (e.key === BOOTSTRAP_KEY) {
      authSeq += 1;
      const nextSnap = readBootstrapSnap();
      state.config = nextSnap?.config || state.config;
      state.user = normalizeAuthUser(nextSnap?.session?.user || null);
      state.permissions = nextSnap?.permissions || '0';
      if (state.config?.siteTheme) {
        Prefs.applySiteTheme(state.config.siteTheme);
      }
      emitAuth();
    } else if (e.key === CHECKIN_CACHE_KEY) {
      if (state.user) {
        const snapUser = readBootstrapSnap()?.session?.user;
        state.user = normalizeAuthUser(snapUser && snapUser.id === state.user.id ? snapUser : state.user);
        emitAuth();
      }
    }
  });

  /* TDesign Message / Notification 全局轻提示（基于 popover="manual" Top Layer + 官方 tdesign-icons） */
  const TOAST_ICONS = {
    success:
      '<svg viewBox="0 0 24 24" class="t-icon t-icon-check-circle-filled" fill="none" aria-hidden="true"><path fill="currentColor" d="M12 23c6.08 0 11-4.92 11-11S18.08 1 12 1 1 5.92 1 12s4.92 11 11 11ZM7.5 10.59l3 3 6-6L17.91 9 10.5 16.41 6.09 12 7.5 10.59Z"/></svg>',
    warning:
      '<svg viewBox="0 0 24 24" class="t-icon t-icon-error-circle-filled" fill="none" aria-hidden="true"><path fill="currentColor" d="M12 1c6.08 0 11 4.92 11 11s-4.92 11-11 11S1 18.08 1 12 5.92 1 12 1Zm-1 13h2V6.5h-2V14Zm2 1.5h-2v2h2v-2Z"/></svg>',
    error:
      '<svg viewBox="0 0 24 24" class="t-icon t-icon-error-circle-filled" fill="none" aria-hidden="true"><path fill="currentColor" d="M12 1c6.08 0 11 4.92 11 11s-4.92 11-11 11S1 18.08 1 12 5.92 1 12 1Zm-1 13h2V6.5h-2V14Zm2 1.5h-2v2h2v-2Z"/></svg>',
    info:
      '<svg viewBox="0 0 24 24" class="t-icon t-icon-info-circle-filled" fill="none" aria-hidden="true"><path fill="currentColor" d="M12 23c6.08 0 11-4.92 11-11S18.08 1 12 1 1 5.92 1 12s4.92 11 11 11Zm-1-14.5V6.5h2v2h-2ZM13 10v7.5h-2V10h2Z"/></svg>',
    loading:
      '<svg viewBox="0 0 24 24" class="t-icon t-icon-loading" fill="none" aria-hidden="true"><path fill="currentColor" d="M12 2.25A9.75 9.75 0 0 0 12 21.75v-2.44a7.31 7.31 0 1 1 7.31-7.31h2.44A9.75 9.75 0 0 0 12 2.25Z"/></svg>',
    close:
      '<svg viewBox="0 0 24 24" class="t-icon t-icon-close" fill="none" aria-hidden="true"><path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M16.95 7.05 12 12m0 0-4.95 4.95M12 12l4.95 4.95M12 12 7.05 7.05"/></svg>',
  };
  let toastStackEl = null;

  function ensureToastStack() {
    if (!toastStackEl && document.body) {
      toastStackEl = document.createElement('div');
      toastStackEl.id = 'dsToastStack';
      toastStackEl.className = 'ds-toast-stack';
      toastStackEl.setAttribute('role', 'region');
      toastStackEl.setAttribute('aria-label', '消息提示');
      toastStackEl.setAttribute('aria-live', 'polite');
      toastStackEl.hidden = true;
      if (typeof toastStackEl.showPopover === 'function') {
        toastStackEl.setAttribute('popover', 'manual');
      }
      document.body.appendChild(toastStackEl);
    }
    if (toastStackEl) {
      toastStackEl.hidden = false;
      if (typeof toastStackEl.showPopover === 'function') {
        try {
          toastStackEl.showPopover();
        } catch {
          /* 已打开时忽略 */
        }
      }
    }
    return toastStackEl;
  }

  function syncToastStackVisibility() {
    if (!toastStackEl || toastStackEl.children.length > 0) return;
    toastStackEl.hidden = true;
    if (typeof toastStackEl.hidePopover === 'function') {
      try {
        toastStackEl.hidePopover();
      } catch {
        /* 已关闭时忽略 */
      }
    }
  }

  function removeToastEl(el) {
    if (!el || !el.isConnected || el.dataset.closing === '1') return;
    el.dataset.closing = '1';
    if (typeof el._stopTimer === 'function') el._stopTimer();
    el.classList.add('is-leaving');
    setTimeout(() => {
      el.remove();
      syncToastStackVisibility();
    }, 120);
  }

  window.Toast = {
    show(msgOrOpts, type, opts) {
      if (!document.body) return null;
      const cfg =
        msgOrOpts && typeof msgOrOpts === 'object'
          ? msgOrOpts
          : Object.assign({ message: msgOrOpts, type }, opts);
      const text = cfg && cfg.message !== null && cfg.message !== undefined ? String(cfg.message).trim() : '';
      if (!text) return null;

      const kind = ['success', 'warning', 'error', 'info', 'loading'].includes(cfg.type)
        ? cfg.type
        : 'info';
      let duration = 3600;
      if (typeof cfg.duration === 'number') {
        duration = cfg.duration;
      } else if (kind === 'loading') {
        duration = 0;
      } else if (kind === 'error') {
        duration = 5500;
      }

      /* 优先使用官方 TDesign MessagePlugin（无自定义操作按钮且非自定义倒计时进度条需求时） */
      if (
        window.TDesign &&
        window.TDesign.MessagePlugin &&
        typeof window.TDesign.MessagePlugin[kind] === 'function' &&
        !cfg.actionLabel
      ) {
        const msgPromise = window.TDesign.MessagePlugin[kind]({
          content: text,
          duration,
          closeBtn: true,
        });
        return () => {
          if (msgPromise && typeof msgPromise.then === 'function') {
            msgPromise.then((inst) => {
              if (inst && typeof inst.close === 'function') inst.close();
            }).catch(() => {});
          }
        };
      }

      const stack = ensureToastStack();
      while (stack.children.length >= 4) {
        const oldest = stack.lastElementChild;
        if (typeof oldest._stopTimer === 'function') oldest._stopTimer();
        oldest.remove();
      }

      const item = document.createElement('div');
      item.className = `ds-toast ds-toast--${kind}`;
      item.setAttribute('role', kind === 'error' ? 'alert' : 'status');

      const ico = document.createElement('span');
      ico.className = 'ds-toast-ico';
      ico.innerHTML = TOAST_ICONS[kind] || TOAST_ICONS.info;

      const msgEl = document.createElement('span');
      msgEl.className = 'ds-toast-msg';
      msgEl.textContent = text;

      item.appendChild(ico);
      item.appendChild(msgEl);

      if (cfg.actionLabel && typeof cfg.onAction === 'function') {
        const actBtn = document.createElement('button');
        actBtn.type = 'button';
        actBtn.className = 'ds-toast-act';
        actBtn.textContent = String(cfg.actionLabel);
        actBtn.addEventListener('click', () => {
          cfg.onAction();
          removeToastEl(item);
        });
        item.appendChild(actBtn);
      }

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'ds-toast-close';
      closeBtn.setAttribute('aria-label', '关闭提示');
      closeBtn.innerHTML = TOAST_ICONS.close;
      closeBtn.addEventListener('click', () => removeToastEl(item));
      item.appendChild(closeBtn);

      if (duration > 0) {
        const bar = document.createElement('div');
        bar.className = 'ds-toast-progress';
        item.appendChild(bar);

        let remaining = duration;
        let startedAt = performance.now();
        let rafId = 0;
        let paused = false;

        const tick = (now) => {
          if (!item.isConnected || item.dataset.closing === '1') return;
          if (!paused) {
            const left = Math.max(0, remaining - (now - startedAt));
            bar.style.transform = `scaleX(${left / duration})`;
            if (left <= 0) {
              removeToastEl(item);
              return;
            }
          }
          rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);

        item._stopTimer = () => cancelAnimationFrame(rafId);
        item.addEventListener('mouseenter', () => {
          if (paused) return;
          paused = true;
          remaining = Math.max(0, remaining - (performance.now() - startedAt));
        });
        item.addEventListener('mouseleave', () => {
          if (!paused) return;
          paused = false;
          startedAt = performance.now();
        });
      }

      stack.prepend(item);
      return () => removeToastEl(item);
    },
    clear() {
      if (!toastStackEl) return;
      Array.from(toastStackEl.children).forEach((el) => {
        if (typeof el._stopTimer === 'function') el._stopTimer();
        el.remove();
      });
      syncToastStackVisibility();
    }
  };

  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('.theme-btn') : null;
    if (btn) Prefs.toggleTheme();
  });

  function onReady() {
    syncThemeButtons();
    Api.bootstrap().catch(() => {});
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', onReady);
  } else {
    onReady();
  }
  Prefs.subscribe(syncThemeButtons);

  if (motionMedia.addEventListener) {
    motionMedia.addEventListener('change', () => applyMotion(motionMode));
  }
})();

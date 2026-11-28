/* ==========================================================================
   Prefs & API Client · 两层主题、三态动效与首屏 Bootstrap 状态同步
   - 主题优先级：本地自定义 > 全站默认 (siteTheme) > 兜底明亮 (docs/theme.md)
   - 登出自动清理本地 bootstrap 与 feed 快照，并跨标签页同步 (docs/login-wall.md)
   - 必须在 <head> 同步加载，保证首帧零闪烁
   ========================================================================== */
(() => {
  'use strict';

  const THEME_KEY = 'rippling.theme.v1';
  const MOTION_KEY = 'rippling.motion.v1';
  const BOOTSTRAP_KEY = 'rippling.bootstrap.v1';
  const FEED_KEY = 'rippling.feed.v1';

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
      /* 若因 FEED_KEY 占满配额导致写关键快照失败，清理 feed 缓存后重试一次 */
      if (key === BOOTSTRAP_KEY && value !== null) {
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
    return null;
  }

  const snap = readBootstrapSnap();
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
      /* 仅影响“跟随全站”的设备，已自定义本地主题的用户不受影响（docs/theme.md） */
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
  let bootstrapInflight = null;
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
    config: snap?.config || null,
    user: snap?.session?.user || null,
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
    const defaultCache = (method === 'GET' || method === 'HEAD') ? 'default' : 'no-store';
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
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  const Api = {
    get state() { return state; },
    get demoMode() { return state.demoMode; },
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
    async bootstrap() {
      if (!state.online) {
        state.ready = true;
        emitAuth();
        return state;
      }
      if (bootstrapInflight) return bootstrapInflight;
      const reqAuthSeq = authSeq;
      bootstrapInflight = (async () => {
        try {
          const boot = await requestJson('/api/bootstrap', { method: 'GET', cache: 'no-store' });
          state.ready = true;
          state.bootstrapError = null;
          state.demoMode = boot.demoMode === true;
          state.config = boot.config || null;
          if (boot.config?.siteTheme) {
            Prefs.applySiteTheme(boot.config.siteTheme);
          }
          /* 若在请求期间已发生登录/登出，不覆盖较新的会话状态 */
          if (reqAuthSeq === authSeq) {
            state.user = boot.session?.user || null;
            state.permissions = boot.permissions || '0';
            write(BOOTSTRAP_KEY, JSON.stringify(boot));
          } else {
            const merged = readBootstrapSnap() || { initialized: boot.initialized };
            merged.config = state.config;
            merged.session = state.user ? { user: state.user } : null;
            merged.permissions = state.permissions;
            write(BOOTSTRAP_KEY, JSON.stringify(merged));
          }
        } catch (e) {
          state.bootstrapError = e?.message || 'NETWORK_ERROR';
          state.ready = true;
        } finally {
          bootstrapInflight = null;
        }
        emitAuth();
        return state;
      })();
      return bootstrapInflight;
    },
    setAuthUser(user) {
      authSeq += 1;
      state.user = user || null;
      state.permissions = user?.permissions || '0';
      if (!user) {
        /* docs/login-wall.md：登出必须清空本地快照 */
        write(BOOTSTRAP_KEY, null);
        write(FEED_KEY, null);
      } else {
        const cur = readBootstrapSnap() || { initialized: true, config: state.config };
        cur.session = { user };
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
      Api.setAuthUser(null);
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
      state.user = nextSnap?.session?.user || null;
      state.permissions = nextSnap?.permissions || '0';
      if (state.config?.siteTheme) {
        Prefs.applySiteTheme(state.config.siteTheme);
      }
      emitAuth();
    }
  });

  /* 轻量全局提示条（支持 Popover Top Layer，不被原生 <dialog> 遮挡） */
  let toastEl = null;
  let toastTextEl = null;
  let toastCloseEl = null;
  let toastTimer = null;
  let toastHideTimer = null;
  function hideToast() {
    if (!toastEl) return;
    clearTimeout(toastTimer);
    clearTimeout(toastHideTimer);
    toastEl.style.opacity = '0';
    toastEl.style.transform = 'translateX(-50%) translateY(6px)';
    toastHideTimer = setTimeout(() => {
      if (!toastEl) return;
      if (toastTextEl) toastTextEl.textContent = '';
      if (typeof toastEl.hidePopover === 'function') {
        try {
          toastEl.hidePopover();
        } catch {
          /* 已关闭时忽略 */
        }
      }
    }, 160);
  }
  window.Toast = {
    show(msg, type) {
      if (!msg || !document.body) return;
      clearTimeout(toastHideTimer);
      const isErr = type === 'error';
      const isOk = type === 'success';
      const isMobile = window.matchMedia && window.matchMedia('(max-width: 760px)').matches;
      if (!toastEl) {
        toastEl = document.createElement('div');
        toastEl.setAttribute('role', 'status');
        toastEl.setAttribute('aria-live', 'polite');
        if (typeof toastEl.showPopover === 'function') {
          toastEl.setAttribute('popover', 'manual');
        }
        toastEl.style.cssText =
          'position:fixed;inset:auto auto 24px 50%;margin:0;transform:translateX(-50%) translateY(6px);z-index:999;' +
          'max-width:min(420px,calc(100vw - 32px));padding:10px 14px;border-radius:10px;' +
          'display:inline-flex;align-items:center;gap:10px;' +
          'font-size:13px;font-weight:600;border:1px solid var(--ds-color-border);' +
          'background:var(--ds-color-surface);color:var(--ds-color-text);' +
          'box-shadow:var(--ds-shadow-float);' +
          'opacity:0;transition:opacity 160ms var(--ease-out, ease),transform 160ms var(--ease-out, ease);';
        toastTextEl = document.createElement('span');
        toastCloseEl = document.createElement('button');
        toastCloseEl.type = 'button';
        toastCloseEl.setAttribute('aria-label', '关闭提示');
        toastCloseEl.textContent = '×';
        toastCloseEl.style.cssText =
          'border:0;background:transparent;color:inherit;font-size:16px;line-height:1;' +
          'padding:2px 4px;cursor:pointer;opacity:.75;';
        toastCloseEl.addEventListener('click', hideToast);
        toastEl.appendChild(toastTextEl);
        toastEl.appendChild(toastCloseEl);
        document.body.appendChild(toastEl);
      }
      toastEl.style.bottom = isMobile ? 'calc(72px + env(safe-area-inset-bottom))' : '24px';
      toastEl.style.pointerEvents = isErr ? 'auto' : 'none';
      toastCloseEl.hidden = !isErr;
      /* 清空后重设，确保重复消息也能被读屏重新播报 */
      toastTextEl.textContent = '';
      if (isErr) {
        toastEl.style.background = 'var(--ds-color-danger-soft)';
        toastEl.style.color = 'var(--ds-color-danger)';
        toastEl.style.borderColor = 'var(--ds-color-danger)';
      } else if (isOk) {
        toastEl.style.background = 'var(--ds-color-success-soft)';
        toastEl.style.color = 'var(--ds-color-success)';
        toastEl.style.borderColor = 'color-mix(in srgb, var(--ds-color-success) 35%, var(--ds-color-border))';
      } else {
        toastEl.style.background = 'var(--ds-color-surface)';
        toastEl.style.color = 'var(--ds-color-text)';
        toastEl.style.borderColor = 'var(--ds-color-border)';
      }
      if (typeof toastEl.showPopover === 'function') {
        try {
          toastEl.showPopover();
        } catch {
          /* 已打开时忽略 */
        }
      }
      toastTextEl.textContent = String(msg);
      toastEl.style.opacity = '1';
      toastEl.style.transform = 'translateX(-50%) translateY(0)';
      clearTimeout(toastTimer);
      if (!isErr) {
        toastTimer = setTimeout(hideToast, 3800);
      }
    }
  };

  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('.theme-btn') : null;
    if (btn) Prefs.toggleTheme();
  });

  document.addEventListener('DOMContentLoaded', () => {
    syncThemeButtons();
    Api.bootstrap().catch(() => {});
  });
  Prefs.subscribe(syncThemeButtons);

  if (motionMedia.addEventListener) {
    motionMedia.addEventListener('change', () => applyMotion(motionMode));
  }
})();

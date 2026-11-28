/* ==========================================================================
   AuthModal · 原地登录 / 注册单实例弹窗组件（连接真实 /api/auth/*，支持离线降级）
   - 全程原地 <dialog> 切换，绝不跳转页面
   - 登录成功后自动刷新顶栏用户胶囊并广播会话状态
   ========================================================================== */
(() => {
  'use strict';

  if (window.AuthModal) return;

  let dialog = null;
  let currentMode = 'login';
  let lastTrigger = null;
  let backdropDown = false;
  let submitSeq = 0;

  const isLocalHost = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
  function isDemoEnabled() {
    if (!isLocalHost) return false;
    if (window.Api && window.Api.state && window.Api.state.ready) {
      return window.Api.demoMode === true;
    }
    return window.Api ? window.Api.demoMode === true : false;
  }

  const COPY = {
    login: {
      title: '登录',
      submit: '登录',
      busy: '登录中…',
      get note() {
        return isDemoEnabled() ? '演示账号：20240001 / admin123456（点击填入）' : '';
      }
    },
    register: {
      title: '注册',
      submit: '注册',
      busy: '注册中…',
      note: ''
    }
  };

  function escapeHtml(str) {
    const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return String(str || '').replace(/[&<>"']/g, (c) => map[c]);
  }

  function buildDialog() {
    if (dialog) return dialog;

    dialog = document.createElement('dialog');
    dialog.className = 'auth-dialog';
    dialog.id = 'authDialog';
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'authTitle');
    dialog.setAttribute('tabindex', '-1');

    const noteAttr = isDemoEnabled() ? ' role="button" tabindex="0" style="cursor:pointer"' : ' hidden';
    dialog.innerHTML = `
      <div class="auth-card">
        <div class="auth-bar">
          <span class="auth-identity">
            <span class="auth-mark" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
                <path d="M4 19V9l8-4 8 4v10M9 19v-5a3 3 0 0 1 6 0v5"/>
              </svg>
            </span>
            <span>西街口</span>
          </span>
          <div class="auth-tools">
            <button class="ds-icon-btn theme-btn" type="button" aria-label="切换深浅色主题" aria-pressed="false">
              <svg class="i-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M20 14.4A8.2 8.2 0 0 1 9.6 4a8.4 8.4 0 1 0 10.4 10.4z"/>
              </svg>
              <svg class="i-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4"/>
                <path d="M12 2.8v2.2M12 19v2.2M2.8 12H5M19 12h2.2M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6"/>
              </svg>
            </button>
            <button class="ds-icon-btn" type="button" data-auth-close aria-label="关闭弹窗">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
                <path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>
              </svg>
            </button>
          </div>
        </div>

        <div class="auth-head">
          <h2 id="authTitle">登录</h2>
        </div>

        <div class="ds-seg auth-tabs" role="tablist" aria-label="认证方式">
          <button type="button" role="tab" id="tabLogin" data-auth-tab="login" aria-selected="true" aria-controls="authLoginForm" tabindex="0">登录</button>
          <button type="button" role="tab" id="tabRegister" data-auth-tab="register" aria-selected="false" aria-controls="authRegisterForm" tabindex="-1">注册</button>
        </div>

        <form class="auth-form" id="authLoginForm" role="tabpanel" aria-labelledby="tabLogin" novalidate>
          <div class="ds-field">
            <label class="ds-label" for="loginAccount">学号 / 邮箱</label>
            <input class="ds-input" id="loginAccount" name="account" type="text" maxlength="64" placeholder="学号或邮箱" autocomplete="username">
            <p class="err" id="loginAccountErr" role="alert">请输入账号</p>
          </div>
          <div class="ds-field">
            <label class="ds-label" for="loginPassword">密码</label>
            <div class="auth-input-wrap">
              <input class="ds-input" id="loginPassword" name="password" type="password" maxlength="128" placeholder="密码" autocomplete="current-password">
              <button class="ds-icon-btn auth-eye" type="button" data-pwd-toggle="loginPassword" aria-label="显示密码" aria-pressed="false">
                <svg class="eye-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M2.8 12S6.4 5.8 12 5.8 21.2 12 21.2 12 17.6 18.2 12 18.2 2.8 12 2.8 12z"/><circle cx="12" cy="12" r="2.9"/>
                </svg>
                <svg class="eye-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:none">
                  <path d="M4 4l16 16"/><path d="M9.9 5.2A9.6 9.6 0 0 1 12 4.9c5.6 0 9.2 6.2 9.2 6.2a17 17 0 0 1-2.3 3.1"/><path d="M6.6 7.5A17 17 0 0 0 2.8 11.1s3.6 6.2 9.2 6.2c1.3 0 2.5-.3 3.6-.8"/>
                </svg>
              </button>
            </div>
            <p class="err" id="loginPasswordErr" role="alert">请输入密码</p>
          </div>
          <div class="auth-row">
            <label class="ds-check"><input type="checkbox" id="loginRemember" name="remember" checked>保持登录</label>
            <button class="auth-link-btn" type="button" data-auth-forgot>忘记密码</button>
          </div>
          <button class="ds-btn ds-btn--primary ds-btn--block" type="submit" id="loginSubmitBtn">登录</button>
          <div class="auth-or">或</div>
          <button class="ds-btn ds-btn--outline ds-btn--block" type="button" data-auth-sso>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="4" y="10.5" width="16" height="10" rx="2.5"/><path d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7"/>
            </svg>
            校园统一认证
          </button>
        </form>

        <form class="auth-form" id="authRegisterForm" role="tabpanel" aria-labelledby="tabRegister" novalidate hidden>
          <div class="ds-field">
            <label class="ds-label" for="regNickname">昵称</label>
            <input class="ds-input" id="regNickname" name="nickname" type="text" maxlength="24" placeholder="昵称" autocomplete="nickname">
            <p class="err" id="regNicknameErr" role="alert">请输入昵称</p>
          </div>
          <div class="ds-field">
            <label class="ds-label" for="regAccount">学号 / 邮箱</label>
            <input class="ds-input" id="regAccount" name="account" type="text" maxlength="64" placeholder="学号或邮箱" autocomplete="username">
            <p class="err" id="regAccountErr" role="alert">请输入账号</p>
          </div>
          <div class="ds-field">
            <label class="ds-label" for="regPassword">密码</label>
            <div class="auth-input-wrap">
              <input class="ds-input" id="regPassword" name="password" type="password" maxlength="128" placeholder="至少 8 位" autocomplete="new-password">
              <button class="ds-icon-btn auth-eye" type="button" data-pwd-toggle="regPassword" aria-label="显示密码" aria-pressed="false">
                <svg class="eye-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M2.8 12S6.4 5.8 12 5.8 21.2 12 21.2 12 17.6 18.2 12 18.2 2.8 12 2.8 12z"/><circle cx="12" cy="12" r="2.9"/>
                </svg>
                <svg class="eye-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:none">
                  <path d="M4 4l16 16"/><path d="M9.9 5.2A9.6 9.6 0 0 1 12 4.9c5.6 0 9.2 6.2 9.2 6.2a17 17 0 0 1-2.3 3.1"/><path d="M6.6 7.5A17 17 0 0 0 2.8 11.1s3.6 6.2 9.2 6.2c1.3 0 2.5-.3 3.6-.8"/>
                </svg>
              </button>
            </div>
            <p class="err" id="regPasswordErr" role="alert">密码至少 8 位</p>
          </div>
          <div class="ds-field">
            <label class="ds-label" for="regConfirm">确认密码</label>
            <input class="ds-input" id="regConfirm" name="confirm" type="password" maxlength="128" placeholder="再次输入" autocomplete="new-password">
            <p class="err" id="regConfirmErr" role="alert">两次密码不一致</p>
          </div>
          <div class="ds-field">
            <label class="ds-check" for="regAgree"><input type="checkbox" id="regAgree" name="agree">同意《社区公约》</label>
            <p class="err" id="regAgreeErr" role="alert">请先同意社区公约</p>
          </div>
          <button class="ds-btn ds-btn--primary ds-btn--block" type="submit" id="regSubmitBtn">注册</button>
        </form>

        <div class="auth-foot" id="authFoot">
          <span id="authFootText">没有账号？</span>
          <button class="auth-link-btn" type="button" id="authSwitchBtn">注册</button>
        </div>

        <p class="auth-note" id="authNote" aria-live="polite"${noteAttr}>${COPY.login.note}</p>
      </div>`;

    document.body.appendChild(dialog);
    bindDialogEvents();

    if (window.Prefs) {
      const dark = document.documentElement.classList.contains('dark');
      const tBtn = dialog.querySelector('.theme-btn');
      if (tBtn) {
        tBtn.setAttribute('aria-pressed', dark ? 'true' : 'false');
        tBtn.setAttribute('aria-label', dark ? '切换到浅色模式' : '切换到深色模式');
      }
    }
    return dialog;
  }

  function resetPasswordToggles() {
    if (!dialog) return;
    dialog.querySelectorAll('[data-pwd-toggle]').forEach((eye) => {
      const input = dialog.querySelector(`#${eye.getAttribute('data-pwd-toggle')}`);
      if (input) input.type = 'password';
      eye.setAttribute('aria-pressed', 'false');
      eye.setAttribute('aria-label', '显示密码');
      const on = eye.querySelector('.eye-on');
      const off = eye.querySelector('.eye-off');
      if (on) on.style.display = 'block';
      if (off) off.style.display = 'none';
    });
  }

  function clearErrors() {
    if (!dialog) return;
    dialog.querySelectorAll('.err.on').forEach((el) => el.classList.remove('on'));
    dialog.querySelectorAll('[aria-invalid]').forEach((el) => {
      el.setAttribute('aria-invalid', 'false');
      el.removeAttribute('aria-describedby');
    });
    const lBtn = dialog.querySelector('#loginSubmitBtn');
    const rBtn = dialog.querySelector('#regSubmitBtn');
    if (lBtn) {
      lBtn.disabled = false;
      lBtn.textContent = COPY.login.submit;
    }
    if (rBtn) {
      rBtn.disabled = false;
      rBtn.textContent = COPY.register.submit;
    }
    const note = dialog.querySelector('#authNote');
    if (note) {
      const noteText = COPY[currentMode].note || '';
      const clickable = currentMode === 'login' && isDemoEnabled();
      note.textContent = noteText;
      note.hidden = !noteText;
      note.removeAttribute('data-state');
      note.style.cursor = clickable ? 'pointer' : 'default';
      if (clickable) {
        note.setAttribute('role', 'button');
        note.setAttribute('tabindex', '0');
      } else {
        note.removeAttribute('role');
        note.removeAttribute('tabindex');
      }
    }
  }

  function renderMode(mode, focusFirstField) {
    submitSeq += 1;
    currentMode = mode === 'register' ? 'register' : 'login';
    buildDialog();
    resetPasswordToggles();
    clearErrors();

    const isLogin = currentMode === 'login';
    const copy = COPY[currentMode];

    const tabLogin = dialog.querySelector('#tabLogin');
    const tabRegister = dialog.querySelector('#tabRegister');
    dialog.querySelector('#authTitle').textContent = copy.title;
    tabLogin.setAttribute('aria-selected', isLogin ? 'true' : 'false');
    tabLogin.setAttribute('tabindex', isLogin ? '0' : '-1');
    tabRegister.setAttribute('aria-selected', isLogin ? 'false' : 'true');
    tabRegister.setAttribute('tabindex', isLogin ? '-1' : '0');
    dialog.querySelector('#authLoginForm').hidden = !isLogin;
    dialog.querySelector('#authRegisterForm').hidden = isLogin;
    dialog.querySelector('#authFootText').textContent = isLogin ? '没有账号？' : '已有账号？';
    dialog.querySelector('#authSwitchBtn').textContent = isLogin ? '注册' : '登录';

    if (focusFirstField && dialog.open) {
      const target = dialog.querySelector(isLogin ? '#loginAccount' : '#regNickname');
      if (target && window.matchMedia('(min-width: 761px)').matches) {
        requestAnimationFrame(() => target.focus());
      }
    }
  }

  function setNoteWarn(msg) {
    const note = dialog.querySelector('#authNote');
    note.textContent = msg;
    note.hidden = false;
    note.setAttribute('data-state', 'warn');
    note.removeAttribute('role');
    note.removeAttribute('tabindex');
    note.style.cursor = 'default';
  }

  function markField(input, errId, bad, customMsg) {
    const err = dialog.querySelector(`#${errId}`);
    if (err) {
      if (customMsg) err.textContent = customMsg;
      err.classList.toggle('on', bad);
    }
    if (input) {
      input.setAttribute('aria-invalid', bad ? 'true' : 'false');
      if (bad) input.setAttribute('aria-describedby', errId);
      else input.removeAttribute('aria-describedby');
    }
    return bad;
  }

  function fillDemoAccount() {
    if (currentMode !== 'login' || !isDemoEnabled()) return;
    dialog.querySelector('#loginAccount').value = '20240001';
    dialog.querySelector('#loginPassword').value = 'admin123456';
    clearErrors();
  }

  function bindDialogEvents() {
    dialog.addEventListener('pointerdown', (e) => {
      backdropDown = e.target === dialog;
    });

    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) {
        if (backdropDown) dialog.close();
        backdropDown = false;
        return;
      }
      backdropDown = false;
      if (e.target.closest('[data-auth-close]')) {
        dialog.close();
        return;
      }

      const tab = e.target.closest('[data-auth-tab]');
      if (tab) {
        renderMode(tab.getAttribute('data-auth-tab'), true);
        return;
      }

      if (e.target.closest('#authSwitchBtn')) {
        renderMode(currentMode === 'login' ? 'register' : 'login', true);
        return;
      }

      if (e.target.closest('#authNote') && currentMode === 'login' && isDemoEnabled()) {
        fillDemoAccount();
        return;
      }

      if (e.target.closest('[data-auth-forgot]')) {
        setNoteWarn('密码找回请前往校园信息门户自助重置，或联系教务管理员。');
        return;
      }

      if (e.target.closest('[data-auth-sso]')) {
        setNoteWarn('尚未配置学校 CAS 统一身份认证网关密钥，请使用学号密码登录。');
        return;
      }

      const eye = e.target.closest('[data-pwd-toggle]');
      if (eye) {
        const input = dialog.querySelector(`#${eye.getAttribute('data-pwd-toggle')}`);
        if (!input) return;
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        eye.setAttribute('aria-pressed', show ? 'true' : 'false');
        eye.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
        const on = eye.querySelector('.eye-on');
        const off = eye.querySelector('.eye-off');
        if (on) on.style.display = show ? 'none' : 'block';
        if (off) off.style.display = show ? 'block' : 'none';
      }
    });

    /* WAI-ARIA Tabs 键盘导航（ArrowLeft / ArrowRight / Home / End） */
    const tablist = dialog.querySelector('[role="tablist"]');
    if (tablist) {
      tablist.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
          e.preventDefault();
          let nextMode;
          if (e.key === 'Home') nextMode = 'login';
          else if (e.key === 'End') nextMode = 'register';
          else nextMode = currentMode === 'login' ? 'register' : 'login';
          renderMode(nextMode, false);
          const nextTab = dialog.querySelector(nextMode === 'login' ? '#tabLogin' : '#tabRegister');
          if (nextTab) nextTab.focus();
        }
      });
    }

    dialog.querySelector('#authNote').addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && currentMode === 'login' && isDemoEnabled()) {
        e.preventDefault();
        fillDemoAccount();
      }
    });

    dialog.addEventListener('close', () => {
      submitSeq += 1;
      resetPasswordToggles();
      clearErrors();
      if (lastTrigger && typeof lastTrigger.focus === 'function' && document.contains(lastTrigger)) {
        lastTrigger.focus();
      } else {
        const fallback = document.querySelector('[data-auth-slot] button, [data-auth-logout]');
        if (fallback && typeof fallback.focus === 'function') fallback.focus();
      }
      lastTrigger = null;
    });

    dialog.addEventListener('input', (e) => {
      const t = e.target;
      if (!t || !t.id) return;
      t.setAttribute('aria-invalid', 'false');
      t.removeAttribute('aria-describedby');
      const err = dialog.querySelector(`#${t.id}Err`);
      if (err) err.classList.remove('on');
    });

    dialog.querySelector('#regAgree').addEventListener('change', (e) => {
      e.target.setAttribute('aria-invalid', 'false');
      e.target.removeAttribute('aria-describedby');
      dialog.querySelector('#regAgreeErr').classList.remove('on');
    });

    /* 登录提交（连接 /api/auth/login） */
    dialog.querySelector('#authLoginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = dialog.querySelector('#loginSubmitBtn');
      if (btn.disabled) return;
      const acc = dialog.querySelector('#loginAccount');
      const pwd = dialog.querySelector('#loginPassword');
      const rem = dialog.querySelector('#loginRemember');

      const aBad = markField(acc, 'loginAccountErr', acc.value.trim() === '');
      const pBad = markField(pwd, 'loginPasswordErr', pwd.value === '');
      if (aBad) {
        acc.focus();
        return;
      }
      if (pBad) {
        pwd.focus();
        return;
      }

      const mySeq = ++submitSeq;
      btn.disabled = true;
      btn.textContent = COPY.login.busy;

      try {
        if (!window.Api || !window.Api.isOnline) {
          setNoteWarn('当前为本地文件离线预览；运行 npm start 后即可连接真实 SQLite 认证。');
          return;
        }
        const res = await window.Api.post('/api/auth/login', {
          account: acc.value.trim(),
          password: pwd.value,
          remember: rem ? rem.checked : true
        });
        if (mySeq !== submitSeq) return;
        if (!res?.data?.user) {
          setNoteWarn('登录响应异常，请重试');
          return;
        }
        window.Api.setAuthUser(res.data.user);
        pwd.value = '';
        dialog.close();
      } catch (err) {
        if (mySeq !== submitSeq) return;
        setNoteWarn(err?.message || '登录失败，请检查账号或密码');
      } finally {
        if (mySeq === submitSeq) {
          btn.disabled = false;
          btn.textContent = COPY.login.submit;
        }
      }
    });

    /* 注册提交（连接 /api/auth/register） */
    dialog.querySelector('#authRegisterForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = dialog.querySelector('#regSubmitBtn');
      if (btn.disabled) return;
      const nick = dialog.querySelector('#regNickname');
      const acc = dialog.querySelector('#regAccount');
      const pwd = dialog.querySelector('#regPassword');
      const cfm = dialog.querySelector('#regConfirm');
      const agr = dialog.querySelector('#regAgree');

      let first = null;
      const check = (el, errId, bad) => {
        if (markField(el, errId, bad) && !first) first = el;
      };
      check(nick, 'regNicknameErr', nick.value.trim() === '');
      check(acc, 'regAccountErr', acc.value.trim() === '');
      check(pwd, 'regPasswordErr', pwd.value.length < 8);
      check(cfm, 'regConfirmErr', cfm.value === '' || cfm.value !== pwd.value);
      check(agr, 'regAgreeErr', !agr.checked);
      if (first) {
        first.focus();
        return;
      }

      const mySeq = ++submitSeq;
      btn.disabled = true;
      btn.textContent = COPY.register.busy;

      try {
        if (!window.Api || !window.Api.isOnline) {
          setNoteWarn('当前为本地文件离线预览；运行 npm start 后即可注册真实账号。');
          return;
        }
        const res = await window.Api.post('/api/auth/register', {
          nickname: nick.value.trim(),
          account: acc.value.trim(),
          password: pwd.value
        });
        if (mySeq !== submitSeq) return;
        if (!res?.data?.user) {
          setNoteWarn('注册响应异常，请重试');
          return;
        }
        window.Api.setAuthUser(res.data.user);
        pwd.value = '';
        cfm.value = '';
        dialog.close();
      } catch (err) {
        if (mySeq !== submitSeq) return;
        setNoteWarn(err?.message || '注册失败，请检查输入信息');
      } finally {
        if (mySeq === submitSeq) {
          btn.disabled = false;
          btn.textContent = COPY.register.submit;
        }
      }
    });
  }

  function open(mode, triggerEl) {
    lastTrigger = triggerEl || document.activeElement;
    renderMode(mode || 'login', false);
    if (!dialog.open) {
      dialog.showModal();
      const focusTarget = window.matchMedia('(min-width: 761px)').matches
        ? dialog.querySelector(currentMode === 'login' ? '#loginAccount' : '#regNickname')
        : dialog.querySelector('[data-auth-close]');
      if (focusTarget) focusTarget.focus();
      else dialog.focus();
    }
  }

  function close() {
    if (dialog && dialog.open) dialog.close();
  }

  /* 同步全站顶栏 [data-auth-slot] 登录按钮 / 已登录用户胶囊 */
  function syncAuthSlots() {
    const user = window.Api?.user || null;
    const slots = document.querySelectorAll('[data-auth-slot]');
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i];
      if (!user) {
        slot.innerHTML =
          '<button class="ds-btn ds-btn--primary ds-btn--sm" type="button" data-auth-open="login">登录</button>';
      } else {
        const firstChar = escapeHtml((user.name || '校').slice(0, 1));
        const safeColor = /^#[0-9a-fA-F]{3,8}$/.test(String(user.nameColor || '')) ? user.nameColor : '';
        const colorStyle = safeColor ? ` data-tone="1" style="--av-color:${safeColor}"` : '';
        slot.innerHTML =
          `<span style="display:inline-flex;align-items:center;gap:8px">` +
          `  <span class="av av--sm"${colorStyle} aria-hidden="true">${firstChar}</span>` +
          `  <span style="font-size:var(--ds-text-sm);font-weight:600;color:var(--ds-color-text)">${escapeHtml(user.name)}</span>` +
          `  <button class="ds-btn ds-btn--ghost ds-btn--sm" type="button" data-auth-logout>退出</button>` +
          `</span>`;
      }
    }
  }

  document.addEventListener('click', (e) => {
    const trigger = e.target.closest ? e.target.closest('[data-auth-open]') : null;
    if (trigger) {
      e.preventDefault();
      open(trigger.getAttribute('data-auth-open') || 'login', trigger);
      return;
    }
    const outBtn = e.target.closest ? e.target.closest('[data-auth-logout]') : null;
    if (outBtn && window.Api) {
      e.preventDefault();
      window.Api.logout();
    }
  });

  if (window.Api) {
    window.Api.subscribe(syncAuthSlots);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', syncAuthSlots);
  } else {
    syncAuthSlots();
  }

  window.AuthModal = {
    open,
    close,
    switchMode(mode) {
      renderMode(mode, true);
    }
  };
})();

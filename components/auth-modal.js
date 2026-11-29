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
      },
    },
    register: {
      title: '注册',
      submit: '注册',
      busy: '注册中…',
      note: '',
    },
    password: {
      title: '修改密码',
      submit: '保存新密码',
      busy: '提交中…',
      note: '',
    },
  };

  function escapeHtml(str) {
    const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return String(str || '').replace(/[&<>"']/g, (c) => map[c]);
  }

  function buildDialog() {
    if (dialog) return dialog;

    dialog = document.createElement('dialog');
    dialog.className = 'auth-dialog t-dialog--default';
    dialog.id = 'authDialog';
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'authTitle');
    dialog.setAttribute('tabindex', '-1');

    const noteAttr = isDemoEnabled() ? ' role="button" tabindex="0" style="cursor:pointer"' : ' hidden';
    dialog.innerHTML = `
      <div class="auth-card t-dialog">
        <div class="auth-bar">
          <span class="auth-identity">
            <span class="auth-mark" aria-hidden="true">
              <img src="/logo.svg" alt="" width="28" height="28">
            </span>
            <span id="authBrandName">${escapeHtml(window.Api?.config?.siteName || '三初校园墙')}</span>
          </span>
          <div class="auth-tools">
            <button class="t-button t-button--variant-text t-button--theme-default t-button--shape-square theme-btn" type="button" aria-label="切换深浅色主题" aria-pressed="false">
              <svg class="i-moon t-icon t-icon-moon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path stroke="currentColor" stroke-width="2" d="M20.54 14.85A8.1 8.1 0 0 1 19 15a8 8 0 0 1-8-8c0-1.46.32-2.82 1-4a9 9 0 1 0 8.54 11.85Z"/>
              </svg>
              <svg class="i-sun t-icon t-icon-sunny" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0Zm-5 9v1m0-20v1M3 12H2m20 0h-1M5.64 18.36l-.71.71M19.07 4.93l-.71.71M5.64 5.64l-.71-.71m14.14 14.14-.71-.71"/>
              </svg>
            </button>
            <button class="t-button t-button--variant-text t-button--theme-default t-button--shape-square" type="button" data-auth-close aria-label="关闭弹窗">
              <svg viewBox="0 0 24 24" fill="none" class="t-icon t-icon-close" aria-hidden="true">
                <path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M16.95 7.05 12 12m0 0-4.95 4.95M12 12l4.95 4.95M12 12 7.05 7.05"/>
              </svg>
            </button>
          </div>
        </div>

        <div class="auth-head">
          <h2 id="authTitle">登录</h2>
        </div>

        <div class="t-radio-group t-radio-group--filled auth-tabs" role="tablist" aria-label="认证方式">
          <button type="button" class="t-radio-button" role="tab" id="tabLogin" data-auth-tab="login" aria-selected="true" aria-controls="authLoginForm" tabindex="0"><span class="t-radio-button__label">登录</span></button>
          <button type="button" class="t-radio-button" role="tab" id="tabRegister" data-auth-tab="register" aria-selected="false" aria-controls="authRegisterForm" tabindex="-1"><span class="t-radio-button__label">注册</span></button>
        </div>

        <form class="auth-form" id="authLoginForm" role="tabpanel" aria-labelledby="tabLogin" novalidate>
          <div class="ds-field">
            <label class="ds-label" for="loginAccount">学号 / 邮箱</label>
            <input class="t-input t-input--native" id="loginAccount" name="account" type="text" maxlength="64" placeholder="学号或邮箱" autocomplete="username">
            <p class="err" id="loginAccountErr" role="alert">请输入账号</p>
          </div>
          <div class="ds-field">
            <label class="ds-label" for="loginPassword">密码</label>
            <div class="auth-input-wrap">
              <input class="t-input t-input--native" id="loginPassword" name="password" type="password" maxlength="128" placeholder="密码" autocomplete="current-password">
              <button class="t-button t-button--variant-text t-button--theme-default t-button--shape-square auth-eye" type="button" data-pwd-toggle="loginPassword" aria-label="显示密码" aria-pressed="false">
                <svg class="eye-on t-icon t-icon-browse" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M12 4C6.87 4 2.52 7.36 1.04 12 2.52 16.64 6.87 20 12 20s9.48-3.36 10.96-8C21.48 7.36 17.13 4 12 4Zm4 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z"/>
                </svg>
                <svg class="eye-off t-icon t-icon-browse-off" viewBox="0 0 24 24" fill="none" aria-hidden="true" style="display:none">
                  <path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M13.18 8.18a4 4 0 0 1 2.64 2.64m5.47 4.47c.72-.99 1.29-2.1 1.67-3.29C21.48 7.36 17.13 4 12 4c-.63 0-1.25.05-1.85.15M5.81 5.81A11.8 11.8 0 0 0 1.04 12C2.52 16.64 6.87 20 12 20c2.28 0 4.4-.66 6.19-1.81L5.81 5.81ZM8 12c0-1.1.45-2.1 1.17-2.83l5.66 5.66A4 4 0 0 1 8 12ZM21 21 3 3"/>
                </svg>
              </button>
            </div>
            <p class="err" id="loginPasswordErr" role="alert">请输入密码</p>
          </div>
          <div class="auth-row">
            <label class="t-checkbox"><input type="checkbox" class="t-checkbox__former" id="loginRemember" name="remember" checked><span class="t-checkbox__input"></span><span class="t-checkbox__label">保持登录</span></label>
            <button class="auth-link-btn" type="button" data-auth-forgot>忘记密码</button>
          </div>
          <button class="t-button t-button--variant-base t-button--theme-primary t-button--block" type="submit" id="loginSubmitBtn"><span class="t-button__text">登录</span></button>
          <div class="auth-or">或</div>
          <button class="t-button t-button--variant-outline t-button--theme-default t-button--block" type="button" data-auth-sso>
            <svg viewBox="0 0 24 24" fill="none" class="t-icon t-icon-secured" aria-hidden="true">
              <path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M3 4.65V12c0 7.35 9 10.5 9 10.5s9-3.15 9-10.5V4.65L12 1.5 3 4.65Zm5.17 6.52L11 14l5.66-5.66"/>
            </svg>
            <span class="t-button__text">校园统一认证</span>
          </button>
        </form>

        <form class="auth-form" id="authRegisterForm" role="tabpanel" aria-labelledby="tabRegister" novalidate hidden>
          <div class="ds-field">
            <label class="ds-label" for="regNickname">昵称</label>
            <input class="t-input t-input--native" id="regNickname" name="nickname" type="text" maxlength="24" placeholder="昵称" autocomplete="nickname">
            <p class="err" id="regNicknameErr" role="alert">请输入昵称</p>
          </div>
          <div class="ds-field">
            <label class="ds-label" for="regAccount">学号 / 邮箱</label>
            <input class="t-input t-input--native" id="regAccount" name="account" type="text" maxlength="64" placeholder="学号或邮箱" autocomplete="username">
            <p class="err" id="regAccountErr" role="alert">请输入账号</p>
          </div>
          <div class="ds-field">
            <label class="ds-label" for="regPassword">密码</label>
            <div class="auth-input-wrap">
              <input class="t-input t-input--native" id="regPassword" name="password" type="password" maxlength="128" placeholder="至少 8 位" autocomplete="new-password">
              <button class="t-button t-button--variant-text t-button--theme-default t-button--shape-square auth-eye" type="button" data-pwd-toggle="regPassword" aria-label="显示密码" aria-pressed="false">
                <svg class="eye-on t-icon t-icon-browse" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M12 4C6.87 4 2.52 7.36 1.04 12 2.52 16.64 6.87 20 12 20s9.48-3.36 10.96-8C21.48 7.36 17.13 4 12 4Zm4 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z"/>
                </svg>
                <svg class="eye-off t-icon t-icon-browse-off" viewBox="0 0 24 24" fill="none" aria-hidden="true" style="display:none">
                  <path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M13.18 8.18a4 4 0 0 1 2.64 2.64m5.47 4.47c.72-.99 1.29-2.1 1.67-3.29C21.48 7.36 17.13 4 12 4c-.63 0-1.25.05-1.85.15M5.81 5.81A11.8 11.8 0 0 0 1.04 12C2.52 16.64 6.87 20 12 20c2.28 0 4.4-.66 6.19-1.81L5.81 5.81ZM8 12c0-1.1.45-2.1 1.17-2.83l5.66 5.66A4 4 0 0 1 8 12ZM21 21 3 3"/>
                </svg>
              </button>
            </div>
            <p class="err" id="regPasswordErr" role="alert">密码至少 8 位</p>
          </div>
          <div class="ds-field">
            <label class="ds-label" for="regConfirm">确认密码</label>
            <input class="t-input t-input--native" id="regConfirm" name="confirm" type="password" maxlength="128" placeholder="再次输入" autocomplete="new-password">
            <p class="err" id="regConfirmErr" role="alert">两次密码不一致</p>
          </div>
          <div class="ds-field" id="regInviteField"${window.Api?.inviteRequired ? '' : ' hidden'}>
            <label class="ds-label" for="regInviteCode">注册邀请码</label>
            <input class="t-input t-input--native" id="regInviteCode" name="inviteCode" type="text" maxlength="64" placeholder="请输入校园注册邀请码" autocomplete="off">
            <p class="err" id="regInviteCodeErr" role="alert">请输入注册邀请码</p>
          </div>
          <div class="ds-field">
            <label class="t-checkbox" for="regAgree"><input type="checkbox" class="t-checkbox__former" id="regAgree" name="agree"><span class="t-checkbox__input"></span><span class="t-checkbox__label">同意《社区公约》</span></label>
            <p class="err" id="regAgreeErr" role="alert">请先同意社区公约</p>
          </div>
          <button class="t-button t-button--variant-base t-button--theme-primary t-button--block" type="submit" id="regSubmitBtn"><span class="t-button__text">注册</span></button>
        </form>

        <form class="auth-form" id="authPasswordForm" novalidate hidden>
          <div class="ds-field">
            <label class="ds-label" for="pwdCurrent">当前密码</label>
            <input class="t-input t-input--native" id="pwdCurrent" name="oldPassword" type="password" maxlength="128" placeholder="请输入当前密码" autocomplete="current-password">
            <p class="err" id="pwdCurrentErr" role="alert">请输入当前密码</p>
          </div>
          <div class="ds-field">
            <label class="ds-label" for="pwdNew">新密码</label>
            <input class="t-input t-input--native" id="pwdNew" name="newPassword" type="password" maxlength="128" placeholder="至少 8 位，区别于旧密码" autocomplete="new-password">
            <p class="err" id="pwdNewErr" role="alert">新密码需为 8–128 位且不同于当前密码</p>
          </div>
          <div class="ds-field">
            <label class="ds-label" for="pwdConfirm">确认新密码</label>
            <input class="t-input t-input--native" id="pwdConfirm" name="confirmPassword" type="password" maxlength="128" placeholder="再次输入新密码" autocomplete="new-password">
            <p class="err" id="pwdConfirmErr" role="alert">两次输入的新密码不一致</p>
          </div>
          <button class="t-button t-button--variant-base t-button--theme-primary t-button--block" type="submit" id="pwdSubmitBtn"><span class="t-button__text">保存新密码</span></button>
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

  function setBtnLabel(btn, text) {
    if (!btn) return;
    const span = btn.querySelector('.t-button__text');
    if (span) span.textContent = text;
    else btn.textContent = text;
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
    const pBtn = dialog.querySelector('#pwdSubmitBtn');
    if (lBtn) {
      lBtn.disabled = false;
      setBtnLabel(lBtn, COPY.login.submit);
    }
    if (rBtn) {
      rBtn.disabled = false;
      setBtnLabel(rBtn, COPY.register.submit);
    }
    if (pBtn) {
      pBtn.disabled = false;
      setBtnLabel(pBtn, COPY.password.submit);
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

  function getFirstFieldSelector(mode) {
    if (mode === 'password') return '#pwdCurrent';
    return mode === 'login' ? '#loginAccount' : '#regNickname';
  }

  function renderMode(mode, focusFirstField) {
    submitSeq += 1;
    const wantPwd = mode === 'password' && Boolean(window.Api?.user);
    if (wantPwd) {
      currentMode = 'password';
    } else {
      currentMode = mode === 'register' ? 'register' : 'login';
    }
    buildDialog();
    resetPasswordToggles();
    clearErrors();

    const isLogin = currentMode === 'login';
    const isReg = currentMode === 'register';
    const isPwd = currentMode === 'password';
    const copy = COPY[currentMode];

    const tabsWrap = dialog.querySelector('.auth-tabs');
    const footWrap = dialog.querySelector('#authFoot');
    const tabLogin = dialog.querySelector('#tabLogin');
    const tabRegister = dialog.querySelector('#tabRegister');
    dialog.querySelector('#authTitle').textContent = copy.title;
    if (tabsWrap) tabsWrap.hidden = isPwd;
    if (footWrap) footWrap.hidden = isPwd;
    tabLogin.setAttribute('aria-selected', isLogin ? 'true' : 'false');
    tabLogin.setAttribute('tabindex', isLogin ? '0' : '-1');
    tabRegister.setAttribute('aria-selected', isReg ? 'true' : 'false');
    tabRegister.setAttribute('tabindex', isReg ? '0' : '-1');
    dialog.querySelector('#authLoginForm').hidden = !isLogin;
    dialog.querySelector('#authRegisterForm').hidden = !isReg;
    dialog.querySelector('#authPasswordForm').hidden = !isPwd;
    const inviteField = dialog.querySelector('#regInviteField');
    if (inviteField) inviteField.hidden = !(window.Api && window.Api.inviteRequired);
    dialog.querySelector('#authFootText').textContent = isLogin ? '没有账号？' : '已有账号？';
    dialog.querySelector('#authSwitchBtn').textContent = isLogin ? '注册' : '登录';

    if (focusFirstField && dialog.open) {
      const target = dialog.querySelector(getFirstFieldSelector(currentMode));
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
      setBtnLabel(btn, COPY.login.busy);

      try {
        if (!window.Api || !window.Api.isOnline) {
          setNoteWarn('当前为本地文件离线预览；运行 npm start 后即可连接真实 SQLite 认证。');
          return;
        }
        const res = await window.Api.post('/api/auth/login', {
          account: acc.value.trim(),
          password: pwd.value,
          remember: rem ? rem.checked : true,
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
          setBtnLabel(btn, COPY.login.submit);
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
      const inv = dialog.querySelector('#regInviteCode');
      const agr = dialog.querySelector('#regAgree');
      const inviteNeeded = Boolean(window.Api?.inviteRequired);

      let first = null;
      const check = (el, errId, bad) => {
        if (markField(el, errId, bad) && !first) first = el;
      };
      check(nick, 'regNicknameErr', nick.value.trim() === '');
      check(acc, 'regAccountErr', acc.value.trim() === '');
      check(pwd, 'regPasswordErr', pwd.value.length < 8);
      check(cfm, 'regConfirmErr', cfm.value === '' || cfm.value !== pwd.value);
      if (inviteNeeded && inv) {
        check(inv, 'regInviteCodeErr', inv.value.trim() === '');
      }
      check(agr, 'regAgreeErr', !agr.checked);
      if (first) {
        first.focus();
        return;
      }

      const mySeq = ++submitSeq;
      btn.disabled = true;
      setBtnLabel(btn, COPY.register.busy);

      try {
        if (!window.Api || !window.Api.isOnline) {
          setNoteWarn('当前为本地文件离线预览；运行 npm start 后即可注册真实账号。');
          return;
        }
        const payload = {
          nickname: nick.value.trim(),
          account: acc.value.trim(),
          password: pwd.value,
        };
        if (inv && inv.value.trim()) {
          payload.inviteCode = inv.value.trim();
        }
        const res = await window.Api.post('/api/auth/register', payload);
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
          setBtnLabel(btn, COPY.register.submit);
        }
      }
    });

    /* 修改密码提交（连接 /api/auth/password） */
    dialog.querySelector('#authPasswordForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = dialog.querySelector('#pwdSubmitBtn');
      if (btn.disabled) return;
      const cur = dialog.querySelector('#pwdCurrent');
      const nxt = dialog.querySelector('#pwdNew');
      const cfm = dialog.querySelector('#pwdConfirm');

      let first = null;
      const check = (el, errId, bad) => {
        if (markField(el, errId, bad) && !first) first = el;
      };
      check(cur, 'pwdCurrentErr', cur.value === '');
      check(nxt, 'pwdNewErr', nxt.value.length < 8 || nxt.value === cur.value);
      check(cfm, 'pwdConfirmErr', cfm.value === '' || cfm.value !== nxt.value);
      if (first) {
        first.focus();
        return;
      }

      const mySeq = ++submitSeq;
      btn.disabled = true;
      setBtnLabel(btn, COPY.password.busy);

      try {
        if (!window.Api || !window.Api.isOnline) {
          setNoteWarn('当前为本地文件离线预览；运行 npm start 后即可修改真实密码。');
          return;
        }
        await window.Api.post('/api/auth/password', {
          oldPassword: cur.value,
          newPassword: nxt.value,
        });
        if (mySeq !== submitSeq) return;
        cur.value = '';
        nxt.value = '';
        cfm.value = '';
        dialog.close();
        if (window.Toast) {
          window.Toast.show('密码修改成功，其余设备会话已自动下线', 'success');
        }
      } catch (err) {
        if (mySeq !== submitSeq) return;
        setNoteWarn(err?.message || '修改密码失败，请核对当前密码');
      } finally {
        if (mySeq === submitSeq) {
          btn.disabled = false;
          setBtnLabel(btn, COPY.password.submit);
        }
      }
    });
  }

  function open(mode, triggerEl) {
    lastTrigger = triggerEl || document.activeElement;
    renderMode(mode || 'login', false);
    if (!dialog.open) {
      dialog.showModal();
      const firstId = getFirstFieldSelector(currentMode);
      const focusTarget = window.matchMedia('(min-width: 761px)').matches
        ? dialog.querySelector(firstId)
        : dialog.querySelector('[data-auth-close]');
      if (focusTarget) focusTarget.focus();
      else dialog.focus();
    }
  }

  function close() {
    if (dialog && dialog.open) dialog.close();
  }

  function closeAllAuthMenus() {
    const menus = document.querySelectorAll('[data-auth-menu]');
    for (let i = 0; i < menus.length; i += 1) {
      menus[i].hidden = true;
    }
    const triggers = document.querySelectorAll('[data-auth-menu-trigger]');
    for (let i = 0; i < triggers.length; i += 1) {
      triggers[i].setAttribute('aria-expanded', 'false');
    }
  }

  /* 同步全站顶栏 [data-auth-slot] 登录按钮 / 已登录用户胶囊（二级下拉菜单含退出登录） */
  function syncAuthSlots() {
    if (dialog) {
      const brandEl = dialog.querySelector('#authBrandName');
      if (brandEl) brandEl.textContent = window.Api?.config?.siteName || '三初校园墙';
    }
    const user = window.Api?.user || null;
    if (dialog && dialog.open && currentMode === 'password' && !user) {
      dialog.close();
    }
    const slots = document.querySelectorAll('[data-auth-slot]');
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i];
      if (!user) {
        slot.innerHTML =
          '<button class="t-button t-button--variant-base t-button--theme-primary t-size-s" type="button" data-auth-open="login"><span class="t-button__text">登录</span></button>';
      } else {
        const firstChar = escapeHtml((user.name || '校').slice(0, 1));
        const safeColor = /^#[0-9a-fA-F]{3,8}$/.test(String(user.nameColor || '')) ? user.nameColor : '';
        const colorStyle = safeColor ? ` data-tone="1" style="--av-color:${safeColor}"` : '';
        const nameRoleCls = (user.specialTitle === 'Ownner' || user.role === 'super_admin')
          ? ' ds-name--ownner'
          : ((user.specialTitle === 'Admin' || user.role === 'admin') ? ' ds-name--admin' : '');
        const lvRaw = Number(user.level || 0) || (user.levelTitle ? Number(String(user.levelTitle).replace(/[^0-9]/g, '')) || 0 : 0);
        const lvNum = (lvRaw >= 1 && lvRaw <= 6) ? Math.floor(lvRaw) : 0;
        const lvBadge = lvNum
          ? `<span class="ds-lv ds-lv--${lvNum}">LV${lvNum}</span>`
          : '';
        const studentSub = user.studentId ? `<span class="ds-auth-menu-sub ds-num">${escapeHtml(user.studentId)}</span>` : '';
        slot.innerHTML =
          '<div class="ds-auth-dropdown">' +
          '  <button class="ds-auth-trigger" type="button" aria-haspopup="menu" aria-expanded="false" data-auth-menu-trigger>' +
          `    <span class="av av--sm"${colorStyle} aria-hidden="true">${firstChar}</span>` +
          `    <span class="ds-auth-name${nameRoleCls}">${escapeHtml(user.name)}</span>` +
               lvBadge +
          '    <svg class="ds-auth-caret" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="m6 9 6 6 6-6"/></svg>' +
          '  </button>' +
          '  <div class="ds-auth-menu" role="menu" hidden data-auth-menu>' +
          '    <div class="ds-auth-menu-head">' +
          `      <span class="ds-auth-menu-name${nameRoleCls}">${escapeHtml(user.name)}</span>` +
                 lvBadge +
                 studentSub +
          '    </div>' +
          '    <div class="ds-auth-menu-divider" role="separator"></div>' +
          '    <button class="ds-auth-menu-item" type="button" role="menuitem" data-auth-open="password">' +
          '      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M6 10h12v10H6V10Zm3 0V7a3 3 0 1 1 6 0v3"/></svg>' +
          '      <span>修改密码</span>' +
          '    </button>' +
          '    <div class="ds-auth-menu-divider" role="separator"></div>' +
          '    <button class="ds-auth-menu-item ds-auth-menu-item--danger" type="button" role="menuitem" data-auth-logout>' +
          '      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M15.5 16.5 20 12l-4.5-4.5M18.75 12H9m0 8.5H4v-17h5"/></svg>' +
          '      <span>退出登录</span>' +
          '    </button>' +
          '  </div>' +
          '</div>';
      }
    }
  }

  document.addEventListener('click', (e) => {
    const menuTrigger = e.target.closest ? e.target.closest('[data-auth-menu-trigger]') : null;
    if (menuTrigger) {
      e.preventDefault();
      const wrap = menuTrigger.closest('.ds-auth-dropdown');
      const menu = wrap ? wrap.querySelector('[data-auth-menu]') : null;
      const willOpen = menu ? menu.hidden : false;
      closeAllAuthMenus();
      if (menu && willOpen) {
        menu.hidden = false;
        menuTrigger.setAttribute('aria-expanded', 'true');
      }
      return;
    }

    const trigger = e.target.closest ? e.target.closest('[data-auth-open]') : null;
    if (trigger) {
      e.preventDefault();
      closeAllAuthMenus();
      open(trigger.getAttribute('data-auth-open') || 'login', trigger);
      return;
    }
    const outBtn = e.target.closest ? e.target.closest('[data-auth-logout]') : null;
    if (outBtn && window.Api) {
      e.preventDefault();
      closeAllAuthMenus();
      window.Api.logout();
      return;
    }
    if (!e.target.closest || !e.target.closest('.ds-auth-dropdown')) {
      closeAllAuthMenus();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeAllAuthMenus();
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
    },
  };
})();

/* ==========================================================================
   Sidebar · Vue 组件（配合 sidebar.css，实时同步 window.Api 登录管理员信息）
   ========================================================================== */
(() => {
  'use strict';

  if (!window.Vue) return;
  if (window.SidebarNav) return;

  const ICONS = {
    dashboard:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">' +
      '<rect x="3.5" y="3.5" width="7.2" height="8.5" rx="2"/>' +
      '<rect x="3.5" y="15" width="7.2" height="5.5" rx="2"/>' +
      '<rect x="13.3" y="3.5" width="7.2" height="5.5" rx="2"/>' +
      '<rect x="13.3" y="12" width="7.2" height="8.5" rx="2"/></svg>',
    data:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M4 19V9M10 19V5M16 19v-7M22 19H2"/></svg>',
    posts:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">' +
      '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 9h8M8 13h5"/></svg>',
    boards:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h3l2 2.5h6A2.5 2.5 0 0 1 20 9v8.5A2.5 2.5 0 0 1 17.5 20h-11A2.5 2.5 0 0 1 4 17.5z"/></svg>',
    comments:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M20 12.5A7.5 7.5 0 0 1 8.4 19L4 20l1.1-4.1A7.5 7.5 0 1 1 20 12.5z"/></svg>',
    users:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">' +
      '<circle cx="9" cy="8.5" r="3.4"/><path d="M2.9 19.4c.8-3.1 3.3-4.9 6.1-4.9s5.3 1.8 6.1 4.9"/>' +
      '<path d="M16.5 5.6a3 3 0 0 1 0 5.8M18.4 14.8c1.6.7 2.6 2.1 3 4"/></svg>',
    settings:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<circle cx="12" cy="12" r="3"/>' +
      '<path d="M19.2 14.4a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2v.2a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-2.9-1.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3.9 13H3.7a2 2 0 1 1 0-4h.2a1.7 1.7 0 0 0 1.2-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 11 2.1V2a2 2 0 1 1 4 0v.2a1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0 1.2 2.9h.2a2 2 0 1 1 0 4h-.2a1.7 1.7 0 0 0-1.5 1.3z"/></svg>',
    close:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>',
    logout:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M15 5.5H6.5A1.5 1.5 0 0 0 5 7v10a1.5 1.5 0 0 0 1.5 1.5H15"/><path d="M14 12h6M17.5 8.5 21 12l-3.5 3.5"/></svg>'
  };

  const NAV = [
    {
      title: '概览',
      items: [
        { id: 'dashboard', label: '仪表盘', icon: ICONS.dashboard },
        { id: 'data', label: '趋势', icon: ICONS.data }
      ]
    },
    {
      title: '内容',
      items: [
        { id: 'posts', label: '审核', icon: ICONS.posts },
        { id: 'boards', label: '版块', icon: ICONS.boards },
        { id: 'comments', label: '评论', icon: ICONS.comments }
      ]
    },
    {
      title: '系统',
      items: [
        { id: 'users', label: '用户', icon: ICONS.users },
        { id: 'settings', label: '设置', icon: ICONS.settings }
      ]
    }
  ];

  const META = {
    dashboard: { title: '仪表盘' },
    data:      { title: '趋势' },
    posts:     { title: '审核' },
    boards:    { title: '版块' },
    comments:  { title: '评论' },
    users:     { title: '用户' },
    settings:  { title: '设置' }
  };

  const store = window.Vue.reactive({
    active: 'dashboard',
    expanded: false,
    drawer: false,
    user: window.Api?.user || null
  });

  if (window.Api) {
    window.Api.subscribe((st) => {
      store.user = st.user;
    });
  }

  const desktopMedia = window.matchMedia('(min-width: 761px)');
  function isDesktop() {
    return desktopMedia.matches;
  }

  /* 视口跨越断点时重置抽屉/展开状态，避免移动端抽屉拉宽后 .main 永久 inert */
  function onBreakpointChange() {
    if (desktopMedia.matches) {
      store.drawer = false;
    } else {
      store.expanded = false;
    }
  }
  if (desktopMedia.addEventListener) {
    desktopMedia.addEventListener('change', onBreakpointChange);
  }

  let lastDrawerTrigger = null;
  let drawerNavEl = null;

  if (window.Vue.watch) {
    window.Vue.watch(() => store.drawer, (open) => {
      if (open) {
        const active = document.activeElement;
        const navEl = drawerNavEl || document.querySelector('nav.sb');
        if (active && (!navEl || !navEl.contains(active))) {
          lastDrawerTrigger = active;
        }
        const focusFirst = () => {
          const el = drawerNavEl || document.querySelector('nav.sb');
          if (!el) return;
          const target = el.querySelector('.sb-close, a[href], button:not([disabled])');
          if (target && typeof target.focus === 'function') target.focus();
        };
        if (window.Vue.nextTick) window.Vue.nextTick(focusFirst);
        else focusFirst();
      } else if (lastDrawerTrigger) {
        const trigger = lastDrawerTrigger;
        lastDrawerTrigger = null;
        if (typeof trigger.focus === 'function') trigger.focus();
      }
    });
  }

  document.addEventListener('keydown', (e) => {
    if (!store.drawer) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      store.drawer = false;
      return;
    }
    if (e.key === 'Tab') {
      const navEl = drawerNavEl || document.querySelector('nav.sb');
      if (!navEl) return;
      const focusables = Array.from(navEl.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )).filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first || !navEl.contains(document.activeElement)) {
          e.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !navEl.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      }
    }
  });

  const SidebarNav = {
    name: 'SidebarNav',
    setup() {
      const navRef = window.Vue.ref ? window.Vue.ref(null) : null;
      if (window.Vue.onMounted && navRef) {
        window.Vue.onMounted(() => { drawerNavEl = navRef.value; });
      }
      function select(item) {
        store.active = item.id;
        store.drawer = false;
      }
      function handleUserClick(e) {
        store.drawer = false;
        if (!store.user && window.AuthModal) {
          window.AuthModal.open('login', e?.currentTarget);
        }
      }
      function handleLogout(e) {
        store.drawer = false;
        if (store.user && window.Api) window.Api.logout();
        else if (window.AuthModal) window.AuthModal.open('login', e?.currentTarget);
      }
      function safeColor(color) {
        return /^#[0-9a-fA-F]{3,8}$/.test(String(color || '')) ? color : '';
      }
      function onEnter() {
        if (isDesktop()) store.expanded = true;
      }
      function onLeave() {
        if (isDesktop()) store.expanded = false;
      }
      function onFocusIn() {
        if (isDesktop()) store.expanded = true;
      }
      function onFocusOut(e) {
        if (!isDesktop()) return;
        if (e.currentTarget.contains(e.relatedTarget)) return;
        store.expanded = false;
      }
      return {
        navRef,
        store,
        icons: ICONS,
        nav: NAV,
        select,
        handleUserClick,
        handleLogout,
        safeColor,
        onEnter,
        onLeave,
        onFocusIn,
        onFocusOut
      };
    },
    template: `
      <nav ref="navRef" class="sb" :class="{ 'is-expanded': store.expanded, 'is-open': store.drawer }"
           :role="store.drawer ? 'dialog' : null" :aria-modal="store.drawer ? 'true' : null"
           @mouseenter="onEnter" @mouseleave="onLeave" @focusin="onFocusIn" @focusout="onFocusOut"
           aria-label="后台导航">
        <a class="sb-brand" href="index.html" title="返回西街口广场">
          <span class="sb-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 19V9l8-4 8 4v10M9 19v-5a3 3 0 0 1 6 0v5"/></svg>
          </span>
          <span class="sb-brand-text">
            <span class="sb-name">西街口</span>
            <span class="sb-role">站务后台</span>
          </span>
        </a>

        <button class="sb-close ds-icon-btn" type="button" aria-label="关闭菜单" @click="store.drawer = false" v-html="icons.close"></button>

        <div class="sb-nav">
          <template v-for="group in nav" :key="group.title">
            <p class="sb-group">{{ group.title }}</p>
            <button v-for="item in group.items" :key="item.id" type="button" class="sb-item"
                    :aria-label="item.label" :aria-current="store.active === item.id ? 'page' : null"
                    @click="select(item)">
              <span class="sb-ico" aria-hidden="true" v-html="item.icon"></span>
              <span class="sb-label">{{ item.label }}</span>
            </button>
          </template>
        </div>

        <div class="sb-foot">
          <button class="sb-user" type="button" @click="handleUserClick($event)" :aria-label="store.user ? ('当前账号：' + store.user.name) : '点击登录管理员账号'">
            <span class="av av--sm" :data-tone="store.user && safeColor(store.user.nameColor) ? '1' : null" :style="store.user && safeColor(store.user.nameColor) ? { '--av-color': safeColor(store.user.nameColor) } : null" aria-hidden="true">{{ store.user ? (store.user.name || '管').slice(0, 1) : '管' }}</span>
            <span class="sb-user-text">
              <span class="sb-user-name">{{ store.user ? store.user.name : '未登录' }}</span>
              <span class="sb-user-sub">{{ store.user ? store.user.studentId : '登录' }}</span>
            </span>
          </button>
          <button class="ds-icon-btn sb-out" type="button" :aria-label="store.user ? '退出登录' : '登录'" @click="handleLogout($event)" v-html="icons.logout"></button>
        </div>
      </nav>`
  };

  window.SidebarNav = SidebarNav;
  window.SidebarStore = store;
  window.SidebarMeta = META;
})();

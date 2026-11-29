/* ==========================================================================
   Sidebar · Vue 组件（配合 sidebar.css，实时同步 window.Api 登录管理员信息）
   ========================================================================== */
(() => {
  'use strict';

  if (!window.Vue) return;
  if (window.SidebarNav) return;

  const ICONS = {
    dashboard:
      '<svg viewBox="0 0 24 24" fill="none" class="t-icon t-icon-dashboard" aria-hidden="true">' +
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="m19.57 4.41-5.46 5.46m0 0a3 3 0 1 0 0 4.26 3 3 0 0 0 0-4.26ZM7 20.66A10 10 0 0 1 15.13 2.5m1.87 18.16A10 10 0 0 0 21.5 8.87"/></svg>',
    data:
      '<svg viewBox="0 0 24 24" fill="none" class="t-icon t-icon-chart-bar" aria-hidden="true">' +
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M7 10h4v11H7V10Zm8-4h4v15h-4V6Zm6 15H3V3"/></svg>',
    posts:
      '<svg viewBox="0 0 24 24" fill="none" class="t-icon t-icon-task-checked" aria-hidden="true">' +
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M8 6V4H4v18h6M8 6h8M8 6V2h8v4m0 0V4h4v9m-6.24 6.41 2.83 2.83 5.65-5.65"/></svg>',
    boards:
      '<svg viewBox="0 0 24 24" fill="none" class="t-icon t-icon-folder" aria-hidden="true">' +
      '<path stroke="currentColor" stroke-width="2" d="M2 3.5h7L11 6h11v14H2V3.5Z"/></svg>',
    comments:
      '<svg viewBox="0 0 24 24" fill="none" class="t-icon t-icon-chat" aria-hidden="true">' +
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M2.5 4h19v15h-15l-4 3V4Z"/></svg>',
    users:
      '<svg viewBox="0 0 24 24" fill="none" class="t-icon t-icon-usergroup" aria-hidden="true">' +
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM5 19a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2H5v-2Zm2-15a4 4 0 0 0 0 8 6 6 0 0 0-6 6v3m22 0v-3a6 6 0 0 0-6-6 4 4 0 0 0 0-8"/></svg>',
    settings:
      '<svg viewBox="0 0 24 24" fill="none" class="t-icon t-icon-setting" aria-hidden="true">' +
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="m12 2 8.66 5v10L12 22l-8.66-5V7L12 2Zm4 10a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z"/></svg>',
    close:
      '<svg viewBox="0 0 24 24" fill="none" class="t-icon t-icon-close" aria-hidden="true">' +
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M16.95 7.05 12 12m0 0-4.95 4.95M12 12l4.95 4.95M12 12 7.05 7.05"/></svg>',
    logout:
      '<svg viewBox="0 0 24 24" fill="none" class="t-icon t-icon-logout" aria-hidden="true">' +
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M15.5 16.5 20 12l-4.5-4.5M18.75 12H9m0 8.5H4v-17h5"/></svg>',
    password:
      '<svg viewBox="0 0 24 24" fill="none" class="t-icon t-icon-lock-on" aria-hidden="true">' +
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M6 10h12v10H6V10Zm3 0V7a3 3 0 1 1 6 0v3"/></svg>',
    chevronUp:
      '<svg viewBox="0 0 24 24" fill="none" class="sb-user-caret" aria-hidden="true">' +
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="m6 15 6-6 6 6"/></svg>',
  };

  const NAV = [
    {
      title: '概览',
      items: [
        { id: 'dashboard', label: '仪表盘', icon: ICONS.dashboard },
        { id: 'data', label: '趋势', icon: ICONS.data },
      ],
    },
    {
      title: '内容',
      items: [
        { id: 'posts', label: '审核', icon: ICONS.posts },
        { id: 'boards', label: '版块', icon: ICONS.boards },
        { id: 'comments', label: '评论', icon: ICONS.comments },
      ],
    },
    {
      title: '系统',
      items: [
        { id: 'users', label: '用户', icon: ICONS.users },
        { id: 'settings', label: '设置', icon: ICONS.settings },
      ],
    },
  ];

  const META = {
    dashboard: { title: '仪表盘' },
    data: { title: '趋势' },
    posts: { title: '审核' },
    boards: { title: '版块' },
    comments: { title: '评论' },
    users: { title: '用户' },
    settings: { title: '设置' },
  };

  const store = window.Vue.reactive({
    active: 'dashboard',
    expanded: false,
    drawer: false,
    userMenuOpen: false,
    siteName: window.Api?.config?.siteName || '三初校园墙',
    user: window.Api?.user || null,
  });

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

  let lastDrawerTrigger = null;
  let drawerNavEl = null;

  const SidebarNav = {
    name: 'SidebarNav',
    setup() {
      const navRef = window.Vue.ref ? window.Vue.ref(null) : null;
      let unsubApi = null;
      let stopWatch = null;

      function onKeydown(e) {
        if (e.key === 'Escape' && store.userMenuOpen) {
          e.preventDefault();
          store.userMenuOpen = false;
          return;
        }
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
      }

      function onDocClick(e) {
        if (!store.userMenuOpen) return;
        if (e.target instanceof Element && e.target.closest('.sb-foot')) return;
        store.userMenuOpen = false;
      }

      if (window.Vue.onMounted) {
        window.Vue.onMounted(() => {
          if (navRef) drawerNavEl = navRef.value;
          if (window.Api) {
            store.user = window.Api.user || null;
            store.siteName = window.Api.config?.siteName || '三初校园墙';
            unsubApi = window.Api.subscribe((st) => {
              store.user = st.user;
              if (!st.user) store.userMenuOpen = false;
              store.siteName = st.config?.siteName || '三初校园墙';
            });
          }
          if (desktopMedia.addEventListener) {
            desktopMedia.addEventListener('change', onBreakpointChange);
          }
          if (window.Vue.watch) {
            stopWatch = window.Vue.watch(() => store.drawer, (open) => {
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
          document.addEventListener('keydown', onKeydown);
          document.addEventListener('click', onDocClick);
        });
      }

      if (window.Vue.onUnmounted) {
        window.Vue.onUnmounted(() => {
          drawerNavEl = null;
          if (unsubApi) {
            unsubApi();
            unsubApi = null;
          }
          if (stopWatch) {
            stopWatch();
            stopWatch = null;
          }
          if (desktopMedia.removeEventListener) {
            desktopMedia.removeEventListener('change', onBreakpointChange);
          }
          document.removeEventListener('keydown', onKeydown);
          document.removeEventListener('click', onDocClick);
        });
      }

      function select(item) {
        store.active = item.id;
        store.drawer = false;
        store.userMenuOpen = false;
      }
      function handleUserClick(e) {
        if (!store.user) {
          store.drawer = false;
          store.userMenuOpen = false;
          if (window.AuthModal) {
            window.AuthModal.open('login', e?.currentTarget);
          }
          return;
        }
        store.userMenuOpen = !store.userMenuOpen;
      }
      function handleChangePassword(e) {
        store.userMenuOpen = false;
        store.drawer = false;
        if (window.AuthModal) {
          window.AuthModal.open('password', e?.currentTarget);
        }
      }
      function handleLogout(e) {
        store.userMenuOpen = false;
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
        if (isDesktop()) {
          store.expanded = false;
          store.userMenuOpen = false;
        }
      }
      function onFocusIn() {
        if (isDesktop()) store.expanded = true;
      }
      function onFocusOut(e) {
        if (!isDesktop()) return;
        if (e.currentTarget.contains(e.relatedTarget)) return;
        store.expanded = false;
        store.userMenuOpen = false;
      }
      return {
        navRef,
        store,
        icons: ICONS,
        nav: NAV,
        select,
        handleUserClick,
        handleChangePassword,
        handleLogout,
        safeColor,
        onEnter,
        onLeave,
        onFocusIn,
        onFocusOut,
      };
    },
    render() {
      const { h } = window.Vue;
      const td = window.TDesign || null;
      const TButton = td && td.Button ? td.Button : 'button';
      const TAvatar = td && td.Avatar ? td.Avatar : 'span';
      const s = this.store;
      const u = s.user;
      const hex = u ? this.safeColor(u.nameColor) : '';
      return h(
        'nav',
        {
          ref: 'navRef',
          class: ['sb', 't-default-menu', { 'is-expanded': s.expanded, 'is-open': s.drawer, 't-is-collapsed': !s.expanded && !s.drawer }],
          role: s.drawer ? 'dialog' : null,
          'aria-modal': s.drawer ? 'true' : null,
          'aria-label': '后台导航',
          onMouseenter: this.onEnter,
          onMouseleave: this.onLeave,
          onFocusin: this.onFocusIn,
          onFocusout: this.onFocusOut
        },
        [
          h(
            'a',
            { class: 'sb-brand', href: 'index.html', title: '返回' + s.siteName + '广场' },
            [
              h('span', { class: 'sb-mark', 'aria-hidden': 'true' }, [
                h('img', { src: '/logo.svg', alt: '', width: 32, height: 32 })
              ]),
              h('span', { class: 'sb-brand-text' }, [
                h('span', { class: 'sb-name' }, s.siteName),
                h('span', { class: 'sb-role' }, '站务后台')
              ])
            ]
          ),
          h(TButton, {
            class: 'sb-close t-button t-button--variant-text t-button--theme-default t-button--shape-square',
            variant: 'text',
            theme: 'default',
            shape: 'square',
            type: 'button',
            'aria-label': '关闭菜单',
            onClick: () => { s.drawer = false; }
          }, () => [h('span', { innerHTML: this.icons.close })]),
          h(
            'div',
            { class: 'sb-nav t-menu' },
            this.nav.flatMap((group) => [
              h('p', { key: 'g-' + group.title, class: 'sb-group t-menu-group__title' }, group.title),
              ...group.items.map((item) =>
                h(
                  'button',
                  {
                    key: item.id,
                    type: 'button',
                    class: ['sb-item', 't-menu__item', { 't-is-active': s.active === item.id }],
                    'aria-label': item.label,
                    'aria-current': s.active === item.id ? 'page' : null,
                    onClick: () => this.select(item)
                  },
                  [
                    h('span', { class: 'sb-ico', 'aria-hidden': 'true', innerHTML: item.icon }),
                    h('span', { class: 'sb-label t-menu__content' }, item.label)
                  ]
                )
              )
            ])
          ),
          h('div', { class: 'sb-foot' }, [
            u
              ? h(
                  'div',
                  {
                    class: 'sb-user-menu',
                    role: 'menu',
                    hidden: !s.userMenuOpen,
                  },
                  [
                    h(
                      'button',
                      {
                        class: 'ds-auth-menu-item',
                        type: 'button',
                        role: 'menuitem',
                        onClick: (e) => this.handleChangePassword(e),
                      },
                      [
                        h('span', { 'aria-hidden': 'true', innerHTML: this.icons.password }),
                        h('span', '修改密码'),
                      ]
                    ),
                    h('div', { class: 'ds-auth-menu-divider', role: 'separator' }),
                    h(
                      'button',
                      {
                        class: 'ds-auth-menu-item ds-auth-menu-item--danger',
                        type: 'button',
                        role: 'menuitem',
                        onClick: (e) => this.handleLogout(e),
                      },
                      [
                        h('span', { 'aria-hidden': 'true', innerHTML: this.icons.logout }),
                        h('span', '退出登录'),
                      ]
                    ),
                  ]
                )
              : null,
            h(
              'button',
              {
                class: 'sb-user',
                type: 'button',
                'aria-haspopup': u ? 'menu' : null,
                'aria-expanded': u ? String(Boolean(s.userMenuOpen)) : null,
                'aria-label': u ? '当前账号：' + u.name : '点击登录管理员账号',
                onClick: (e) => this.handleUserClick(e)
              },
              [
                h(
                  TAvatar,
                  {
                    size: 'small',
                    class: 'av av--sm',
                    'data-tone': hex ? '1' : null,
                    style: hex ? { '--av-color': hex } : null,
                    'aria-hidden': 'true'
                  },
                  () => u ? (u.name || '管').slice(0, 1) : '管'
                ),
                h('span', { class: 'sb-user-text' }, [
                  h('span', {
                    class: [
                      'sb-user-name',
                      u && (u.specialTitle === 'Ownner' || u.role === 'super_admin')
                        ? 'ds-name--ownner'
                        : (u && (u.specialTitle === 'Admin' || u.role === 'admin') ? 'ds-name--admin' : '')
                    ]
                  }, u ? u.name : '未登录'),
                  h('span', { class: 'sb-user-sub' }, u ? u.studentId : '登录')
                ]),
                u ? h('span', { 'aria-hidden': 'true', innerHTML: this.icons.chevronUp }) : null,
              ]
            ),
          ])
        ]
      );
    }
  };

  window.SidebarNav = SidebarNav;
  window.SidebarStore = store;
  window.SidebarMeta = META;
})();

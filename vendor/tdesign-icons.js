/* ==========================================================================
   TDesign Official SVG Icon Registry (https://tdesign.tencent.com/icons)
   Source: tdesign-icons-svg v0.4.8 (MIT · Tencent)
   All icons normalized to standard HTML5 SVG viewBox="0 0 24 24" without
   duplicate element IDs so multiple instances on one page stay valid.
   ========================================================================== */
(() => {
  'use strict';

  const PATHS = {
    houses:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M10 21v-6h4v6h-4Zm11-10L12 3 3 11m2-1.02V21h14V9.95M7 6.75V4"/>',
    education:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M21 9.15V15M6 11.1v6.4C6 19.43 8.69 21 12 21s6-1.57 6-3.5v-6.4L12 15l-6-3.9ZM12 2 2 8.5 12 15l10-6.5L12 2Z"/>',
    home:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M9 14h6v7H9v-7ZM3 10l9-7.5L21 10v11H3V10Z"/>',
    'grid-view':
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M10 3H3v7h7V3Zm4 0h7v7h-7V3Zm7 11h-7v7h7v-7ZM10 14H3v7h7v-7Z"/>',
    app:
      '<path stroke="currentColor" stroke-width="2" d="M3 3h7v7H3V3Zm11 11h7v7h-7v-7ZM3 14h7v7H3v-7Zm18.5-7.5a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z"/>',
    bookmark:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M5 4h14v17l-7-5-7 5V4Z"/>',
    'bookmark-filled':
      '<path fill="currentColor" d="M4 3h16v19.94l-8-5.71-8 5.71V3Z"/>',
    user:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M16.5 7.5a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0ZM20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2h16Z"/>',
    usergroup:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM5 19a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2H5v-2Zm2-15a4 4 0 0 0 0 8 6 6 0 0 0-6 6v3m22 0v-3a6 6 0 0 0-6-6 4 4 0 0 0 0-8"/>',
    chat:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M2.5 4h19v15h-15l-4 3V4Z"/>',
    'chat-bubble':
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M12 22c5.52 0 10-4.48 10-10S17.52 2 12 2 2 6.48 2 12c0 2.66 1.04 5.08 2.74 6.87L3 22h9Z"/>',
    'chat-message':
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M2.5 3h19v14h-15l-4 3.5V3Zm4.5 7h.01M12 10h.01M17 10h.01"/>',
    secured:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M3 4.65V12c0 7.35 9 10.5 9 10.5s9-3.15 9-10.5V4.65L12 1.5 3 4.65Zm5.17 6.52L11 14l5.66-5.66"/>',
    search:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="m15.8 15.8 5.3 5.3m-5.3-5.3a7.5 7.5 0 1 1-10.6-10.6 7.5 7.5 0 0 1 10.6 10.6Z"/>',
    close:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M16.95 7.05 12 12m0 0-4.95 4.95M12 12l4.95 4.95M12 12 7.05 7.05"/>',
    'close-circle-filled':
      '<path fill="currentColor" d="M12 23c6.08 0 11-4.92 11-11S18.08 1 12 1 1 5.92 1 12s4.92 11 11 11ZM8.82 7.4 12 10.59l3.18-3.19 1.42 1.42L13.41 12l3.19 3.18-1.42 1.42L12 13.41l-3.18 3.19-1.42-1.42L10.59 12 7.4 8.82 8.82 7.4Z"/>',
    moon:
      '<path stroke="currentColor" stroke-width="2" d="M20.54 14.85A8.1 8.1 0 0 1 19 15a8 8 0 0 1-8-8c0-1.46.32-2.82 1-4a9 9 0 1 0 8.54 11.85Z"/>',
    sunny:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0Zm-5 9v1m0-20v1M3 12H2m20 0h-1M5.64 18.36l-.71.71M19.07 4.93l-.71.71M5.64 5.64l-.71-.71m14.14 14.14-.71-.71"/>',
    refresh:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M21.45 13A9.5 9.5 0 0 1 3.38 16M2.5 20.5v-5h3M2.55 11A9.5 9.5 0 0 1 20.62 8m.88-4.5v5h-3"/>',
    'chevron-left':
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M14.5 17.5 9 12l5.5-5.5"/>',
    'chevron-right':
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M9.5 17.5 15 12 9.5 6.5"/>',
    backtop:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M17.5 14.5 12 9l-5.5 5.5M5 5h14m-7 5.25V20"/>',
    'view-list':
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M3 5h18M3 12h18M3 19h18"/>',
    heart:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M4.2 12.2a5.23 5.23 0 0 1 7.39-7.4l.41.41.41-.4a5.23 5.23 0 0 1 7.4 7.39L12 20l-7.8-7.8Z"/>',
    'heart-filled':
      '<path fill="currentColor" d="M12 4.82c2.45-2.15 6.18-2.06 8.51.28a6.23 6.23 0 0 1 0 8.81L12 22.42l-8.51-8.51a6.23 6.23 0 0 1 0-8.81c2.34-2.34 6.07-2.43 8.51-.28Z"/>',
    link:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M11.68 6.99 14 4.67a3.77 3.77 0 0 1 5.33 5.33l-2.32 2.32M6.99 11.68 4.67 14A3.77 3.77 0 0 0 10 19.33l2.32-2.32M14 10l-4 4"/>',
    pin:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="m2.16 21.84 6.36-6.37M17.72 2.04l4.24 4.24-6.36 7.78 2.12 2.12-4.25 4.24-9.9-9.9 4.25-4.24 2.12 2.12 7.78-6.36Z"/>',
    'pin-filled':
      '<path fill="currentColor" d="m18.08.98 4.95 4.95-6.37 7.77 2.12 2.12-5.3 5.31-4.6-4.6-6.72 6.72-1.41-1.41 6.72-6.72-4.6-4.6 5.3-5.3 2.13 2.12L18.08.98Z"/>',
    image:
      '<path stroke="currentColor" stroke-width="2" d="M3 16V3h18v18h-1M3 16v5h17M3 16l6-6 11 11"/><circle cx="15.75" cy="8.25" r="2" stroke="currentColor" stroke-width="2"/>',
    add:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M12 5v14m7-7H5"/>',
    'edit-1':
      '<path stroke="currentColor" stroke-width="2" d="M13 6.5 3 16.5V21h4.5l10-10M13 6.5l4.5 4.5M13 6.5l4-4L21.5 7l-4 4"/>',
    sound:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M6 16.5H2v-9h4m0 9L14 21V3L6 7.5m0 9v-9m11.99 6.01c.33-.44.5-.97.5-1.51s-.17-1.07-.5-1.51m2.79 5.13c.79-1.04 1.22-2.31 1.22-3.62s-.43-2.58-1.22-3.62"/>',
    notification:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M5 8v5l-2 3v3h18v-3l-2-3V8A7 7 0 0 0 5 8Zm3.5 11h7a3.5 3.5 0 0 1-7 0Z"/>',
    smile:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM8 9v2m8-2v2m-7.46 4a4 4 0 0 0 6.92 0"/>',
    mentioned:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M17 11V7.5M22 12A10 10 0 1 0 16.04 21.15M17 13v.5a2.5 2.5 0 0 0 5 0v-.07M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10Z"/>',
    browse:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M12 4C6.87 4 2.52 7.36 1.04 12 2.52 16.64 6.87 20 12 20s9.48-3.36 10.96-8C21.48 7.36 17.13 4 12 4Zm4 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z"/>',
    'browse-off':
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M13.18 8.18a4 4 0 0 1 2.64 2.64m5.47 4.47c.72-.99 1.29-2.1 1.67-3.29C21.48 7.36 17.13 4 12 4c-.63 0-1.25.05-1.85.15M5.81 5.81A11.8 11.8 0 0 0 1.04 12C2.52 16.64 6.87 20 12 20c2.28 0 4.4-.66 6.19-1.81L5.81 5.81ZM8 12c0-1.1.45-2.1 1.17-2.83l5.66 5.66A4 4 0 0 1 8 12ZM21 21 3 3"/>',
    'lock-on':
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M4.5 11h15v10h-15V11ZM7 7a5 5 0 0 1 10 0v4H7V7Zm3 9h4"/>',
    dashboard:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="m19.57 4.41-5.46 5.46m0 0a3 3 0 1 0 0 4.26 3 3 0 0 0 0-4.26ZM7 20.66A10 10 0 0 1 15.13 2.5m1.87 18.16A10 10 0 0 0 21.5 8.87"/>',
    'chart-bar':
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M7 10h4v11H7V10Zm8-4h4v15h-4V6Zm6 15H3V3"/>',
    'task-checked':
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M8 6V4H4v18h6M8 6h8M8 6V2h8v4m0 0V4h4v9m-6.24 6.41 2.83 2.83 5.65-5.65"/>',
    article:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M3.5 2.5h17v19h-17v-19ZM8 8h8m-8 4h8m-8 4h5"/>',
    folder:
      '<path stroke="currentColor" stroke-width="2" d="M2 3.5h7L11 6h11v14H2V3.5Z"/>',
    setting:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="m12 2 8.66 5v10L12 22l-8.66-5V7L12 2Zm4 10a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z"/>',
    logout:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M15.5 16.5 20 12l-4.5-4.5M18.75 12H9m0 8.5H4v-17h5"/>',
    'error-circle':
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Zm-10-4.5V13m0 3.5h.01"/>',
    'error-circle-filled':
      '<path fill="currentColor" d="M12 1c6.08 0 11 4.92 11 11s-4.92 11-11 11S1 18.08 1 12 5.92 1 12 1Zm-1 13h2V6.5h-2V14Zm2 1.5h-2v2h2v-2Z"/>',
    'check-circle':
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M2 12a10 10 0 1 1 20 0 10 10 0 0 1-20 0Zm14.5-3-6 6-3-3"/>',
    'check-circle-filled':
      '<path fill="currentColor" d="M12 23c6.08 0 11-4.92 11-11S18.08 1 12 1 1 5.92 1 12s4.92 11 11 11ZM7.5 10.59l3 3 6-6L17.91 9 10.5 16.41 6.09 12 7.5 10.59Z"/>',
    'info-circle':
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M2 12a10 10 0 1 1 20 0 10 10 0 0 1-20 0Zm10 4.5V11m0-3.5h.01"/>',
    'info-circle-filled':
      '<path fill="currentColor" d="M12 23c6.08 0 11-4.92 11-11S18.08 1 12 1 1 5.92 1 12s4.92 11 11 11Zm-1-14.5V6.5h2v2h-2ZM13 10v7.5h-2V10h2Z"/>',
    loading:
      '<path fill="currentColor" d="M12 2.25A9.75 9.75 0 0 0 12 21.75v-2.44a7.31 7.31 0 1 1 7.31-7.31h2.44A9.75 9.75 0 0 0 12 2.25Z"/>',
    check:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="m19.57 7.38-9.19 9.19-4.95-4.95"/>',
    code:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M5.54 15.54 2 12l3.54-3.54m12.92 7.08L22 12l-3.54-3.54M14 4l-4 16"/>',
    quote:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M10 6H3.5v6H8l-2.67 6H6l4-5.67V6Zm10.5 0H14v6h4.5l-2.67 6h.67l4-5.67V6Z"/>',
    bulletpoint:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M8 5h13M8 12h13M8 19h13M3 5h.01M3 12h.01M3 19h.01"/>',
    minus:
      '<path stroke="currentColor" stroke-linecap="square" stroke-width="2" d="M16.5 12h-9"/>'
  };

  function render(name, cls = '') {
    const inner = PATHS[name];
    if (!inner) return '';
    const classAttr = cls ? ` class="t-icon t-icon-${name} ${cls}"` : ` class="t-icon t-icon-${name}"`;
    return `<svg viewBox="0 0 24 24" fill="none"${classAttr} aria-hidden="true">${inner}</svg>`;
  }

  window.TIcons = { PATHS, render };
})();

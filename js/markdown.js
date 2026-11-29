/* ==========================================================================
   Markdown · 零依赖、XSS 安全的 Markdown 渲染器与摘要提取器
   支持：标题 H1-H6、加粗、斜体、删除线、行内代码、围栏代码块、引用、
         有序/无序/任务列表、表格、分割线、安全链接与图片
   ========================================================================== */
(() => {
  'use strict';

  function escHtml(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const TOKEN_CHAR_RE = /[\uE000\uE001]/g;
  const UNSAFE_URL_CHAR_RE = /[\x00-\x20\x7F<>"'`\uE000\uE001]/;

  function sanitizeUrl(raw, forImage = false) {
    const s = String(raw || '').trim();
    if (!s || UNSAFE_URL_CHAR_RE.test(s)) return '';
    if (forImage) {
      if (/^https:\/\//i.test(s)) return s;
      if (/^\/(?!\/|api(?:\/|$|\?))/i.test(s)) return s;
      return '';
    }
    if (/^https?:\/\//i.test(s)) return s;
    if (/^\/(?!\/)/.test(s)) return s;
    if (s.startsWith('#')) return s;
    return '';
  }

  function stripTokenMarkers(str) {
    return String(str || '').replace(/\uE000(?:CODE|IMG|LINK|ESC)\d+\uE001/g, '').replace(TOKEN_CHAR_RE, '');
  }

  function extractEscapes(str, escTokens) {
    return str.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, (_, ch) => {
      const idx = escTokens.length;
      escTokens.push(escHtml(ch));
      return '\uE000ESC' + idx + '\uE001';
    });
  }

  function restoreEscapes(str, escTokens) {
    if (!str || !escTokens) return String(str || '');
    return str.replace(/\uE000ESC(\d+)\uE001/g, (_, idx) => escTokens[Number(idx)] || '');
  }

  function renderInline(raw) {
    const codeTokens = [];
    const escTokens = [];
    let text = String(raw || '').replace(TOKEN_CHAR_RE, '').replace(/`([^`\n]+)`/g, (_, code) => {
      const idx = codeTokens.length;
      codeTokens.push('<code>' + escHtml(code) + '</code>');
      return '\uE000CODE' + idx + '\uE001';
    });
    text = extractEscapes(text, escTokens);

    const imgTokens = [];
    const linkTokens = [];
    /* 图片 ![alt](url)，支持 URL 含成对括号；禁止属性内混入占位符防范属性逃逸 XSS，外链图片强制 https 且禁 /api 触发限流 */
    text = text.replace(/!\[([^\][\n]*)\]\(((?:[^()\s]|\([^()\s]*\))+)(?:\s+"([^"]*)")?\)/g, (_, alt, url, title) => {
      const safe = sanitizeUrl(url, true);
      const cleanAlt = stripTokenMarkers(restoreEscapes(alt, escTokens));
      if (!safe) return cleanAlt;
      const cleanTitle = stripTokenMarkers(restoreEscapes(title, escTokens));
      const idx = imgTokens.length;
      const tAttr = cleanTitle ? ' title="' + escHtml(cleanTitle) + '"' : '';
      imgTokens.push(
        '<img src="' + escHtml(safe) + '" alt="' + escHtml(cleanAlt) + '"' + tAttr + ' loading="lazy" decoding="async" referrerpolicy="no-referrer">'
      );
      return '\uE000IMG' + idx + '\uE001';
    });

    /* 链接 [label](url)，支持 URL 含成对括号及嵌套图片；URL 与 title 严禁含占位符避免属性闭合逃逸 */
    text = text.replace(/\[([^\][\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)(?:\s+"([^"]*)")?\)/g, (_, label, url, title) => {
      if (TOKEN_CHAR_RE.test(title || '')) {
        TOKEN_CHAR_RE.lastIndex = 0;
        return label;
      }
      TOKEN_CHAR_RE.lastIndex = 0;
      const safe = sanitizeUrl(url, false);
      if (!safe) return label;
      const cleanTitle = stripTokenMarkers(restoreEscapes(title, escTokens));
      const idx = linkTokens.length;
      const tAttr = cleanTitle ? ' title="' + escHtml(cleanTitle) + '"' : '';
      const isExternal = /^https?:\/\//i.test(safe);
      const relAttr = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
      let innerHtml = renderInlineNoLinks(label, escTokens);
      innerHtml = innerHtml.replace(/\uE000IMG(\d+)\uE001/g, (__, i) => imgTokens[Number(i)] || '');
      innerHtml = innerHtml.replace(/\uE000CODE(\d+)\uE001/g, (__, i) => codeTokens[Number(i)] || '');
      innerHtml = restoreEscapes(innerHtml, escTokens);
      linkTokens.push(
        '<a href="' + escHtml(safe) + '"' + tAttr + relAttr + '>' + innerHtml + '</a>'
      );
      return '\uE000LINK' + idx + '\uE001';
    });

    text = escHtml(text);
    text = applyInlineStyles(text);

    text = text.replace(/\uE000IMG(\d+)\uE001/g, (_, idx) => imgTokens[Number(idx)] || '');
    text = text.replace(/\uE000CODE(\d+)\uE001/g, (_, idx) => codeTokens[Number(idx)] || '');
    text = text.replace(/\uE000LINK(\d+)\uE001/g, (_, idx) => linkTokens[Number(idx)] || '');
    text = restoreEscapes(text, escTokens);
    return text;
  }

  function renderInlineNoLinks(raw, sharedEscTokens) {
    if (sharedEscTokens) {
      return applyInlineStyles(escHtml(raw));
    }
    const escTokens = [];
    const text = extractEscapes(String(raw || '').replace(TOKEN_CHAR_RE, ''), escTokens);
    return restoreEscapes(applyInlineStyles(escHtml(text)), escTokens);
  }

  function applyInlineStyles(escaped) {
    return escaped
      .replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>')
      .replace(/(^|[^a-zA-Z0-9_])___([^_\n]+)___(?![a-zA-Z0-9_])/g, '$1<strong><em>$2</em></strong>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^a-zA-Z0-9_])__([^_\n]+)__(?![a-zA-Z0-9_])/g, '$1<strong>$2</strong>')
      .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
      .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
      .replace(/(^|[^a-zA-Z0-9_])_([^_\n]+)_(?![a-zA-Z0-9_])/g, '$1<em>$2</em>');
  }

  function isTableDivider(line) {
    return /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line) ||
      /^\s*\|\s*:?-{3,}:?\s*\|\s*$/.test(line);
  }

  function parseTableCells(line) {
    let trimmed = line.trim();
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
    return trimmed.split('|').map((c) => c.trim());
  }

  function renderMarkdown(markdown, depth = 0) {
    const src = String(markdown || '').replace(/\r\n?/g, '\n');
    if (!src.trim()) return '';

    const lines = src.split('\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      /* 1. 围栏代码块 ```lang */
      const fenceMatch = line.match(/^\s*```([^\n]*)$/);
      if (fenceMatch) {
        const info = (fenceMatch[1] || '').trim();
        const rawLang = info ? info.split(/\s+/)[0] : '';
        const lang = rawLang.replace(/[^a-zA-Z0-9_-]/g, '');
        const codeLines = [];
        i += 1;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
          codeLines.push(lines[i]);
          i += 1;
        }
        i += 1;
        const langAttr = lang ? ' class="language-' + escHtml(lang) + '"' : '';
        out.push('<pre><code' + langAttr + '>' + escHtml(codeLines.join('\n')) + '</code></pre>');
        continue;
      }

      /* 2. 空行 */
      if (!line.trim()) {
        i += 1;
        continue;
      }

      /* 3. 分割线 --- / *** / ___ */
      if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
        out.push('<hr>');
        i += 1;
        continue;
      }

      /* 4. 标题 # H1 .. ###### H6 */
      const headingMatch = line.match(/^\s*(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        out.push('<h' + level + '>' + renderInline(headingMatch[2]) + '</h' + level + '>');
        i += 1;
        continue;
      }

      /* 5. GFM 表格 */
      if (line.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
        const headers = parseTableCells(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
          rows.push(parseTableCells(lines[i]));
          i += 1;
        }
        let tbl = '<div class="md-table-wrap" role="region" aria-label="表格" tabindex="0"><table><thead><tr>' +
          headers.map((h) => '<th scope="col">' + renderInline(h) + '</th>').join('') +
          '</tr></thead>';
        if (rows.length) {
          tbl += '<tbody>' + rows.map((r) =>
            '<tr>' + headers.map((_, idx) => '<td>' + renderInline(r[idx] || '') + '</td>').join('') + '</tr>'
          ).join('') + '</tbody>';
        }
        tbl += '</table></div>';
        out.push(tbl);
        continue;
      }

      /* 6. 引用块 >（限制嵌套深度防栈溢出） */
      if (/^\s*>\s?/.test(line)) {
        const quoteLines = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
          i += 1;
        }
        const inner = depth >= 8
          ? '<p>' + quoteLines.map((l) => renderInline(l)).join('<br>') + '</p>'
          : renderMarkdown(quoteLines.join('\n'), depth + 1);
        out.push('<blockquote>' + inner + '</blockquote>');
        continue;
      }

      /* 7. 无序列表 / 任务列表 */
      if (/^\s*[-*+]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          const itemText = lines[i].replace(/^\s*[-*+]\s+/, '');
          const taskMatch = itemText.match(/^\[( |x|X)\]\s+(.*)$/);
          if (taskMatch) {
            const checked = taskMatch[1].toLowerCase() === 'x';
            items.push(
              '<li class="md-task-item"><input type="checkbox" disabled' +
              (checked ? ' checked' : '') + ' aria-label="' + (checked ? '已完成任务' : '未完成任务') + '"> <span>' + renderInline(taskMatch[2]) + '</span></li>'
            );
          } else {
            items.push('<li>' + renderInline(itemText) + '</li>');
          }
          i += 1;
        }
        out.push('<ul>' + items.join('') + '</ul>');
        continue;
      }

      /* 8. 有序列表 */
      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push('<li>' + renderInline(lines[i].replace(/^\s*\d+\.\s+/, '')) + '</li>');
          i += 1;
        }
        out.push('<ol>' + items.join('') + '</ol>');
        continue;
      }

      /* 9. 普通段落（合并连续非块级行） */
      const paraLines = [];
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        !/^\s*```/.test(lines[i]) &&
        !/^\s*#{1,6}\s+/.test(lines[i]) &&
        !/^\s*>\s?/.test(lines[i]) &&
        !/^\s*[-*+]\s+/.test(lines[i]) &&
        !/^\s*\d+\.\s+/.test(lines[i]) &&
        !/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(lines[i])
      ) {
        if (lines[i].includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
          break;
        }
        paraLines.push(renderInline(lines[i]));
        i += 1;
      }
      out.push('<p>' + paraLines.join('<br>') + '</p>');
    }

    return out.join('');
  }

  function stripMarkdown(markdown) {
    return String(markdown || '')
      .replace(/```[\s\S]*?```/g, ' [代码] ')
      .replace(/!\[([^\][\n]*)\]\((?:[^()\s]|\([^()\s]*\))+(?:\s+"[^"]*")?\)/g, (_, alt) => (alt ? '[图片: ' + alt + ']' : '[图片]'))
      .replace(/\[([^\][\n]+)\]\((?:[^()\s]|\([^()\s]*\))+(?:\s+"[^"]*")?\)/g, '$1')
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/^\s{0,3}>\s?/gm, '')
      .replace(/^\s*[-*+]\s+\[(?: |x|X)\]\s+/gm, '')
      .replace(/^\s*[-*+]\s+/gm, '• ')
      .replace(/^\s*\d+\.\s+/gm, '')
      .replace(/(^|[^a-zA-Z0-9_])_{1,3}([^_\n]+?)_{1,3}(?![a-zA-Z0-9_])/g, '$1$2')
      .replace(/(\*{1,3}|~~|`)/g, '')
      .replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, '$1')
      .replace(/\n{2,}/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  window.Markdown = {
    render: renderMarkdown,
    strip: stripMarkdown,
  };
})();

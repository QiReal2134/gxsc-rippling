/* ==========================================================================
   Markdown · 零依赖、XSS 安全的 Markdown 渲染器与摘要提取器
   支持：标题 H1-H6、加粗、斜体、删除线、行内代码、围栏代码块、引用、
         有序/无序/任务列表、表格、分割线、安全链接与图片
   ========================================================================== */
(function () {
  'use strict';

  function escHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s;
    if (/^\/(?!\/)/.test(s)) return s;
    if (s.startsWith('#')) return s;
    return '';
  }

  function renderInline(raw) {
    const codeTokens = [];
    let text = String(raw || '').replace(/[\uE000\uE001]/g, '').replace(/`([^`\n]+)`/g, (_, code) => {
      const idx = codeTokens.length;
      codeTokens.push('<code>' + escHtml(code) + '</code>');
      return '\uE000CODE' + idx + '\uE001';
    });

    const imgTokens = [];
    const linkTokens = [];
    /* 图片 ![alt](url)，支持 URL 含成对括号 */
    text = text.replace(/!\[([^\]]*)\]\(((?:[^()\s]|\([^()\s]*\))+)(?:\s+"([^"]*)")?\)/g, (_, alt, url, title) => {
      const safe = sanitizeUrl(url);
      if (!safe) return alt || url;
      const idx = imgTokens.length;
      const tAttr = title ? ' title="' + escHtml(title) + '"' : '';
      imgTokens.push(
        '<img src="' + escHtml(safe) + '" alt="' + escHtml(alt) + '"' + tAttr + ' loading="lazy" decoding="async" referrerpolicy="no-referrer">'
      );
      return '\uE000IMG' + idx + '\uE001';
    });

    /* 链接 [label](url)，支持 URL 含成对括号及嵌套图片 */
    text = text.replace(/\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)(?:\s+"([^"]*)")?\)/g, (_, label, url, title) => {
      const safe = sanitizeUrl(url);
      if (!safe) return label;
      const idx = linkTokens.length;
      const tAttr = title ? ' title="' + escHtml(title) + '"' : '';
      const isExternal = /^https?:\/\//i.test(safe);
      const relAttr = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
      linkTokens.push(
        '<a href="' + escHtml(safe) + '"' + tAttr + relAttr + '>' + renderInlineNoLinks(label) + '</a>'
      );
      return '\uE000LINK' + idx + '\uE001';
    });

    text = escHtml(text);
    text = applyInlineStyles(text);

    text = text.replace(/\uE000LINK(\d+)\uE001/g, (_, idx) => linkTokens[Number(idx)] || '');
    text = text.replace(/\uE000IMG(\d+)\uE001/g, (_, idx) => imgTokens[Number(idx)] || '');
    text = text.replace(/\uE000CODE(\d+)\uE001/g, (_, idx) => codeTokens[Number(idx)] || '');
    return text;
  }

  function renderInlineNoLinks(raw) {
    return applyInlineStyles(escHtml(raw));
  }

  function applyInlineStyles(escaped) {
    return escaped
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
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
      const fenceMatch = line.match(/^\s*```([a-zA-Z0-9_-]*)\s*$/);
      if (fenceMatch) {
        const lang = fenceMatch[1] || '';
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
      if (/^\s*(?:---+|===+|\*\*\*+|___+)\s*$/.test(line) && !/^=+$/.test(line.trim())) {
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
        let tbl = '<div class="md-table-wrap"><table><thead><tr>' +
          headers.map((h) => '<th>' + renderInline(h) + '</th>').join('') +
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
              (checked ? ' checked' : '') + '> <span>' + renderInline(taskMatch[2]) + '</span></li>'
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
        !/^\s*(?:---+|===+|\*\*\*+|___+)\s*$/.test(lines[i])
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
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt) => (alt ? '[图片: ' + alt + ']' : '[图片]'))
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/^\s{0,3}>\s?/gm, '')
      .replace(/^\s*[-*+]\s+\[(?: |x|X)\]\s+/gm, '')
      .replace(/^\s*[-*+]\s+/gm, '• ')
      .replace(/^\s*\d+\.\s+/gm, '')
      .replace(/(\*\*|__|~~|`|\*|_)/g, '')
      .replace(/\n{2,}/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  window.Markdown = {
    render: renderMarkdown,
    strip: stripMarkdown
  };
})();

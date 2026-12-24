(() => {
  'use strict';

  const STORAGE_KEY = 'mdtidy_draft_v1';

  const mdInput = document.getElementById('mdInput');
  const mdPreview = document.getElementById('mdPreview');
  const tocList = document.getElementById('tocList');
  const docStats = document.getElementById('docStats');
  const workspace = document.getElementById('workspace');
  const editorPanel = document.getElementById('editorPanel');
  const toggleTocBtn = document.getElementById('toggleTocBtn');
  const fileInput = document.getElementById('fileInput');
  const clearBtn = document.getElementById('clearBtn');
  const saveStatus = document.getElementById('saveStatus');
  const statusToast = document.getElementById('statusToast');

  let currentHtml = '';
  let currentHeadings = [];
  let toastTimer = null;
  let saveTimer = null;

  const showToast = (msg) => {
    statusToast.textContent = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      statusToast.textContent = '';
    }, 2400);
  };

  const escapeHtml = (str) => String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

  const slugify = (text, used) => {
    const base = text
      .toLowerCase()
      .replace(/<[^>]+>/g, '')
      .replace(/[^a-z0-9\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-') || 'section';
    let slug = base;
    let count = 2;
    while (used.has(slug)) {
      slug = `${base}-${count++}`;
    }
    used.add(slug);
    return slug;
  };

  const sanitizeUrl = (raw) => {
    const trimmed = raw.trim();
    if (/^(https?:|mailto:|#)/i.test(trimmed)) return trimmed;
    return '#';
  };

  // Inline Markdown parser (operates on escaped text)
  const parseInline = (text) => {
    const codeSlots = [];
    let out = escapeHtml(text).replace(/`([^`]+)`/g, (_, code) => {
      const idx = codeSlots.length;
      codeSlots.push(`<code>${code}</code>`);
      return `@@CODE${idx}@@`;
    });

    // Links [label](url)
    out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => {
      const safe = sanitizeUrl(url);
      const attrs = safe.startsWith('#') ? '' : ' target="_blank" rel="noopener noreferrer"';
      return `<a href="${escapeHtml(safe)}"${attrs}>${label}</a>`;
    });

    out = out
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/__([^_]+)__/g, '<strong>$1</strong>')
      .replace(/~~([^~]+)~~/g, '<del>$1</del>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>')
      .replace(/(^|\W)_([^_]+)_(?=\W|$)/g, '$1<em>$2</em>');

    out = out.replace(/@@CODE(\d+)@@/g, (_, idx) => codeSlots[Number(idx)]);
    return out;
  };

  const splitTableRow = (line) => {
    return line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim());
  };

  // Block Markdown parser -> { html, headings }
  const parseMarkdown = (src) => {
    const lines = src.replace(/\r\n/g, '\n').split('\n');
    const html = [];
    const headings = [];
    const usedSlugs = new Set();

    let i = 0;
    while (i < lines.length) {
      const line = lines[i];

      // Blank line
      if (/^\s*$/.test(line)) {
        i++;
        continue;
      }

      // Fenced code block
      const fenceMatch = line.match(/^```(\w*)/);
      if (fenceMatch) {
        const lang = fenceMatch[1];
        const codeLines = [];
        i++;
        while (i < lines.length && !/^```\s*$/.test(lines[i])) {
          codeLines.push(lines[i]);
          i++;
        }
        i++;
        const langClass = lang ? ` class="language-${escapeHtml(lang)}"` : '';
        html.push(`<pre><code${langClass}>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
        continue;
      }

      // Headings
      const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const rawTitle = headingMatch[2];
        const slug = slugify(rawTitle, usedSlugs);
        headings.push({ level, text: rawTitle, id: slug });
        html.push(`<h${level} id="${slug}">${parseInline(rawTitle)}</h${level}>`);
        i++;
        continue;
      }

      // Horizontal rule
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
        html.push('<hr>');
        i++;
        continue;
      }

      // Table (header + separator row)
      if (
        line.includes('|') &&
        i + 1 < lines.length &&
        /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i + 1])
      ) {
        const headers = splitTableRow(line);
        i += 2;
        const bodyRows = [];
        while (i < lines.length && lines[i].includes('|') && !/^\s*$/.test(lines[i])) {
          bodyRows.push(splitTableRow(lines[i]));
          i++;
        }
        const thead = `<thead><tr>${headers.map((h) => `<th>${parseInline(h)}</th>`).join('')}</tr></thead>`;
        const tbody = `<tbody>${bodyRows.map((row) =>
          `<tr>${headers.map((_, idx) => `<td>${parseInline(row[idx] || '')}</td>`).join('')}</tr>`
        ).join('')}</tbody>`;
        html.push(`<table>${thead}${tbody}</table>`);
        continue;
      }

      // Blockquote
      if (/^\s*>/.test(line)) {
        const quoteLines = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        html.push(`<blockquote><p>${quoteLines.map(parseInline).join('<br>')}</p></blockquote>`);
        continue;
      }

      // Task list
      if (/^\s*[-*+]\s+\[[ xX]\]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*+]\s+\[[ xX]\]\s+/.test(lines[i])) {
          const m = lines[i].match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/);
          const checked = m[1].toLowerCase() === 'x';
          items.push(
            `<li class="task-item"><span class="task-box ${checked ? 'checked' : ''}">${checked ? '&#10003;' : ''}</span><span>${parseInline(m[2])}</span></li>`
          );
          i++;
        }
        html.push(`<ul class="task-list">${items.join('')}</ul>`);
        continue;
      }

      // Unordered list
      if (/^\s*[-*+]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          items.push(`<li>${parseInline(lines[i].replace(/^\s*[-*+]\s+/, ''))}</li>`);
          i++;
        }
        html.push(`<ul>${items.join('')}</ul>`);
        continue;
      }

      // Ordered list
      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push(`<li>${parseInline(lines[i].replace(/^\s*\d+\.\s+/, ''))}</li>`);
          i++;
        }
        html.push(`<ol>${items.join('')}</ol>`);
        continue;
      }

      // Paragraph
      const paraLines = [];
      while (
        i < lines.length &&
        !/^\s*$/.test(lines[i]) &&
        !/^(#{1,6}\s|```|\s*>|\s*[-*+]\s|\s*\d+\.\s|\s*([-*_])(\s*\1){2,}\s*$)/.test(lines[i])
      ) {
        paraLines.push(lines[i]);
        i++;
      }
      html.push(`<p>${paraLines.map(parseInline).join('<br>')}</p>`);
    }

    return { html: html.join('\n'), headings };
  };

  const renderAll = () => {
    const raw = mdInput.value;
    const { html, headings } = parseMarkdown(raw);
    currentHtml = html;
    currentHeadings = headings;

    // Preview
    if (!raw.trim()) {
      mdPreview.innerHTML = '<div class="empty-state">Preview appears here as you type. Click "Load Sample" to see supported syntax.</div>';
    } else {
      mdPreview.innerHTML = html;
    }

    // TOC
    if (!headings.length) {
      tocList.innerHTML = '<div class="toc-empty">Add headings (#, ##, ###) to generate an outline.</div>';
    } else {
      tocList.innerHTML = headings.map((h) =>
        `<a class="toc-item toc-l${h.level}" href="#${escapeHtml(h.id)}">${escapeHtml(h.text)}</a>`
      ).join('');
    }

    // Stats
    const trimmed = raw.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const chars = raw.length;
    const lines = raw === '' ? 0 : raw.split(/\r?\n/).length;
    const mins = words === 0 ? '< 1 min read' : `${Math.max(1, Math.ceil(words / 200))} min read`;

    docStats.innerHTML = `
      <span>${words} words</span>
      <span>${chars} chars</span>
      <span>${lines} lines</span>
      <span>${headings.length} headings</span>
      <span>${mins}</span>
    `;
  };

  const scheduleSave = () => {
    saveStatus.textContent = 'Saving...';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, mdInput.value);
        saveStatus.textContent = 'Auto-saved locally';
      } catch {
        saveStatus.textContent = 'Storage unavailable';
      }
    }, 300);
  };

  // Formatting insertion
  const applyFormat = (type) => {
    const start = mdInput.selectionStart;
    const end = mdInput.selectionEnd;
    const value = mdInput.value;
    const selected = value.slice(start, end);

    const snippets = {
      h2: { text: `## ${selected || 'Section Heading'}`, cursorOffset: 3 },
      bold: { text: `**${selected || 'bold text'}**`, cursorOffset: 2 },
      italic: { text: `*${selected || 'italic text'}*`, cursorOffset: 1 },
      strike: { text: `~~${selected || 'strikethrough'}~~`, cursorOffset: 2 },
      code: { text: `\`${selected || 'inline_code'}\``, cursorOffset: 1 },
      codeblock: { text: `\`\`\`js\n${selected || '// code here'}\n\`\`\``, cursorOffset: 6 },
      quote: { text: `> ${selected || 'Quoted note'}`, cursorOffset: 2 },
      list: { text: `- ${selected || 'List item'}`, cursorOffset: 2 },
      task: { text: `- [ ] ${selected || 'Action item'}`, cursorOffset: 6 },
      link: { text: `[${selected || 'Link label'}](https://example.com)`, cursorOffset: 1 },
      table: {
        text: '| Column A | Column B |\n| --- | --- |\n| Value 1 | Value 2 |',
        cursorOffset: 2
      }
    };

    const item = snippets[type];
    if (!item) return;

    mdInput.value = value.slice(0, start) + item.text + value.slice(end);
    mdInput.focus();
    const nextPos = start + item.text.length;
    mdInput.setSelectionRange(nextPos, nextPos);
    renderAll();
    scheduleSave();
  };

  // Export helpers
  const downloadFile = (filename, content, mimeType) => {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const buildStandaloneHtml = (bodyHtml, title) => `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 760px; margin: 40px auto; padding: 0 20px; color: #111827; line-height: 1.7; }
    h1, h2, h3 { line-height: 1.3; margin-top: 1.4em; }
    h1, h2 { border-bottom: 1px solid #e5e7eb; padding-bottom: 0.25em; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; background: #f3f4f6; padding: 2px 5px; border-radius: 4px; font-size: 0.88em; }
    pre { background: #111827; color: #f9fafb; padding: 14px 16px; border-radius: 8px; overflow-x: auto; }
    pre code { background: none; padding: 0; color: inherit; }
    blockquote { border-left: 3px solid #111827; padding-left: 14px; margin-left: 0; color: #4b5563; }
    table { width: 100%; border-collapse: collapse; margin: 1em 0; }
    th, td { border: 1px solid #e5e7eb; padding: 8px 12px; text-align: left; }
    th { background: #fafafa; }
    hr { border: none; border-top: 1px solid #e5e7eb; margin: 1.5em 0; }
  </style>
</head>
<body>
${bodyHtml}
</body>
</html>`;

  const sampleDoc = `# Project Notes — Local-First Web Tools

A lightweight workspace for drafting structured notes, documentation, and README files without external dependencies.

## Core Goals

- Keep every tool **fast**, *clean*, and zero-dependency.
- Support direct export to \`.md\` and standalone \`.html\`.
- Generate a clickable Table of Contents automatically.

## Feature Checklist

- [x] Live split-screen Markdown preview
- [x] Word count and reading-time estimate
- [x] Drag-and-drop file import
- [ ] Sync with all-in-one developer toolkit

## Quick Comparison

| Format | Best Use Case | Output Size |
| --- | --- | --- |
| Markdown | GitHub README, Obsidian notes | Small |
| HTML | Shareable static documentation | Medium |

## Example Snippet

\`\`\`js
const estimateReadTime = (words) => Math.max(1, Math.ceil(words / 200));
console.log(estimateReadTime(450));
\`\`\`

> Tip: Use the toolbar above or drag any \`.md\` file straight into the editor pane.
`;

  // Event listeners
  mdInput.addEventListener('input', () => {
    renderAll();
    scheduleSave();
  });

  // Tab indentation inside textarea
  mdInput.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const start = mdInput.selectionStart;
      const end = mdInput.selectionEnd;
      mdInput.value = mdInput.value.slice(0, start) + '  ' + mdInput.value.slice(end);
      mdInput.setSelectionRange(start + 2, start + 2);
      renderAll();
      scheduleSave();
    }
  });

  document.querySelectorAll('[data-md]').forEach((btn) => {
    btn.addEventListener('click', () => applyFormat(btn.dataset.md));
  });

  document.querySelectorAll('.seg-btn[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const view = btn.dataset.view;
      document.querySelectorAll('.seg-btn[data-view]').forEach((b) => b.classList.toggle('active', b === btn));
      workspace.classList.remove('view-split', 'view-write', 'view-preview');
      workspace.classList.add(`view-${view}`);
    });
  });

  toggleTocBtn.addEventListener('click', () => {
    const isOpen = workspace.classList.toggle('toc-open');
    toggleTocBtn.setAttribute('aria-pressed', String(isOpen));
    toggleTocBtn.classList.toggle('active', isOpen);
  });
  toggleTocBtn.classList.add('active');

  // File import (picker + drag-and-drop)
  const readImportedFile = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      mdInput.value = String(reader.result || '');
      renderAll();
      scheduleSave();
      showToast(`Imported ${file.name}.`);
    };
    reader.readAsText(file);
  };

  document.getElementById('importBtn').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    readImportedFile(fileInput.files[0]);
    fileInput.value = '';
  });

  editorPanel.addEventListener('dragover', (e) => {
    e.preventDefault();
    editorPanel.classList.add('drag-over');
  });
  editorPanel.addEventListener('dragleave', () => editorPanel.classList.remove('drag-over'));
  editorPanel.addEventListener('drop', (e) => {
    e.preventDefault();
    editorPanel.classList.remove('drag-over');
    readImportedFile(e.dataTransfer.files[0]);
  });

  // Sample & two-step Clear
  document.getElementById('loadSampleBtn').addEventListener('click', () => {
    mdInput.value = sampleDoc;
    renderAll();
    scheduleSave();
    showToast('Sample document loaded.');
  });

  clearBtn.addEventListener('click', () => {
    if (!mdInput.value) return;
    if (clearBtn.dataset.confirming === 'true') {
      mdInput.value = '';
      clearBtn.dataset.confirming = 'false';
      clearBtn.classList.remove('confirming');
      clearBtn.textContent = 'Clear';
      renderAll();
      scheduleSave();
      showToast('Editor cleared.');
      return;
    }
    clearBtn.dataset.confirming = 'true';
    clearBtn.classList.add('confirming');
    clearBtn.textContent = 'Confirm Clear?';
    setTimeout(() => {
      if (clearBtn.dataset.confirming === 'true') {
        clearBtn.dataset.confirming = 'false';
        clearBtn.classList.remove('confirming');
        clearBtn.textContent = 'Clear';
      }
    }, 3000);
  });

  // Copy & Export buttons
  document.getElementById('copyMdBtn').addEventListener('click', async () => {
    if (!mdInput.value) return;
    try {
      await navigator.clipboard.writeText(mdInput.value);
      showToast('Markdown copied.');
    } catch {
      showToast('Clipboard access unavailable.');
    }
  });

  document.getElementById('copyHtmlBtn').addEventListener('click', async () => {
    if (!currentHtml) return;
    try {
      await navigator.clipboard.writeText(currentHtml);
      showToast('HTML copied.');
    } catch {
      showToast('Clipboard access unavailable.');
    }
  });

  document.getElementById('copyTocBtn').addEventListener('click', async () => {
    if (!currentHeadings.length) {
      showToast('No headings to copy.');
      return;
    }
    const minLevel = Math.min(...currentHeadings.map((h) => h.level));
    const tocMd = currentHeadings
      .map((h) => `${'  '.repeat(h.level - minLevel)}- [${h.text}](#${h.id})`)
      .join('\n');
    try {
      await navigator.clipboard.writeText(tocMd);
      showToast('Markdown TOC copied.');
    } catch {
      showToast('Clipboard access unavailable.');
    }
  });

  document.getElementById('exportMdBtn').addEventListener('click', () => {
    const title = currentHeadings[0]?.text || 'document';
    const filename = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'document';
    downloadFile(`${filename}.md`, mdInput.value, 'text/markdown;charset=utf-8');
    showToast(`Downloaded ${filename}.md.`);
  });

  document.getElementById('exportHtmlBtn').addEventListener('click', () => {
    const title = currentHeadings[0]?.text || 'Document';
    const filename = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'document';
    const doc = buildStandaloneHtml(currentHtml, title);
    downloadFile(`${filename}.html`, doc, 'text/html;charset=utf-8');
    showToast(`Exported ${filename}.html.`);
  });

  // Load saved draft or default sample on first visit
  const saved = localStorage.getItem(STORAGE_KEY);
  mdInput.value = saved !== null ? saved : sampleDoc;
  renderAll();
})();

// WebNeo · UI primitives: toast, bottom sheets, MD3 dialogs, markdown-lite, highlight, misc helpers
import { icon } from './icons.js';

/* ----------------------------- basic helpers ----------------------------- */

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function uid(prefix = 'u') {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}

export function relTime(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 3600 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 24 * 3600 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  const d = new Date(ts);
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return `昨天 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `${sameYear ? '' : d.getFullYear() + '年'}${d.getMonth() + 1}月${d.getDate()}日`;
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export function fileLang(path) {
  const ext = (path.split('.').pop() || '').toLowerCase();
  return ({ html: 'html', htm: 'html', css: 'css', js: 'javascript', mjs: 'javascript', ts: 'typescript', json: 'json', md: 'markdown', svg: 'xml', xml: 'xml', txt: 'plaintext', webmanifest: 'json' })[ext] || 'plaintext';
}

export function fileKind(path) {
  const ext = (path.split('.').pop() || '').toLowerCase();
  if (ext === 'html' || ext === 'htm') return 'html';
  if (ext === 'css') return 'css';
  if (ext === 'js' || ext === 'mjs') return 'js';
  if (ext === 'json' || ext === 'webmanifest') return 'json';
  if (ext === 'md') return 'md';
  if (ext === 'svg') return 'svg';
  return 'txt';
}

export function fileIconName(path) {
  return ({ html: 'html', css: 'css', js: 'javascript', json: 'data_object', md: 'notes', svg: 'image', txt: 'description' })[fileKind(path)] || 'description';
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch { return false; }
  }
}

export function download(filename, data, mime = 'application/octet-stream') {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  // Native Android shell: hand the bytes to the host app, which writes them into the
  // app-private build/ directory (blob: anchor downloads are not supported inside Android WebView,
  // and nothing is written to shared storage or the system Downloads folder).
  const bridge = (typeof window !== 'undefined') ? window.WebNeoAndroid : null;
  if (bridge && typeof bridge.saveFile === 'function') {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const res = String(reader.result || '');
        const b64 = res.indexOf(',') >= 0 ? res.slice(res.indexOf(',') + 1) : res;
        const type = mime || blob.type || 'application/octet-stream';
        const safeName = String(filename || 'webneo-file');
        bridge.saveFile(safeName, b64, type);
      } catch (e) {
        console.warn('[WebNeo] bridge download failed', e);
        try { bridge.toast && bridge.toast('文件导出失败'); } catch { /* */ }
      }
    };
    reader.onerror = () => { try { bridge.toast && bridge.toast('文件导出失败'); } catch { /* */ } };
    reader.readAsDataURL(blob);
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/* ------------------------------- toast ------------------------------- */

export function toast(message, opts = {}) {
  const host = document.getElementById('toastHost');
  if (!host) return;
  const el = document.createElement('div');
  el.className = `toast toast-${opts.type || 'default'}`;
  el.setAttribute('role', 'status');
  const ic = opts.type === 'error' ? 'error' : opts.type === 'success' ? 'check_circle' : opts.icon || '';
  el.innerHTML = `${ic ? icon(ic) : ''}<span>${esc(message)}</span>${opts.action ? `<button class="toast-action">${esc(opts.action.label)}</button>` : ''}`;
  if (opts.action) el.querySelector('.toast-action').addEventListener('click', () => { opts.action.onClick?.(); dismiss(); });
  host.appendChild(el);
  while (host.children.length > 3) host.firstElementChild.remove();
  requestAnimationFrame(() => el.classList.add('show'));
  const ttl = opts.duration || (opts.action ? 4200 : 2400);
  let timer = setTimeout(dismiss, ttl);
  function dismiss() {
    clearTimeout(timer);
    el.classList.remove('show');
    el.classList.add('hide');
    setTimeout(() => el.remove(), 260);
  }
  el.addEventListener('click', (e) => { if (!e.target.closest('.toast-action')) dismiss(); });
  return { dismiss };
}

/* ------------------------------ sheets ------------------------------ */

const sheetStack = [];

/**
 * Open a bottom sheet (mobile) / centered modal panel (desktop).
 * opts: { title, subtitle, content: string|Node, className, onClose, flush, actions: [{label, icon, variant, onClick}] }
 */
export function openSheet(opts = {}) {
  const layer = document.getElementById('sheetLayer');
  const wrap = document.createElement('div');
  wrap.className = `sheet-wrap ${opts.className || ''}`;
  wrap.innerHTML = `
    <div class="sheet-backdrop"></div>
    <div class="sheet ${opts.flush ? 'sheet-flush' : ''}" role="dialog" aria-modal="true">
      <div class="sheet-handle"></div>
      ${opts.title !== undefined ? `
      <div class="sheet-head">
        <div class="sheet-title-wrap">
          <h2 class="sheet-title">${esc(opts.title || '')}</h2>
          ${opts.subtitle ? `<p class="sheet-subtitle">${esc(opts.subtitle)}</p>` : ''}
        </div>
        <button class="icon-btn sheet-close" aria-label="关闭">${icon('close')}</button>
      </div>` : ''}
      <div class="sheet-body"></div>
      ${opts.actions && opts.actions.length ? '<div class="sheet-actions"></div>' : ''}
    </div>`;
  const body = wrap.querySelector('.sheet-body');
  if (typeof opts.content === 'string') body.innerHTML = opts.content;
  else if (opts.content instanceof Node) body.appendChild(opts.content);

  let closed = false;
  const handle = {
    el: wrap,
    body,
    close(result) {
      if (closed) return;
      closed = true;
      wrap.classList.remove('open');
      wrap.classList.add('closing');
      const idx = sheetStack.indexOf(handle);
      if (idx >= 0) sheetStack.splice(idx, 1);
      setTimeout(() => wrap.remove(), 260);
      document.removeEventListener('keydown', onKey);
      opts.onClose?.(result);
    },
  };
  const onKey = (e) => { if (e.key === 'Escape' && sheetStack[sheetStack.length - 1] === handle) handle.close(); };
  document.addEventListener('keydown', onKey);
  wrap.querySelector('.sheet-backdrop').addEventListener('click', () => { if (!opts.static) handle.close(); });
  wrap.querySelector('.sheet-close')?.addEventListener('click', () => handle.close());

  if (opts.actions && opts.actions.length) {
    const bar = wrap.querySelector('.sheet-actions');
    for (const a of opts.actions) {
      const b = document.createElement(a.href ? 'a' : 'button');
      if (a.href) { b.href = a.href; b.target = '_blank'; b.rel = 'noopener'; }
      b.className = `btn btn-${a.variant || 'text'} sheet-action`;
      b.innerHTML = `${a.icon ? icon(a.icon) : ''}<span>${esc(a.label)}</span>`;
      b.addEventListener('click', async (e) => { const r = await a.onClick?.(handle, e); if (r !== false && !a.keepOpen) handle.close(); });
      bar.appendChild(b);
    }
  }
  layer.appendChild(wrap);
  sheetStack.push(handle);
  requestAnimationFrame(() => wrap.classList.add('open'));
  return handle;
}

/** Close every open sheet (used when a modal flow needs to be relaunched). */
export function closeSheets() {
  while (sheetStack.length) {
    const top = sheetStack[sheetStack.length - 1];
    try { top.close(); } catch { sheetStack.pop(); }
  }
}

/** Action list bottom sheet. items: [{icon, label, desc, danger, onClick}] */
export function actionSheet(title, items, opts = {}) {
  const html = `<div class="action-list">${items.map((it, i) => `
    <button class="action-item ${it.danger ? 'danger' : ''}" data-i="${i}">
      <span class="action-ic">${icon(it.icon || 'chevron_right')}</span>
      <span class="action-text"><span class="action-label">${esc(it.label)}</span>${it.desc ? `<span class="action-desc">${esc(it.desc)}</span>` : ''}</span>
      ${it.trailing ? `<span class="action-trailing">${esc(it.trailing)}</span>` : ''}
    </button>`).join('')}</div>`;
  const sh = openSheet({ title, content: html, className: 'sheet-actions-only', flush: true, ...opts });
  sh.el.querySelectorAll('.action-item').forEach((btn) => btn.addEventListener('click', () => {
    const it = items[Number(btn.dataset.i)];
    sh.close();
    setTimeout(() => it.onClick?.(), 60);
  }));
  return sh;
}

/* ---------------------------- md-dialog helpers ---------------------------- */

function buildDialog({ headline, contentHtml, actions, onMount }) {
  return new Promise((resolve) => {
    let dlg;
    const host = document.createElement('div');
    host.className = 'dialog-host';
    host.innerHTML = `
      <md-dialog>
        <div slot="headline" class="dlg-headline">${esc(headline || '')}</div>
        <div slot="content" class="dlg-content">${contentHtml || ''}</div>
        <div slot="actions" class="dlg-actions">
          ${actions.map((a, i) => `<md-${a.primary ? 'filled' : a.danger ? 'filled' : 'text'}-button data-i="${i}" ${a.danger ? 'class="dlg-danger"' : ''}>${esc(a.label)}</md-${a.primary ? 'filled' : a.danger ? 'filled' : 'text'}-button>`).join('')}
        </div>
      </md-dialog>`;
    document.body.appendChild(host);
    dlg = host.querySelector('md-dialog');
    let done = false;
    const finish = (val) => {
      if (done) return; done = true;
      resolve(val);
      host.remove();
    };
    dlg.addEventListener('closed', () => {
      const rv = dlg.returnValue;
      const idx = actions.findIndex((a) => a.value === rv);
      finish(idx >= 0 ? actions[idx].getValue ? actions[idx].getValue() : rv : null);
    });
    actions.forEach((a, i) => {
      host.querySelector(`[data-i="${i}"]`).addEventListener('click', () => {
        if (a.getValue) { const v = a.getValue(); finish(v); try { dlg.close(); } catch { /* */ } return; }
        dlg.returnValue = a.value;
        try { dlg.close(); } catch { finish(a.value); }
      });
    });
    try { dlg.show(); } catch { dlg.setAttribute('open', ''); }
    onMount?.(host, dlg);
  });
}

export function confirmDialog({ title, message = '', confirmText = '确定', cancelText = '取消', danger = false }) {
  return buildDialog({
    headline: title,
    contentHtml: message ? `<p class="dlg-text">${esc(message)}</p>` : '',
    actions: [
      { label: cancelText, value: false },
      { label: confirmText, value: true, primary: !danger, danger },
    ],
  }).then((v) => v === true);
}

export function promptDialog({ title, label = '', value = '', placeholder = '', hint = '', confirmText = '确定', validate }) {
  let getValue = () => value;
  return buildDialog({
    headline: title,
    contentHtml: `
      <div class="dlg-field">
        ${label ? `<label class="dlg-label">${esc(label)}</label>` : ''}
        <input class="inp dlg-input" type="text" value="${esc(value)}" placeholder="${esc(placeholder)}" autocomplete="off" autocapitalize="off" spellcheck="false" />
        ${hint ? `<p class="dlg-hint">${esc(hint)}</p>` : ''}
        <p class="dlg-error" hidden></p>
      </div>`,
    actions: [
      { label: '取消', value: null },
      { label: confirmText, primary: true, getValue: () => getValue() },
    ],
    onMount: (host, dlg) => {
      const input = host.querySelector('.dlg-input');
      const err = host.querySelector('.dlg-error');
      getValue = () => {
        const v = input.value.trim();
        if (validate) {
          const msg = validate(v);
          if (msg) { err.textContent = msg; err.hidden = false; input.focus(); return undefined; }
        }
        return v;
      };
      setTimeout(() => { input.focus(); input.select(); }, 80);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const v = getValue();
          if (v === undefined) return;
          dlg.returnValue = v;
          try { dlg.close(); } catch { /* */ }
        }
      });
      input.addEventListener('input', () => { err.hidden = true; });
    },
  });
}

/* --------------------------- code highlight & markdown --------------------------- */

const JS_KW = 'const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|class|extends|super|this|import|export|from|default|async|await|try|catch|finally|throw|typeof|instanceof|in|of|delete|void|yield|static|get|set';
const JS_LIT = 'true|false|null|undefined|NaN|Infinity';

function tokenize(code, rules) {
  let out = '';
  let i = 0;
  const findNext = (from) => {
    let best = null;
    for (const r of rules) {
      r.re.lastIndex = from;
      const m = r.re.exec(code);
      if (m && (!best || m.index < best.m.index)) best = { m, cls: r.cls };
    }
    return best;
  };
  let guard = 0;
  while (i < code.length && guard++ < 50000) {
    const nxt = findNext(i);
    if (!nxt) { out += esc(code.slice(i)); break; }
    if (nxt.m.index > i) out += esc(code.slice(i, nxt.m.index));
    const text = nxt.m[0];
    if (!text) { out += esc(code[nxt.m.index]); i = nxt.m.index + 1; continue; }
    out += `<span class="tok-${nxt.cls}">${esc(text)}</span>`;
    i = nxt.m.index + text.length;
  }
  return out;
}

const HL_RULES = {
  js: [
    { re: /\/\/[^\n]*|\/\*[\s\S]*?\*\//g, cls: 'comment' },
    { re: /`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, cls: 'string' },
    { re: new RegExp(`\\b(?:${JS_KW})\\b`, 'g'), cls: 'keyword' },
    { re: new RegExp(`\\b(?:${JS_LIT})\\b`, 'g'), cls: 'literal' },
    { re: /\b\d+(?:\.\d+)?\b/g, cls: 'number' },
  ],
  css: [
    { re: /\/\*[\s\S]*?\*\//g, cls: 'comment' },
    { re: /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, cls: 'string' },
    { re: /#[0-9a-fA-F]{3,8}\b/g, cls: 'number' },
    { re: /--?[a-zA-Z][\w-]*|\b\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|s|ms|deg|fr)?\b/g, cls: 'number' },
    { re: /@[\w-]+/g, cls: 'keyword' },
    { re: /[a-z-]+(?=\s*:)/g, cls: 'attr' },
  ],
  html: [
    { re: /<!--[\s\S]*?-->/g, cls: 'comment' },
    { re: /<!DOCTYPE[^>]*>/gi, cls: 'comment' },
    { re: /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, cls: 'string' },
    { re: /<\/?[a-zA-Z][\w-]*|\/?>/g, cls: 'keyword' },
    { re: /[a-zA-Z-]+(?==)/g, cls: 'attr' },
  ],
  json: [
    { re: /"(?:\\.|[^"\\])*"(?=\s*:)/g, cls: 'attr' },
    { re: /"(?:\\.|[^"\\])*"/g, cls: 'string' },
    { re: /\b-?\d+(?:\.\d+)?(?:e[+-]?\d+)?\b/gi, cls: 'number' },
    { re: /\b(?:true|false|null)\b/g, cls: 'literal' },
  ],
};
HL_RULES.javascript = HL_RULES.js; HL_RULES.typescript = HL_RULES.js; HL_RULES.plaintext = [];

export function highlightCode(code, lang) {
  const key = lang === 'htm' ? 'html' : lang === 'xml' ? 'html' : lang === 'css' ? 'css' : lang === 'json' || lang === 'webmanifest' ? 'json' : (lang === 'js' || lang === 'ts' || lang === 'typescript' || lang === 'javascript') ? 'js' : '';
  if (!key) return esc(code);
  return tokenize(code, HL_RULES[key]);
}

/**
 * Very small markdown renderer tailored for AI chat output.
 * Code fences become rich .code-card blocks when codeActions = true.
 */
export function renderMarkdown(src, { codeActions = true } = {}) {
  const codeBlocks = [];
  let text = String(src ?? '').replace(/\r\n/g, '\n');

  // Fenced code blocks
  text = text.replace(/```([^\n`]*)\n?([\s\S]*?)(?:```|$)/g, (m, infoRaw, body) => {
    const info = infoRaw.trim();
    const parts = info.split(/\s+/).filter(Boolean);
    let lang = '';
    let path = '';
    for (const p of parts) {
      if (/^[\w-]+$/.test(p) && !lang && /^(html|htm|css|js|javascript|json|ts|typescript|md|markdown|svg|xml|bash|sh|text|txt)$/i.test(p)) lang = p.toLowerCase();
      else if (/[./]/.test(p) || /^[\w-]+\.[a-z0-9]+$/i.test(p)) path = p.replace(/^[`"']|[`"']$/g, '');
    }
    if (!lang && path) lang = ({ html: 'html', htm: 'html', css: 'css', js: 'js', mjs: 'js', json: 'json', md: 'md', svg: 'svg' })[path.split('.').pop()?.toLowerCase()] || '';
    const idx = codeBlocks.length;
    codeBlocks.push({ lang, path, code: body });
    return `\u0000CODEBLOCK${idx}\u0000`;
  });

  let html = esc(text);

  // Headings / emphasis / inline code / links
  html = html.replace(/^###\s+(.+)$/gm, '<h4>$1</h4>');
  html = html.replace(/^##\s+(.+)$/gm, '<h3>$1</h3>');
  html = html.replace(/^#\s+(.+)$/gm, '<h3>$1</h3>');
  html = html.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/`([^`\n]+)`/g, '<code class="inline-code">$1</code>');
  html = html.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  // Lists
  html = html.replace(/(?:^|\n)((?:[-*]\s+.+(?:\n|$))+)/g, (m, block) => {
    const items = block.trim().split('\n').map((l) => `<li>${l.replace(/^[-*]\s+/, '')}</li>`).join('');
    return `\n<ul>${items}</ul>\n`;
  });
  html = html.replace(/(?:^|\n)((?:\d+\.\s+.+(?:\n|$))+)/g, (m, block) => {
    const items = block.trim().split('\n').map((l) => `<li>${l.replace(/^\d+\.\s+/, '')}</li>`).join('');
    return `\n<ol>${items}</ol>\n`;
  });
  // Paragraphs
  html = html.split(/\n{2,}/).map((chunk) => {
    const t = chunk.trim();
    if (!t) return '';
    if (/^<(h[34]|ul|ol|div|pre)/.test(t) || /^\u0000CODEBLOCK\d+\u0000$/.test(t)) return t;
    return `<p>${t.replace(/\n/g, '<br>')}</p>`;
  }).join('');

  html = html.replace(/\u0000CODEBLOCK(\d+)\u0000/g, (m, n) => {
    const b = codeBlocks[Number(n)];
    const langLabel = b.lang || 'code';
    const highlight = highlightCode(b.code, b.lang);
    return `<div class="code-card" data-block="${n}">
      <div class="code-head">
        <span class="code-dot"></span><span class="code-lang">${esc(langLabel)}</span>
        ${b.path ? `<span class="code-path">${esc(b.path)}</span>` : ''}
        <span class="code-spacer"></span>
        <button class="code-btn code-copy" data-block="${n}" title="复制">${icon('content_copy')}<span>复制</span></button>
        ${codeActions ? `<button class="code-btn code-apply" data-block="${n}" title="应用到项目">${icon('save')}<span>应用</span></button>` : ''}
      </div>
      <pre class="code-pre"><code>${highlight}</code></pre>
    </div>`;
  });

  return { html, codeBlocks };
}

/** Attach delegated handlers for code cards inside a container. */
export function bindCodeCards(container, codeBlocks, onApply) {
  container.querySelectorAll('.code-copy').forEach((btn) => {
    if (btn.dataset.bound) return; btn.dataset.bound = '1';
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const b = codeBlocks[Number(btn.dataset.block)];
      if (b && await copyText(b.code)) toast('代码已复制', { type: 'success' });
    });
  });
  container.querySelectorAll('.code-apply').forEach((btn) => {
    if (btn.dataset.bound) return; btn.dataset.bound = '1';
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const b = codeBlocks[Number(btn.dataset.block)];
      if (b) onApply?.(b, btn);
    });
  });
}
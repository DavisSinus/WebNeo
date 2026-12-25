// WebNeo · preview builder, device simulation, console bridge & visual-editor runtime
// The preview document is assembled in-memory: local CSS/JS files are inlined so that
// relative links keep working inside a sandboxed iframe.
import { esc } from './ui.js';

/* ------------------------------ runtime scripts ------------------------------ */

// Injected into <head> of every preview: forwards console output & errors to the parent.
const RUNTIME_CONSOLE = `(function () {
  if (window.__webneoConsole) return; window.__webneoConsole = true;
  function fmt(a) {
    if (typeof a === 'string') return a;
    if (a instanceof Error) return a.stack || (a.name + ': ' + a.message);
    if (a === undefined) return 'undefined';
    if (a === null) return 'null';
    if (typeof a === 'function') return '[Function ' + (a.name || 'anonymous') + ']';
    if (a instanceof Element) return '<' + a.tagName.toLowerCase() + (a.id ? '#' + a.id : '') + '>';
    try { var s = JSON.stringify(a, function (k, v) { if (typeof v === 'function') return '[Function]'; if (v instanceof Node) return '<' + v.nodeName.toLowerCase() + '>'; return v; }); return s === undefined ? String(a) : s; }
    catch (e) { return String(a); }
  }
  function send(level, args) {
    try { parent.postMessage({ source: 'webneo-preview', kind: 'console', level: level, text: Array.prototype.map.call(args, fmt).join(' '), ts: Date.now() }, '*'); } catch (e) {}
  }
  var c = window.console || (window.console = {});
  ['log', 'info', 'warn', 'error', 'debug'].forEach(function (k) {
    var orig = c[k] ? c[k].bind(c) : function () {};
    c[k] = function () { send(k === 'debug' ? 'log' : k, arguments); try { orig.apply(null, arguments); } catch (e) {} };
  });
  window.addEventListener('error', function (e) {
    var msg = e.message || 'Script error';
    if (e.filename) { var f = String(e.filename).split('/').pop().split('?')[0]; msg += '  (' + f + ':' + e.lineno + ')'; }
    send('error', [msg]);
  });
  window.addEventListener('unhandledrejection', function (e) { send('error', ['Unhandled Rejection: ' + fmt(e.reason)]); });
  function ready() { try { parent.postMessage({ source: 'webneo-preview', kind: 'ready' }, '*'); } catch (e) {} }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();
})();`;

// Injected only in visual edit mode: element picking, overlay, DOM edit commands.
const RUNTIME_VISUAL = `(function () {
  if (window.__webneoVisual) return; window.__webneoVisual = true;

  var idMap = new WeakMap(), elMap = new Map(), nextId = 1;
  var selected = null;
  var boxEl = null, labelEl = null;
  var CONTAINER_TAGS = { DIV:1, SECTION:1, MAIN:1, HEADER:1, FOOTER:1, NAV:1, ASIDE:1, ARTICLE:1, UL:1, OL:1, FORM:1, BODY:1, FIGURE:1, DETAILS:1, BLOCKQUOTE:1 };
  var VOID_TAGS = { IMG:1, INPUT:1, BR:1, HR:1, META:1, LINK:1, SOURCE:1, EMBED:1, AREA:1, BASE:1, COL:1, TRACK:1, WBR:1 };

  function send(msg) { msg.source = 'webneo-visual'; try { parent.postMessage(msg, '*'); } catch (e) {} }
  function idOf(el) { var id = idMap.get(el); if (!id) { id = 'e' + (nextId++); idMap.set(el, id); elMap.set(id, el); } return id; }

  function cssPath(el) {
    var parts = [];
    while (el && el.nodeType === 1 && el !== document.documentElement) {
      var tag = el.tagName.toLowerCase();
      if (el.id) { parts.unshift(tag + '#' + el.id); break; }
      var idx = 1, sib = el;
      while ((sib = sib.previousElementSibling)) idx++;
      parts.unshift(tag + ':nth-child(' + idx + ')');
      el = el.parentElement;
    }
    return parts.join(' > ');
  }

  function describe(el) {
    var s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    var cls = (el.getAttribute('class') || '').trim().split(/\\s+/).filter(Boolean).slice(0, 2);
    if (cls.length) s += '.' + cls.join('.');
    return s;
  }

  function rgbToHex(v) {
    if (!v) return '';
    var m = String(v).match(/rgba?\\((\\d+)[,\\s]+(\\d+)[,\\s]+(\\d+)(?:[,\\s/]+([\\d.]+))?\\)/);
    if (!m) return /^#[0-9a-f]{3,8}$/i.test(v) ? v : '';
    var a = m[4] === undefined ? 1 : parseFloat(m[4]);
    if (a === 0) return '';
    function h(n) { var x = parseInt(n, 10).toString(16); return x.length < 2 ? '0' + x : x; }
    return '#' + h(m[1]) + h(m[2]) + h(m[3]);
  }

  function isContainer(el) {
    if (!el) return false;
    if (CONTAINER_TAGS[el.tagName]) return true;
    return el.children.length > 0 && ['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'A', 'BUTTON', 'SPAN', 'LABEL', 'LI'].indexOf(el.tagName) < 0;
  }

  function getInfo(el) {
    var cs = getComputedStyle(el);
    var attrs = {};
    for (var i = 0; i < el.attributes.length; i++) {
      var a = el.attributes[i];
      if (a.name.indexOf('data-webneo') === 0) continue;
      attrs[a.name] = a.value;
    }
    var directText = '';
    for (var j = 0; j < el.childNodes.length; j++) if (el.childNodes[j].nodeType === 3) directText += el.childNodes[j].textContent;
    var r = el.getBoundingClientRect();
    return {
      id: idOf(el),
      tag: el.tagName.toLowerCase(),
      path: cssPath(el),
      label: describe(el),
      attrs: attrs,
      text: el.children.length === 0 ? (el.textContent || '') : directText.trim(),
      hasChildren: el.children.length > 0,
      childCount: el.children.length,
      canEditText: (el.textContent || '').trim().length > 0 || el.children.length === 0,
      isContainer: isContainer(el),
      isBody: el === document.body,
      rect: { w: Math.round(r.width), h: Math.round(r.height) },
      styles: {
        color: rgbToHex(cs.color),
        backgroundColor: rgbToHex(cs.backgroundColor),
        fontSize: Math.round(parseFloat(cs.fontSize) * 10) / 10,
        fontWeight: cs.fontWeight,
        textAlign: cs.textAlign,
        borderRadius: Math.round(parseFloat(cs.borderTopLeftRadius) || 0),
        padding: Math.round(parseFloat(cs.paddingTop) || 0),
        margin: Math.round(parseFloat(cs.marginTop) || 0),
        gap: Math.round(parseFloat(cs.rowGap) || parseFloat(cs.columnGap) || 0),
        display: cs.display === 'inline-flex' ? 'flex' : cs.display === 'inline-block' ? 'inline-block' : cs.display,
        flexDirection: cs.flexDirection,
        justifyContent: cs.justifyContent,
        alignItems: cs.alignItems,
        lineHeight: cs.lineHeight,
        opacity: cs.opacity
      }
    };
  }

  function ensureOverlay() {
    if (boxEl) return;
    boxEl = document.createElement('div');
    boxEl.setAttribute('data-webneo-ui', '1');
    boxEl.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;border:2px solid #6c5ce7;background:rgba(108,92,231,.12);border-radius:4px;z-index:2147483646;display:none;box-sizing:border-box;box-shadow:0 0 0 1px rgba(255,255,255,.4) inset;';
    labelEl = document.createElement('div');
    labelEl.setAttribute('data-webneo-ui', '1');
    labelEl.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;background:#4f46e5;color:#fff;font:700 11px/1.7 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;padding:1px 7px;border-radius:6px 6px 6px 0;z-index:2147483647;display:none;white-space:nowrap;max-width:80vw;overflow:hidden;text-overflow:ellipsis;box-sizing:border-box;';
    document.documentElement.appendChild(boxEl);
    document.documentElement.appendChild(labelEl);
  }

  function updateOverlay() {
    if (!boxEl) return;
    if (!selected || !selected.isConnected) { boxEl.style.display = 'none'; labelEl.style.display = 'none'; return; }
    var r = selected.getBoundingClientRect();
    boxEl.style.display = 'block';
    boxEl.style.left = r.left + 'px'; boxEl.style.top = r.top + 'px';
    boxEl.style.width = Math.max(1, r.width) + 'px'; boxEl.style.height = Math.max(1, r.height) + 'px';
    labelEl.style.display = 'block';
    labelEl.textContent = describe(selected);
    var lw = Math.min(labelEl.scrollWidth || 80, window.innerWidth - 8);
    var top = r.top - 22;
    if (top < 2) top = r.top + 2;
    var left = Math.min(Math.max(2, r.left), Math.max(2, window.innerWidth - lw - 2));
    labelEl.style.left = left + 'px'; labelEl.style.top = top + 'px';
  }
  (function loop() { updateOverlay(); requestAnimationFrame(loop); })();

  var bodyTimer = null;
  function scheduleBody(reason) {
    clearTimeout(bodyTimer);
    bodyTimer = setTimeout(function () { send({ kind: 'body', html: cleanBodyHTML(), reason: reason || 'edit' }); }, 90);
  }

  function cleanBodyHTML() {
    var clone = document.body.cloneNode(true);
    var stale = clone.querySelectorAll('[data-webneo-ui]');
    for (var i = 0; i < stale.length; i++) stale[i].remove();
    var editable = clone.querySelectorAll('[contenteditable]');
    for (var j = 0; j < editable.length; j++) editable[j].removeAttribute('contenteditable');
    var all = clone.querySelectorAll('*');
    for (var k = 0; k < all.length; k++) {
      var n = all[k];
      if (n.tagName === 'STYLE' && n.hasAttribute('data-webneo-inline')) {
        var link = document.createElement('link');
        link.setAttribute('rel', 'stylesheet');
        link.setAttribute('href', n.getAttribute('data-webneo-inline'));
        n.parentNode.replaceChild(link, n);
      } else if (n.tagName === 'SCRIPT' && n.hasAttribute('data-webneo-inline')) {
        var s = document.createElement('script');
        var src = n.getAttribute('data-webneo-inline');
        s.setAttribute('src', src);
        if (n.getAttribute('type')) s.setAttribute('type', n.getAttribute('type'));
        n.parentNode.replaceChild(s, n);
      }
    }
    return clone.innerHTML;
  }

  function select(el, silent) {
    ensureOverlay();
    selected = el || null;
    updateOverlay();
    if (selected && !silent) send({ kind: 'select', info: getInfo(selected) });
  }

  function sendInfo(el) {
    if (el) send({ kind: 'select', info: getInfo(el) });
  }

  function afterStyleOrAttr(el, reselect) {
    updateOverlay();
    scheduleBody('edit');
    if (reselect) sendInfo(el);
  }

  // ---- Picking ----
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!(t instanceof Element)) return;
    if (t.closest('[data-webneo-ui]')) return;
    e.preventDefault();
    e.stopPropagation();
    select(t);
    setTimeout(function () { try { if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); } catch (err) {} }, 0);
  }, true);
  document.addEventListener('submit', function (e) { e.preventDefault(); e.stopPropagation(); }, true);
  document.addEventListener('auxclick', function (e) { e.preventDefault(); e.stopPropagation(); }, true);

  function insertHtml(el, html, position) {
    var tpl = document.createElement('template');
    tpl.innerHTML = String(html).trim();
    var node = tpl.content.firstElementChild;
    if (!node) return null;
    if (!el || el === document.body) { document.body.appendChild(node); return node; }
    if (position === 'inside' && isContainer(el)) { el.appendChild(node); return node; }
    if (el.parentNode) { el.parentNode.insertBefore(node, el.nextSibling); return node; }
    document.body.appendChild(node);
    return node;
  }

  window.addEventListener('message', function (e) {
    var m = e.data;
    if (!m || m.source !== 'webneo-parent') return;
    var el = m.id ? elMap.get(m.id) : selected;
    switch (m.cmd) {
      case 'select': if (el) select(el, true); break;
      case 'selectRoot': select(document.body); break;
      case 'parent': if (selected && selected.parentElement) select(selected.parentElement === document.documentElement ? document.body : selected.parentElement); break;
      case 'deselect': selected = null; updateOverlay(); break;
      case 'setStyle':
        if (!el) return;
        if (m.value === '' || m.value === null || m.value === undefined) el.style.removeProperty(m.prop); else el.style.setProperty(m.prop, m.value);
        afterStyleOrAttr(el, false);
        break;
      case 'setStyles':
        if (!el) return;
        for (var k in m.styles) { if (!m.styles[k]) el.style.removeProperty(k); else el.style.setProperty(k, m.styles[k]); }
        afterStyleOrAttr(el, false);
        break;
      case 'setText':
        if (!el || el === document.body) return;
        el.textContent = m.text;
        afterStyleOrAttr(el, true);
        break;
      case 'setAttr':
        if (!el) return;
        if (m.value === '' || m.value === null) el.removeAttribute(m.name); else el.setAttribute(m.name, m.value);
        afterStyleOrAttr(el, true);
        break;
      case 'removeAttr':
        if (!el) return;
        el.removeAttribute(m.name);
        afterStyleOrAttr(el, true);
        break;
      case 'insert': {
        var node = insertHtml(el, m.html, m.position || 'inside');
        if (node) { select(node); scheduleBody('structure'); sendInfo(node); }
        break;
      }
      case 'duplicate': {
        if (!el || el === document.body || !el.parentNode) return;
        var clone = el.cloneNode(true);
        el.parentNode.insertBefore(clone, el.nextSibling);
        select(clone); scheduleBody('structure'); sendInfo(clone);
        break;
      }
      case 'delete': {
        if (!el || el === document.body || !el.parentNode) return;
        var parent = el.parentElement || document.body;
        el.remove();
        select(parent); scheduleBody('structure'); sendInfo(parent);
        break;
      }
      case 'move': {
        if (!el || el === document.body) return;
        var sib = m.dir === 'up' ? el.previousElementSibling : el.nextElementSibling;
        if (!sib) return;
        var p = el.parentNode;
        if (m.dir === 'up') p.insertBefore(el, sib); else p.insertBefore(sib, el);
        select(el); scheduleBody('structure'); sendInfo(el);
        break;
      }
      case 'restore': {
        document.body.innerHTML = m.html;
        idMap = new WeakMap(); elMap = new Map(); selected = null;
        updateOverlay();
        send({ kind: 'restored' });
        send({ kind: 'body', html: cleanBodyHTML(), reason: 'restore' });
        break;
      }
      case 'getBody': send({ kind: 'body', html: cleanBodyHTML(), reason: 'request' }); break;
      case 'blur': try { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); } catch (err2) {} break;
    }
  });

  function announce() {
    send({ kind: 'visual-ready' });
    send({ kind: 'body', html: cleanBodyHTML(), reason: 'init' });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', announce); else setTimeout(announce, 0);
})();`;

export const RUNTIME_SOURCES = { console: RUNTIME_CONSOLE, visual: RUNTIME_VISUAL };

/* ------------------------------ project → preview HTML ------------------------------ */

function normalizeRef(ref) {
  if (!ref) return '';
  let r = String(ref).trim();
  r = r.replace(/^\.\//, '').replace(/^\/+/, '');
  r = r.split('#')[0].split('?')[0];
  try { r = decodeURIComponent(r); } catch { /* keep */ }
  return r;
}

function dirOf(path) {
  const p = String(path || '');
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

/**
 * Resolve an asset reference against the directory of the html that references it,
 * so entries nested in a subfolder (e.g. WebApp projects: native/index.html) can use
 * plain relative paths like "styles.css".
 */
function resolveRef(rawRef, baseDir = '') {
  if (!rawRef) return '';
  const ref = String(rawRef).trim();
  if (!ref || ref.startsWith('#')) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith('//')) return ref; // absolute / data: / remote
  const rel = normalizeRef(ref.replace(/^\/+/, ''));
  if (!rel) return '';
  if (!baseDir) return rel;
  const parts = baseDir.split('/').filter(Boolean);
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

/** Parse the entry HTML and inline local <link>/<script src> files from the project. */
export function buildDoc(project, htmlPath) {
  const files = project.files || {};
  const path = htmlPath && files[htmlPath] !== undefined ? htmlPath : (project.entry || 'index.html');
  const source = files[path] ?? '<!DOCTYPE html><html><head><meta charset="utf-8"><title>空页面</title></head><body></body></html>';
  const doc = new DOMParser().parseFromString(source, 'text/html');
  if (!doc.head) doc.documentElement.insertBefore(doc.createElement('head'), doc.body || null);
  // ensure charset so Chinese text renders even in srcdoc
  if (!doc.head.querySelector('meta[charset]')) {
    const meta = doc.createElement('meta');
    meta.setAttribute('charset', 'utf-8');
    doc.head.insertBefore(meta, doc.head.firstChild);
  }
  const baseDir = dirOf(path);
  const lookup = (raw) => {
    const direct = resolveRef(raw, baseDir);
    if (direct && files[direct] !== undefined) return direct;
    const rootRel = resolveRef(raw, '');
    return rootRel && files[rootRel] !== undefined ? rootRel : '';
  };
  doc.querySelectorAll('link[rel~="stylesheet"][href]').forEach((link) => {
    const ref = lookup(link.getAttribute('href'));
    if (ref && files[ref] !== undefined) {
      const style = doc.createElement('style');
      style.setAttribute('data-webneo-inline', ref);
      style.textContent = files[ref];
      link.replaceWith(style);
    }
  });
  doc.querySelectorAll('script[src]').forEach((script) => {
    const raw = script.getAttribute('src');
    const ref = lookup(raw);
    if (ref && files[ref] !== undefined) {
      const s = doc.createElement('script');
      s.setAttribute('data-webneo-inline', ref);
      if (script.getAttribute('type')) s.setAttribute('type', script.getAttribute('type'));
      s.textContent = files[ref];
      script.replaceWith(s);
    }
  });
  return { doc, path };
}

function appendRuntime(doc, source) {
  const s = doc.createElement('script');
  s.setAttribute('data-webneo-runtime', '1');
  s.textContent = source;
  doc.head.appendChild(s);
}

/* ------------------------------ device profiles (三端适配) ------------------------------ */

/**
 * 三端档案：尺寸 + UA + 浏览模式（视口 / 指针类型）。
 * 用于「三端适配效果」弹层：切到电脑时把 UA 和浏览模式一起切成桌面。
 */
export const DEVICE_PROFILES = {
  phone: {
    key: 'phone', label: '手机', w: 390, h: 844,
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    platform: 'iPhone', vendor: 'Apple Computer, Inc.', touch: 5, mobile: true,
    mode: 'mobile', modeLabel: '手机 UA · 移动视口',
  },
  tablet: {
    key: 'tablet', label: '平板', w: 768, h: 1024,
    ua: 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    platform: 'iPad', vendor: 'Apple Computer, Inc.', touch: 5, mobile: true,
    mode: 'tablet', modeLabel: '平板 UA · 768 视口',
  },
  desktop: {
    key: 'desktop', label: '电脑', w: 1280, h: 800,
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    platform: 'Win32', vendor: 'Google Inc.', touch: 0, mobile: false,
    mode: 'desktop', modeLabel: '电脑 UA · 桌面浏览模式',
  },
};

/** 注入到预览文档最前面的设备模拟脚本：UA / platform / touch / 指针媒体查询 + 设备标记。 */
function deviceRuntime(profile) {
  const p = JSON.stringify(profile).replace(/</g, '\\u003c');
  return `(function () {
  if (window.__webneoDevice) return; window.__webneoDevice = true;
  var p = ${p};
  try { document.documentElement.setAttribute('data-webneo-device', p.key); } catch (e) {}
  function spoof(obj, key, value) {
    try { Object.defineProperty(obj, key, { get: function () { return value; }, configurable: true }); } catch (e) {}
  }
  spoof(Navigator.prototype, 'userAgent', p.ua);
  spoof(Navigator.prototype, 'appVersion', String(p.ua).replace(/^Mozilla\\//, ''));
  spoof(Navigator.prototype, 'platform', p.platform);
  spoof(Navigator.prototype, 'vendor', p.vendor);
  spoof(Navigator.prototype, 'maxTouchPoints', p.touch);
  try { if (navigator.userAgentData) spoof(Navigator.prototype, 'userAgentData', { mobile: !!p.mobile, platform: p.platform === 'Win32' ? 'Windows' : p.label, brands: navigator.userAgentData.brands || [] }); } catch (e) {}
  try {
    var origMM = window.matchMedia ? window.matchMedia.bind(window) : null;
    if (origMM) {
      window.matchMedia = function (q) {
        var s = String(q || '').toLowerCase();
        var m = origMM(q);
        var mobile = !!p.mobile;
        var replace = null;
        if (/pointer\\s*:\\s*coarse/.test(s)) replace = mobile;
        else if (/pointer\\s*:\\s*fine/.test(s)) replace = !mobile;
        else if (/hover\\s*:\\s*none/.test(s)) replace = mobile;
        else if (/hover\\s*:\\s*hover/.test(s)) replace = !mobile;
        if (replace !== null) spoof(m, 'matches', replace);
        return m;
      };
    }
  } catch (e) {}
})();`;
}

/** Rewrite viewport + inject UA/browse-mode runtime for a device profile. */
function applyDeviceProfile(doc, profile) {
  if (!doc.head) doc.head = doc.documentElement.appendChild(doc.createElement('head'));
  // 浏览模式：手机 / 平板 / 电脑各自固定布局视口宽度（电脑 = 1280 桌面模式）
  doc.querySelectorAll('meta[name="viewport"]').forEach((m) => m.remove());
  const script = doc.createElement('script');
  script.setAttribute('data-webneo-device-runtime', profile.key);
  script.textContent = deviceRuntime(profile);
  doc.head.insertBefore(script, doc.head.firstChild);
  const meta = doc.createElement('meta');
  meta.setAttribute('name', 'viewport');
  meta.setAttribute('content', `width=${profile.w}, initial-scale=1`);
  meta.setAttribute('data-webneo-device-viewport', profile.key);
  doc.head.insertBefore(meta, script.nextSibling);
}

/**
 * Build the HTML string shown in preview iframes.
 * opts: { mode: 'preview'|'visual'|'export', htmlPath, transforms: [fn(html, ctx) => html], device: 'phone'|'tablet'|'desktop' }
 */
export function buildPreviewHtml(project, opts = {}) {
  const { doc } = buildDoc(project, opts.htmlPath);
  const mode = opts.mode || 'preview';
  if (opts.device && DEVICE_PROFILES[opts.device] && mode !== 'export' && mode !== 'visual') {
    applyDeviceProfile(doc, DEVICE_PROFILES[opts.device]);
  }
  if (mode !== 'export') {
    appendRuntime(doc, RUNTIME_CONSOLE);
    if (mode === 'visual') appendRuntime(doc, RUNTIME_VISUAL);
  }
  let html = '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
  if (mode !== 'visual' && Array.isArray(opts.transforms)) {
    for (const fn of opts.transforms) {
      try {
        const out = fn(html, { project, mode });
        if (typeof out === 'string') html = out;
      } catch (e) { console.warn('[WebNeo] preview transform failed:', e); }
    }
  }
  return html;
}

/** Inline all local assets into one self-contained HTML file (used by "export single HTML"). */
export function buildStandaloneHtml(project, htmlPath) {
  return buildPreviewHtml(project, { mode: 'export', htmlPath });
}

/** Write visual-edited body HTML back into the HTML source file (keeps head/scripts untouched). */
export function patchHtmlBody(sourceHtml, bodyInnerHtml) {
  const doc = new DOMParser().parseFromString(sourceHtml || '<!DOCTYPE html><html><head></head><body></body></html>', 'text/html');
  if (!doc.body) return sourceHtml;
  doc.body.innerHTML = bodyInnerHtml || '';
  const dt = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>` : '<!DOCTYPE html>';
  return dt + '\n' + doc.documentElement.outerHTML;
}

/* ------------------------------ device simulation ------------------------------ */

export const DEVICES = {
  phone: { key: 'phone', w: 390, h: 844, label: '手机', cls: 'is-phone' },
  tablet: { key: 'tablet', w: 768, h: 1024, label: '平板', cls: 'is-tablet' },
  desktop: { key: 'desktop', w: 1280, h: 800, label: '桌面', cls: 'is-desktop' },
};

/** Position & scale a device frame inside a stage. Returns actual width/height/scale. */
export function fitDevice(stageEl, wrapEl, device) {
  const sw = stageEl.clientWidth || 360;
  const sh = stageEl.clientHeight || 500;
  const chrome = wrapEl.querySelector('.device-chrome');
  let w, h, scale = 1;
  wrapEl.classList.remove('is-phone', 'is-tablet', 'is-desktop');
  wrapEl.classList.add(device.cls);
  if (device.key === 'desktop') {
    w = Math.max(300, sw - 20); h = Math.max(200, sh - 20);
  } else {
    w = device.w; h = device.h;
    scale = Math.min(1, (sw - 20) / w, (sh - 20) / h);
  }
  wrapEl.style.width = w + 'px';
  wrapEl.style.height = h + 'px';
  wrapEl.style.transform = `translate(-50%, -50%) scale(${scale})`;
  if (chrome) { chrome.style.width = w + 'px'; chrome.style.height = h + 'px'; }
  return { w, h, scale };
}

/* ------------------------------ preview host ------------------------------ */

export class PreviewHost {
  /**
   * @param {HTMLIFrameElement} iframe
   * @param {{ name?: string, onConsole?: Function, onReady?: Function, onBody?: Function }} opts
   */
  constructor(iframe, opts = {}) {
    this.iframe = iframe;
    this.name = opts.name || 'preview';
    this.onConsole = opts.onConsole;
    this.onReady = opts.onReady;
    this.onBody = opts.onBody;
    this.onVisualReady = opts.onVisualReady;
    this.onSelect = opts.onSelect;
    this.onRestored = opts.onRestored;
    this.logs = [];
    this._onMessage = this._handleMessage.bind(this);
    window.addEventListener('message', this._onMessage);
    this.loaded = false;
  }

  dispose() {
    window.removeEventListener('message', this._onMessage);
  }

  _handleMessage(e) {
    if (e.source !== this.iframe.contentWindow) return;
    const m = e.data;
    if (!m || typeof m !== 'object') return;
    if (m.source === 'webneo-preview') {
      if (m.kind === 'console') {
        this.logs.push({ level: m.level, text: m.text, ts: m.ts || Date.now() });
        if (this.logs.length > 300) this.logs.shift();
        this.onConsole?.(m.level, m.text, this.name);
      } else if (m.kind === 'ready') {
        this.loaded = true;
        this.onReady?.(this.name);
      }
    } else if (m.source === 'webneo-visual') {
      if (m.kind === 'select') this.onSelect?.(m.info);
      else if (m.kind === 'body') this.onBody?.(m.html, m.reason);
      else if (m.kind === 'visual-ready') this.onVisualReady?.();
      else if (m.kind === 'restored') this.onRestored?.();
    }
  }

  render(project, opts = {}) {
    const html = buildPreviewHtml(project, opts);
    this.logs = [];
    this.loaded = false;
    this.iframe.srcdoc = html;
    return html;
  }

  post(msg) {
    try { this.iframe.contentWindow?.postMessage({ source: 'webneo-parent', ...msg }, '*'); } catch { /* */ }
  }
}

/** Small helper for empty preview placeholder. */
export function emptyPreviewHtml(message = '这个项目还没有可预览的 HTML 文件') {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:-apple-system,"PingFang SC",sans-serif;background:#faf9ff;color:#6b6880}p{margin:0;font-size:14px;padding:0 20px;text-align:center}</style></head><body><p>${esc(message)}</p></body></html>`;
}
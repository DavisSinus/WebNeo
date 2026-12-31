// WebNeo · preview builder, device simulation, console bridge & visual-editor runtime
// The preview document is assembled in-memory: local CSS/JS files are inlined so that
// relative links keep working inside a sandboxed iframe.
import { esc } from './ui.js';
import { projectHasPhp, phpEntryFor, phpAutoEntry, runPhpProject } from './php.js';
import { instrumentPhpVisualProject } from './php-visual.js';

/* ------------------------------ runtime scripts ------------------------------ */

// Injected into <head> of every preview: forwards console output & errors to the parent.
const RUNTIME_CONSOLE = `(function () {
  if (window.__webneoConsole) return; window.__webneoConsole = true;
  // 预览 iframe 是 sandbox="allow-scripts"（不透明源）：localStorage / sessionStorage / cookie 会抛 SecurityError。
  // 给用户页面一个内存版 Storage 兜底，页面里的读写不会崩（刷新预览即清空；打包/导出后在真实环境仍是原生存储）。
  function memStorage() {
    var data = {}, keys = [];
    var api = {
      getItem: function (k) { k = String(k); return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
      setItem: function (k, v) { k = String(k); data[k] = String(v); if (keys.indexOf(k) < 0) keys.push(k); },
      removeItem: function (k) { k = String(k); delete data[k]; var i = keys.indexOf(k); if (i >= 0) keys.splice(i, 1); },
      clear: function () { data = {}; keys = []; },
      key: function (i) { return keys[i] === undefined ? null : keys[i]; }
    };
    Object.defineProperty(api, 'length', { get: function () { return keys.length; } });
    return api;
  }
  function patchStorage(name) {
    var broken = false;
    try { var t = window[name]; if (t) t.getItem('__webneo_probe__'); } catch (e) { broken = true; }
    if (!broken) return;
    try { Object.defineProperty(window, name, { value: memStorage(), configurable: true }); } catch (e) {}
  }
  patchStorage('localStorage');
  patchStorage('sessionStorage');
  try { void document.cookie; } catch (e) {
    try { Object.defineProperty(document, 'cookie', { get: function () { return ''; }, set: function () {}, configurable: true }); } catch (e2) {}
  }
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

// Injected into every non-export preview: reject navigation to the app shell (https://webneo.local/).
const RUNTIME_NAV_GUARD = `(function () {
  if (window.__webneoNavGuard) return; window.__webneoNavGuard = true;
  function send(url) { try { parent.postMessage({ source: 'webneo-preview', kind: 'blocked-nav', url: String(url) }, '*'); } catch (e) {} }
  function blocked(u) { return !!(u && u.host === 'webneo.local'); }
  function checkLink(e) {
    if (e.defaultPrevented) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    if (a.target === '_blank' || a.hasAttribute('download')) return;
    var href = a.getAttribute('href') || '';
    if (!href || href.charAt(0) === '#' || /^(mailto|tel|javascript|blob|data):/i.test(href)) return;
    var u; try { u = new URL(href, document.baseURI || location.href); } catch (err) { return; }
    if (!blocked(u)) return;
    e.preventDefault(); e.stopPropagation();
    send(u.href);
  }
  document.addEventListener('click', checkLink, true);
  document.addEventListener('submit', function (e) {
    if (e.defaultPrevented) return;
    var f = e.target;
    if (!f || f.tagName !== 'FORM') return;
    var action = f.getAttribute('action') || '';
    var u; try { u = new URL(action || document.baseURI, document.baseURI || location.href); } catch (err) { return; }
    if (!blocked(u)) return;
    e.preventDefault(); e.stopPropagation();
    send(u.href);
  }, true);
})();`;

// Injected only in visual edit mode: element picking, overlay, DOM edit commands.
const RUNTIME_VISUAL = `(function () {
  if (window.__webneoVisual) return; window.__webneoVisual = true;

  var idMap = new WeakMap(), elMap = new Map(), nextId = 1;
  var selected = null;
  var boxEl = null, labelEl = null;
  var CONTAINER_TAGS = { DIV:1, SECTION:1, MAIN:1, HEADER:1, FOOTER:1, NAV:1, ASIDE:1, ARTICLE:1, UL:1, OL:1, FORM:1, BODY:1, FIGURE:1, DETAILS:1, BLOCKQUOTE:1 };
  var VOID_TAGS = { IMG:1, INPUT:1, BR:1, HR:1, META:1, LINK:1, SOURCE:1, EMBED:1, AREA:1, BASE:1, COL:1, TRACK:1, WBR:1 };
  var PHP_MODE = !!window.__WEBNEO_PHP__;
  function isLocked(el) {
    return PHP_MODE && !!el && el !== document.body && !el.hasAttribute('data-webneo-phpsrc');
  }
  function phpNotice(text) { send({ kind: 'notice', text: text }); }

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
    ['src', 'srcset', 'poster', 'style', 'href'].forEach(function (attr) {
      var orig = el.getAttribute('data-webneo-orig-' + attr);
      if (orig !== null) attrs[attr] = orig;
    });
    var cleanStyle = el.getAttribute('data-webneo-clean-style');
    if (cleanStyle !== null) attrs.style = cleanStyle;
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
      php: PHP_MODE,
      locked: isLocked(el) || (PHP_MODE && el === document.body),
      rect: { w: Math.round(r.width), h: Math.round(r.height) },
      styles: (function () {
        function px(v) { var n = parseFloat(v); return isNaN(n) ? 0 : Math.round(n * 10) / 10; }
        function optPx(v) { var n = parseFloat(v); return (isNaN(n) || v === 'auto' || v === 'none' || v === 'normal') ? '' : Math.round(n * 10) / 10; }
        return {
          color: rgbToHex(cs.color),
          backgroundColor: rgbToHex(cs.backgroundColor),
          fontSize: px(cs.fontSize),
          fontWeight: cs.fontWeight,
          textAlign: cs.textAlign,
          lineHeight: optPx(cs.lineHeight),
          letterSpacing: optPx(cs.letterSpacing),
          width: optPx(cs.width),
          height: optPx(cs.height),
          minWidth: optPx(cs.minWidth),
          minHeight: optPx(cs.minHeight),
          maxWidth: optPx(cs.maxWidth),
          maxHeight: optPx(cs.maxHeight),
          paddingTop: px(cs.paddingTop),
          paddingRight: px(cs.paddingRight),
          paddingBottom: px(cs.paddingBottom),
          paddingLeft: px(cs.paddingLeft),
          marginTop: px(cs.marginTop),
          marginRight: px(cs.marginRight),
          marginBottom: px(cs.marginBottom),
          marginLeft: px(cs.marginLeft),
          borderRadius: Math.round(parseFloat(cs.borderTopLeftRadius) || 0),
          borderWidth: px(cs.borderTopWidth),
          borderStyle: cs.borderTopStyle,
          borderColor: rgbToHex(cs.borderTopColor),
          gap: Math.round(parseFloat(cs.rowGap) || parseFloat(cs.columnGap) || 0),
          display: cs.display === 'inline-flex' ? 'flex' : cs.display === 'inline-block' ? 'inline-block' : cs.display,
          flexDirection: cs.flexDirection,
          justifyContent: cs.justifyContent,
          alignItems: cs.alignItems,
          position: cs.position,
          top: optPx(cs.top),
          right: optPx(cs.right),
          bottom: optPx(cs.bottom),
          left: optPx(cs.left),
          opacity: Math.round((parseFloat(cs.opacity) || 0) * 100) / 100
        };
      })()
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

  // Inline style edits are tracked twice: the live style attribute keeps rewritten data: URLs so the
  // visual preview stays rendered, while data-webneo-clean-style keeps the original relative URLs
  // (with edits applied) for saving back to source. Never copy the original style onto the live element.
  function applyStyleChanges(el, changes) {
    var clean = el.getAttribute('data-webneo-clean-style');
    if (clean === null) clean = el.getAttribute('data-webneo-orig-style');
    if (clean !== null) {
      var tmp = (document.implementation.createHTMLDocument('')).createElement('div');
      if (clean) tmp.setAttribute('style', clean);
      for (var k in changes) {
        if (changes[k] === '' || changes[k] === null || changes[k] === undefined) tmp.style.removeProperty(k);
        else tmp.style.setProperty(k, changes[k]);
      }
      el.setAttribute('data-webneo-clean-style', tmp.getAttribute('style') || '');
    }
    for (var k2 in changes) {
      if (changes[k2] === '' || changes[k2] === null || changes[k2] === undefined) el.style.removeProperty(k2);
      else el.style.setProperty(k2, changes[k2]);
    }
  }

  function cleanBodyHTML() {
    // Clone into a document with no browsing context: assigning original relative URLs (img src,
    // inline style backgrounds, SVG use href) there never fires network requests or console errors.
    var clone = document.implementation.createHTMLDocument('').importNode(document.body, true);
    var stale = clone.querySelectorAll('[data-webneo-ui]');
    for (var i = 0; i < stale.length; i++) stale[i].remove();
    var styled = clone.querySelectorAll('[data-webneo-clean-style], [data-webneo-orig-style]');
    for (var sti = 0; sti < styled.length; sti++) {
      var sEl = styled[sti];
      var cleanSt = sEl.getAttribute('data-webneo-clean-style');
      if (cleanSt === null) cleanSt = sEl.getAttribute('data-webneo-orig-style');
      sEl.removeAttribute('data-webneo-clean-style');
      sEl.removeAttribute('data-webneo-orig-style');
      if (cleanSt) sEl.setAttribute('style', cleanSt); else sEl.removeAttribute('style');
    }
    // Preview rewrites local assets / inline CSS to data: URLs; restore original paths before saving HTML.
    var origAttrs = [['src', 'src'], ['srcset', 'srcset'], ['poster', 'poster'], ['href', 'href'], ['xlinkhref', 'xlink:href'], ['data', 'data']];
    for (var oi = 0; oi < origAttrs.length; oi++) {
      var attr = origAttrs[oi][0], realAttr = origAttrs[oi][1];
      var marked = clone.querySelectorAll('[data-webneo-orig-' + attr + ']');
      for (var mi = 0; mi < marked.length; mi++) {
        var mEl = marked[mi];
        mEl.setAttribute(realAttr, mEl.getAttribute('data-webneo-orig-' + attr));
        mEl.removeAttribute('data-webneo-orig-' + attr);
      }
    }
    var cssBlocks = clone.querySelectorAll('style[data-webneo-orig-css]');
    for (var si = 0; si < cssBlocks.length; si++) {
      cssBlocks[si].textContent = cssBlocks[si].getAttribute('data-webneo-orig-css');
      cssBlocks[si].removeAttribute('data-webneo-orig-css');
    }
    var sprites = clone.querySelectorAll('[data-webneo-sprite]');
    for (var spi = 0; spi < sprites.length; spi++) sprites[spi].remove();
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
    // 点到页面空白处（body / html 本体）→ 取消选中，通知父页面收起对象调整台
    if (t === document.body || t === document.documentElement) {
      select(null);
      send({ kind: 'deselect' });
      return;
    }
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
      case 'setStyle': {
        if (!el) return;
        if (isLocked(el) || (PHP_MODE && el === document.body)) { phpNotice('该元素由 PHP 动态输出，无法写回源码；请选择页面中的静态 HTML 元素'); return; }
        var one = {}; one[m.prop] = m.value;
        applyStyleChanges(el, one);
        afterStyleOrAttr(el, false);
        break;
      }
      case 'setStyles':
        if (!el) return;
        if (isLocked(el) || (PHP_MODE && el === document.body)) { phpNotice('该元素由 PHP 动态输出，无法写回源码；请选择页面中的静态 HTML 元素'); return; }
        applyStyleChanges(el, m.styles || {});
        afterStyleOrAttr(el, false);
        break;
      case 'setText':
        if (!el || el === document.body) return;
        if (isLocked(el)) { phpNotice('该元素由 PHP 动态输出，无法写回源码；请选择页面中的静态 HTML 元素'); return; }
        el.textContent = m.text;
        afterStyleOrAttr(el, true);
        break;
      case 'setAttr':
        if (!el) return;
        if (isLocked(el) || (PHP_MODE && el === document.body)) { phpNotice('该元素由 PHP 动态输出，无法写回源码；请选择页面中的静态 HTML 元素'); return; }
        if (m.value === '' || m.value === null) el.removeAttribute(m.name); else el.setAttribute(m.name, m.value);
        el.removeAttribute('data-webneo-orig-' + m.name);
        afterStyleOrAttr(el, true);
        break;
      case 'removeAttr':
        if (!el) return;
        if (isLocked(el) || (PHP_MODE && el === document.body)) { phpNotice('该元素由 PHP 动态输出，无法写回源码；请选择页面中的静态 HTML 元素'); return; }
        el.removeAttribute(m.name);
        afterStyleOrAttr(el, true);
        break;
      case 'insert': {
        if (PHP_MODE) { phpNotice('PHP 页面暂不支持新增/删除/移动元素，支持修改样式、文字与属性'); return; }
        var node = insertHtml(el, m.html, m.position || 'inside');
        if (node) { select(node); scheduleBody('structure'); sendInfo(node); }
        break;
      }
      case 'duplicate': {
        if (PHP_MODE) { phpNotice('PHP 页面暂不支持新增/删除/移动元素，支持修改样式、文字与属性'); return; }
        if (!el || el === document.body || !el.parentNode) return;
        var clone = el.cloneNode(true);
        el.parentNode.insertBefore(clone, el.nextSibling);
        select(clone); scheduleBody('structure'); sendInfo(clone);
        break;
      }
      case 'delete': {
        if (PHP_MODE) { phpNotice('PHP 页面暂不支持新增/删除/移动元素，支持修改样式、文字与属性'); return; }
        if (!el || el === document.body || !el.parentNode) return;
        var parent = el.parentElement || document.body;
        el.remove();
        select(parent); scheduleBody('structure'); sendInfo(parent);
        break;
      }
      case 'move': {
        if (PHP_MODE) { phpNotice('PHP 页面暂不支持新增/删除/移动元素，支持修改样式、文字与属性'); return; }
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

// Injected into PHP previews: same-project links and form submits are routed back to the parent,
// which executes the target .php script in the PHP runtime and re-renders the iframe.
function phpNavRuntime(currentPath) {
  const cur = JSON.stringify(String(currentPath || ''));
  return `(function () {
  if (window.__webneoPhpNav) return; window.__webneoPhpNav = true;
  var current = ${cur} || 'index.php';
  function send(msg) { try { parent.postMessage(Object.assign({ source: 'webneo-preview' }, msg), '*'); } catch (e) {} }
  function scrollToEl(el) {
    if (!el) return;
    try {
      // Only scroll this iframe's own viewport. target.scrollIntoView() also scrolls overflow:hidden
      // ancestors in the WebNeo shell (e.g. #view-preview), which slid the hidden console panel into view.
      var html = document.documentElement;
      var body = document.body;
      var rootStyle = getComputedStyle(html);
      var top = el.getBoundingClientRect().top + (window.pageYOffset || html.scrollTop || (body && body.scrollTop) || 0);
      var pad = parseFloat(rootStyle.scrollPaddingTop) || 0;
      var margin = parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
      var y = Math.max(0, Math.round(top - pad - margin));
      var smooth = rootStyle.scrollBehavior === 'smooth';
      try { window.scrollTo({ top: y, behavior: smooth ? 'smooth' : 'auto' }); }
      catch (e2) { window.scrollTo(0, y); }
    } catch (e) {}
  }
  function resolve(href) {
    try {
      var u = new URL(String(href), 'https://webneo.local/' + current.replace(/^\\/+/, ''));
      if (u.host !== 'webneo.local') return { external: u.href };
      return { url: u.pathname + u.search };
    } catch (e) { return null; }
  }
  window.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href], area[href]') : null;
    if (!a) return;
    if (a.hasAttribute('download')) return;
    var href = a.getAttribute('href') || '';
    if (!href) { e.preventDefault(); e.stopPropagation(); try { window.scrollTo(0, 0); } catch (err) {} return; }
    if (href.charAt(0) === '#') {
      // 同页锚点必须自己滚动：srcdoc 里默认的 #hash 会按父页面 URL 解析，导致预览被导航到 app 壳
      e.preventDefault(); e.stopPropagation();
      var rawId = href.slice(1), id = rawId;
      try { id = decodeURIComponent(rawId); } catch (err) {}
      if (!id) { try { window.scrollTo(0, 0); } catch (err) {} return; }
      var target = document.getElementById(id) || document.getElementsByName(id)[0];
      scrollToEl(target);
      return;
    }
    if (/^(mailto|tel|javascript|blob|data):/i.test(href)) return;
    var r = resolve(href);
    if (!r) return;
    e.preventDefault();
    if (r.external) { send({ kind: 'php-external', url: r.external }); return; }
    send({ kind: 'php-request', method: 'GET', url: r.url });
  });
  window.addEventListener('submit', function (e) {
    if (e.defaultPrevented) return;
    var form = e.target;
    if (!form || form.tagName !== 'FORM') return;
    e.preventDefault();
    var method = String(form.getAttribute('method') || 'GET').toUpperCase();
    var action = form.getAttribute('action') || '';
    var r = resolve(action || current);
    if (!r || r.external) { send({ kind: 'php-external', url: r && r.external ? r.external : action }); return; }
    var body = {};
    try {
      var fd = new FormData(form);
      fd.forEach(function (v, k) {
        if (typeof v !== 'string') return;
        if (k.indexOf('[]') > -1) { var key = k.slice(0, -2); if (!Array.isArray(body[key])) body[key] = []; body[key].push(v); return; }
        if (k in body) { if (!Array.isArray(body[k])) body[k] = [body[k]]; body[k].push(v); } else body[k] = v;
      });
    } catch (err) {}
    var url = r.url;
    if (method === 'GET') {
      var qs = Object.keys(body).map(function (k) {
        var v = body[k];
        if (Array.isArray(v)) return v.map(function (x) { return encodeURIComponent(k + '[]') + '=' + encodeURIComponent(x); }).join('&');
        return encodeURIComponent(k) + '=' + encodeURIComponent(v);
      }).join('&');
      if (qs) url += (url.indexOf('?') >= 0 ? '&' : '?') + qs;
      body = {};
    }
    send({ kind: 'php-request', method: method, url: url, body: body });
  });
})();`;
}

// Injected into plain HTML previews: same-project page links and form submits are routed
// back to the parent, which rebuilds the preview from the target HTML file. Without this,
// a sandboxed srcdoc iframe resolves `page2.html` against the app shell origin and leaves the preview.
function staticNavRuntime(currentPath, search = '', hash = '') {
  const cur = JSON.stringify(String(currentPath || 'index.html').replace(/^\/+/, ''));
  const q = JSON.stringify(String(search || ''));
  const h = JSON.stringify(String(hash || ''));
  return `(function () {
  if (window.__webneoStaticNav) return; window.__webneoStaticNav = true;
  var current = ${cur} || 'index.html';
  var pageSearch = ${q} || '';
  var pageHash = ${h} || '';
  window.__webneoPage = { path: current, search: pageSearch, hash: pageHash, query: pageSearch.replace(/^\\?/, '') };
  function send(msg) { try { parent.postMessage(Object.assign({ source: 'webneo-preview' }, msg), '*'); } catch (e) {} }
  function scrollToEl(el) {
    if (!el) return;
    try {
      // Only scroll this iframe's own viewport. target.scrollIntoView() also scrolls overflow:hidden
      // ancestors in the WebNeo shell (e.g. #view-preview), which slid the hidden console panel into view.
      var html = document.documentElement;
      var body = document.body;
      var rootStyle = getComputedStyle(html);
      var top = el.getBoundingClientRect().top + (window.pageYOffset || html.scrollTop || (body && body.scrollTop) || 0);
      var pad = parseFloat(rootStyle.scrollPaddingTop) || 0;
      var margin = parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
      var y = Math.max(0, Math.round(top - pad - margin));
      var smooth = rootStyle.scrollBehavior === 'smooth';
      try { window.scrollTo({ top: y, behavior: smooth ? 'smooth' : 'auto' }); }
      catch (e2) { window.scrollTo(0, y); }
    } catch (e) {}
  }
  function resolve(href) {
    var base = 'https://webneo.local/' + current.split('/').map(encodeURIComponent).join('/');
    try {
      var rawHref = String(href);
      var u = new URL(rawHref, base);
      if (u.host !== 'webneo.local' || /^(?:https?:)?\\/\\//i.test(rawHref)) return { external: u.href };
      var path = u.pathname.replace(/^\\/+/, '');
      try { path = decodeURIComponent(path); } catch (e) {}
      if (!path) path = current;
      return { path: path, search: u.search || '', hash: u.hash || '' };
    } catch (e) { return null; }
  }
  function formBody(form) {
    var body = {};
    try {
      var fd = new FormData(form);
      fd.forEach(function (v, k) {
        if (typeof v !== 'string') return;
        if (k.indexOf('[]') > -1) { var key = k.slice(0, -2); if (!Array.isArray(body[key])) body[key] = []; body[key].push(v); return; }
        if (k in body) { if (!Array.isArray(body[k])) body[k] = [body[k]]; body[k].push(v); } else body[k] = v;
      });
    } catch (err) {}
    return body;
  }
  function toQuery(body) {
    var parts = [];
    Object.keys(body).forEach(function (k) {
      var v = body[k];
      if (Array.isArray(v)) v.forEach(function (x) { parts.push(encodeURIComponent(k + '[]') + '=' + encodeURIComponent(x)); });
      else parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
    });
    return parts.join('&');
  }
  window.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href], area[href]') : null;
    if (!a) return;
    if (a.hasAttribute('download')) return;
    var href = a.getAttribute('href') || '';
    if (!href) { e.preventDefault(); e.stopPropagation(); try { window.scrollTo(0, 0); } catch (err) {} return; }
    if (href.charAt(0) === '#') {
      // 同页锚点必须自己滚动：srcdoc 里默认的 #hash 会按父页面 URL 解析，导致预览被导航到 app 壳
      e.preventDefault(); e.stopPropagation();
      var rawId = href.slice(1), id = rawId;
      try { id = decodeURIComponent(rawId); } catch (err) {}
      pageHash = href;
      if (window.__webneoPage) window.__webneoPage.hash = href;
      if (!id) { try { window.scrollTo(0, 0); } catch (err) {} return; }
      var target = document.getElementById(id) || document.getElementsByName(id)[0];
      scrollToEl(target);
      return;
    }
    if (/^(mailto|tel|javascript|blob|data):/i.test(href)) return;
    var r = resolve(href);
    if (!r) return;
    e.preventDefault(); e.stopPropagation();
    if (r.external) { send({ kind: 'external-link', url: r.external }); return; }
    send({ kind: 'static-request', method: 'GET', url: r.path + r.search + r.hash, path: r.path, search: r.search, hash: r.hash });
  });
  window.addEventListener('submit', function (e) {
    if (e.defaultPrevented) return;
    var f = e.target;
    if (!f || f.tagName !== 'FORM') return;
    if (f.target === '_blank') return;
    var method = String(f.getAttribute('method') || 'GET').toUpperCase();
    var action = f.getAttribute('action') || '';
    var r = resolve(action || current);
    if (!r) return;
    e.preventDefault(); e.stopPropagation();
    if (r.external) { send({ kind: 'blocked-nav', url: r.external }); return; }
    var body = formBody(f);
    if (method === 'GET') {
      var qs = toQuery(body);
      send({ kind: 'static-request', method: 'GET', url: r.path + (qs ? '?' + qs : '') + r.hash, path: r.path, search: qs ? '?' + qs : '', hash: r.hash });
    } else {
      // 纯静态预览没有后端：POST 仍打开 action 指向的页面（不伪造服务端处理结果）
      send({ kind: 'static-request', method: method, url: r.path + r.search + r.hash, path: r.path, search: r.search, hash: r.hash, body: body });
    }
  });
  function scrollHash() {
    if (!pageHash || pageHash === '#') return;
    var id = pageHash.slice(1);
    try { id = decodeURIComponent(id); } catch (e) {}
    var el = document.getElementById(id) || document.getElementsByName(id)[0];
    scrollToEl(el);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(scrollHash, 40); });
  else setTimeout(scrollHash, 40);
})();`;
}

function phpRuntimeErrorHtml(title, detail) {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>
html,body{height:100%}body{margin:0;display:grid;place-items:center;background:#faf9ff;color:#49454f;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
.box{max-width:560px;padding:22px 20px;text-align:center}.ic{font-size:38px;color:#1E8FFF;margin-bottom:8px;font-weight:700}
h1{margin:0 0 8px;font-size:17px}p{margin:0 0 10px;font-size:13.5px;line-height:1.6;color:#6b6880}
pre{text-align:left;margin:0;padding:10px 12px;border-radius:10px;background:#f1f0f8;color:#6b1f1f;font-size:12px;line-height:1.55;white-space:pre-wrap;word-break:break-all;max-height:180px;overflow:auto}
</style></head><body><div class="box"><div class="ic">PHP</div><h1>${esc(title)}</h1><p>${esc(detail).split('\n').map((l) => esc(l)).join('<br>')}</p></div></body></html>`;
}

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
 * Resolve an asset reference against the directory of the referencing file,
 * so entries nested in a subfolder (e.g. WebApp projects: native/index.html) can use
 * plain relative paths like "styles.css" or "../img/logo.png". Query strings and
 * fragments (?v=2 / #icon) are stripped here; callers that need a fragment parse it first.
 */
function resolveRef(rawRef, baseDir = '') {
  if (!rawRef) return '';
  let ref = String(rawRef).trim();
  if (!ref || ref.startsWith('#')) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith('//')) return ref; // absolute / data: / remote
  const cut = ref.search(/[?#]/);
  if (cut >= 0) ref = ref.slice(0, cut);
  try { ref = decodeURIComponent(ref); } catch { /* keep raw */ }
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

const IMAGE_MIME = {
  png: 'image/png', apng: 'image/apng', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg',
  webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', avif: 'image/avif', ico: 'image/x-icon', svg: 'image/svg+xml',
};
const ASSET_MIME = {
  ...IMAGE_MIME,
  woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
};
const IMAGE_EXT_RE = /\.(png|apng|jpe?g|jfif|webp|gif|bmp|avif|ico|svg)(?:[?#].*)?$/i;

/** Extension first: some Android pickers report every image as image/jpeg. */
function mimeForPath(path, fallback = '') {
  const ext = String(path || '').split('.').pop().toLowerCase();
  if (ASSET_MIME[ext]) return ASSET_MIME[ext];
  if (fallback && /^(?:image|font|audio|video)\//i.test(fallback)) return fallback;
  return fallback || 'application/octet-stream';
}

function isLocalRef(ref) {
  return !!ref && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(String(ref).trim());
}

/** Resolve a local asset (image / svg / font / media) to a data: URL from binaries or text files. */
function lookupLocalAsset(project, rawRef, baseDir = '') {
  if (!isLocalRef(rawRef)) return null;
  const files = project.files || {};
  const bins = project.binaries || {};
  const tryPath = (p) => {
    if (!p) return null;
    if (/^data:/i.test(p)) {
      const m = p.match(/^data:([^;,]+)/i);
      return { url: p, mime: m ? m[1] : '' };
    }
    if (Object.prototype.hasOwnProperty.call(files, p)) {
      const text = String(files[p] ?? '');
      if (/^data:image\//i.test(text.trim())) {
        const data = text.trim();
        const m = data.match(/^data:([^;,]+)/i);
        return { url: data, mime: m ? m[1] : 'image/png' };
      }
      if (/\.svg$/i.test(p)) {
        return { url: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text), mime: 'image/svg+xml' };
      }
    }
    const rec = bins[p];
    if (rec && rec.b64 !== undefined) {
      const mime = mimeForPath(p, rec.mime);
      return { url: `data:${mime};base64,${rec.b64}`, mime };
    }
    return null;
  };
  const direct = resolveRef(rawRef, baseDir);
  const hit = tryPath(direct);
  if (hit) return hit;
  const rootRel = resolveRef(rawRef, '');
  return tryPath(rootRel);
}

function lookupImageAsset(project, rawRef, baseDir = '') {
  const hit = lookupLocalAsset(project, rawRef, baseDir);
  if (!hit) return null;
  if (/^image\//i.test(hit.mime || '') || /^data:image\//i.test(hit.url)) return hit;
  return null;
}

function rewriteSrcset(raw, project, baseDir) {
  let changed = false;
  const out = String(raw || '').split(',').map((part) => {
    const m = part.trim().match(/^(\S+)(\s+.*)?$/);
    if (!m) return part;
    const hit = lookupImageAsset(project, m[1], baseDir);
    if (!hit) return part;
    changed = true;
    return hit.url + (m[2] || '');
  }).join(', ');
  return changed ? out : '';
}

function rewriteCssAssetUrls(cssText, project, baseDir = '') {
  return String(cssText || '').replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (whole, quote, ref) => {
    const hit = lookupLocalAsset(project, ref, baseDir);
    return hit ? `url("${hit.url}")` : whole;
  });
}

/** Expand local @import rules (media queries preserved), then rewrite every url(...) to data: URLs. */
function rewriteCssText(cssText, project, baseDir = '', seen = new Set()) {
  const files = project.files || {};
  const importRe = /@import\s+(?:url\(\s*)?(['"]?)([^'")\s;]+)\1\s*\)?([^;]*);/gi;
  const expanded = String(cssText || '').replace(importRe, (whole, q, ref, media) => {
    if (!isLocalRef(ref)) return whole;
    const p = resolveRef(ref, baseDir);
    if (!p || seen.has(p) || !Object.prototype.hasOwnProperty.call(files, p)) return whole;
    const nextSeen = new Set(seen); nextSeen.add(p);
    const inner = rewriteCssText(files[p], project, dirOf(p), nextSeen);
    const tail = String(media || '').trim();
    return tail && !tail.startsWith('layer') && !tail.startsWith('supports')
      ? `\n@media ${tail} { ${inner} }\n`
      : `\n${inner}\n`;
  });
  return rewriteCssAssetUrls(expanded, project, baseDir);
}

function markOrig(el, attr, value) {
  const key = 'data-webneo-orig-' + attr.replace(':', '');
  if (el.getAttribute(key) === null) el.setAttribute(key, el.getAttribute(attr) || '');
  el.setAttribute(attr, value);
}

/**
 * Inline `<symbol>` definitions referenced by `<use href="icons.svg#name">` so SVG icon
 * sprites work inside the srcdoc preview (relative sprite URLs do not resolve there).
 */
function inlineSvgUses(doc, project, baseDir = '') {
  const files = project.files || {};
  const XLINK = 'http://www.w3.org/1999/xlink';
  const uses = [...doc.querySelectorAll('use')];
  if (!uses.length) return;
  let host = null;
  const injected = new Set();
  const existingIds = () => new Set([...doc.querySelectorAll('[id]')].map((el) => el.getAttribute('id')));
  let ids = existingIds();
  for (const use of uses) {
    const raw = use.getAttribute('href') || use.getAttribute('xlink:href') || use.getAttributeNS(XLINK, 'href') || '';
    const hashAt = raw.indexOf('#');
    if (hashAt <= 0) continue;                               // local same-document #id or no fragment
    const fileRef = raw.slice(0, hashAt);
    let id = raw.slice(hashAt + 1);
    try { id = decodeURIComponent(id); } catch { /* keep */ }
    if (!id || !isLocalRef(fileRef)) continue;
    const p = resolveRef(fileRef, baseDir);
    if (!p || !/\.svg$/i.test(p) || typeof files[p] !== 'string') continue;
    if (!injected.has(id) && !ids.has(id)) {
      let parsed = null;
      try { parsed = new DOMParser().parseFromString(files[p], 'image/svg+xml'); } catch { parsed = null; }
      if (!parsed || parsed.querySelector('parsererror')) continue;
      const target = [...parsed.querySelectorAll('[id]')].find((el) => el.getAttribute('id') === id);
      if (!target) continue;
      const tag = target.tagName.toLowerCase();
      if (tag !== 'symbol' && tag !== 'g' && tag !== 'defs') continue;
      if (!host) {
        host = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
        host.setAttribute('data-webneo-sprite', '1');
        host.setAttribute('aria-hidden', 'true');
        host.setAttribute('style', 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none');
        (doc.body || doc.documentElement).appendChild(host);
      }
      host.appendChild(doc.importNode(target, true));
      injected.add(id);
      ids = existingIds();
    }
    if (!injected.has(id) && !ids.has(id)) continue;
    if (use.hasAttribute('href')) markOrig(use, 'href', '#' + id);
    if (use.hasAttribute('xlink:href') || use.hasAttributeNS(XLINK, 'href')) {
      if (use.getAttribute('data-webneo-orig-xlinkhref') === null) {
        use.setAttribute('data-webneo-orig-xlinkhref', use.getAttribute('xlink:href') || use.getAttributeNS(XLINK, 'href') || '');
      }
      try { use.setAttributeNS(XLINK, 'xlink:href', '#' + id); } catch { use.setAttribute('xlink:href', '#' + id); }
    }
  }
}

function rewriteImageRefs(doc, project, baseDir) {
  // <img>, input[type=image], video poster, picture/audio/video <source>
  doc.querySelectorAll('img[src], input[type="image"][src], video[poster]').forEach((el) => {
    const attr = el.tagName === 'VIDEO' ? 'poster' : 'src';
    const hit = lookupImageAsset(project, el.getAttribute(attr), baseDir);
    if (hit) markOrig(el, attr, hit.url);
  });
  doc.querySelectorAll('img[srcset], source[srcset]').forEach((el) => {
    const out = rewriteSrcset(el.getAttribute('srcset') || '', project, baseDir);
    if (out) markOrig(el, 'srcset', out);
  });
  doc.querySelectorAll('source[src]').forEach((el) => {
    const hit = lookupLocalAsset(project, el.getAttribute('src'), baseDir);
    if (hit && /^(?:image|audio|video)\//i.test(hit.mime || '')) markOrig(el, 'src', hit.url);
  });
  doc.querySelectorAll('object[data], embed[src]').forEach((el) => {
    const attr = el.tagName === 'OBJECT' ? 'data' : 'src';
    const hit = lookupLocalAsset(project, el.getAttribute(attr), baseDir);
    if (hit && /^(?:image|application\/pdf)\//i.test(hit.mime || '')) markOrig(el, attr, hit.url);
  });
  doc.querySelectorAll('link[rel~="icon"][href], link[rel~="apple-touch-icon"][href]').forEach((el) => {
    const hit = lookupImageAsset(project, el.getAttribute('href'), baseDir);
    if (hit) markOrig(el, 'href', hit.url);
  });
  // Inline SVG <image href="..."> and <use href="sprite.svg#id">
  doc.querySelectorAll('image').forEach((el) => {
    for (const attr of ['href', 'xlink:href']) {
      if (el.hasAttribute(attr)) {
        const hit = lookupImageAsset(project, el.getAttribute(attr), baseDir);
        if (hit) markOrig(el, attr, hit.url);
      }
    }
  });
  // CSS url(...) / @import in linked styles (already rewritten), <style> blocks (head + body), and style=""
  doc.querySelectorAll('style').forEach((style) => {
    if (style.hasAttribute('data-webneo-inline')) return;    // linked CSS already rewritten with its own dir
    const css = style.textContent || '';
    if (!/url\s*\(|@import/i.test(css)) return;
    const inHead = !!(doc.head && doc.head.contains(style));
    if (!inHead) style.setAttribute('data-webneo-orig-css', css);
    style.textContent = rewriteCssText(css, project, baseDir);
  });
  doc.querySelectorAll('[style]').forEach((el) => {
    const raw = el.getAttribute('style') || '';
    if (!/url\s*\(/i.test(raw)) return;
    const next = rewriteCssAssetUrls(raw, project, baseDir);
    if (next !== raw) markOrig(el, 'style', next);
  });
  inlineSvgUses(doc, project, baseDir);
}

/** Parse the entry HTML and inline local <link>/<script src> files from the project. */
export function buildDoc(project, htmlPath, sourceOverride) {
  const files = project.files || {};
  const path = htmlPath && files[htmlPath] !== undefined ? htmlPath : (project.entry || 'index.html');
  const fallbackSource = typeof sourceOverride === 'string'
    ? sourceOverride
    : (files[path] ?? '<!DOCTYPE html><html><head><meta charset="utf-8"><title>空页面</title></head><body></body></html>');
  const source = fallbackSource;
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
      style.textContent = rewriteCssText(files[ref], project, dirOf(ref));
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
  rewriteImageRefs(doc, project, baseDir);
  return { doc, path };
}

/**
 * srcdoc iframes are always about:srcdoc, so location.search / location.hash would be empty.
 * For static multi-page navigation, expose the navigated URL parts through window.__webneoPage
 * and rewrite the common direct reads in page scripts (source files are untouched).
 */
function rewriteLocationRefs(doc, search, hash) {
  const hasSearch = !!search;
  const hasHash = !!hash;
  if (!hasSearch && !hasHash) return;
  const replaceIn = (text) => {
    let out = String(text || '');
    if (hasSearch) out = out.replace(/(^|[^.\w$])location\.search\b/g, '$1(window.__webneoPage?(window.__webneoPage.search||\'\'):location.search)');
    if (hasHash) out = out.replace(/(^|[^.\w$])location\.hash\b/g, '$1(window.__webneoPage?(window.__webneoPage.hash||\'\'):location.hash)');
    return out;
  };
  doc.querySelectorAll('script').forEach((sc) => {
    if (sc.hasAttribute('src') || sc.hasAttribute('data-webneo-runtime') || sc.hasAttribute('data-webneo-device-runtime')) return;
    const raw = sc.textContent || '';
    if (!/location\s*\.\s*(?:search|hash)\b/.test(raw)) return;
    sc.textContent = replaceIn(raw);
  });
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
/**
 * Decide whether this render executes PHP and which script to run. Works for both project types
 * (纯 Web 项目 and WebApp 项目's native/ source dir):
 *  - project entry is a .php file → PHP runtime runs it;
 *  - an index.php sits next to the entry (root index.php / native/index.php) → auto-promoted;
 *  - project has .php files and no HTML page at all → first .php file is auto-promoted;
 *  - client-side navigation inside a PHP preview (opts.phpRequest) → that script;
 *  - otherwise (html entry, php files only as helpers) → plain HTML preview + console hint.
 */
export function phpPreviewTarget(project, opts = {}) {
  if (!projectHasPhp(project)) return '';
  if (opts.phpRequest && opts.phpRequest.url) return String(opts.phpRequest.url);
  const files = project.files || {};
  // The file currently open in Monaco is the preview target: an explicit .php page runs in the
  // PHP runtime, while an explicit .html page stays a plain HTML preview (don't auto-promote index.php).
  const explicit = String(opts.htmlPath || '').trim().replace(/^\/+/, '');
  if (explicit && files[explicit] !== undefined) {
    if (/\.php$/i.test(explicit)) return explicit;
    if (/\.html?$/i.test(explicit)) return '';
  }
  const auto = phpAutoEntry(project);
  if (auto) return auto;
  if (project.entry && /\.php$/i.test(project.entry) && files[project.entry] !== undefined) return project.entry;
  const hasHtml = Object.keys(files).some((f) => /\.html?$/i.test(f));
  if (!hasHtml) return phpEntryFor(project);
  return '';
}

/**
 * Build the HTML string shown in preview iframes.
 * opts: { mode: 'preview'|'visual'|'export', htmlPath, transforms: [fn(html, ctx) => html], device: 'phone'|'tablet'|'desktop',
 *         phpRequest?: { method, url, body } }
 */
export async function buildPreviewHtml(project, opts = {}) {
  const mode = opts.mode || 'preview';
  let sourceOverride;
  let phpInfo = null;
  const phpTarget = phpPreviewTarget(project, opts);
  if (phpTarget) {
    const req = opts.phpRequest || {};
    // Visual mode executes an instrumented copy so rendered static elements keep a pointer back
    // to their exact start tag in the .php source; previews/exports always run the untouched files.
    const phpProject = mode === 'visual' ? instrumentPhpVisualProject(project) : project;
    try {
      const res = await runPhpProject(phpProject, {
        path: phpTarget,
        method: req.method || 'GET',
        body: req.body || {},
        port: project.port,
      });
      sourceOverride = res.html || '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body></body></html>';
      phpInfo = {
        path: res.path, method: res.method, exitCode: res.exitCode, errors: res.errors,
        fatal: res.exitCode !== 0 && !res.errors,
        usedRuntime: true,
      };
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      console.warn('[WebNeo] PHP runtime failed:', e);
      try { opts.onPhpInfo?.({ error: msg, usedRuntime: false }); } catch { /* ignore */ }
      return phpRuntimeErrorHtml('PHP 运行时不可用', msg);
    }
  }

  const { doc, path: docPath } = buildDoc(project, phpInfo ? phpInfo.path : (opts.htmlPath || undefined), sourceOverride);
  if (phpInfo) {
    // PHP preview: route links/forms back to the PHP runtime. Visual editing suppresses navigation
    // so tapping a link/button selects it instead of triggering a PHP request.
    if (mode !== 'visual') appendRuntime(doc, phpNavRuntime(phpInfo.path));
    const s = doc.createElement('script');
    s.setAttribute('data-webneo-runtime', '1');
    s.textContent = `window.__WEBNEO_PHP__ = ${JSON.stringify({ path: phpInfo.path, method: phpInfo.method, exitCode: phpInfo.exitCode })};`;
    doc.head.appendChild(s);
  }
  if (opts.device && DEVICE_PROFILES[opts.device] && mode !== 'export' && mode !== 'visual') {
    applyDeviceProfile(doc, DEVICE_PROFILES[opts.device]);
  }
  if (!phpInfo && mode !== 'export' && mode !== 'visual') {
    // 必须排在页面自身脚本之前：window.__webneoPage 供脚本读取，导航拦截覆盖首屏链接
    const nav = doc.createElement('script');
    nav.setAttribute('data-webneo-runtime', '1');
    nav.textContent = staticNavRuntime(docPath, opts.staticSearch, opts.staticHash);
    const first = doc.head.firstChild;
    if (first) doc.head.insertBefore(nav, first); else doc.head.appendChild(nav);
    rewriteLocationRefs(doc, opts.staticSearch, opts.staticHash);
  }
  if (mode !== 'export') {
    appendRuntime(doc, RUNTIME_CONSOLE);
    // 预览内导航拦截已由 PHP / 静态导航运行时负责；不再注入 RUNTIME_NAV_GUARD，
    // 否则 document 捕获阶段会吞掉点击/提交事件，导致 PHP 表单与链接无法走运行时请求。
    if (mode === 'visual') appendRuntime(doc, RUNTIME_VISUAL);
  } else {
    doc.querySelectorAll('*').forEach((el) => {
      for (const attr of [...el.attributes]) {
        if (attr.name.indexOf('data-webneo-orig-') === 0 || attr.name === 'data-webneo-phpsrc') el.removeAttribute(attr.name);
      }
    });
  }
  let html = '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
  if (mode !== 'visual' && Array.isArray(opts.transforms)) {
    for (const fn of opts.transforms) {
      try {
        // transforms 可能是同步函数，也可能来自沙箱插件的异步 RPC
        const out = await fn(html, { project, mode });
        if (typeof out === 'string') html = out;
      } catch (e) { console.warn('[WebNeo] preview transform failed:', e); }
    }
  }
  if (phpInfo) {
    try { opts.onPhpInfo?.(phpInfo); } catch { /* listener errors must not break preview */ }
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

const PREVIEW_SANDBOX = 'allow-scripts allow-modals allow-forms allow-popups allow-downloads';
const PORT_PREVIEW_SANDBOX = `${PREVIEW_SANDBOX} allow-same-origin`;

function isDedicatedPortUrl(url) {
  try {
    const u = new URL(String(url || ''), location.href);
    return /^p\d{1,5}\.webneo\.local$/i.test(u.hostname);
  } catch { return false; }
}

export class PreviewHost {
  /**
   * @param {HTMLIFrameElement} iframe
   * @param {{ name?: string, onConsole?: Function, onReady?: Function, onBody?: Function, onBlockedNav?: Function }} opts
   */
  constructor(iframe, opts = {}) {
    this.iframe = iframe;
    this.name = opts.name || 'preview';
    this.onConsole = opts.onConsole;
    this.onReady = opts.onReady;
    this.onBody = opts.onBody;
    this.onExternalLink = opts.onExternalLink;
    this.onBlockedNav = opts.onBlockedNav;
    this.onVisualReady = opts.onVisualReady;
    this.onSelect = opts.onSelect;
    this.onDeselect = opts.onDeselect;
    this.onRestored = opts.onRestored;
    this.onPhpLoading = opts.onPhpLoading;
    this.onPhpLoaded = opts.onPhpLoaded;
    this.onLoading = opts.onLoading;
    this.onLoaded = opts.onLoaded;
    this.onNotice = opts.onNotice;
    this.logs = [];
    this._onMessage = this._handleMessage.bind(this);
    window.addEventListener('message', this._onMessage);
    this.loaded = false;
    this._currentSrcdoc = '';
    this._expectFrameLoad = false;
    this._onFrameLoad = () => {
      try { this.onLoaded?.(this.name); } catch { /* */ }
      if (this._expectFrameLoad) { this._expectFrameLoad = false; return; }
      // If the preview had already loaded and then navigated away (e.g. to https://webneo.local/),
      // restore the original project page instead of leaving the iframe on a broken page.
      if (!this.loaded || !this._currentSrcdoc || this.iframe.hasAttribute('src')) return;
      try { this.onBlockedNav?.('https://webneo.local/'); } catch { /* */ }
      this.loaded = false;
      this._expectFrameLoad = true;
      this.iframe.srcdoc = this._currentSrcdoc;
    };
    this.iframe.addEventListener('load', this._onFrameLoad);
  }

  dispose() {
    window.removeEventListener('message', this._onMessage);
    this.iframe.removeEventListener('load', this._onFrameLoad);
  }

  _handleStaticRequest(m) {
    if (!this._project) return;
    let target = String(m.path || '').replace(/^\/+/, '');
    try { target = decodeURIComponent(target); } catch { /* keep raw */ }
    target = target.replace(/^\.\//, '');
    const files = this._project.files || {};
    const candidates = [target];
    if (!target || /\/$/.test(target)) candidates.unshift(target + 'index.html');
    else if (!/\.[^/]+$/.test(target)) candidates.push(target + '.html', target + '/index.html');
    const hit = candidates.find((c) => c && Object.prototype.hasOwnProperty.call(files, c) && /\.html?$/i.test(c));
    const next = { ...(this._opts || {}) };
    delete next.staticSearch;
    delete next.staticHash;
    if (hit) {
      next.htmlPath = hit;
      next.staticSearch = m.search || '';
      next.staticHash = m.hash || '';
      this.render(this._project, next);
      return;
    }
    if (/\.php$/i.test(target) && projectHasPhp(this._project)) {
      next.phpRequest = { method: m.method || 'GET', url: target + (m.search || ''), body: m.body || {} };
      this.render(this._project, next);
      return;
    }
    const label = target || m.url || '';
    const msg = `[预览] 找不到本地页面：${label}`;
    this.logs.push({ level: 'warn', text: msg, ts: Date.now() });
    this.onConsole?.('warn', msg, this.name);
  }

  _handleMessage(e) {
    if (e.source !== this.iframe.contentWindow) return;
    const m = e.data;
    if (!m || typeof m !== 'object') return;
    if (m.source === 'webneo-preview') {
      if (m.kind === 'php-request') {
        if (this._project) {
          const next = { ...(this._opts || {}), phpRequest: { method: m.method || 'GET', url: m.url || '', body: m.body || {} } };
          this.render(this._project, next);
        }
        return;
      }
      if (m.kind === 'static-request') {
        this._handleStaticRequest(m);
        return;
      }
      if (m.kind === 'external-link') {
        const url = String(m.url || '');
        if (/^https?:\/\//i.test(url)) {
          try { this.onExternalLink?.(url); } catch { /* ignore */ }
          if (!this.onExternalLink) this.onConsole?.('sys', `外部链接：${url}`);
        }
        return;
      }
      if (m.kind === 'php-external') {
        this.onConsole?.('warn', `[PHP] 已阻止跳转到站外地址：${m.url}`);
        return;
      }
      if (m.kind === 'blocked-nav') {
        this.onConsole?.('warn', `已阻止预览跳转到 ${m.url || 'https://webneo.local/'}`);
        try { this.onBlockedNav?.(m.url || 'https://webneo.local/'); } catch { /* */ }
        return;
      }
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
      else if (m.kind === 'deselect') { this.onDeselect?.(); }
      else if (m.kind === 'body') this.onBody?.(m.html, m.reason);
      else if (m.kind === 'visual-ready') this.onVisualReady?.();
      else if (m.kind === 'restored') this.onRestored?.();
      else if (m.kind === 'notice') this.onNotice?.(m.text || '');
    }
  }

  async render(project, opts = {}) {
    const seq = (this._seq = (this._seq || 0) + 1);
    this._project = project;
    this._opts = opts;
    this._url = '';
    const phpTarget = phpPreviewTarget(project, opts);
    try { this.onLoading?.({ target: phpTarget || opts.htmlPath || project.entry || '', name: this.name }); } catch { /* */ }
    if (phpTarget) {
      try { this.onPhpLoading?.({ target: phpTarget, request: opts.phpRequest || null, name: this.name }); } catch { /* */ }
    }
    let html;
    try {
      html = await buildPreviewHtml(project, opts);
    } catch (e) {
      if (seq === this._seq) {
        try { this.onLoaded?.({ error: e, name: this.name }); } catch { /* */ }
        if (phpTarget) { try { this.onPhpLoaded?.({ target: phpTarget, error: e }); } catch { /* */ } }
      }
      throw e;
    }
    if (seq !== this._seq) return html;   // a newer render superseded this one
    if (phpTarget) { try { this.onPhpLoaded?.({ target: phpTarget }); } catch { /* */ } }
    this.logs = [];
    this.loaded = false;
    this._currentSrcdoc = html;
    this._expectFrameLoad = true;
    if (this.iframe.getAttribute('sandbox') !== PREVIEW_SANDBOX) {
      this.iframe.setAttribute('sandbox', PREVIEW_SANDBOX);
    }
    if (this.iframe.hasAttribute('src')) this.iframe.removeAttribute('src');
    this.iframe.srcdoc = html;
    return html;
  }

  /** Load a real URL into the preview iframe (native port preview: dedicated per-port host). */
  loadUrl(url) {
    const seq = (this._seq = (this._seq || 0) + 1);
    this._url = url;
    this.logs = [];
    this.loaded = false;
    this._currentSrcdoc = '';
    this._expectFrameLoad = false;
    try { this.onLoading?.({ target: url, name: this.name }); } catch { /* */ }
    const sandbox = isDedicatedPortUrl(url) ? PORT_PREVIEW_SANDBOX : PREVIEW_SANDBOX;
    if (this.iframe.getAttribute('sandbox') !== sandbox) {
      this.iframe.setAttribute('sandbox', sandbox);
    }
    const hadSrcdoc = this.iframe.hasAttribute('srcdoc');
    if (hadSrcdoc) this.iframe.removeAttribute('srcdoc');
    const assign = () => {
      if (this._seq !== seq || this._url !== url) return;
      this.iframe.src = url;
    };
    if (hadSrcdoc) {
      // Chromium/Android WebView can drop a frame navigation issued in the same task as removing
      // a sandboxed srcdoc document; give the frame one tick to detach the srcdoc document first.
      setTimeout(assign, 48);
    } else {
      assign();
    }
  }

  post(msg) {
    try { this.iframe.contentWindow?.postMessage({ source: 'webneo-parent', ...msg }, '*'); } catch { /* */ }
  }
}

/** Small helper for empty preview placeholder. */
export function emptyPreviewHtml(message = '这个项目还没有可预览的 HTML 文件') {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:-apple-system,"PingFang SC",sans-serif;background:#faf9ff;color:#6b6880}p{margin:0;font-size:14px;padding:0 20px;text-align:center}</style></head><body><p>${esc(message)}</p></body></html>`;
}
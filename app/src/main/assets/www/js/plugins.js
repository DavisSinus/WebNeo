// WebNeo · plugin host (JavaScript plugins) — sandboxed + permission-gated, built-in registry & plugin manager UI
//
// Security model (v1.6 security pass):
//  - Plugins never run inside the IDE page. Plugin code is injected into a dedicated
//    <iframe sandbox="allow-scripts"> (opaque origin, no allow-same-origin) whose srcdoc carries its
//    own strict CSP (`default-src 'none'`, no network unless the manifest asks for "network").
//    Inside that frame localStorage / IndexedDB / parent DOM / WebNeoHost (native bridge) are unreachable.
//  - The manifest (id / name / permissions / …) is read by a tiny literal parser that does NOT
//    execute plugin code, so nothing runs before the user confirms the install.
//  - Every capability goes through postMessage RPC and is checked against the manifest's
//    `permissions` list on the host side. Read-only state (project files, editor value, LSP
//    problems, storage) is pushed to the frame as a snapshot filtered by permissions.
//  - Plugin → host calls that are synchronous in the public API stay synchronous: they read the
//    snapshot. Calls with side effects are fire-and-forget RPC; host → plugin callbacks (commands,
//    hooks, preview.transform, AI tools, LSP providers, panel DOM events) are async RPC with a timeout.
import { icon, ICON_PATHS } from './icons.js';
import { esc, toast, openSheet, confirmDialog, promptDialog, copyText, download, highlightCode } from './ui.js';
import { db, loadSettings } from './store.js';
import { editorPreviewPalette } from './editor.js';
import { UI_SNIPPETS } from './templates.js';
import { lspInterface, registerLspProvider } from './lsp.js';
import { sanitizeHtml, sanitizeText } from './sanitize.js';

/* ==========================================================================
   Permission catalogue & sandbox runtime
   ========================================================================== */

export const PLUGIN_PERMISSIONS = {
  ui: { label: '界面交互', desc: '提示条、确认框、输入框、底部面板及其按钮事件、图标' },
  storage: { label: '插件存储', desc: '在 webneo.plugin.<id>.* 命名空间下持久保存少量数据' },
  'project:read': { label: '读取项目文件', desc: '查看当前项目的文件名与内容' },
  'project:write': { label: '修改项目文件', desc: '新建、覆盖或删除当前项目的文件' },
  'editor:read': { label: '读取编辑器', desc: '获取当前文件路径与编辑器内容' },
  'editor:write': { label: '写入编辑器', desc: '改写 / 插入代码、打开文件、格式化' },
  commands: { label: '命令与工具按钮', desc: '在命令面板和代码工具栏添加入口' },
  hooks: { label: '预览与事件钩子', desc: '监听保存 / 预览等事件，改写预览 HTML' },
  ai: { label: 'AI 能力', desc: '向 AI 注册工具或快捷指令、直接调用你配置的 AI 服务（消耗额度）' },
  'lsp:read': { label: '读取语言服务', desc: '查看诊断问题、语言服务状态与自建 provider' },
  'lsp:write': { label: '扩展语言服务', desc: '注册补全 / 悬停 / 诊断 provider，内容会出现在问题清单与补全里' },
  network: { label: '访问网络', desc: '在插件沙箱内直接 fetch / WebSocket 访问任意地址', risk: true },
};

/** 旧插件（没有写 permissions 字段）的兼容权限：除网络外的全部常规能力 —— 安装时会明确提示。 */
export const LEGACY_PERMISSIONS = Object.keys(PLUGIN_PERMISSIONS).filter((k) => k !== 'network');

/** rpc path → required permission. Anything not listed here is denied. */
const RPC_PERM = {
  'commands.register': 'commands', 'commands.run': 'commands', 'toolbar.add': 'commands', 'menus.add': 'commands',
  'hooks.on': 'hooks', 'preview.transform': 'hooks',
  'ai.registerTool': 'ai', 'ai.ask': 'ai', 'ai.addQuick': 'ai',
  'project.write': 'project:write', 'project.create': 'project:write', 'project.remove': 'project:write',
  'editor.setValue': 'editor:write', 'editor.insertText': 'editor:write', 'editor.insertHtml': 'editor:write',
  'editor.openFile': 'editor:write', 'editor.format': 'editor:write',
  'ui.toast': 'ui', 'ui.confirm': 'ui', 'ui.prompt': 'ui', 'ui.showPanel': 'ui', 'ui.copy': 'ui', 'ui.log': 'ui',
  'ui.refreshPreview': 'ui', 'ui.refreshPlugins': 'ui', 'ui.panelClose': 'ui', 'ui.panelTitle': 'ui', 'ui.panelSubtitle': 'ui',
  'ui.node.query': 'ui', 'ui.node.on': 'ui', 'ui.node.getAttr': 'ui', 'ui.node.setAttr': 'ui', 'ui.node.removeAttr': 'ui',
  'ui.node.getText': 'ui', 'ui.node.setText': 'ui', 'ui.node.class': 'ui',
  'storage.set': 'storage', 'storage.remove': 'storage',
  'lsp.onProblems': 'lsp:read', 'lsp.offProblems': 'lsp:read', 'lsp.ensure': 'lsp:read',
  'lsp.format': 'editor:write',
  'lsp.registerProvider': 'lsp:write', 'lsp.unregisterProvider': 'lsp:write',
};

/** Sandbox-side runtime (ES5, no template literals). Talks to the host only through postMessage. */
const PLUGIN_SANDBOX_RUNTIME = String.raw`(function () {
  var ME = 'webneo-plugin', HOST = 'webneo-host';
  var seq = 0, pending = {}, handlers = {}, hseq = 0;
  var snapshot = { storage: {}, project: { name: '', entry: 'index.html', files: {} }, editor: { activeFile: '', value: '' }, lsp: { problems: { items: [], errors: 0, warnings: 0, byPath: {} }, status: { ready: false, active: [], languages: [], errors: 0, warnings: 0, providers: 0 }, activeModes: [], languages: [], capabilities: {}, providers: [] }, ai: { configured: false } };
  var icons = {}, meta = {}, cleanup = null, booted = false, bootErr = '';
  var LANG_ALIAS = { js: 'javascript', jsx: 'javascript', mjs: 'javascript', ts: 'typescript', htm: 'html', jsonc: 'json', webmanifest: 'json', phtml: 'php', inc: 'php' };

  function send(msg) { msg.source = ME; try { parent.postMessage(msg, '*'); } catch (e) {} }
  function safeWarn(err) { try { console.warn('[WebNeo 插件沙箱]', err); } catch (e) {} }
  function req(path, args) {
    return new Promise(function (resolve) {
      var id = ++seq;
      pending[id] = resolve;
      send({ kind: 'rpc', id: id, path: path, args: args || [] });
    });
  }
  function keep(fn) { var id = 'h' + (++hseq); handlers[id] = fn; return id; }
  function callHandler(id, args) { var fn = handlers[id]; if (typeof fn !== 'function') return undefined; return fn.apply(null, args || []); }
  function safeCall(id, args) { try { var r = callHandler(id, args); if (r && typeof r.then === 'function') r.then(null, safeWarn); } catch (err) { safeWarn(err); } }
  function cloneObj(o) { return JSON.parse(JSON.stringify(o)); }

  function iconSvg(name, cls) {
    var map = icons || {};
    var inner = map[name] || map[String(name || '').replace('.fill', '')] || map['circle'] || '';
    return '<svg class="icon ' + (cls || '') + '" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true" focusable="false">' + inner + '</svg>';
  }

  // ---- remote DOM nodes for ui.showPanel({ onMount }) ----
  function nodeProxy(panelId, nodeId) {
    var proxy = {
      addEventListener: function (type, fn) { if (typeof fn !== 'function') return; req('ui.node.on', [panelId, nodeId, String(type), keep(fn)]); },
      getAttribute: function (name) { return req('ui.node.getAttr', [panelId, nodeId, String(name)]); },
      setAttribute: function (name, v) { return req('ui.node.setAttr', [panelId, nodeId, String(name), String(v)]); },
      removeAttribute: function (name) { return req('ui.node.removeAttr', [panelId, nodeId, String(name)]); },
      getText: function () { return req('ui.node.getText', [panelId, nodeId]); },
      setText: function (t) { return req('ui.node.setText', [panelId, nodeId, String(t)]); },
      toggleClass: function (c, force) { return req('ui.node.class', [panelId, nodeId, 'toggle', String(c), force === undefined ? null : !!force]); },
      hasClass: function (c) { return req('ui.node.class', [panelId, nodeId, 'contains', String(c)]); }
    };
    proxy.on = proxy.addEventListener;   // documented alias: el.on('click', fn)
    proxy.isConnected = true;
    return proxy;
  }
  function panelProxy(panelId) {
    return {
      id: panelId,
      close: function () { return req('ui.panelClose', [panelId]); },
      setTitle: function (t) { return req('ui.panelTitle', [panelId, String(t)]); },
      setSubtitle: function (t) { return req('ui.panelSubtitle', [panelId, String(t)]); }
    };
  }
  function rootProxy(panelId) {
    return {
      querySelectorAll: function (sel) {
        return req('ui.node.query', [panelId, 0, String(sel)]).then(function (ids) {
          return (ids || []).map(function (id) { return nodeProxy(panelId, id); });
        });
      },
      querySelector: function (sel) {
        return req('ui.node.query', [panelId, 0, String(sel)]).then(function (ids) {
          return ids && ids.length ? nodeProxy(panelId, ids[0]) : null;
        });
      }
    };
  }

  // ---- lsp.interface ----
  function normLang(l) { var k = String(l || '').toLowerCase(); return LANG_ALIAS[k] || k; }
  var lspIface = {
    languages: function () { return (snapshot.lsp.languages || []).slice(); },
    activeModes: function () { return (snapshot.lsp.activeModes || []).slice(); },
    status: function () { return cloneObj(snapshot.lsp.status || {}); },
    capabilities: function () { return cloneObj(snapshot.lsp.capabilities || {}); },
    problems: function (path) {
      var all = snapshot.lsp.problems || { items: [], errors: 0, warnings: 0, byPath: {} };
      if (!path) return cloneObj(all);
      var items = (all.items || []).filter(function (i) { return i.path === path; });
      var byPath = {};
      byPath[path] = (all.byPath && all.byPath[path]) || { errors: 0, warnings: 0 };
      return {
        items: cloneObj(items),
        errors: items.filter(function (i) { return i.severity === 'error'; }).length,
        warnings: items.filter(function (i) { return i.severity === 'warning'; }).length,
        byPath: byPath
      };
    },
    providers: function (language) {
      var list = snapshot.lsp.providers || [];
      if (!language) return cloneObj(list);
      var lang = normLang(language);
      return cloneObj(list.filter(function (p) { return p.language === lang; }));
    },
    onProblems: function (fn) {
      if (typeof fn !== 'function') return function () {};
      var hid = keep(fn);
      req('lsp.onProblems', [hid]);
      return function () { delete handlers[hid]; req('lsp.offProblems', [hid]); };
    },
    ensure: function (t) { return req('lsp.ensure', [String(t || '')]); },
    format: function (p) { return req('lsp.format', [p ? String(p) : '']); },
    registerProvider: function (language, def) {
      if (!def || typeof def !== 'object') throw new Error('lsp.interface.registerProvider: 需要 provider 对象');
      var info = { id: def.id ? String(def.id) : '', triggerCharacters: Array.isArray(def.triggerCharacters) ? def.triggerCharacters.map(String) : [], handlerIds: {} };
      var kinds = ['provideCompletionItems', 'provideHover', 'provideDiagnostics'];
      for (var k = 0; k < kinds.length; k++) { if (typeof def[kinds[k]] === 'function') info.handlerIds[kinds[k]] = keep(def[kinds[k]]); }
      if (!Object.keys(info.handlerIds).length) throw new Error('lsp.interface.registerProvider: 至少要提供 provideCompletionItems / provideHover / provideDiagnostics 之一');
      return req('lsp.registerProvider', [String(language || ''), info]).then(function (res) {
        if (!res) return null;
        return { id: res.id, language: res.language, dispose: function () { return req('lsp.unregisterProvider', [res.language, res.id]); } };
      });
    },
    unregisterProvider: function (language, providerId) { return req('lsp.unregisterProvider', [String(language || ''), String(providerId || '')]); }
  };

  var storage = {
    get: function (key, def) { var v = snapshot.storage[String(key)]; return v === undefined ? def : v; },
    set: function (key, val) { snapshot.storage[String(key)] = val; req('storage.set', [String(key), val]); },
    remove: function (key) { delete snapshot.storage[String(key)]; req('storage.remove', [String(key)]); }
  };

  function makeCtx() {
    return {
      plugin: cloneObj(meta),
      version: '1.0',
      commands: {
        register: function (def) {
          if (!def || typeof def.run !== 'function') throw new Error('command 需要提供 run() 函数');
          req('commands.register', [{ id: def.id ? String(def.id) : '', title: def.title ? String(def.title) : '', icon: def.icon ? String(def.icon) : 'bolt', handlerId: keep(def.run) }]);
        },
        run: function (id) { req('commands.run', [String(id || '')]); }
      },
      toolbar: {
        add: function (def) {
          if (!def || typeof def.run !== 'function') throw new Error('toolbar 需要提供 run() 函数');
          req('toolbar.add', [{ id: def.id ? String(def.id) : '', icon: def.icon ? String(def.icon) : 'bolt', title: def.title ? String(def.title) : '', label: def.label ? String(def.label) : '', handlerId: keep(def.run) }]);
        }
      },
      menus: { add: function (def) { if (def && typeof def === 'object') req('menus.add', [{ id: String(def.id || ''), label: String(def.label || def.title || ''), icon: String(def.icon || 'extension') }]); } },
      hooks: { on: function (event, fn) { if (typeof fn !== 'function') return; req('hooks.on', [String(event || ''), keep(fn)]); } },
      preview: { transform: function (fn) { if (typeof fn === 'function') req('preview.transform', [keep(fn)]); } },
      ai: {
        registerTool: function (def) {
          if (!def || !def.name || typeof def.execute !== 'function') throw new Error('AI 工具需要 name 与 execute');
          req('ai.registerTool', [{ name: String(def.name), description: String(def.description || ''), parameters: def.parameters || { type: 'object', properties: {} }, handlerId: keep(def.execute) }]);
        },
        addQuick: function (a) { if (a && a.label) req('ai.addQuick', [{ label: String(a.label), prompt: String(a.prompt || '') }]); },
        ask: function (prompt, opts) { return req('ai.ask', [String(prompt || ''), opts && typeof opts === 'object' ? { system: String(opts.system || '') } : {}]); },
        get configured() { return !!(snapshot.ai && snapshot.ai.configured); }
      },
      project: {
        get name() { return snapshot.project.name || ''; },
        get entry() { return snapshot.project.entry || 'index.html'; },
        get files() { var out = {}, f = snapshot.project.files || {}; for (var k in f) if (Object.prototype.hasOwnProperty.call(f, k)) out[k] = f[k]; return out; },
        list: function () { var f = snapshot.project.files || {}; return Object.keys(f); },
        read: function (path) { var f = snapshot.project.files || {}; return f[String(path)]; },
        write: function (path, content) { req('project.write', [String(path), String(content)]); return true; },
        create: function (path, content) { req('project.create', [String(path), content === undefined || content === null ? '' : String(content)]); return true; },
        remove: function (path) { req('project.remove', [String(path)]); return true; }
      },
      editor: {
        activeFile: function () { return snapshot.editor.activeFile || ''; },
        getValue: function () { return snapshot.editor.value || ''; },
        setValue: function (v) { req('editor.setValue', [String(v)]); },
        insertText: function (t) { req('editor.insertText', [String(t)]); },
        insertHtml: function (html, opts) { return req('editor.insertHtml', [String(html), { at: opts && opts.at === 'smart' ? 'smart' : 'cursor' }]); },
        openFile: function (path) { req('editor.openFile', [String(path)]); },
        format: function () { return req('editor.format', []); }
      },
      ui: {
        toast: function (msg, opts) { req('ui.toast', [String(msg === undefined ? '' : msg), { type: opts && opts.type ? String(opts.type) : '', duration: opts && opts.duration ? Number(opts.duration) : 0 }]); },
        confirm: function (opts) {
          var o = typeof opts === 'string' ? { title: '确认', message: opts } : (opts || {});
          return req('ui.confirm', [{ title: String(o.title || '确认'), message: String(o.message || ''), confirmText: o.confirmText ? String(o.confirmText) : '', cancelText: o.cancelText ? String(o.cancelText) : '', danger: !!o.danger }]);
        },
        prompt: function (opts) {
          var o = opts || {};
          return req('ui.prompt', [{ title: String(o.title || ''), label: String(o.label || ''), value: String(o.value || ''), placeholder: String(o.placeholder || ''), hint: String(o.hint || ''), confirmText: o.confirmText ? String(o.confirmText) : '' }]);
        },
        showPanel: function (opts) {
          opts = opts || {};
          var onMount = typeof opts.onMount === 'function' ? keep(opts.onMount) : '';
          var onClose = typeof opts.onClose === 'function' ? keep(opts.onClose) : '';
          return req('ui.showPanel', [{ title: String(opts.title || ''), subtitle: String(opts.subtitle || ''), content: String(opts.content || ''), onMount: onMount, onClose: onClose }]).then(function (res) {
            return res && res.panelId ? panelProxy(res.panelId) : null;
          });
        },
        icon: function (name, cls) { return iconSvg(name, cls); },
        copy: function (text) { return req('ui.copy', [String(text === undefined ? '' : text)]); }
      },
      lsp: { interface: lspIface, languages: lspIface.languages, activeModes: lspIface.activeModes, status: lspIface.status, capabilities: lspIface.capabilities, problems: lspIface.problems, providers: lspIface.providers, onProblems: lspIface.onProblems, ensure: lspIface.ensure, format: lspIface.format, registerProvider: lspIface.registerProvider, unregisterProvider: lspIface.unregisterProvider },
      storage: storage,
      refreshPreview: function () { req('ui.refreshPreview', []); },
      refreshPlugins: function () { req('ui.refreshPlugins', []); },
      log: function () { var a = []; for (var i = 0; i < arguments.length; i++) { var v = arguments[i]; try { a.push(typeof v === 'string' ? v : JSON.stringify(v)); } catch (e) { a.push(String(v)); } } req('ui.log', [a]); }
    };
  }

  function boot(m) {
    if (booted) return; booted = true;
    meta = m.meta || {}; snapshot = m.snapshot || snapshot; icons = m.icons || {};
    window.addEventListener('error', function (ev) { bootErr = ev.message || '脚本错误'; });
    window.WebNeo = { version: '1.0', plugin: function (def) { window.__webneoDef = def; } };
    var s = document.createElement('script');
    s.textContent = String(m.code || '') + '\n//# sourceURL=webneo-plugin://' + String(meta.id || 'plugin') + '/plugin.js';
    try { document.head.appendChild(s); } catch (err) { send({ kind: 'error', error: '插件脚本加载失败：' + String((err && err.message) || err) }); return; }
    if (bootErr) { send({ kind: 'error', error: bootErr }); return; }
    var def = window.__webneoDef;
    if (!def || typeof def !== 'object') { send({ kind: 'error', error: '未调用 WebNeo.plugin({...})' }); return; }
    if (typeof def.activate !== 'function') { send({ kind: 'error', error: '插件缺少 activate(ctx) 函数' }); return; }
    var ctx;
    try { ctx = makeCtx(); } catch (err) { send({ kind: 'error', error: String((err && err.message) || err) }); return; }
    try {
      var ret = def.activate(ctx);
      if (typeof ret === 'function') cleanup = ret;
      else if (ret && typeof ret.dispose === 'function') cleanup = function () { ret.dispose(); };
      send({ kind: 'activated' });
    } catch (err) {
      send({ kind: 'error', error: String((err && err.message) || err) });
    }
  }

  window.addEventListener('message', function (e) {
    var m = e.data;
    if (!m || typeof m !== 'object' || m.source !== HOST) return;
    if (m.kind === 'boot') { boot(m); return; }
    if (!booted) return;
    switch (m.kind) {
      case 'state':
        if (m.snapshot) snapshot = m.snapshot;
        break;
      case 'reply': {
        var r = pending[m.id]; delete pending[m.id];
        if (r) { if (!m.ok && m.error) safeWarn(m.error); r(m.value); }
        break;
      }
      case 'invoke':
        Promise.resolve().then(function () { return callHandler(m.handlerId, m.args || []); }).then(
          function (v) { send({ kind: 'invoked', rid: m.rid, ok: true, value: v === undefined ? null : v }); },
          function (err) { safeWarn(err); send({ kind: 'invoked', rid: m.rid, ok: false, error: String((err && err.message) || err) }); }
        );
        break;
      case 'panel-mount': safeCall(m.handlerId, [rootProxy(m.panelId), panelProxy(m.panelId)]); break;
      case 'panel-closed': safeCall(m.handlerId, []); break;
      case 'node-event': {
        var fn = handlers[m.handlerId];
        if (typeof fn === 'function') {
          try { var pr = fn({ type: m.type, preventDefault: function () {} }); if (pr && typeof pr.then === 'function') pr.then(null, safeWarn); } catch (err) { safeWarn(err); }
        }
        break;
      }
      case 'deactivate':
        try { if (cleanup) cleanup(); } catch (err) { safeWarn(err); }
        send({ kind: 'bye' });
        break;
    }
  });

  send({ kind: 'sandbox-ready' });
})();`;

function buildSandboxDoc(perms) {
  const net = perms.includes('network') ? 'https: http: wss: ws:' : "'none'";
  const csp = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src ${net}; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'; img-src 'none'; media-src 'none'; font-src 'none'; object-src 'none'`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"></head><body><script>${PLUGIN_SANDBOX_RUNTIME}</script></body></html>`;
}

/* ==========================================================================
   Static manifest parser — reads WebNeo.plugin({...}) WITHOUT executing plugin code
   ========================================================================== */

class ManifestReader {
  constructor(src, i) { this.s = src; this.i = i; }
  ws() {
    const s = this.s;
    for (;;) {
      while (this.i < s.length && /\s/.test(s[this.i])) this.i++;
      if (s.startsWith('//', this.i)) { const n = s.indexOf('\n', this.i); this.i = n < 0 ? s.length : n + 1; continue; }
      if (s.startsWith('/*', this.i)) { const n = s.indexOf('*/', this.i + 2); this.i = n < 0 ? s.length : n + 2; continue; }
      break;
    }
  }
  readString() {
    const s = this.s, q = s[this.i];
    if (q !== '"' && q !== "'" && q !== '`') return null;
    let out = '', j = this.i + 1;
    while (j < s.length) {
      const c = s[j];
      if (c === '\\') {
        const n = s[j + 1];
        if (n === 'n') out += '\n'; else if (n === 't') out += '\t'; else if (n === 'r') out += '\r';
        else if (n === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(j + 2, j + 6))) { out += String.fromCharCode(parseInt(s.slice(j + 2, j + 6), 16)); j += 4; }
        else if (n === 'x' && /^[0-9a-fA-F]{2}$/.test(s.slice(j + 2, j + 4))) { out += String.fromCharCode(parseInt(s.slice(j + 2, j + 4), 16)); j += 2; }
        else if (n !== undefined) out += n;
        j += 2; continue;
      }
      if (q === '`' && c === '$' && s[j + 1] === '{') return null;
      if (c === q) { this.i = j + 1; return out; }
      if (c === '\n' && q !== '`') return null;
      out += c; j++;
    }
    return null;
  }
  readNumber() {
    const m = /^-?(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(this.s.slice(this.i));
    if (!m) return null;
    this.i += m[0].length;
    return Number(m[0]);
  }
  readLiteral() {
    const save = this.i;
    this.ws();
    const c = this.s[this.i];
    if (c === '"' || c === "'" || c === '`') { const v = this.readString(); if (v === null) { this.i = save; return null; } return { value: v }; }
    if (c === '-' || c === '.' || (c >= '0' && c <= '9')) { const v = this.readNumber(); if (v === null) { this.i = save; return null; } return { value: v }; }
    const m = /^(true|false|null|undefined)\b/.exec(this.s.slice(this.i));
    if (m) { this.i += m[0].length; return { value: m[1] === 'true' ? true : m[1] === 'false' ? false : m[1] === 'null' ? null : undefined }; }
    if (c === '[') {
      this.i++;
      const arr = [];
      for (;;) {
        this.ws(); if (this.s[this.i] === ']') { this.i++; return { value: arr }; }
        const el = this.readLiteral();
        if (!el) { this.i = save; return null; }
        arr.push(el.value);
        this.ws();
        if (this.s[this.i] === ',') { this.i++; continue; }
        if (this.s[this.i] === ']') { this.i++; return { value: arr }; }
        this.i = save; return null;
      }
    }
    if (c === '{') {
      const obj = this.readObjectRaw();
      if (!obj) { this.i = save; return null; }
      const out = {};
      for (const [k, v] of Object.entries(obj)) out[k] = v && 'value' in v ? v.value : undefined;
      return { value: out };
    }
    this.i = save; return null;
  }
  skipString() {
    const s = this.s, q = s[this.i];
    let j = this.i + 1;
    while (j < s.length) {
      if (s[j] === '\\') { j += 2; continue; }
      if (q === '`' && s[j] === '$' && s[j + 1] === '{') { j += 2; j = this.skipBalanced(j, 1); continue; }
      if (s[j] === q) { j++; break; }
      j++;
    }
    this.i = j;
  }
  /** skip until the brace depth returns to zero relative to start; returns index after the closing brace */
  skipBalanced(j, depth) {
    const s = this.s;
    while (j < s.length && depth > 0) {
      const c = s[j];
      if (c === '"' || c === "'" || c === '`') { this.i = j; this.skipString(); j = this.i; continue; }
      if (c === '{') depth++;
      else if (c === '}') depth--;
      j++;
    }
    return j;
  }
  skipValue() {
    const s = this.s;
    let depth = 0, lastSig = '';
    while (this.i < s.length) {
      const c = s[this.i];
      if (c === '"' || c === "'" || c === '`') { this.skipString(); lastSig = 'x'; continue; }
      if (c === '/' && s[this.i + 1] === '/') { const n = s.indexOf('\n', this.i); this.i = n < 0 ? s.length : n + 1; continue; }
      if (c === '/' && s[this.i + 1] === '*') { const n = s.indexOf('*/', this.i + 2); this.i = n < 0 ? s.length : n + 2; continue; }
      if (c === '/' && /[(,=:[!&|?{};+\-*%<>~^]|^$/.test(lastSig)) {
        let j = this.i + 1, inClass = false;
        while (j < s.length) {
          const d = s[j];
          if (d === '\\') { j += 2; continue; }
          if (d === '[') inClass = true; else if (d === ']') inClass = false;
          else if (d === '/' && !inClass) break;
          else if (d === '\n') break;
          j++;
        }
        this.i = j + 1; lastSig = 'x'; continue;
      }
      if (c === '(' || c === '[' || c === '{') { depth++; this.i++; lastSig = c; continue; }
      if (c === ')' || c === ']' || c === '}') {
        if (depth === 0) return;
        depth--; this.i++; lastSig = c;
        if (depth === 0) { this.ws(); if (this.s[this.i] === ',' || this.s[this.i] === '}' || this.i >= s.length) return; }
        continue;
      }
      if (depth === 0 && c === ',') return;
      if (!/\s/.test(c)) lastSig = c;
      this.i++;
    }
  }
  readObjectRaw() {
    this.ws();
    if (this.s[this.i] !== '{') return null;
    this.i++;
    const props = {};
    for (;;) {
      this.ws();
      const c = this.s[this.i];
      if (c === undefined) return null;
      if (c === '}') { this.i++; return props; }
      let key = null;
      if (c === '"' || c === "'") key = this.readString();
      else {
        const m = /^(?:async\s+)?(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)/.exec(this.s.slice(this.i));
        if (m) { key = m[1]; this.i += m[0].length; }
      }
      if (!key) return null;
      this.ws();
      const next = this.s[this.i];
      if (next === ':') {
        this.i++;
        const save = this.i;
        const lit = this.readLiteral();
        if (lit) {
          this.ws();
          const after = this.s[this.i];
          if (after === ',' || after === '}') { props[key] = lit; }
          else { this.i = save; this.skipValue(); props[key] = { present: true }; }
        } else {
          this.i = save;
          this.skipValue();
          props[key] = { present: true };
        }
      } else if (next === '(') {
        // method shorthand: activate(ctx) { … }
        this.skipValue();
        props[key] = { present: true };
      } else if (next === ',' || next === '}') {
        props[key] = { present: true }; // shorthand property
      } else {
        return null;
      }
      this.ws();
      const sep = this.s[this.i];
      if (sep === ',') { this.i++; continue; }
      if (sep === '}') { this.i++; return props; }
      return null;
    }
  }
}

const PERM_SET = new Set(Object.keys(PLUGIN_PERMISSIONS));

/**
 * Parse plugin metadata statically (never runs plugin code).
 * Returns { id, name, version, author, icon, description, hasActivate, permissions: string[]|null, permissionsInvalid } or null.
 */
export function parsePluginManifest(code) {
  const src = String(code || '');
  const m = /WebNeo\s*\.\s*plugin\s*\(/.exec(src);
  if (!m) return null;
  let raw = null;
  try { raw = new ManifestReader(src, m.index + m[0].length).readObjectRaw(); } catch { raw = null; }
  if (!raw) return null;
  const str = (k, d = '') => { const v = raw[k]; return v && typeof v.value === 'string' ? v.value : d; };
  const man = {
    id: str('id').trim(),
    name: (str('name') || '').trim(),
    version: (str('version') || '0.0.0').trim(),
    author: (str('author') || '匿名').trim(),
    icon: (str('icon') || 'extension').trim().replace(/[^a-z0-9_.]/gi, '').slice(0, 40) || 'extension',
    description: str('description').trim(),
    hasActivate: Object.prototype.hasOwnProperty.call(raw, 'activate'),
    permissions: null,
    permissionsInvalid: '',
  };
  if (raw.permissions && 'value' in raw.permissions) {
    const pv = raw.permissions.value;
    if (!Array.isArray(pv) || !pv.every((x) => typeof x === 'string')) {
      man.permissionsInvalid = "permissions 必须是字符串数组，例如 permissions: ['ui', 'project:read']";
    } else {
      const bad = [...new Set(pv.filter((x) => !PERM_SET.has(x)))];
      if (bad.length) man.permissionsInvalid = `未知权限：${bad.join('、')}（可用：${Object.keys(PLUGIN_PERMISSIONS).join(' / ')}）`;
      else man.permissions = [...new Set(pv)];
    }
  } else if (Object.prototype.hasOwnProperty.call(raw, 'permissions')) {
    man.permissionsInvalid = "permissions 必须写成字符串数组字面量，例如 permissions: ['ui']";
  }
  if (!man.name) man.name = man.id || '未命名插件';
  return man;
}

/* ==========================================================================
   Built-in plugin registry (each entry is real JavaScript that runs in the sandbox through the public API)
   ========================================================================== */

function buildSnippetsCode() {
  const data = JSON.stringify(UI_SNIPPETS.map((s) => ({ id: s.id, name: s.name, icon: s.icon, html: s.html })));
  return [
    "WebNeo.plugin({",
    "  id: 'ui-snippets',",
    "  name: 'UI 片段库',",
    "  version: '1.3.0',",
    "  author: 'WebNeo',",
    "  icon: 'widgets',",
    "  permissions: ['ui', 'editor:read', 'editor:write', 'commands'],",
    "  description: '一键插入 Hero 首屏、导航栏、特性卡片、价格表、表单、页脚等常用网页片段。',",
    "  activate: function (ctx) {",
    "    var SNIPPETS = " + data + ";",
    "    function openPicker() {",
    "      var html = '<div class=\"opt-list\">' + SNIPPETS.map(function (s, i) {",
    "        return '<button class=\"opt-row\" data-i=\"' + i + '\"><span class=\"opt-ic\">' + ctx.ui.icon(s.icon) + '</span>' +",
    "          '<span class=\"opt-text\"><span class=\"opt-name\">' + s.name + '</span></span>' +",
    "          '<span class=\"action-trailing\">插入</span></button>';",
    "      }).join('') + '</div>';",
    "      ctx.ui.showPanel({",
    "        title: '插入 UI 片段',",
    "        subtitle: '片段会插入到当前 HTML 文件（优先放在 </body> 之前），可随时撤销。',",
    "        content: html,",
    "        onMount: async function (root, panel) {",
    "          var btns = await root.querySelectorAll('[data-i]');",
    "          btns.forEach(function (btn) {",
    "            btn.addEventListener('click', async function () {",
    "              var s = SNIPPETS[Number(await btn.getAttribute('data-i'))];",
    "              ctx.editor.insertHtml(s.html, { at: 'smart' });",
    "              ctx.ui.toast('已插入「' + s.name + '」', { type: 'success' });",
    "              panel.close();",
    "            });",
    "          });",
    "        }",
    "      });",
    "    }",
    "    ctx.commands.register({ id: 'insert', title: '插入 UI 片段…', icon: 'widgets', run: openPicker });",
    "    ctx.toolbar.add({ id: 'insert', icon: 'widgets', title: '插入 UI 片段', label: '片段', run: openPicker });",
    "  }",
    "});",
  ].join('\n');
}

const PLUGIN_DARK_PREVIEW = [
  "WebNeo.plugin({",
  "  id: 'preview-dark',",
  "  name: '暗色预览',",
  "  version: '1.1.0',",
  "  author: 'WebNeo',",
  "  icon: 'dark_mode',",
  "  permissions: ['ui', 'storage', 'commands', 'hooks'],",
  "  description: '为浅色网页提供仅作用于预览的暗色滤镜，不改动任何源码；演示 preview.transform 钩子。',",
  "  activate: function (ctx) {",
  "    function isOn() { return ctx.storage.get('on', false); }",
  "    function toggle() {",
  "      var next = !isOn();",
  "      ctx.storage.set('on', next);",
  "      ctx.ui.toast(next ? '暗色预览已开启（仅影响预览，不修改源码）' : '暗色预览已关闭');",
  "      ctx.refreshPreview();",
  "    }",
  "    ctx.commands.register({ id: 'toggle', title: '切换预览暗色滤镜', icon: 'dark_mode', run: toggle });",
  "    ctx.toolbar.add({ id: 'toggle', icon: 'dark_mode', title: '预览暗色滤镜', run: toggle });",
  "    ctx.preview.transform(function (html) {",
  "      if (!isOn()) return html;",
  "      var css = '<style data-webneo-plugin=\"preview-dark\">html{filter:invert(1) hue-rotate(180deg);background:#111}html img,html video,html picture,html canvas,html iframe,html svg{filter:invert(1) hue-rotate(180deg)}</style>';",
  "      if (html.indexOf('</head>') >= 0) return html.replace('</head>', css + '</head>');",
  "      return css + html;",
  "    });",
  "  }",
  "});",
].join('\n');

const PLUGIN_SEO = [
  "WebNeo.plugin({",
  "  id: 'seo-check',",
  "  name: 'SEO 体检',",
  "  version: '1.2.0',",
  "  author: 'WebNeo',",
  "  icon: 'science',",
  "  permissions: ['ui', 'project:read', 'commands'],",
  "  description: '检查入口页面的标题、描述、语义标签、图片替代文本与移动端适配，生成评分报告。',",
  "  activate: function (ctx) {",
  "    function run() {",
  "      var html = ctx.project.read(ctx.project.entry) || '';",
  "      var doc = new DOMParser().parseFromString(html, 'text/html');",
  "      var checks = [];",
  "      function add(ok, title, tip) { checks.push({ ok: !!ok, title: title, tip: tip }); }",
  "      function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }",
  "      var titleEl = doc.querySelector('title');",
  "      var title = titleEl ? titleEl.textContent.trim() : '';",
  "      add(title.length >= 10 && title.length <= 60, '页面标题 <title>', title ? ('当前「' + title + '」(' + title.length + ' 字)' + (title.length < 10 ? '，偏短，建议 10–60 字' : title.length > 60 ? '，偏长，建议 10–60 字' : '，长度合适')) : '缺少 <title> 标签，搜索结果的标题将不可控');",
  "      var descEl = doc.querySelector('meta[name=\"description\"]');",
  "      var desc = descEl ? (descEl.getAttribute('content') || '').trim() : '';",
  "      add(desc.length >= 40 && desc.length <= 160, '页面描述 description', desc ? ('当前 ' + desc.length + ' 字' + (desc.length < 40 ? '，偏短，建议 40–160 字' : desc.length > 160 ? '，偏长，建议 40–160 字' : '，长度合适')) : '缺少 <meta name=\"description\">，建议补充 40–160 字的页面摘要');",
  "      var vp = doc.querySelector('meta[name=\"viewport\"]');",
  "      add(!!vp, '移动端 viewport', vp ? '已声明 viewport：' + vp.getAttribute('content') : '缺少 viewport，页面在手机上会被缩小显示');",
  "      var h1s = doc.querySelectorAll('h1');",
  "      add(h1s.length === 1, '唯一的一级标题 <h1>', h1s.length === 1 ? '页面有且仅有 1 个 <h1>：' + h1s[0].textContent.trim().slice(0, 30) : '当前有 ' + h1s.length + ' 个 <h1>，建议只保留 1 个核心标题');",
  "      var imgs = doc.querySelectorAll('img');",
  "      var missingAlt = 0;",
  "      imgs.forEach(function (img) { if (!img.getAttribute('alt')) missingAlt++; });",
  "      add(missingAlt === 0, '图片 alt 文本', imgs.length === 0 ? '页面没有 <img>，无需检查' : (missingAlt === 0 ? '全部 ' + imgs.length + ' 张图片都填写了 alt' : '有 ' + missingAlt + ' / ' + imgs.length + ' 张图片缺少 alt'));",
  "      var lang = doc.documentElement.getAttribute('lang');",
  "      add(!!lang, '语言声明 lang', lang ? '已声明 lang=\"' + lang + '\"' : '建议在 <html> 上添加 lang=\"zh-CN\"');",
  "      var og = doc.querySelector('meta[property=\"og:title\"]');",
  "      add(!!og, '社交分享 og:title', og ? '已配置 Open Graph 标题' : '未配置 og:title，分享到社交平台时卡片信息可能不完整');",
  "      var good = checks.filter(function (c) { return c.ok; }).length;",
  "      var score = Math.round((good / checks.length) * 100);",
  "      var color = score >= 80 ? '#10b981' : score >= 55 ? '#f59e0b' : '#ef4444';",
  "      var body = '<div class=\"seo-summary\"><div class=\"seo-score\" style=\"--p:' + score + ';--c:' + color + '\"><div class=\"seo-score-in\"><strong>' + score + '</strong><span>分</span></div></div>' +",
  "        '<div><div class=\"seo-grade\">' + (score >= 80 ? '表现优秀' : score >= 55 ? '还有优化空间' : '需要重点改进') + '</div><div class=\"seo-sub\">通过 ' + good + ' / ' + checks.length + ' 项检查 · ' + ctx.project.entry + '</div></div></div>' +",
  "        '<div class=\"chk-list\">' + checks.map(function (c) {",
  "          return '<div class=\"chk-row\"><span class=\"chk-ic ' + (c.ok ? 'ok' : 'bad') + '\">' + ctx.ui.icon(c.ok ? 'check' : 'close') + '</span><div><div class=\"chk-title\">' + esc(c.title) + '</div><div class=\"chk-tip\">' + esc(c.tip) + '</div></div></div>';",
  "        }).join('') + '</div>';",
  "      ctx.ui.showPanel({ title: 'SEO 体检报告', subtitle: '静态检查，仅供优化参考', content: body });",
  "    }",
  "    ctx.commands.register({ id: 'run', title: '运行 SEO 体检', icon: 'science', run: run });",
  "    ctx.toolbar.add({ id: 'run', icon: 'science', title: '运行 SEO 体检', label: 'SEO', run: run });",
  "  }",
  "});",
].join('\n');

const PLUGIN_PALETTE = [
  "WebNeo.plugin({",
  "  id: 'palette-extractor',",
  "  name: '配色提取器',",
  "  version: '1.1.0',",
  "  author: 'WebNeo',",
  "  icon: 'palette',",
  "  permissions: ['ui', 'project:read', 'commands'],",
  "  description: '扫描项目里所有 HTML / CSS / JS 文件使用到的颜色，生成色板并按出现次数排序。',",
  "  activate: function (ctx) {",
  "    function run() {",
  "      var counts = {};",
  "      ctx.project.list().forEach(function (path) {",
  "        if (!/\\.(html?|css|js|mjs|svg)$/i.test(path)) return;",
  "        var text = ctx.project.read(path) || '';",
  "        var re = /#[0-9a-fA-F]{6}\\b|#[0-9a-fA-F]{3}\\b|rgba?\\([^)]+\\)/g;",
  "        var m;",
  "        while ((m = re.exec(text))) {",
  "          var c = m[0].toLowerCase();",
  "          if (/^rgba\\(/.test(c) && /,\\s*0(\\.0+)?\\)$/.test(c)) continue;",
  "          counts[c] = (counts[c] || 0) + 1;",
  "        }",
  "      });",
  "      var list = Object.keys(counts).map(function (c) { return { color: c, n: counts[c] }; }).sort(function (a, b) { return b.n - a.n; }).slice(0, 36);",
  "      if (!list.length) { ctx.ui.toast('项目里暂时没有找到颜色值'); return; }",
  "      var body = '<p class=\"docs-p\">共找到 ' + Object.keys(counts).length + ' 种颜色，点击色块即可复制色值。</p>' +",
  "        '<div class=\"pal-grid\">' + list.map(function (it) {",
  "          return '<button class=\"pal-item\" data-color=\"' + it.color + '\"><span class=\"pal-chip\" style=\"background:' + it.color + '\"></span><span class=\"pal-hex\">' + it.color + '</span><span class=\"pal-count\">×' + it.n + '</span></button>';",
  "        }).join('') + '</div>';",
  "      ctx.ui.showPanel({ title: '页面配色提取', subtitle: '按使用次数排序', content: body, onMount: async function (root) {",
  "        var btns = await root.querySelectorAll('.pal-item');",
  "        btns.forEach(function (btn) {",
  "          btn.addEventListener('click', async function () {",
  "            var c = await btn.getAttribute('data-color');",
  "            ctx.ui.copy(c).then(function () { ctx.ui.toast('已复制 ' + c, { type: 'success' }); });",
  "          });",
  "        });",
  "      } });",
  "    }",
  "    ctx.commands.register({ id: 'run', title: '提取页面配色', icon: 'palette', run: run });",
  "    ctx.toolbar.add({ id: 'run', icon: 'palette', title: '提取页面配色', label: '配色', run: run });",
  "  }",
  "});",
].join('\n');

const PLUGIN_LSP_DEMO = String.raw`WebNeo.plugin({
  id: 'lsp-extras',
  name: 'LSP 扩展示例',
  version: '1.1.0',
  author: 'WebNeo',
  icon: 'rule_folder',
  permissions: ['ui', 'commands', 'lsp:read', 'lsp:write'],
  description: '演示 ctx.lsp.interface：CSS 变量悬停、图片 alt 检查、console.log 提醒，全部由插件 provider 提供。',
  activate: function (ctx) {
    var api = ctx.lsp.interface;

    // 1) CSS 悬停：悬停在 --变量 上，显示它在当前文件里的定义值
    api.registerProvider('css', {
      id: 'css-var-hover',
      provideHover: function (e) {
        var lines = e.content.split('\n');
        var line = lines[e.line - 1] || '';
        var re = /--[a-z0-9-]+/gi;
        var m;
        var hit = null;
        while ((m = re.exec(line))) {
          if (e.column - 1 >= m.index && e.column - 1 <= m.index + m[0].length) hit = m[0];
        }
        if (!hit) return null;
        var def = null;
        var lines2 = e.content.split('\n');
        for (var i = 0; i < lines2.length; i++) {
          var idx = lines2[i].indexOf(hit);
          if (idx < 0) continue;
          var after = lines2[i].slice(idx + hit.length);
          var mm = after.match(/^\s*:\s*([^;}\n]+)/);
          if (mm) { def = mm[1].trim(); break; }
        }
        return '**' + hit + '** · ' + (def ? ('当前文件里定义为 ' + def) : '当前文件里没有找到定义') + ' · 来自「LSP 扩展示例」插件的悬停';
      }
    });

    // 2) HTML 诊断：<img> 缺 alt、target="_blank" 缺 rel
    api.registerProvider('html', {
      id: 'a11y-lite',
      provideDiagnostics: function (e) {
        var out = [];
        var lines = e.content.split('\n');
        for (var i = 0; i < lines.length; i++) {
          var ln = lines[i];
          var img = ln.match(/<img\b[^>]*>/i);
          if (img && !/\balt\s*=/i.test(img[0])) out.push({ line: i + 1, column: ln.indexOf('<img') + 1, severity: 'warning', message: 'LSP 扩展示例：<img> 缺少 alt 属性', code: 'a11y/img-alt' });
          if (/<a\b[^>]*target=["']_blank["']/i.test(ln) && !/rel\s*=/i.test(ln)) out.push({ line: i + 1, column: ln.indexOf('<a') + 1, severity: 'warning', message: 'LSP 扩展示例：target="_blank" 建议加 rel="noopener"', code: 'a11y/rel-noopener' });
        }
        return out;
      }
    });

    // 3) JS 诊断 + 悬停：console.log 提醒；悬停在 console 上给出说明
    api.registerProvider('javascript', {
      id: 'js-hygiene',
      provideDiagnostics: function (e) {
        var out = [];
        var lines = e.content.split('\n');
        for (var i = 0; i < lines.length; i++) {
          var at = lines[i].indexOf('console.log');
          if (at >= 0) out.push({ line: i + 1, column: at + 1, endLine: i + 1, endColumn: at + 12, severity: 'warning', message: 'LSP 扩展示例：发布前记得移除 console.log', code: 'no-console' });
        }
        return out;
      },
      provideHover: function (e) {
        if (e.word === 'console') return '**console** · 来自「LSP 扩展示例」插件的悬停提示 · 发布前可清理调试输出';
        return null;
      }
    });

    ctx.commands.register({
      id: 'status', title: '查看语言服务状态', icon: 'rule_folder',
      run: function () {
        var s = api.status();
        ctx.ui.toast('语言服务：' + (s.active.join(' / ') || '未启动') + ' · 问题 ' + (s.errors + s.warnings) + ' 条 · provider ' + s.providers + ' 个');
      }
    });
  }
});`;

export const BUILTIN_PLUGINS = [
  { id: 'ui-snippets', name: 'UI 片段库', icon: 'widgets', description: '一键插入 Hero、导航栏、卡片、价格表、表单、页脚等常用片段。', code: buildSnippetsCode() },
  { id: 'preview-dark', name: '暗色预览', icon: 'dark_mode', description: '仅作用于预览的暗色滤镜，演示 preview.transform 钩子。', code: PLUGIN_DARK_PREVIEW },
  { id: 'seo-check', name: 'SEO 体检', icon: 'science', description: '检查标题、描述、语义标签与图片 alt，生成 SEO 评分报告。', code: PLUGIN_SEO },
  { id: 'palette-extractor', name: '配色提取器', icon: 'palette', description: '扫描项目内所有文件，提取页面配色并一键复制色值。', code: PLUGIN_PALETTE },
  { id: 'lsp-extras', name: 'LSP 扩展示例', icon: 'rule_folder', description: '演示 ctx.lsp.interface：CSS 变量悬停、图片 alt 检查、console.log 提醒与自定义悬停。', code: PLUGIN_LSP_DEMO },
];

export const PLUGIN_TEMPLATE = `// WebNeo 插件模板 —— 保存为 my-plugin.js 后即可在「插件」页安装
// 插件运行在独立沙箱 iframe 中：看不到 WebNeo 的页面、localStorage、IndexedDB 与系统桥，
// 只能使用 permissions 里声明过的能力（安装时会逐条列出让你确认）。
WebNeo.plugin({
  id: 'hello-webneo',            // 唯一标识（小写字母、数字、连字符）
  name: '你好插件',               // 显示名称
  version: '1.0.0',
  author: '你的名字',
  icon: 'extension',             // Material Symbols 图标名
  description: '用一句话介绍这个插件能做什么。',
  // 需要的权限（不写 = 旧插件兼容模式：除 network 外全部常规权限）
  // 可选：ui / storage / project:read / project:write / editor:read / editor:write /
  //       commands / hooks / ai / lsp:read / lsp:write / network
  permissions: ['ui', 'editor:read', 'commands', 'hooks', 'lsp:write', 'ai', 'project:read'],

  // activate 在插件启用时调用（只执行一次）；可返回一个清理函数，停用时会执行
  activate: function (ctx) {
    // 1) 注册命令（出现在「命令面板」中）
    ctx.commands.register({
      id: 'greet',
      title: '向当前项目问好',
      icon: 'bolt',
      run: function () {
        var html = ctx.editor.getValue();   // 同步读取（来自权限过滤后的状态快照）
        ctx.ui.toast('你好，WebNeo！当前文件 ' + ctx.editor.activeFile() + ' 共 ' + html.length + ' 个字符');
      }
    });

    // 2) 在代码工具栏添加按钮
    ctx.toolbar.add({ id: 'greet', icon: 'bolt', title: '问好', label: '问好', run: function () {
      ctx.commands.run('greet');
    } });

    // 3) 预览注入钩子：每次生成预览 HTML 时调用，可返回新 HTML（也支持返回 Promise）
    ctx.preview.transform(function (html, info) {
      return html.replace('</head>', '<!-- powered by hello-webneo --></head>');
    });

    // 4) 监听项目事件：save / preview / package / projectOpen / visualCommit / lspProblems
    ctx.hooks.on('save', function (e) {
      // e.project 为当前项目快照
    });

    // 5) LSP 对接：给语言服务挂自定义补全 / 悬停 / 诊断（HTML / CSS / JavaScript / TypeScript / JSON）
    ctx.lsp.interface.registerProvider('css', {
      id: 'my-rules',
      provideDiagnostics: function (info) {
        // info: { path, content, language }，返回 [{ line, column, severity: 'warning', message }]
        return [];
      }
    });

    // 6) 注册 AI 工具（Agent 模式下 AI 可以调用）
    ctx.ai.registerTool({
      name: 'count_lines',
      description: '统计当前项目某个文件的行数',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      execute: function (args) {
        var text = ctx.project.read(args.path) || '';
        return text.split('\\n').length + ' 行';
      }
    });

    // 7) 底部面板：onMount 里的节点是远程代理，方法返回 Promise
    // ctx.ui.showPanel({
    //   title: '面板标题', content: '<button class="btn" data-i="1">点我</button>',
    //   onMount: async function (root, panel) {
    //     var btns = await root.querySelectorAll('[data-i]');
    //     btns.forEach(function (btn) {
    //       btn.addEventListener('click', async function () {
    //         ctx.ui.toast('点了 ' + (await btn.getAttribute('data-i')));
    //         panel.close();
    //       });
    //     });
    //   }
    // });
  }
});`;

/* ==========================================================================
   PluginHost — sandboxed execution, permission checks, capability aggregation
   ========================================================================== */

const SAFE_TOOL_NAME = /^[A-Za-z_][\w]{0,40}$/;
const NODE_EVENTS = new Set(['click', 'input', 'change', 'keydown', 'focus', 'blur']);
const MAX_PANEL_NODES = 300;

function safeIcon(name, fallback = 'bolt') {
  const v = String(name || '').replace(/[^a-z0-9_.]/gi, '').slice(0, 40);
  return v || fallback;
}

export class PluginHost {
  /**
   * @param {object} app bridge provided by app.js
   */
  constructor(app) {
    this.app = app;
    this.records = new Map();     // id -> { id, code, enabled, builtin, installedAt, meta, error }
    this.active = new Map();      // id -> runtime
    this._panelSeq = 0;
    this._nodeSeq = 0;
    this._pushTimer = null;
    this._lspSubscribed = false;
    this.initialized = false;
  }

  async init() {
    if (this.initialized) return;
    this.initialized = true;
    let list = await db.getAll('plugins');
    if (!list.length) {
      // First run: install the first three built-ins right away; the rest stay in the
      // gallery so the one-click install flow is discoverable.
      for (const b of BUILTIN_PLUGINS.slice(0, 3)) {
        list.push({ id: b.id, code: b.code, enabled: true, builtin: true, installedAt: Date.now() });
      }
      for (const rec of list) await db.put('plugins', rec);
    }
    for (const rec of list) {
      rec.meta = this._peekMeta(rec.code) || { id: rec.id, name: rec.id, version: '', author: '', description: '', icon: 'extension', permissions: null };
      this.records.set(rec.id, rec);
    }
    if (!this._lspSubscribed) {
      this._lspSubscribed = true;
      try { lspInterface.onProblems(() => this.pushState()); } catch { /* */ }
    }
    await Promise.all([...this.records.values()].filter((r) => r.enabled).map((r) => this._activate(r)));
  }

  /** Read manifest metadata statically (never executes plugin code). */
  _peekMeta(code) {
    const man = parsePluginManifest(code);
    if (!man || !man.id) return null;
    return { id: man.id, name: man.name, version: man.version, author: man.author, description: man.description, icon: man.icon, permissions: man.permissions };
  }

  _scopedStorage(id) {
    const prefix = `webneo.plugin.${id}.`;
    return {
      get(key, def) {
        try { const raw = localStorage.getItem(prefix + key); return raw === null ? def : JSON.parse(raw); } catch { return def; }
      },
      set(key, val) { try { localStorage.setItem(prefix + key, JSON.stringify(val)); } catch { /* */ } },
      remove(key) { try { localStorage.removeItem(prefix + key); } catch { /* */ } },
    };
  }

  _readStorage(id) {
    const prefix = `webneo.plugin.${id}.`;
    const out = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith(prefix)) continue;
        const name = k.slice(prefix.length);
        if (!name) continue;
        try { out[name] = JSON.parse(localStorage.getItem(k)); } catch { /* skip */ }
      }
    } catch { /* */ }
    return out;
  }

  /* ---------------- state snapshot (filtered by permissions) ---------------- */

  _snapshot(rt) {
    const p = rt.perms;
    const project = this.app.getProject?.() || null;
    const snap = {
      storage: p.has('storage') ? this._readStorage(rt.id) : {},
      ai: { configured: !!this.app.getSettings?.().ai?.apiKey },
      project: { name: '', entry: 'index.html', files: {} },
      editor: { activeFile: '', value: '' },
      lsp: { problems: { items: [], errors: 0, warnings: 0, byPath: {} }, status: { ready: false, active: [], languages: [], errors: 0, warnings: 0, providers: 0 }, activeModes: [], languages: [], capabilities: {}, providers: [] },
    };
    if (p.has('project:read') && project) {
      snap.project = { name: project.name || '', entry: project.entry || 'index.html', files: { ...(project.files || {}) } };
    }
    if (p.has('editor:read')) {
      snap.editor = { activeFile: this.app.getActiveFile?.() || '', value: this.app.getEditorValue?.() || '' };
    }
    if (p.has('lsp:read')) {
      try {
        snap.lsp = {
          problems: lspInterface.problems(),
          status: lspInterface.status(),
          activeModes: lspInterface.activeModes(),
          languages: lspInterface.languages(),
          capabilities: lspInterface.capabilities(),
          providers: lspInterface.providers().filter((x) => x.owner === rt.id),
        };
      } catch { /* keep empty */ }
    }
    return snap;
  }

  /** Push fresh filtered snapshots to every active plugin (debounced). Call after project / editor / settings changes. */
  pushState() {
    if (this._pushTimer) return;
    this._pushTimer = setTimeout(() => {
      this._pushTimer = null;
      for (const rt of this.active.values()) {
        if (!rt.ready || !rt.alive) continue;
        try { rt.post({ kind: 'state', snapshot: this._snapshot(rt) }); } catch { /* */ }
      }
    }, 220);
  }

  /* ---------------- sandbox lifecycle ---------------- */

  _activate(rec) {
    if (this.active.has(rec.id)) return Promise.resolve();
    const host = this;
    const meta = rec.meta || this._peekMeta(rec.code) || { id: rec.id, name: rec.id, version: '0.0.0', author: '', description: '', icon: 'extension', permissions: null };
    rec.meta = meta;
    rec.error = '';
    const legacy = !Array.isArray(meta.permissions);
    const perms = new Set(legacy ? LEGACY_PERMISSIONS : meta.permissions);
    const rt = {
      id: rec.id, meta, perms, legacyPerms: legacy, alive: true, ready: false,
      commands: [], toolbars: [], menus: [], hooks: {}, transforms: [], aiTools: [], quickActions: [],
      disposers: [], panels: new Map(), nodes: new Map(), lspHandles: new Map(), problemSubs: new Map(),
      frame: null, invokes: new Map(), invokeSeq: 0, deniedWarned: new Set(), _onMsg: null,
      post(msg) { try { this.frame?.contentWindow?.postMessage({ source: 'webneo-host', ...msg }, '*'); } catch { /* */ } },
    };
    this.active.set(rec.id, rt);

    return new Promise((resolve) => {
      let settled = false;
      const finish = () => { if (settled) return; settled = true; clearTimeout(timer); resolve(); };
      const timer = setTimeout(() => {
        if (!rt.ready && rt.alive) {
          rec.error = rec.error || '激活超时：插件沙箱没有响应';
          host._teardown(rt);
        }
        finish();
      }, 2500);

      const onMsg = (e) => {
        if (!rt.alive || !rt.frame || e.source !== rt.frame.contentWindow) return;
        const m = e.data;
        if (!m || typeof m !== 'object' || m.source !== 'webneo-plugin') return;
        if (m.kind === 'sandbox-ready') {
          rt.post({
            kind: 'boot',
            code: rec.code,
            meta: { id: meta.id, name: meta.name, version: meta.version, author: meta.author, description: meta.description, icon: meta.icon, permissions: [...perms] },
            snapshot: host._snapshot(rt),
            icons: perms.has('ui') ? ICON_PATHS : null,
          });
        } else if (m.kind === 'activated') {
          if (rt.alive && !rt.ready) {
            rt.ready = true;
            rec.error = '';
            host.app.onCommandsChanged?.();
            host.app.onPluginsChanged?.();
            host.pushState();
            finish();
          }
        } else if (m.kind === 'error') {
          rec.error = sanitizeText(m.error || '插件激活失败', 200);
          console.warn(`[WebNeo] plugin "${rec.id}" failed to activate:`, rec.error);
          host._teardown(rt);
          finish();
        } else if (m.kind === 'reply') {
          const cb = rt.invokes.get('rpc:' + m.id);
          if (cb) { rt.invokes.delete('rpc:' + m.id); cb(m.ok, m.value); }
        } else if (m.kind === 'invoked') {
          const cb = rt.invokes.get(m.rid);
          if (cb) { rt.invokes.delete(m.rid); cb(m.ok, m.value); }
        } else if (m.kind === 'rpc') {
          Promise.resolve().then(() => host._handleRpc(rt, m)).then((value) => {
            rt.post({ kind: 'reply', id: m.id, ok: true, value: value === undefined ? null : value });
          }, (err) => {
            rt.post({ kind: 'reply', id: m.id, ok: false, error: String((err && err.message) || err) });
          });
        }
      };
      rt._onMsg = onMsg;
      window.addEventListener('message', onMsg);

      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts');   // opaque origin: no DOM/localStorage/IndexedDB/bridge of the host
      frame.setAttribute('aria-hidden', 'true');
      frame.setAttribute('tabindex', '-1');
      frame.className = 'plugin-sandbox';
      frame.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;border:0;opacity:0;pointer-events:none;';
      frame.srcdoc = buildSandboxDoc([...perms]);
      rt.frame = frame;
      (document.body || document.documentElement).appendChild(frame);
    });
  }

  _teardown(rt) {
    if (!rt.alive) return;
    rt.alive = false;
    rt.ready = false;
    for (const d of rt.disposers.reverse()) { try { d(); } catch { /* */ } }
    rt.disposers = [];
    rt.commands = []; rt.toolbars = []; rt.menus = []; rt.hooks = {}; rt.transforms = []; rt.aiTools = []; rt.quickActions = [];
    for (const h of rt.lspHandles.values()) { try { h.dispose(); } catch { /* */ } }
    rt.lspHandles.clear();
    for (const cb of rt.invokes.values()) { try { cb(false, undefined); } catch { /* */ } }
    rt.invokes.clear();
    if (rt._onMsg) window.removeEventListener('message', rt._onMsg);
    rt._onMsg = null;
    const f = rt.frame;
    try { f?.contentWindow?.postMessage({ source: 'webneo-host', kind: 'deactivate' }, '*'); } catch { /* */ }
    rt.frame = null;
    if (f) setTimeout(() => { try { f.remove(); } catch { /* */ } }, 60);
    for (const s of rt.panels.values()) { try { s.sheet?.close(); } catch { /* */ } }
    rt.panels.clear();
    rt.nodes.clear();
    this.active.delete(rt.id);
    this.app.onCommandsChanged?.();
    this.app.onPluginsChanged?.();
  }

  _deactivate(id) {
    const rt = this.active.get(id);
    if (rt) this._teardown(rt);
  }

  /* ---------------- host → plugin invocation ---------------- */

  _invoke(rt, handlerId, args, timeoutMs = 2000, timeoutValue = undefined) {
    if (!rt || !rt.alive || !rt.ready || !rt.frame || !handlerId) return Promise.resolve(timeoutValue);
    return new Promise((resolve) => {
      const rid = ++rt.invokeSeq;
      const timer = setTimeout(() => { rt.invokes.delete(rid); resolve(timeoutValue); }, timeoutMs);
      rt.invokes.set(rid, (ok, value) => { clearTimeout(timer); resolve(ok ? value : timeoutValue); });
      rt.post({ kind: 'invoke', rid, handlerId, args: args || [] });
    });
  }

  _warnDenied(rt, path, perm) {
    const key = perm;
    if (rt.deniedWarned.has(key)) return;
    rt.deniedWarned.add(key);
    console.warn(`[WebNeo] plugin "${rt.id}" blocked: ${path} needs permission "${perm}"`);
    try { toast(`插件「${rt.meta.name}」尝试调用未授权的「${perm}」能力，已被拦截`, { type: 'error', duration: 3200 }); } catch { /* */ }
  }

  /* ---------------- plugin → host RPC ---------------- */

  async _handleRpc(rt, m) {
    const path = String(m.path || '');
    const args = Array.isArray(m.args) ? m.args : [];
    const perm = RPC_PERM[path];
    if (!perm) throw new Error(`未开放的插件能力：${path}`);
    if (!rt.perms.has(perm)) {
      this._warnDenied(rt, path, perm);
      throw new Error(`权限不足：调用 ${path} 需要声明 "${perm}" 权限`);
    }
    const app = this.app;
    const meta = rt.meta;
    const ownStorage = () => this._scopedStorage(rt.id);

    switch (path) {
      /* ---- commands / toolbar / menus ---- */
      case 'commands.register': {
        const d = args[0] || {};
        const hid = String(d.handlerId || '');
        if (!hid) return null;
        const cmd = {
          id: `${rt.id}.${sanitizeText(d.id || 'cmd', 40).replace(/[^\w-]/g, '') || 'cmd'}`,
          title: sanitizeText(d.title || d.id || '插件命令', 60),
          icon: safeIcon(d.icon, 'bolt'),
          run: () => { this._invoke(rt, hid, [], 20000).catch(() => {}); },
          source: rt.id, sourceName: meta.name, pluginCommand: true,
        };
        rt.commands.push(cmd);
        rt.disposers.push(() => { rt.commands = rt.commands.filter((c) => c !== cmd); app.onCommandsChanged?.(); });
        app.onCommandsChanged?.();
        return null;
      }
      case 'commands.run': {
        const cid = String(args[0] || '');
        if (cid) this.runCommand(`${rt.id}.${cid}`);
        return null;
      }
      case 'toolbar.add': {
        const d = args[0] || {};
        const hid = String(d.handlerId || '');
        if (!hid) return null;
        const item = {
          key: `${rt.id}.${sanitizeText(d.id || rt.toolbars.length, 30)}`,
          icon: safeIcon(d.icon, 'bolt'),
          title: sanitizeText(d.title || '', 60),
          label: sanitizeText(d.label || '', 20),
          run: () => { this._invoke(rt, hid, [], 20000).catch(() => {}); },
          source: rt.id,
        };
        rt.toolbars.push(item);
        rt.disposers.push(() => { rt.toolbars = rt.toolbars.filter((t) => t !== item); app.onCommandsChanged?.(); });
        app.onCommandsChanged?.();
        return null;
      }
      case 'menus.add': {
        const d = args[0] || {};
        rt.menus.push({ id: sanitizeText(d.id || '', 40), label: sanitizeText(d.label || '', 60), icon: safeIcon(d.icon, 'extension') });
        return null;
      }
      /* ---- hooks / preview transform ---- */
      case 'hooks.on': {
        const ev = sanitizeText(args[0] || '', 32) || 'event';
        const hid = String(args[1] || '');
        if (!hid) return null;
        (rt.hooks[ev] || (rt.hooks[ev] = [])).push(hid);
        rt.disposers.push(() => { rt.hooks[ev] = (rt.hooks[ev] || []).filter((h) => h !== hid); });
        return null;
      }
      case 'preview.transform': {
        const hid = String(args[0] || '');
        if (!hid) return null;
        rt.transforms.push(hid);
        rt.disposers.push(() => { rt.transforms = rt.transforms.filter((h) => h !== hid); });
        return null;
      }
      /* ---- AI ---- */
      case 'ai.registerTool': {
        const d = args[0] || {};
        const hid = String(d.handlerId || '');
        if (!hid || !SAFE_TOOL_NAME.test(String(d.name || ''))) throw new Error('ai.registerTool: name 只能是字母、数字、下划线');
        let params = d.parameters && typeof d.parameters === 'object' ? d.parameters : { type: 'object', properties: {} };
        try { params = JSON.parse(JSON.stringify(params)); } catch { params = { type: 'object', properties: {} }; }
        const tool = {
          name: `${rt.id}__${d.name}`,
          displayName: sanitizeText(d.name, 40),
          description: sanitizeText(d.description || '', 300),
          parameters: params,
          execute: (a) => this._invoke(rt, hid, [a], 60000),
        };
        rt.aiTools.push(tool);
        rt.disposers.push(() => { rt.aiTools = rt.aiTools.filter((t) => t !== tool); });
        return null;
      }
      case 'ai.addQuick': {
        const d = args[0] || {};
        rt.quickActions.push({ label: sanitizeText(d.label || '', 30), prompt: sanitizeText(d.prompt || '', 600) });
        return null;
      }
      case 'ai.ask': return app.runAI?.(String(args[0] || ''), args[1] || {}) ?? '';
      /* ---- project ---- */
      case 'project.write': {
        const p = String(args[0] || '').trim();
        if (!p) return false;
        app.updateFile(p, String(args[1] ?? ''), { fromPlugin: rt.id });
        this.pushState();
        return true;
      }
      case 'project.create': {
        const p = String(args[0] || '').trim();
        if (!p) return false;
        app.createFile(p, String(args[1] ?? ''), { fromPlugin: rt.id, silent: true });
        this.pushState();
        return true;
      }
      case 'project.remove': {
        const p = String(args[0] || '').trim();
        if (!p) return false;
        app.deleteFile(p, { fromPlugin: rt.id, silent: true });
        this.pushState();
        return true;
      }
      /* ---- editor ---- */
      case 'editor.setValue': app.setEditorValue(String(args[0] ?? '')); this.pushState(); return null;
      case 'editor.insertText': app.editorInsertText(String(args[0] ?? '')); this.pushState(); return null;
      case 'editor.insertHtml': { const r = app.editorInsertHtml(String(args[0] ?? ''), args[1] || {}); this.pushState(); return !!r; }
      case 'editor.openFile': app.openFile?.(String(args[0] || '')); return null;
      case 'editor.format': { const r = await app.formatActive?.(); return r ?? false; }
      /* ---- ui ---- */
      case 'ui.toast': {
        const o = args[1] || {};
        const t = ['success', 'error', 'warning', 'info'].includes(o.type) ? o.type : undefined;
        toast(sanitizeText(args[0], 400), t ? { type: t } : undefined);
        return null;
      }
      case 'ui.confirm': {
        const o = args[0] || {};
        return confirmDialog({ title: sanitizeText(o.title || '确认', 60), message: sanitizeText(o.message || '', 600), confirmText: sanitizeText(o.confirmText || '确定', 20), cancelText: sanitizeText(o.cancelText || '取消', 20), danger: !!o.danger });
      }
      case 'ui.prompt': {
        const o = args[0] || {};
        return promptDialog({ title: sanitizeText(o.title || '', 60), label: sanitizeText(o.label || '', 60), value: sanitizeText(o.value || '', 400), placeholder: sanitizeText(o.placeholder || '', 60), hint: sanitizeText(o.hint || '', 160), confirmText: sanitizeText(o.confirmText || '确定', 20) });
      }
      case 'ui.copy': { try { await copyText(String(args[0] ?? '')); return true; } catch { return false; } }
      case 'ui.showPanel': {
        const o = args[0] || {};
        const panelId = 'p' + (++this._panelSeq);
        const session = { id: panelId, nodes: new Map(), listeners: [], sheet: null };
        rt.panels.set(panelId, session);
        const onCloseHid = String(o.onClose || '');
        const sh = openSheet({
          title: sanitizeText(o.title || meta.name, 80),
          subtitle: sanitizeText(o.subtitle || '', 160),
          content: sanitizeHtml(o.content || ''),
          onClose: () => {
            if (!rt.panels.has(panelId)) return;
            rt.panels.delete(panelId);
            for (const off of session.listeners.splice(0)) { try { off(); } catch { /* */ } }
            session.nodes.clear();
            rt.post({ kind: 'panel-closed', panelId, handlerId: onCloseHid });
          },
        });
        session.sheet = sh;
        rt.disposers.push(() => { try { sh.close(); } catch { /* */ } });
        rt.post({ kind: 'panel-mount', panelId, handlerId: String(o.onMount || '') });
        return { panelId };
      }
      case 'ui.panelClose': {
        const s = rt.panels.get(String(args[0] || ''));
        if (s) { rt.panels.delete(s.id); try { s.sheet.close(); } catch { /* */ } }
        return true;
      }
      case 'ui.panelTitle': {
        const s = rt.panels.get(String(args[0] || ''));
        const el = s?.sheet?.el?.querySelector('.sheet-title');
        if (el) el.textContent = sanitizeText(args[1] || '', 80);
        return null;
      }
      case 'ui.panelSubtitle': {
        const s = rt.panels.get(String(args[0] || ''));
        const el = s?.sheet?.el?.querySelector('.sheet-subtitle');
        if (el) el.textContent = sanitizeText(args[1] || '', 160);
        return null;
      }
      case 'ui.node.query': {
        const s = rt.panels.get(String(args[0] || ''));
        if (!s) return [];
        const base = args[1] ? s.nodes.get(Number(args[1])) : s.sheet?.body;
        if (!base || !base.isConnected) return [];
        let list = [];
        try { list = [...base.querySelectorAll(String(args[2] || ''))]; } catch { return []; }
        const out = [];
        for (const el of list.slice(0, MAX_PANEL_NODES)) {
          const nid = ++this._nodeSeq;
          s.nodes.set(nid, el);
          out.push(nid);
        }
        return out;
      }
      case 'ui.node.on': {
        const s = rt.panels.get(String(args[0] || ''));
        const el = s?.nodes.get(Number(args[1]));
        const type = String(args[2] || '');
        const hid = String(args[3] || '');
        if (!s || !el || !NODE_EVENTS.has(type) || !hid) return null;
        const fn = () => rt.post({ kind: 'node-event', panelId: s.id, nodeId: Number(args[1]), handlerId: hid, type });
        el.addEventListener(type, fn);
        s.listeners.push(() => { try { el.removeEventListener(type, fn); } catch { /* */ } });
        return null;
      }
      case 'ui.node.getAttr': {
        const el = rt.panels.get(String(args[0] || ''))?.nodes.get(Number(args[1]));
        return el ? el.getAttribute(String(args[2] || '')) : null;
      }
      case 'ui.node.setAttr': {
        const el = rt.panels.get(String(args[0] || ''))?.nodes.get(Number(args[1]));
        const name = String(args[2] || '').trim();
        if (el && name && !/^on/i.test(name) && !['srcdoc', 'href', 'src', 'style'].includes(name.toLowerCase())) el.setAttribute(name, String(args[3] ?? ''));
        return null;
      }
      case 'ui.node.removeAttr': {
        const el = rt.panels.get(String(args[0] || ''))?.nodes.get(Number(args[1]));
        const name = String(args[2] || '').trim();
        if (el && name && !name.toLowerCase().startsWith('data-')) el.removeAttribute(name);
        return null;
      }
      case 'ui.node.getText': {
        const el = rt.panels.get(String(args[0] || ''))?.nodes.get(Number(args[1]));
        return el ? String(el.textContent || '').slice(0, 2000) : '';
      }
      case 'ui.node.setText': {
        const el = rt.panels.get(String(args[0] || ''))?.nodes.get(Number(args[1]));
        if (el) el.textContent = String(args[2] ?? '').slice(0, 2000);
        return null;
      }
      case 'ui.node.class': {
        const el = rt.panels.get(String(args[0] || ''))?.nodes.get(Number(args[1]));
        const op = String(args[2] || '');
        const cls = String(args[3] || '').replace(/\s+/g, '').slice(0, 60);
        if (!el || !cls) return op === 'contains' ? false : null;
        if (op === 'add') { el.classList.add(cls); return null; }
        if (op === 'remove') { el.classList.remove(cls); return null; }
        if (op === 'toggle') { return args[4] === null || args[4] === undefined ? el.classList.toggle(cls) : el.classList.toggle(cls, !!args[4]); }
        if (op === 'contains') return el.classList.contains(cls);
        return null;
      }
      case 'ui.refreshPreview': app.refreshPreview?.(); return null;
      case 'ui.refreshPlugins': app.onPluginsChanged?.(); return null;
      case 'ui.log': try { console.log(`[plugin:${rt.id}]`, ...(Array.isArray(args[0]) ? args[0].map((s) => sanitizeText(s, 400)) : [])); } catch { /* */ } return null;
      /* ---- storage ---- */
      case 'storage.set': {
        const k = sanitizeText(args[0], 80);
        if (!k) return null;
        let val = args[1];
        try { JSON.stringify(val); } catch { val = String(val); }
        ownStorage().set(k, val);
        return null;
      }
      case 'storage.remove': ownStorage().remove(sanitizeText(args[0], 80)); return null;
      /* ---- LSP ---- */
      case 'lsp.onProblems': {
        const hid = String(args[0] || '');
        if (!hid) return null;
        const fn = () => rt.post({ kind: 'invoke', rid: 0, handlerId: hid, args: [lspInterface.problems()] });
        const off = lspInterface.onProblems(fn);
        rt.problemSubs.set(hid, off);
        rt.disposers.push(() => { rt.problemSubs.delete(hid); try { off(); } catch { /* */ } });
        return null;
      }
      case 'lsp.offProblems': {
        const hid = String(args[0] || '');
        const off = rt.problemSubs.get(hid);
        if (off) { rt.problemSubs.delete(hid); try { off(); } catch { /* */ } }
        return null;
      }
      case 'lsp.ensure': return lspInterface.ensure(String(args[0] || ''));
      case 'lsp.format': {
        const p = String(args[0] || '');
        try {
          if (p) {
            const active = app.getActiveFile?.();
            if (p !== active) app.openFile?.(p);
          }
          return (await app.formatActive?.()) ?? false;
        } catch (e) { console.warn('[WebNeo LSP] format 出错', e); return false; }
      }
      case 'lsp.registerProvider': {
        const [language, info] = args;
        const hids = (info && info.handlerIds) || {};
        const def = {
          id: info && info.id ? String(info.id) : 'provider',
          triggerCharacters: Array.isArray(info?.triggerCharacters) ? info.triggerCharacters.slice(0, 8).map(String) : [],
        };
        if (hids.provideCompletionItems) def.provideCompletionItems = (ctx) => this._invoke(rt, hids.provideCompletionItems, [ctx], 1500, []);
        if (hids.provideHover) def.provideHover = (ctx) => this._invoke(rt, hids.provideHover, [ctx], 1000, null);
        if (hids.provideDiagnostics) def.provideDiagnostics = (ctx) => this._invoke(rt, hids.provideDiagnostics, [ctx], 4000, []);
        const h = registerLspProvider(rt.id, String(language || ''), def);
        rt.lspHandles.set(`${h.language}@${h.id}`, h);
        rt.disposers.push(() => { rt.lspHandles.delete(`${h.language}@${h.id}`); try { h.dispose(); } catch { /* */ } });
        this.pushState();
        return { id: h.id, language: h.language };
      }
      case 'lsp.unregisterProvider': {
        const lang = String(args[0] || '').toLowerCase();
        const pid = String(args[1] || '');
        let removed = 0;
        for (const [k, h] of [...rt.lspHandles]) {
          if ((!lang || k.startsWith(lang + '@')) && (!pid || h.id === pid)) { try { h.dispose(); } catch { /* */ } rt.lspHandles.delete(k); removed += 1; }
        }
        if (removed) this.pushState();
        return removed;
      }
      default:
        throw new Error(`未开放的插件能力：${path}`);
    }
  }

  /* ---------------- enable / install / uninstall ---------------- */

  async setEnabled(id, enabled) {
    const rec = this.records.get(id);
    if (!rec) return;
    rec.enabled = !!enabled;
    await db.put('plugins', rec);
    rec.error = '';
    if (enabled) await this._activate(rec); else this._deactivate(id);
    this.app.onPluginsChanged?.();
  }

  async uninstall(id) {
    this._deactivate(id);
    this.records.delete(id);
    await db.delete('plugins', id);
    this.app.onPluginsChanged?.();
    this.app.onCommandsChanged?.();
  }

  async installBuiltin(id) {
    const b = BUILTIN_PLUGINS.find((x) => x.id === id);
    if (!b) return;
    const rec = { id: b.id, code: b.code, enabled: true, builtin: true, installedAt: Date.now() };
    rec.meta = this._peekMeta(rec.code);
    await db.put('plugins', rec);
    this.records.set(rec.id, rec);
    await this._activate(rec);
    this.app.onPluginsChanged?.();
    if (rec.error) toast(`插件启用失败：${rec.error}`, { type: 'error' });
    else toast(`已安装并启用「${rec.meta.name}」`, { type: 'success' });
  }

  /**
   * Install (or update) a plugin from raw JavaScript source.
   * Shows a confirmation sheet listing the declared permissions unless `confirm: false`.
   * Returns { ok, id, error, cancelled }.
   */
  async installFromCode(code, { silent = false, confirm = true, source = '粘贴的代码' } = {}) {
    const man = parsePluginManifest(code);
    if (!man) return { ok: false, error: '无法解析插件元信息：请使用 WebNeo.plugin({ id: …, name: …, activate(ctx) {…} }) 的对象字面量写法（WebNeo 只静态读取字面量，不会为了读取信息而执行插件代码）' };
    if (!man.id || !/^[a-z0-9][a-z0-9-_]*$/i.test(man.id)) return { ok: false, error: '插件缺少合法的 id（仅支持字母、数字、- 和 _）' };
    if (!man.hasActivate) return { ok: false, error: '插件缺少 activate(ctx) 函数' };
    if (man.permissionsInvalid) return { ok: false, error: man.permissionsInvalid };
    const legacy = !Array.isArray(man.permissions);
    const permissions = legacy ? LEGACY_PERMISSIONS.slice() : man.permissions.slice();
    const id = man.id;
    const existing = this.records.get(id);
    if (confirm) {
      const ok = await confirmPluginInstall({ meta: { ...man, permissions, legacy }, source, update: !!existing, builtin: !!existing?.builtin });
      if (!ok) return { ok: false, cancelled: true, id, error: '已取消安装' };
    }
    if (existing) this._deactivate(id);
    const rec = { id, code, enabled: true, builtin: existing?.builtin || false, installedAt: existing?.installedAt || Date.now() };
    rec.meta = { id: man.id, name: man.name, version: man.version, author: man.author, description: man.description, icon: man.icon, permissions };
    await db.put('plugins', rec);
    this.records.set(id, rec);
    await this._activate(rec);
    this.app.onPluginsChanged?.();
    if (!silent) {
      if (rec.error) toast(`已安装，但启用失败：${rec.error}`, { type: 'error' });
      else toast(`插件「${man.name}」已安装并启用`, { type: 'success' });
    }
    return { ok: !rec.error, id, error: rec.error || '' };
  }

  /* ---------------- aggregated capabilities ---------------- */

  getCommands() {
    const out = [];
    for (const rt of this.active.values()) {
      if (!rt.ready) continue;
      for (const c of rt.commands) {
        out.push({ ...c, run: () => { try { c.run(); } catch (e) { toast(`插件命令出错：${e.message}`, { type: 'error' }); } } });
      }
    }
    return out;
  }

  runCommand(fullId) {
    const c = this.getCommands().find((x) => x.id === fullId);
    if (c) { c.run(); return true; }
    return false;
  }

  getToolbars() {
    const out = [];
    for (const rt of this.active.values()) { if (rt.ready) for (const t of rt.toolbars) out.push(t); }
    return out;
  }

  getAiTools() {
    const out = [];
    for (const rt of this.active.values()) { if (rt.ready) for (const t of rt.aiTools) out.push(t); }
    return out;
  }

  getAiQuickActions() {
    const out = [];
    for (const rt of this.active.values()) { if (rt.ready) for (const q of rt.quickActions) out.push(q); }
    return out;
  }

  /** Preview transforms as async functions (html, info) => Promise<string | null>. */
  getTransforms() {
    const out = [];
    for (const rt of this.active.values()) {
      if (!rt.ready) continue;
      for (const hid of rt.transforms) {
        out.push((html, info) => this._invoke(rt, hid, [html, info], 1500, null));
      }
    }
    return out;
  }

  dispatchHooks(event, payload) {
    const ev = String(event || '');
    for (const rt of this.active.values()) {
      if (!rt.ready) continue;
      const list = rt.hooks[ev];
      if (!list || !list.length) continue;
      for (const hid of list) {
        try { rt.post({ kind: 'invoke', rid: 0, handlerId: hid, args: [payload] }); } catch (e) { console.warn(`[WebNeo] plugin hook "${ev}" error:`, e); }
      }
    }
  }

  listInstalled() {
    return [...this.records.values()].map((rec) => {
      const rt = this.active.get(rec.id);
      const legacy = !Array.isArray(rec.meta?.permissions);
      return {
        ...rec,
        meta: rec.meta || { id: rec.id, name: rec.id, icon: 'extension', description: '', version: '', author: '', permissions: null },
        permissions: legacy ? LEGACY_PERMISSIONS.slice() : rec.meta.permissions,
        legacyPerms: legacy,
        error: rec.error || '',
        active: !!rt && rt.ready,
        commandCount: rt ? rt.commands.length : 0,
        toolbarCount: rt ? rt.toolbars.length : 0,
        transformCount: rt ? rt.transforms.length : 0,
        aiToolCount: rt ? rt.aiTools.length : 0,
      };
    }).sort((a, b) => (b.installedAt || 0) - (a.installedAt || 0));
  }
}

/* ==========================================================================
   Install confirmation (permission prompt)
   ========================================================================== */

function permissionRows(permissions) {
  return permissions.map((p) => {
    const d = PLUGIN_PERMISSIONS[p] || { label: p, desc: '' };
    return `<li class="pp-item ${d.risk ? 'risk' : ''}"><span class="pp-key">${esc(p)}</span><span class="pp-text"><span class="pp-label">${esc(d.label)}</span>${d.desc ? `<span class="pp-desc">${esc(d.desc)}</span>` : ''}</span></li>`;
  }).join('');
}

export function confirmPluginInstall({ meta, source = '', update = false, builtin = false }) {
  return new Promise((resolve) => {
    let decided = false;
    const finish = (v) => { if (decided) return; decided = true; resolve(v); };
    const m = meta || {};
    const perms = Array.isArray(m.permissions) ? m.permissions : LEGACY_PERMISSIONS;
    const content = `
      <div class="pp-head">
        <span class="pp-icon">${icon(safeIcon(m.icon, 'extension'))}</span>
        <div class="pp-info">
          <div class="pp-name">${esc(m.name || m.id || '未命名插件')}<span class="pg-ver">v${esc(m.version || '0.0.0')}</span></div>
          <div class="pp-by">by ${esc(m.author || '匿名')} · ${esc(builtin ? '内置插件' : update ? '覆盖更新' : '本地插件')} · 来源：${esc(sanitizeText(source, 40))}</div>
          ${m.description ? `<div class="pp-blurb">${esc(m.description)}</div>` : ''}
        </div>
      </div>
      <div class="pp-section">请求的权限（${perms.length}）</div>
      ${m.legacy ? `<div class="pp-warn">${icon('warning')}<span>这是未声明 <code class="inline-code">permissions</code> 的旧版插件：按兼容模式授予除「访问网络」外的全部常规权限，建议只在信任来源时安装。</span></div>` : ''}
      <ul class="pp-list">${permissionRows(perms)}</ul>
      <div class="pp-note">${icon('lock')}<span>插件会在独立的 WebNeo 沙箱（隔离 iframe + 严格 CSP）中运行：看不到 WebNeo 的页面、localStorage、项目数据库与系统桥，未声明网络权限时也无法联网。它只能使用上面列出的能力。</span></div>`;
    const sh = openSheet({
      title: update ? '确认更新插件' : '确认安装插件',
      subtitle: '安装前请核对来源与权限',
      content,
      className: 'sheet-plugin-confirm',
      onClose: () => finish(false),
      actions: [
        { label: '取消', onClick: () => { finish(false); return true; } },
        { label: update ? '更新并启用' : '安装并启用', icon: 'extension', variant: 'filled', onClick: () => { finish(true); return true; } },
      ],
    });
    void sh;
  });
}

/* ==========================================================================
   Plugin manager UI
   ========================================================================== */

function permSummary(p) {
  if (!p.length) return '无需任何权限';
  const names = p.map((x) => PLUGIN_PERMISSIONS[x]?.label || x);
  return names.slice(0, 4).join(' · ') + (names.length > 4 ? ` 等 ${names.length} 项` : '');
}

export function renderPluginsUI(host, els, rerender) {
  const installed = host.listInstalled();
  const installedIds = new Set(installed.map((p) => p.id));
  const gallery = BUILTIN_PLUGINS.filter((b) => !installedIds.has(b.id));

  els.pluginCount.textContent = `${installed.length} 个 · ${installed.filter((p) => p.enabled && !p.error).length} 个已启用`;
  els.galleryCount.textContent = gallery.length ? `${gallery.length} 个可安装` : '全部已安装';

  els.installedPlugins.innerHTML = installed.length ? installed.map((p) => {
    const m = p.meta;
    const disabled = !p.enabled;
    const cmds = [];
    if (p.commandCount) cmds.push(`${p.commandCount} 个命令`);
    if (p.toolbarCount) cmds.push(`${p.toolbarCount} 个工具按钮`);
    if (p.transformCount) cmds.push(`${p.transformCount} 个预览钩子`);
    if (p.aiToolCount) cmds.push(`${p.aiToolCount} 个 AI 工具`);
    return `<article class="plugin-card ${disabled ? 'disabled' : ''} ${p.error ? 'error' : ''}" data-plugin="${esc(p.id)}">
      <div class="pg-top">
        <span class="pg-icon">${icon(safeIcon(m.icon || 'extension', 'extension'))}</span>
        <div class="pg-info">
          <div class="pg-name">${esc(m.name || p.id)}<span class="pg-ver">v${esc(m.version || '0.0.0')}</span>${p.builtin ? '<span class="pg-builtin">内置</span>' : '<span class="pg-sandbox">沙箱</span>'}</div>
          <div class="pg-desc">${esc(m.description || '')}</div>
          <div class="pg-author">by ${esc(m.author || '匿名')}${cmds.length ? ' · ' + cmds.join(' · ') : ''}</div>
          <div class="pg-perms">${icon('lock')}<span>${esc(permSummary(p.permissions))}${p.permissions.includes('network') ? '（含网络）' : ''}</span></div>
        </div>
        <div class="pg-toggle"><md-switch aria-label="启用 ${esc(m.name)}" ${p.enabled ? 'selected' : ''} data-toggle="${esc(p.id)}"></md-switch></div>
      </div>
      ${p.error ? `<div class="pg-err">${icon('error')}<span>启用失败：${esc(p.error)}</span></div>` : ''}
      <div class="pg-bottom">
        <button class="btn btn-text btn-sm" data-src="${esc(p.id)}">${icon('code')}查看源码</button>
        <span class="flex-spacer"></span>
        <button class="btn btn-text btn-sm" data-uninstall="${esc(p.id)}">${icon('delete')}卸载</button>
      </div>
    </article>`;
  }).join('') : `<div class="empty-state"><div class="empty-ic">${icon('extension')}</div><p class="empty-title">还没有安装插件</p><p class="empty-sub">从下方示例安装，或编写自己的 JavaScript 插件。</p></div>`;

  els.galleryPlugins.innerHTML = gallery.length ? gallery.map((b) => {
    const m = host._peekMeta(b.code) || { name: b.name, version: '1.0.0', author: 'WebNeo', description: b.description, icon: b.icon, permissions: [] };
    return `<article class="plugin-card" data-gallery="${esc(b.id)}">
      <div class="pg-top">
        <span class="pg-icon">${icon(safeIcon(m.icon || b.icon, 'extension'))}</span>
        <div class="pg-info">
          <div class="pg-name">${esc(m.name || b.name)}<span class="pg-ver">v${esc(m.version)}</span></div>
          <div class="pg-desc">${esc(m.description || b.description)}</div>
          <div class="pg-author">by ${esc(m.author)}</div>
          <div class="pg-perms">${icon('lock')}<span>${esc(permSummary(m.permissions || []))}</span></div>
        </div>
        <button class="btn btn-tonal btn-sm" data-install="${esc(b.id)}">${icon('add')}安装</button>
      </div>
    </article>`;
  }).join('') : '';

  // Bind events
  els.installedPlugins.querySelectorAll('md-switch[data-toggle]').forEach((sw) => {
    sw.addEventListener('change', async () => {
      const id = sw.dataset.toggle;
      await host.setEnabled(id, sw.selected);
      const rec = host.records.get(id);
      if (sw.selected && rec?.error) toast(`启用失败：${rec.error}`, { type: 'error' });
      else toast(sw.selected ? '插件已启用' : '插件已停用');
      rerender();
    });
  });
  els.installedPlugins.querySelectorAll('[data-src]').forEach((b) => b.addEventListener('click', () => openPluginSource(host.records.get(b.dataset.src))));
  els.installedPlugins.querySelectorAll('[data-uninstall]').forEach((b) => b.addEventListener('click', async () => {
    const rec = host.records.get(b.dataset.uninstall);
    const name = rec?.meta?.name || b.dataset.uninstall;
    const ok = await confirmDialog({ title: `卸载「${name}」？`, message: '插件提供的命令、工具栏按钮与钩子会同时移除。你之后仍可以从示例插件中重新安装。', confirmText: '卸载', danger: true });
    if (!ok) return;
    await host.uninstall(b.dataset.uninstall);
    toast(`已卸载「${name}」`);
    rerender();
  }));
  els.galleryPlugins.querySelectorAll('[data-install]').forEach((b) => b.addEventListener('click', async () => {
    await host.installBuiltin(b.dataset.install);
    rerender();
  }));
}

function pluginSourceStyle() {
  let settings = {};
  try { settings = loadSettings() || {}; } catch (e) { settings = {}; }
  const dark = document.documentElement.dataset.theme === 'dark';
  const pal = editorPreviewPalette(settings.editorTheme || 'auto', settings.editorThemes || [], dark);
  return `--code-bg:${pal.background};--code-fg:${pal.foreground};--code-border:${pal.border};`
    + `--tok-comment:${pal.tokens.comment};--tok-string:${pal.tokens.string};--tok-keyword:${pal.tokens.keyword};`
    + `--tok-number:${pal.tokens.number};--tok-attr:${pal.tokens.attr};--tok-literal:${pal.tokens.literal};`
    + `--tok-comment-style:${pal.styles.comment || 'normal'};--tok-attr-style:${pal.styles.attr || 'normal'};`;
}

export function openPluginSource(rec) {
  if (!rec) return;
  const m = rec.meta || {};
  openSheet({
    title: `${m.name || rec.id} · 源码`,
    subtitle: `v${m.version || '1.0.0'} · ${rec.builtin ? '内置插件' : '本地插件'} · 使用 WebNeo 插件 API`,
    content: `<pre class="docs-pre plugin-src-pre" style="${pluginSourceStyle()}">${highlightCode(rec.code, 'js')}</pre>`,
    actions: [
      { label: '下载 .js', icon: 'download', onClick: () => { download(`${rec.id}.js`, rec.code, 'text/javascript'); toast('已下载插件文件', { type: 'success' }); } },
      { label: '复制源码', icon: 'content_copy', variant: 'tonal', onClick: async () => { await copyText(rec.code); toast('源码已复制', { type: 'success' }); } },
    ],
  });
}

let _pluginDocsBound = false;

export function closePluginDocs() {
  const page = document.getElementById('pluginDocsPage');
  if (!page || !page.classList.contains('open')) return;
  page.classList.remove('open');
  page.classList.add('closing');
  page.setAttribute('aria-hidden', 'true');
  clearTimeout(page._closeTimer);
  page._closeTimer = setTimeout(() => {
    page.classList.remove('closing');
    page._closeTimer = 0;
  }, 210);
}

export function openPluginDocs() {
  const page = document.getElementById('pluginDocsPage');
  const bodyEl = document.getElementById('pluginDocsBody');
  if (!page || !bodyEl) return;

  const apiRows = [
    ['WebNeo.plugin({ id, name, version, author, icon, description, permissions, activate })', '声明式元信息：只写对象字面量，WebNeo 静态读取（不会执行代码），permissions 为权限白名单'],
    ['ctx.commands.register({ id, title, icon, run })', '注册命令，出现在命令面板；插件内可用 ctx.commands.run(id) 调用'],
    ['ctx.toolbar.add({ id, icon, title, label, run })', '在代码编辑器工具栏添加按钮'],
    ['ctx.preview.transform(fn)', '每次生成预览 HTML 时调用：fn(html, { project, mode }) 返回新的 HTML（或 Promise）'],
    ['ctx.hooks.on(event, fn)', '监听事件：save / preview / package / visualCommit / projectOpen / lspProblems（异步、不阻塞）'],
    ['ctx.ai.registerTool({ name, description, parameters, execute })', '注册供 AI Agent 调用的工具（JSON Schema 参数）'],
    ['ctx.ai.addQuick({ label, prompt })', '在 AI 面板添加快捷指令'],
    ['ctx.ai.ask(prompt)', '直接向当前配置的 AI 服务提问，返回 Promise<string>'],
    ['ctx.project.list() / read(path) / write(path, content)', '读取与写入当前项目文件（读取来自状态快照；写入会自动保存并刷新预览）'],
    ['ctx.project.create(path, content) / remove(path)', '新建或删除项目文件'],
    ['ctx.editor.activeFile() / getValue() / setValue(v)', '读写当前打开文件的 Monaco 内容'],
    ['ctx.editor.insertText(t) / insertHtml(html, { at })', '在光标处插入文本；insertHtml 的 at 可为 "smart"（HTML 文件插到 </body> 前），返回 Promise<boolean>'],
    ['ctx.ui.toast(msg) / confirm(opts) / showPanel({ title, content, onMount })', '提示、确认对话框与自定义底部面板；面板 HTML 会经过白名单消毒'],
    ['ctx.ui.showPanel onMount(root, panel)', 'root.querySelectorAll(sel) 返回 Promise<节点代理[]>；节点支持 addEventListener / getAttribute / setAttribute / setText / getText / toggleClass / hasClass（均为异步）'],
    ['ctx.storage.get(key, def) / set(key, val)', '插件隔离的持久化存储（webneo.plugin.<id>.* 命名空间）'],
    ['ctx.lsp.interface.status() / problems(path?)', 'LSP 对接（读）：状态、问题列表、onProblems 订阅、ensure(lang|path) 启动服务、format(path?) 格式化'],
    ['ctx.lsp.interface.registerProvider(lang, { provideCompletionItems, provideHover, provideDiagnostics })', 'LSP 对接（写）：给 HTML / CSS / JavaScript / TypeScript / JSON / PHP 挂插件 provider，与内置语言服务并行'],
    ['ctx.refreshPreview()', '手动刷新所有预览窗口'],
  ];
  const permRows = Object.entries(PLUGIN_PERMISSIONS).map(([k, v]) => [k, `${v.label} —— ${v.desc}`]);
  const content = `
    <p class="docs-p">插件就是一个普通的 JavaScript 文件：调用 <code class="inline-code">WebNeo.plugin({...})</code> 声明元信息与权限，并在 <code class="inline-code">activate(ctx)</code> 中通过 <code class="inline-code">ctx</code> 使用 WebNeo 的能力。</p>
    <h3 class="docs-h">安全模型</h3>
    <p class="docs-p">插件运行在独立的 <b>沙箱 iframe</b>（<code class="inline-code">sandbox="allow-scripts"</code>，不透明源）里，并带一条只允许内联脚本的严格 CSP：它看不到 WebNeo 的页面 DOM、<code class="inline-code">localStorage</code>、AI Key 与 <code class="inline-code">WebNeoHost</code> 原生宿主桥（文件系统/进程/终端/端口转发）；没有 <code class="inline-code">network</code> 权限时连网络也被 CSP 拦截。插件与 WebNeo 之间只通过 <code class="inline-code">postMessage</code> 通信，每个能力调用都会按 <code class="inline-code">permissions</code> 鉴权。安装前只做静态元信息解析，不会执行任何插件代码；安装时会弹出权限确认。读取类 API（project / editor / lsp / storage）读到的是一份按权限过滤、随项目变化推送的状态快照，所以保持同步；带副作用的调用与回调（命令、钩子、LSP provider、面板事件）则通过异步 RPC 完成。</p>
    <h3 class="docs-h">permissions 权限表</h3>
    <table class="docs-table">${permRows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
    <p class="docs-p">不写 <code class="inline-code">permissions</code> 的旧插件按兼容模式处理：授予除 <code class="inline-code">network</code> 外的全部常规权限，并在安装确认里特别标注。</p>
    <h3 class="docs-h">ctx API 速查</h3>
    <table class="docs-table">${apiRows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
    <h3 class="docs-h">完整模板</h3>
    <pre class="docs-pre">${highlightCode(PLUGIN_TEMPLATE, 'js')}</pre>`;

  bodyEl.innerHTML = `
    <div class="plugin-docs-actions">
      <button type="button" class="btn btn-tonal" id="pluginDocsDownload">${icon('download')}<span>下载模板 .js</span></button>
      <button type="button" class="btn btn-outlined" id="pluginDocsCopy">${icon('content_copy')}<span>复制模板</span></button>
    </div>
    <div class="docs-card">${content}</div>`;

  bodyEl.querySelector('#pluginDocsDownload')?.addEventListener('click', () => {
    download('my-webneo-plugin.js', PLUGIN_TEMPLATE, 'text/javascript');
    toast('已下载插件模板', { type: 'success' });
  });
  bodyEl.querySelector('#pluginDocsCopy')?.addEventListener('click', async () => {
    const ok = await copyText(PLUGIN_TEMPLATE);
    toast(ok ? '模板已复制' : '复制失败', { type: ok ? 'success' : 'error' });
  });

  if (!_pluginDocsBound) {
    _pluginDocsBound = true;
    const back = document.getElementById('pluginDocsBack');
    if (back) {
      back.innerHTML = icon('arrow_back');
      back.addEventListener('click', closePluginDocs);
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && page.classList.contains('open')) {
        e.preventDefault();
        closePluginDocs();
      }
    });
  }

  clearTimeout(page._closeTimer);
  page.classList.remove('closing');
  page.classList.add('open');
  page.setAttribute('aria-hidden', 'false');
  const scroller = document.getElementById('pluginDocsScroll');
  if (scroller) scroller.scrollTop = 0;
}

export function openPluginEditor(host, onInstalled) {
  const defaultCode = PLUGIN_TEMPLATE.replace("id: 'hello-webneo'", "id: 'my-plugin'").replace("name: '你好插件'", "name: '我的插件'");
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <p class="docs-p" style="margin-bottom:10px">粘贴或编写插件代码，点击「安装并启用」。如果 <code class="inline-code">id</code> 已存在则会覆盖更新。安装前会先列出插件请求的权限让你确认。</p>
    <textarea class="inp plugin-editor-area" id="pluginCodeInput" spellcheck="false" autocapitalize="off" autocomplete="off">${esc(defaultCode)}</textarea>`;
  const sh = openSheet({
    title: '编写插件',
    subtitle: 'JavaScript · 使用 WebNeo 插件 API',
    content: wrap,
    actions: [
      { label: '安装并启用', icon: 'extension', variant: 'filled', keepOpen: true, onClick: async () => {
        const code = wrap.querySelector('#pluginCodeInput').value;
        if (!code.trim()) { toast('请先输入插件代码', { type: 'error' }); return false; }
        const res = await host.installFromCode(code, { source: '粘贴的代码' });
        if (res.ok) { sh.close(); onInstalled?.(); }
        else if (!res.cancelled) toast(res.error || '安装失败', { type: 'error' });
        return false;
      } },
    ],
  });
  sh.el.querySelector('.sheet-actions').prepend(Object.assign(document.createElement('span'), { className: 'flex-spacer' }));
  // put hint text on the left of the action bar
  const hint = document.createElement('span');
  hint.className = 'sheet-action-hint';
  hint.textContent = '需要 API 说明？查看「插件开发手册」';
  sh.el.querySelector('.sheet-actions').prepend(hint);
}
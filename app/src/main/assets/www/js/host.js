// WebNeo · unified Host bridge
// -----------------------------------------------------------------------------
// One API for everything the IDE needs from its host environment:
//
//   Android native shell (window.WebNeoHost + per-launch handshake token)  →  native capabilities
//     fs.*   sandboxed workspace file system            proc.*  process runtime
//     term.* interactive terminal (pipe-driven sh)      port.*  loopback port forwarding
//     perm.* runtime permissions                         lifecycle.*  host state + keep-alive
//     store.* projects / kv / plugins                    settings.*  app settings JSON file
//     crypto.* Android Keystore secret vault              file/app/intent  downloads, installer, links
//     Every bridge call carries the top-page launch token; sandboxed iframes cannot read it.
//
//   Plain browser → Host.native === false. Storage falls back to IndexedDB/localStorage,
//   downloads fall back to <a download>; native-only calls reject with ENOTNATIVE.
//
// The bridge is gated by the one-time token delivered in the URL fragment at launch:
// index.html calls WebNeoHost.init(token) before any module loads; until that handshake
// succeeds (`window.__webneoHostBooted === true`), Host.native stays false.

const Raw = (typeof window !== 'undefined' && window.WebNeoHost) ? window.WebNeoHost : null;
// The inline head script normally finishes the handshake before modules load; retry once here in
// case it ran before the interface was attached. (Never silently fall back to browser storage
// inside the Android shell when a native host object is present.)
if (Raw && typeof window !== 'undefined' && window.__webneoHostBooted !== true && typeof window.__webneoHostBoot === 'function') {
  try { window.__webneoHostBoot(); } catch (e) { /* ignore */ }
}
const HANDLE = !!(Raw && window.__webneoHostBooted === true);
if (Raw && typeof window !== 'undefined') {
  // lets index.html's __webneoBridgeInit detect a handshake that completed *after* module load
  window.__webneoHostModuleLoaded = { booted: HANDLE, reloaded: !!window.__webneoHostModuleLoaded && !!window.__webneoHostModuleLoaded.reloaded };
}

const pending = new Map();
let seq = 0;

/** Launch token stays in the top-level page only; sandboxed iframes cannot read it. */
function bridgeToken() {
  try {
    if (typeof window.__webneoBridgeToken === 'function') return String(window.__webneoBridgeToken() || '');
    return String(window.__neoNativeTok || '');
  } catch { return ''; }
}

// Reply channel used by the native side for invoke(method, params, callbackId).
if (typeof window !== 'undefined') {
  window.__webneoBridgeReply = function (id, ok, json) {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    let val = null;
    if (json !== null && json !== undefined) {
      try { val = typeof json === 'string' ? JSON.parse(json) : json; } catch { val = json; }
    }
    // The native shell replies with the full envelope { ok, result } or { ok: false, error: { code, message } }.
    // Unwrap it so callers get the bare result (otherwise e.g. store.getAll would hand back the envelope
    // object, look "not an array", and the IDE would think there are no projects).
    if (val && typeof val === 'object' && !Array.isArray(val) && typeof val.ok === 'boolean' && ('result' in val || 'error' in val)) {
      if (val.ok) {
        p.resolve(val.result === undefined ? null : val.result);
      } else {
        const er = val.error || {};
        const err = new Error(er.message || 'host error');
        err.code = er.code || 'EHOST';
        err.data = er;
        p.reject(err);
      }
      return;
    }
    if (ok) {
      p.resolve(val);
    } else {
      const err = new Error((val && val.message) || String(val || 'host error'));
      err.code = (val && val.code) || 'EHOST';
      err.data = val;
      p.reject(err);
    }
  };
}

function notNative(method) {
  const e = new Error(`当前环境没有原生宿主（${method} 仅在 WebNeo Android 原生外壳内可用）`);
  e.code = 'ENOTNATIVE';
  return e;
}

const listeners = (typeof window !== 'undefined' && window.__webneoHostListeners) ? window.__webneoHostListeners : {};

function replay(type, fn) {
  const buf = (typeof window !== 'undefined' && Array.isArray(window.__webneoHostEvents)) ? window.__webneoHostEvents : [];
  if (!buf.length) return;
  const rest = [];
  for (const ev of buf) {
    if (ev && ev.type === type) { try { fn(ev); } catch (e) { console.warn('[WebNeo Host] listener error', e); } }
    else rest.push(ev);
  }
  if (rest.length !== buf.length && typeof window !== 'undefined') window.__webneoHostEvents = rest;
}

export const Host = {
  /** True only when running inside the native Android shell AND the launch-token handshake succeeded. */
  native: HANDLE,
  platform: HANDLE ? 'android' : 'web',
  bridgeVersion: HANDLE ? 2 : 0,

  /** Async call into the native host; resolves with `result` or rejects with { code }. */
  invoke(method, params = {}) {
    if (!HANDLE) return Promise.reject(notNative(method));
    return new Promise((resolve, reject) => {
      const id = 'h' + (++seq);
      pending.set(id, { resolve, reject });
      try {
        Raw.invoke(bridgeToken(), method, JSON.stringify(params || {}), id);
      } catch (e) {
        pending.delete(id);
        reject(e);
      }
    });
  },

  /** Synchronous call for the small whitelisted set (settings.load/save, system.info, capabilities, lifecycle.state, store.get). */
  callSync(method, params = {}) {
    if (!HANDLE) throw notNative(method);
    const raw = Raw.callSync(bridgeToken(), method, JSON.stringify(params || {}));
    const env = raw ? JSON.parse(raw) : {};
    if (!env.ok) {
      const err = new Error((env.error && env.error.message) || 'host error');
      err.code = (env.error && env.error.code) || 'EHOST';
      throw err;
    }
    return env.result;
  },

  /** Try a sync call, returning `fallback` when unavailable or failing. */
  trySync(method, params, fallback = null) {
    if (!HANDLE) return fallback;
    try { const v = Host.callSync(method, params); return v === undefined ? fallback : v; } catch { return fallback; }
  },

  /** Subscribe to native → web events (term.data, term.exit, proc.output, proc.exit, lifecycle, perm.result). */
  on(type, fn) {
    if (typeof fn !== 'function') return () => {};
    const list = listeners[type] || (listeners[type] = []);
    list.push(fn);
    replay(type, fn);
    return () => {
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    };
  },

  // -------------------------------------------------------------------------
  // Namespaced convenience wrappers
  // -------------------------------------------------------------------------
  system: {
    info: () => Host.invoke('system.info'),
    capabilities: () => Host.invoke('capabilities'),
    setTheme: (dark) => (HANDLE ? Host.invoke('system.setTheme', { theme: dark ? 'dark' : 'light' }) : Promise.resolve(null)),
    toast: (message) => (HANDLE ? Host.invoke('ui.toast', { message: String(message || '') }) : Promise.resolve(null)),
  },

  /** Native Android clipboard (reading navigator.clipboard is restricted inside WebView). */
  clipboard: {
    read: () => Host.invoke('clipboard.read'),
    write: (text) => Host.invoke('clipboard.write', { text: String(text ?? '') }),
  },

  settings: {
    /** Raw settings JSON string from the native settings file (null when none). */
    loadRaw: () => (HANDLE ? Host.trySync('settings.load', {}, null) : null),
    /** Persist the raw settings JSON string; returns true on success. */
    saveRaw: (json) => {
      if (!HANDLE) return false;
      try { Host.callSync('settings.save', { json: String(json) }); return true; } catch { return false; }
    },
  },

  store: {
    getAll: (store) => Host.invoke('store.getAll', { store }),
    get: (store, key) => Host.invoke('store.get', { store, key }),
    put: (store, value) => Host.invoke('store.put', { store, value }),
    delete: (store, key) => Host.invoke('store.delete', { store, key }),
    clear: (store) => Host.invoke('store.clear', { store }),
  },

  fs: {
    list: (path = '') => Host.invoke('fs.list', { path }),
    stat: (path) => Host.invoke('fs.stat', { path }),
    exists: (path) => Host.invoke('fs.exists', { path }),
    readText: (path, opts = {}) => Host.invoke('fs.readText', { path, ...opts }),
    writeText: (path, content, opts = {}) => Host.invoke('fs.writeText', { path, content: String(content ?? ''), ...opts }),
    readBase64: (path) => Host.invoke('fs.readBase64', { path }),
    writeBase64: (path, base64, opts = {}) => Host.invoke('fs.writeBase64', { path, base64: String(base64 || ''), ...opts }),
    mkdir: (path) => Host.invoke('fs.mkdir', { path }),
    rename: (from, to) => Host.invoke('fs.rename', { from, to }),
    copy: (from, to) => Host.invoke('fs.copy', { from, to }),
    remove: (path) => Host.invoke('fs.remove', { path }),
    tree: (path = '') => Host.invoke('fs.tree', { path }),
    usage: () => Host.invoke('fs.usage'),
  },

  proc: {
    exec: (cmd, opts = {}) => Host.invoke('proc.exec', { cmd, ...opts }),
    spawn: (cmd, opts = {}) => Host.invoke('proc.spawn', { cmd, ...opts }),
    list: () => Host.invoke('proc.list'),
    get: (id) => Host.invoke('proc.get', { id }),
    kill: (id) => Host.invoke('proc.kill', { id }),
  },

  term: {
    create: (opts = {}) => Host.invoke('term.create', opts),
    write: (id, data) => Host.invoke('term.write', { id, data: String(data ?? '') }),
    resize: (id, cols, rows) => Host.invoke('term.resize', { id, cols, rows }),
    kill: (id) => Host.invoke('term.kill', { id }),
    list: () => Host.invoke('term.list'),
  },

  port: {
    forward: (targetPort, opts = {}) => Host.invoke('port.forward', { targetPort, ...opts }),
    list: () => Host.invoke('port.list'),
    remove: (id) => Host.invoke('port.remove', { id }),
  },

  perm: {
    status: () => Host.invoke('perm.status'),
    request: (name) => Host.invoke('perm.request', { name }),
    openSettings: (kind = 'app') => Host.invoke('perm.openSettings', { kind }),
  },

  lifecycle: {
    state: () => Host.invoke('lifecycle.state'),
    keepAlive: (enabled, title) => Host.invoke('lifecycle.keepAlive', { enabled: !!enabled, title }),
  },

  crypto: {
    available: () => Host.invoke('crypto.available'),
    seal: (plain) => Host.invoke('crypto.seal', { plain: String(plain ?? '') }),
    /** Synchronous seal (native bridge supports crypto.seal in callSync) so settings.json is written with ciphertext in the same JS turn. */
    sealSync: (plain) => Host.trySync('crypto.seal', { plain: String(plain ?? '') }, null),
    open: (iv, ct) => Host.invoke('crypto.open', { iv, ct }),
    fingerprint: (plain) => Host.trySync('crypto.fingerprint', { plain: String(plain ?? '') }, ''),
  },

  net: {
    /** Native HTTP request (no browser CORS); returns { status, ok, headers, contentType, body, ... }. */
    request: (opts = {}) => Host.invoke('net.request', opts),
  },

  file: {
    saveDownload: (name, base64, mime) => Host.invoke('file.saveDownload', { name, base64, mime }),
  },

  app: {
    installApk: (name) => Host.invoke('app.installApk', { name: name || '' }),
  },

  intent: {
    open: (uri) => Host.invoke('intent.open', { uri: String(uri || '') }),
  },
};

if (typeof window !== 'undefined') {
  window.__webneoHost = Host;
}

export default Host;
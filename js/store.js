// WebNeo · persistent storage (IndexedDB with graceful fallback) + settings

const SETTINGS_KEY = 'webneo.settings.v1';

export const DEFAULT_SEED = '#1E8FFF';

const DEFAULT_SETTINGS = {
  themeMode: 'light',             // 'dark' | 'light' | 'system' (v1.2 default: light, IDE-style)
  seedColor: DEFAULT_SEED,            // MD3 dynamic color seed (WebNeo Blue)
  fontSize: 14,
  wordWrap: true,
  tabSize: 2,
  autoSave: true,
  autoRefresh: true,
  splitPreview: true,
  activeProjectId: null,
  ai: {
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: '',
    model: 'deepseek-chat',
    agent: true,
  },
};

function deepMerge(base, extra) {
  if (!extra || typeof extra !== 'object') return structuredClone(base);
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(extra)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base && typeof base[k] === 'object' && base[k] !== null) {
      out[k] = deepMerge(base[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    const merged = deepMerge(DEFAULT_SETTINGS, parsed || {});
    if (parsed && !parsed.uiV2) {
      // one-time migration for the v1.2 mobile UI rework:
      //  - the v1.0 default purple seed -> WebNeo Blue
      //  - adopt the light IDE-style theme (can still be switched back in Settings)
      if (typeof parsed.seedColor === 'string' && parsed.seedColor.toLowerCase() === '#5e5ce6') merged.seedColor = DEFAULT_SEED;
      merged.blueMigrated = true;
      merged.themeMode = 'light';
      merged.uiV2 = true;
      saveSettings(merged);
    }
    return merged;
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch (e) {
    console.warn('settings save failed', e);
  }
}

export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function debounce(fn, ms = 200) {
  let t = null;
  const wrapped = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => { t = null; fn(...args); }, ms);
  };
  wrapped.flush = (...args) => { clearTimeout(t); t = null; fn(...args); };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

/* ------------------------------------------------------------------ */
/*  IndexedDB wrapper                                                   */
/* ------------------------------------------------------------------ */

const DB_NAME = 'webneo-db';
const DB_VERSION = 1;
const STORES = ['projects', 'plugins', 'kv'];
let dbPromise = null;
let memoryFallback = null; // { storeName: Map }

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      console.warn('[WebNeo] IndexedDB unavailable, using localStorage fallback:', err && err.message);
      resolve(null);
    };
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: s === 'kv' ? 'k' : 'id' });
      };
      req.onsuccess = () => { if (!settled) { settled = true; resolve(req.result); } };
      req.onerror = () => fail(req.error);
      req.onblocked = () => fail(new Error('blocked'));
      setTimeout(() => fail(new Error('timeout')), 4000);
    } catch (e) { fail(e); }
  });
  return dbPromise;
}

function memStore() {
  if (memoryFallback) return memoryFallback;
  memoryFallback = {};
  for (const s of STORES) {
    memoryFallback[s] = new Map();
    try {
      const raw = localStorage.getItem(`webneo.fallback.${s}`);
      if (raw) for (const item of JSON.parse(raw)) memoryFallback[s].set(s === 'kv' ? item.k : item.id, item);
    } catch { /* ignore */ }
  }
  return memoryFallback;
}

function persistMem(store) {
  try {
    localStorage.setItem(`webneo.fallback.${store}`, JSON.stringify([...memStore()[store].values()]));
  } catch { /* quota exceeded — keep in memory only */ }
}

async function withStore(storeName, mode, fn) {
  const db = await openDB();
  if (!db) return fn(null);
  return new Promise((resolve, reject) => {
    let tx;
    try { tx = db.transaction(storeName, mode); } catch (e) { return reject(e); }
    const store = tx.objectStore(storeName);
    let result;
    try { result = fn(store); } catch (e) { return reject(e); }
    tx.oncomplete = () => resolve(result && result.__req ? result.__req.result : result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('tx aborted'));
  });
}

function reqResult(req) { return { __req: req }; }

export const db = {
  async getAll(store) {
    const dbc = await openDB();
    if (!dbc) return [...memStore()[store].values()];
    return withStore(store, 'readonly', (s) => reqResult(s.getAll()));
  },
  async get(store, key) {
    const dbc = await openDB();
    if (!dbc) return memStore()[store].get(store === 'kv' ? key : key) || undefined;
    return withStore(store, 'readonly', (s) => reqResult(s.get(key)));
  },
  async put(store, value) {
    const dbc = await openDB();
    if (!dbc) {
      memStore()[store].set(store === 'kv' ? value.k : value.id, value);
      persistMem(store);
      return value;
    }
    return withStore(store, 'readwrite', (s) => { s.put(value); return value; });
  },
  async delete(store, key) {
    const dbc = await openDB();
    if (!dbc) { memStore()[store].delete(key); persistMem(store); return; }
    return withStore(store, 'readwrite', (s) => { s.delete(key); });
  },
  async clear(store) {
    const dbc = await openDB();
    if (!dbc) { memStore()[store].clear(); persistMem(store); return; }
    return withStore(store, 'readwrite', (s) => { s.clear(); });
  },
};

/* ------------------------------------------------------------------ */
/*  Projects                                                            */
/* ------------------------------------------------------------------ */

export function createProject({
  name, description = '', files, entry = 'index.html', icon = 'code',
  appType = 'web', appName = '', packageName = '', versionName = '1.0', versionCode = 1, webSourcePath = '',
  binaries = {}, minSdk = 24, targetSdk = 34, iconPath = '',
}) {
  const now = Date.now();
  return {
    id: uid('prj'),
    name: name || '未命名项目',
    description,
    entry,
    icon,
    // v1.4: WebApp projects carry their packaging identity
    appType: appType === 'webapp' ? 'webapp' : 'web',
    appName: appName || name || '未命名项目',
    packageName: packageName || '',
    versionName: versionName || '1.0',
    versionCode: Number(versionCode) || 1,
    webSourcePath: webSourcePath || '',
    // v1.5: build outputs and images live outside the text file map (base64 payloads)
    binaries: { ...binaries },
    minSdk: Number(minSdk) || 24,
    targetSdk: Number(targetSdk) || 34,
    iconPath: iconPath || '',
    files: { ...files },
    // v1.6: 显式记录目录（用来保住空文件夹）
    dirs: [],
    openTabs: files && files[entry] !== undefined ? [entry] : [],
    activeFile: files && files[entry] !== undefined ? entry : null,
    aiHistory: [],
    createdAt: now,
    updatedAt: now,
  };
}

export async function listProjects() {
  const all = await db.getAll('projects');
  return all.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export async function saveProject(project) {
  project.updatedAt = Date.now();
  await db.put('projects', project);
  return project;
}

function clampSdk(v, fallback) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n >= 24 && n <= 35 ? n : fallback;
}

/** { path: { mime, size, b64 } } — binary assets such as build/*.apk or icon/*.png */
export function normalizeBinaries(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [path, v] of Object.entries(raw)) {
    if (!v || typeof v !== 'object' || typeof v.b64 !== 'string' || !v.b64) continue;
    const clean = String(path).replace(/^\/+/, '');
    if (!clean || clean.includes('..')) continue;
    out[clean] = { mime: String(v.mime || 'application/octet-stream'), size: Number(v.size) || 0, b64: v.b64 };
  }
  return out;
}

export function normalizeProject(p) {
  if (!p || typeof p !== 'object') return null;
  const files = p.files && typeof p.files === 'object' ? p.files : {};
  return {
    id: p.id || uid('prj'),
    name: String(p.name || '未命名项目').slice(0, 80),
    description: String(p.description || ''),
    entry: files[p.entry] !== undefined ? p.entry : (files['index.html'] !== undefined ? 'index.html' : Object.keys(files).find((f) => /\.html?$/i.test(f)) || 'index.html'),
    icon: p.icon || 'code',
    appType: p.appType === 'webapp' ? 'webapp' : 'web',
    appName: String(p.appName || p.name || '').slice(0, 60),
    packageName: String(p.packageName || ''),
    versionName: String(p.versionName || '1.0'),
    versionCode: Math.max(1, parseInt(p.versionCode, 10) || 1),
    webSourcePath: String(p.webSourcePath || ''),
    binaries: normalizeBinaries(p.binaries),
    minSdk: clampSdk(p.minSdk, 24),
    targetSdk: clampSdk(p.targetSdk, 34),
    iconPath: String(p.iconPath || ''),
    files,
    dirs: Array.isArray(p.dirs) ? p.dirs.filter((d) => typeof d === 'string' && d && !d.includes('..') && !d.startsWith('/')).slice(0, 500) : [],
    openTabs: Array.isArray(p.openTabs) ? p.openTabs.filter((f) => typeof f === 'string' && files[f] !== undefined) : null,
    activeFile: typeof p.activeFile === 'string' && files[p.activeFile] !== undefined ? p.activeFile : null,
    aiHistory: Array.isArray(p.aiHistory) ? p.aiHistory.slice(-30) : [],
    createdAt: p.createdAt || Date.now(),
    updatedAt: p.updatedAt || Date.now(),
  };
}

export async function exportAllData() {
  return {
    app: 'WebNeo',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: loadSettings(),
    projects: await db.getAll('projects'),
    plugins: await db.getAll('plugins'),
  };
}
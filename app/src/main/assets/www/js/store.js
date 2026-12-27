// WebNeo · persistent storage + settings
// Native Android shell: projects/plugins/kv live in the native host store (real files under the app's
// private filesDir), settings in a JSON file, and the API key vault is backed by the Android Keystore.
// Plain browser: IndexedDB + localStorage + WebCrypto (unchanged fallback).
import { Host } from './host.js';

const SETTINGS_KEY = 'webneo.settings.v1';

export const DEFAULT_SEED = '#1E8FFF';

const DEFAULT_SETTINGS = {
  themeMode: 'light',             // 'dark' | 'light' | 'system' (v1.2 default: light, IDE-style)
  seedColor: DEFAULT_SEED,            // MD3 dynamic color seed (WebNeo Blue)
  fontSize: 12,
  wordWrap: false,
  tabSize: 2,
  editorTheme: 'auto',            // 'auto' = WebNeo 明暗主题 | 'vs-dark' | 'vs' | 'hc-black' | 'hc-light' | custom id
  editorThemes: [],               // imported custom Monaco themes: [{ id, name, base, inherit, rules, colors }]
  minimap: 'off',                 // 'on' | 'off' (default off; the old 'auto' mode was removed)
  autoSave: true,
  autoSaveInterval: 60,           // seconds: 30 | 60 | 180 | 300 (default 1 minute)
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

/** Read the persisted settings object: native settings.json → legacy localStorage (migrated once) → null. */
function readRawSettings() {
  if (Host.native) {
    const raw = Host.settings.loadRaw();
    if (typeof raw === 'string' && raw) {
      try { return JSON.parse(raw); } catch { return null; }
    }
    try {
      const legacy = localStorage.getItem(SETTINGS_KEY);
      if (legacy) {
        const parsed = JSON.parse(legacy);
        const disk = JSON.parse(legacy);
        if (disk.ai) disk.ai.apiKey = '';   // never copy a plaintext key into the native settings file
        Host.settings.saveRaw(JSON.stringify(disk));
        return parsed;
      }
    } catch { /* ignore */ }
    return null;
  }
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

export function loadSettings() {
  try {
    const parsed = readRawSettings();
    const merged = deepMerge(DEFAULT_SETTINGS, parsed || {});
    if (merged.ai) {
      // v1.6 security: the API key is never stored in plaintext. Disk holds `ai.apiKeyEnc`
      // (AES-GCM ciphertext, see the vault below); the plaintext only lives in memory after
      // `unlockSettingsSecrets()` resolves. Legacy plaintext keys are sealed on first save.
      merged.ai.apiKey = '';
      merged.ai.apiKeyEnc = parsed && parsed.ai && parsed.ai.apiKeyEnc ? parsed.ai.apiKeyEnc : null;
    }
    // v1.8 editor defaults: font 12 / word wrap off / minimap off; migrate untouched legacy defaults once.
    const editorDefaultsMigrate = !!(parsed && !parsed.editorDefaultsV2);
    if (editorDefaultsMigrate) {
      if (Number(merged.fontSize) === 14) merged.fontSize = 12;
      if (merged.wordWrap === true) merged.wordWrap = false;
      merged.editorDefaultsV2 = true;
    }
    if (merged.minimap === 'auto' || (merged.minimap !== 'on' && merged.minimap !== 'off')) merged.minimap = 'off';
    if (![30, 60, 180, 300].includes(Number(merged.autoSaveInterval))) merged.autoSaveInterval = 60;
    else merged.autoSaveInterval = Number(merged.autoSaveInterval);
    if (parsed && !parsed.uiV2) {
      // one-time migration for the v1.2 mobile UI rework:
      //  - the v1.0 default purple seed -> WebNeo Blue
      //  - adopt the light IDE-style theme (can still be switched back in Settings)
      if (typeof parsed.seedColor === 'string' && parsed.seedColor.toLowerCase() === '#5e5ce6') merged.seedColor = DEFAULT_SEED;
      merged.blueMigrated = true;
      merged.themeMode = 'light';
      merged.uiV2 = true;
      // write the migrated settings straight to disk (must NOT go through scheduleSeal: the vault
      // isn't unlocked into this object yet, so sealing-schedule would mistake it for "key cleared")
      try { writeSettingsToDisk(merged); } catch { /* */ }
    } else if (parsed && parsed.ai && parsed.ai.apiKey && !parsed.ai.apiKeyEnc) {
      // migrate a legacy plaintext key: keep it in memory and re-seal it (+ strip from disk)
      merged.ai.apiKey = String(parsed.ai.apiKey);
      sealLegacyPlaintext(merged);
    } else if (editorDefaultsMigrate) {
      try { writeSettingsToDisk(merged); } catch { /* */ }
    }
    if (!merged.uiV2) merged.uiV2 = true;
    return merged;
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

/* ------------------------------------------------------------------ */
/*  Secret vault — API key sealed at rest with WebCrypto (AES-GCM 256)  */
/*  The non-extractable CryptoKey lives in IndexedDB (`kv/vault:master`); */
/*  localStorage only ever sees { iv, ct, fp }. What this does and does   */
/*  not protect against is documented in README 「安全」 section.         */
/* ------------------------------------------------------------------ */

const VAULT_KV_KEY = 'vault:master';
const VAULT_AAD = 'webneo.secret.v1';
let vaultKeyPromise = null;
let sealChain = Promise.resolve();
let secretsState = 'locked';   // 'locked' until unlockSettingsSecrets() settles — saves in that window must NOT wipe the stored ciphertext

function webCrypto() {
  return (typeof crypto !== 'undefined' && crypto.subtle) ? crypto : null;
}

function bytesToB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function getVaultKey() {
  if (vaultKeyPromise) return vaultKeyPromise;
  vaultKeyPromise = (async () => {
    const c = webCrypto();
    if (!c) return null;
    try {
      const rec = await db.get('kv', VAULT_KV_KEY);
      const existing = rec && rec.v;
      if (existing && existing.type === 'secret' && existing.algorithm && existing.algorithm.name === 'AES-GCM') return existing;
      const key = await c.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      await db.put('kv', { k: VAULT_KV_KEY, v: key });
      return key;
    } catch (e) {
      console.warn('[WebNeo] secret vault unavailable', e);
      return null;
    }
  })();
  return vaultKeyPromise;
}

async function fingerprint(plain) {
  if (Host.native) return String(Host.crypto.fingerprint(plain) || '');
  const c = webCrypto();
  if (!c) return '';
  try {
    const d = await c.subtle.digest('SHA-256', new TextEncoder().encode('webneo.fp|' + plain));
    return [...new Uint8Array(d)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch { return ''; }
}

async function sealSecret(plain, fp) {
  if (Host.native) {
    // Android Keystore (AES-256-GCM, key non-exportable): returns { v, iv, ct, fp, vault: 'android-keystore' }
    const sealed = await Host.crypto.seal(plain);
    if (!sealed) return null;
    if (!sealed.fp) sealed.fp = String(Host.crypto.fingerprint(plain) || '');
    return sealed;
  }
  const c = webCrypto();
  const key = await getVaultKey();
  if (!c || !key) return null;
  const iv = c.getRandomValues(new Uint8Array(12));
  const ct = await c.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(VAULT_AAD) }, key, new TextEncoder().encode(plain));
  return { v: 1, iv: bytesToB64(iv), ct: bytesToB64(new Uint8Array(ct)), fp: fp || await fingerprint(plain) };
}

async function openSecret(sealed) {
  if (!sealed || !sealed.iv || !sealed.ct) return '';
  if (Host.native) {
    // Ciphertext from the old WebCrypto vault is bound to this browser's IndexedDB key — it cannot be
    // opened by the Keystore: the user simply re-enters the API key once.
    if (sealed.vault !== 'android-keystore') return '';
    try { return String((await Host.crypto.open(sealed.iv, sealed.ct)) || ''); } catch { return ''; }
  }
  try {
    const c = webCrypto();
    const key = await getVaultKey();
    if (!c || !key) return '';
    const pt = await c.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(sealed.iv), additionalData: new TextEncoder().encode(VAULT_AAD) }, key, b64ToBytes(sealed.ct));
    return new TextDecoder().decode(pt);
  } catch (e) {
    console.warn('[WebNeo] secret unseal failed', e);
    return '';
  }
}

/** Write settings to localStorage with the API key stripped (ciphertext only). */
function writeSettingsToDisk(settings) {
  const disk = JSON.parse(JSON.stringify(settings));
  if (disk.ai) {
    disk.ai.apiKey = '';
    disk.ai.apiKeyEnc = (settings.ai && settings.ai.apiKeyEnc) || null;
  }
  if (Host.native) {
    Host.settings.saveRaw(JSON.stringify(disk));
    return;
  }
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(disk));
}

/** Re-seal the in-memory plaintext key whenever it changed; serialized through `sealChain`. */
function scheduleSeal(settings) {
  if (!settings || !settings.ai) return Promise.resolve();
  const plain = settings.ai.apiKey ? String(settings.ai.apiKey) : '';
  if (!plain) {
    if (secretsState === 'locked') return Promise.resolve();   // still locked: plaintext is empty simply because it hasn't been decrypted yet
    if (settings.ai.apiKeyEnc) { settings.ai.apiKeyEnc = null; try { writeSettingsToDisk(settings); } catch { /* */ } }
    return Promise.resolve();
  }
  sealChain = sealChain.then(async () => {
    try {
      const fp = await fingerprint(plain);
      if (settings.ai.apiKey !== plain) return;                    // changed while waiting
      if (settings.ai.apiKeyEnc && fp && settings.ai.apiKeyEnc.fp === fp) return; // already sealed
      if (!Host.native && !webCrypto()) { settings.ai.apiKeyEnc = null; settings.ai.apiKeyVault = 'unavailable'; return; }
      const sealed = await sealSecret(plain, fp);
      if (!sealed || settings.ai.apiKey !== plain) return;
      settings.ai.apiKeyEnc = sealed;
      settings.ai.apiKeyVault = sealed.vault || 'sealed';
      writeSettingsToDisk(settings);
    } catch (e) { console.warn('[WebNeo] seal failed', e); }
  });
  return sealChain;
}

function sealLegacyPlaintext(settings) {
  try { writeSettingsToDisk(settings); } catch { /* quota */ }
  scheduleSeal(settings);
}

export function saveSettings(settings) {
  try {
    writeSettingsToDisk(settings);
  } catch (e) {
    console.warn('settings save failed', e);
  }
  scheduleSeal(settings);
}

/** Decrypt the stored API key into `settings.ai.apiKey` (call once at startup). */
export async function unlockSettingsSecrets(settings) {
  const ai = settings && settings.ai;
  if (!ai) { secretsState = 'ready'; return false; }
  try {
    if (ai.apiKey) { if (!ai.apiKeyEnc) scheduleSeal(settings); return true; }
    if (!ai.apiKeyEnc) return false;
    const plain = await openSecret(ai.apiKeyEnc);
    if (plain) { ai.apiKey = plain; return true; }
    return false;
  } finally {
    secretsState = 'ready';
  }
}

/** Wait for any pending seal operation (used by tests / before export). */
export function secretsSettled() { return sealChain; }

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

/* ------------------------------------------------------------------ */
/*  Native host store adapter                                           */
/*  native: store.* over the JSBridge (projects → real files, plugins/kv → JSON files). */
/*  On first native launch the old IndexedDB contents (if any) are migrated once.       */
/* ------------------------------------------------------------------ */

const NATIVE_MIGRATION_KEY = '__webneo_native_migrated__';
let nativeMigration = null;

function legacyIdbGetAll(storeName) {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve([]);
      const req = indexedDB.open(DB_NAME);
      req.onerror = () => resolve([]);
      req.onsuccess = () => {
        const idb = req.result;
        try {
          if (!idb.objectStoreNames || !idb.objectStoreNames.contains(storeName)) { idb.close(); return resolve([]); }
          const tx = idb.transaction(storeName, 'readonly');
          const rq = tx.objectStore(storeName).getAll();
          rq.onsuccess = () => { try { idb.close(); } catch { /* */ } resolve(rq.result || []); };
          rq.onerror = () => { try { idb.close(); } catch { /* */ } resolve([]); };
        } catch { try { idb.close(); } catch { /* */ } resolve([]); }
      };
    } catch { resolve([]); }
  });
}

function ensureNativeMigration() {
  if (!Host.native) return Promise.resolve();
  if (nativeMigration) return nativeMigration;
  nativeMigration = (async () => {
    try {
      const done = Host.trySync('store.get', { store: 'kv', key: NATIVE_MIGRATION_KEY }, null);
      if (done && done.v) return;
      const projects = await legacyIdbGetAll('projects');
      const plugins = await legacyIdbGetAll('plugins');
      for (const p of projects || []) {
        if (!p || !p.id) continue;
        try { await Host.store.put('projects', p); } catch (e) { console.warn('[WebNeo] migrate project failed', p.id, e); }
      }
      for (const pl of plugins || []) {
        if (!pl || !pl.id) continue;
        try { await Host.store.put('plugins', pl); } catch (e) { console.warn('[WebNeo] migrate plugin failed', pl.id, e); }
      }
      await Host.store.put('kv', { k: NATIVE_MIGRATION_KEY, v: true, migratedAt: Date.now(), projects: (projects || []).length, plugins: (plugins || []).length });
    } catch (e) {
      console.warn('[WebNeo] native store migration skipped', e);
    }
  })();
  return nativeMigration;
}

export const db = {
  async getAll(store) {
    if (Host.native) {
      await ensureNativeMigration();
      const all = await Host.store.getAll(store);
      return Array.isArray(all) ? all : [];
    }
    const dbc = await openDB();
    if (!dbc) return [...memStore()[store].values()];
    return withStore(store, 'readonly', (s) => reqResult(s.getAll()));
  },
  async get(store, key) {
    if (Host.native) {
      await ensureNativeMigration();
      const rec = await Host.store.get(store, key);
      return rec === null || rec === undefined ? undefined : rec;
    }
    const dbc = await openDB();
    if (!dbc) return memStore()[store].get(store === 'kv' ? key : key) || undefined;
    return withStore(store, 'readonly', (s) => reqResult(s.get(key)));
  },
  async put(store, value) {
    if (Host.native) {
      await ensureNativeMigration();
      await Host.store.put(store, value);
      return value;
    }
    const dbc = await openDB();
    if (!dbc) {
      memStore()[store].set(store === 'kv' ? value.k : value.id, value);
      persistMem(store);
      return value;
    }
    return withStore(store, 'readwrite', (s) => { s.put(value); return value; });
  },
  async delete(store, key) {
    if (Host.native) {
      await ensureNativeMigration();
      await Host.store.delete(store, key);
      return;
    }
    const dbc = await openDB();
    if (!dbc) { memStore()[store].delete(key); persistMem(store); return; }
    return withStore(store, 'readwrite', (s) => { s.delete(key); });
  },
  async clear(store) {
    if (Host.native) {
      await ensureNativeMigration();
      await Host.store.clear(store);
      return;
    }
    const dbc = await openDB();
    if (!dbc) { memStore()[store].clear(); persistMem(store); return; }
    return withStore(store, 'readwrite', (s) => { s.clear(); });
  },
};

/* ------------------------------------------------------------------ */
/*  Projects                                                            */
/* ------------------------------------------------------------------ */

export function clampPort(v, fallback = 8080) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n >= 1 && n <= 65535 ? n : fallback;
}

/** Pick a sensible entry: requested file → index.html → index.php → first html → first php. */
export function pickEntry(files, wanted) {
  const f = files || {};
  if (wanted && f[wanted] !== undefined) return wanted;
  if (f['index.html'] !== undefined) return 'index.html';
  if (f['index.php'] !== undefined) return 'index.php';
  return Object.keys(f).find((x) => /\.html?$/i.test(x))
    || Object.keys(f).find((x) => /\.php$/i.test(x))
    || wanted || 'index.html';
}

export function createProject({
  name, description = '', files, entry = 'index.html', icon = 'code',
  appType = 'web', appName = '', packageName = '', versionName = '1.0', versionCode = 1, webSourcePath = '',
  binaries = {}, minSdk = 24, targetSdk = 34, iconPath = '', port = 8080,
}) {
  const now = Date.now();
  entry = pickEntry(files, entry);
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
    // v1.7: 项目端口（项目设置里可改；端口预览 / 终端本地服务用）
    port: clampPort(port),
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
    entry: pickEntry(files, p.entry),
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
    port: clampPort(p.port),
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
  const settings = loadSettings();
  // never export secrets — neither plaintext nor ciphertext (ciphertext is bound to this device's vault key)
  if (settings.ai) { settings.ai.apiKey = ''; settings.ai.apiKeyEnc = null; settings.ai.apiKeyVault = undefined; }
  return {
    app: 'WebNeo',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings,
    projects: await db.getAll('projects'),
    plugins: await db.getAll('plugins'),
  };
}
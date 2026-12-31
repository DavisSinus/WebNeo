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
  fontFamily: 'jetbrains-mono', // 编辑器字体：jetbrains-mono（默认）| fira-code | source-code-pro | system-mono | 自定义导入字体 id
  editorFonts: [],                // 自定义导入字体元数据：[{ id, name, family, fileName, format, size, addedAt }]，二进制在 kv 库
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
    permissionMode: '',          // '' = 按旧字段 agent 推导；'chat' = 对话模式；'ask' = Agent·按需询问；'auto' = Agent·自动审批（危险操作仍弹窗）
    autoCompress: true,         // 自动压缩上下文
    thinkingEnabled: false,     // 深度思考开关（仅当前模型在 API 配置里标记为支持时生效）
    reasoningEffort: 'medium',  // 深度思考推理强度：low / medium / high / xhigh / max（受模型可用档位限制）
    engine: 'harness',          // 统一 Harness 引擎（所有对话均由此引擎驱动）
    harnessTier: 'normal',      // Harness 档位：'normal' = 正常档（默认）；'frugal' = 节俭档
    quickzoneBudget: 3200,      // Harness 节俭档自动压缩上下文的估算 Token 预算
    profiles: [],               // multiple OpenAI-compatible API endpoints / models
    activeProfileId: '',
    tools: {},                  // { toolName: false } disables a Toolcall tool; absent = enabled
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

const AI_PROVIDER_LABELS = { deepseek: 'DeepSeek', openai: 'OpenAI', qwen: '通义千问', custom: '自定义服务' };

export function normalizeAiModels(models, fallback = '') {
  const out = [];
  const push = (v) => {
    const m = String(v || '').trim();
    if (m && !out.includes(m)) out.push(m);
  };
  if (Array.isArray(models)) models.forEach(push);
  else if (typeof models === 'string') models.split(/[\n,，]+/).forEach(push);
  push(fallback);
  return out.slice(0, 40);
}

const REASONING_EFFORT_KEYS = ['low', 'medium', 'high', 'xhigh', 'max'];

function normalizeAiModelConfigs(raw, models = []) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const allowed = new Set(Array.isArray(models) ? models : []);
  for (const [id, cfg] of Object.entries(raw)) {
    if (!id || !cfg || typeof cfg !== 'object' || Array.isArray(cfg)) continue;
    if (allowed.size && !allowed.has(id)) continue;
    const contextK = Math.max(1, Math.min(100000, Math.round(Number(cfg.contextK) || 128)));
    let efforts = Array.isArray(cfg.reasoningEfforts)
      ? [...new Set(cfg.reasoningEfforts.map((x) => String(x || '').toLowerCase()).filter((x) => REASONING_EFFORT_KEYS.includes(x)))]
      : [];
    if (!efforts.length) efforts = REASONING_EFFORT_KEYS.slice();
    out[id] = {
      displayName: String(cfg.displayName || '').trim().slice(0, 80),
      contextK,
      supportsImage: !!cfg.supportsImage,
      supportsReasoning: !!cfg.supportsReasoning,
      reasoningEfforts: efforts,
    };
  }
  return out;
}

function normalizeAiProfile(raw) {
  const models = normalizeAiModels(raw && raw.models, raw && raw.model);
  const rawModel = String((raw && raw.model) || '').trim();
  const selected = rawModel && models.includes(rawModel) ? rawModel : (models[0] || '');
  return {
    id: String((raw && raw.id) || uid('api')),
    name: String((raw && raw.name) || '未命名服务').slice(0, 60),
    provider: String((raw && raw.provider) || 'custom'),
    baseUrl: String((raw && raw.baseUrl) || '').trim(),
    apiKey: raw && typeof raw.apiKey === 'string' ? raw.apiKey : '',
    apiKeyEnc: raw && raw.apiKeyEnc ? raw.apiKeyEnc : null,
    model: selected,
    models,
    thinkingModels: normalizeAiModels(raw && raw.thinkingModels, ''),
    modelConfigs: normalizeAiModelConfigs(raw && raw.modelConfigs, models),
    enabled: !(raw && raw.enabled === false),
  };
}

/** Currently selected API profile (enabled profiles only; falls back to the first enabled one). */
export function getActiveAiProfile(settings) {
  const ai = settings && settings.ai;
  if (!ai) return null;
  const profiles = Array.isArray(ai.profiles) ? ai.profiles : [];
  if (!profiles.length) return null;
  const active = profiles.find((p) => p.id === ai.activeProfileId);
  if (active && active.enabled !== false) return active;
  return profiles.find((p) => p.enabled !== false) || null;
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
        // Legacy localStorage fallback: return the plaintext copy; loadSettings() seals it and only then
        // writes settings.json, so a crash/update mid-seal never loses the key.
        return JSON.parse(legacy);
      }
    } catch { /* ignore */ }
    return null;
  }
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function legacyLocalSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? obj : null;
  } catch { return null; }
}

function aiHasSecret(obj) {
  return !!(obj && typeof obj === 'object' && (obj.apiKey || obj.apiKeyEnc));
}

/**
 * Older native builds copied the legacy localStorage settings into settings.json while stripping the
 * plaintext API key (and before the ciphertext was sealed), leaving settings.json with an empty key.
 * The original legacy localStorage usually still holds the key (plaintext or old WebCrypto ciphertext),
 * so recover it into the migrated profile instead of showing an empty API key after an update.
 */
function recoverNativeKeyFromLegacy(parsed) {
  if (!Host.native || !parsed || typeof parsed !== 'object') return parsed;
  const legacy = legacyLocalSettings();
  if (!legacy || !legacy.ai || typeof legacy.ai !== 'object') return parsed;
  const pai = parsed.ai && typeof parsed.ai === 'object' ? parsed.ai : {};
  const parsedProfiles = Array.isArray(pai.profiles) ? pai.profiles : [];
  if (aiHasSecret(pai) || parsedProfiles.some(aiHasSecret)) return parsed;
  const legacyProfiles = Array.isArray(legacy.ai.profiles) ? legacy.ai.profiles : [];
  const legacyKeyed = legacyProfiles.filter(aiHasSecret);
  const legacyTop = aiHasSecret(legacy.ai);
  if (!legacyKeyed.length && !legacyTop) return parsed;
  let out;
  try { out = JSON.parse(JSON.stringify(parsed)); } catch { return parsed; }
  out.ai = out.ai && typeof out.ai === 'object' ? out.ai : {};
  if (!Array.isArray(out.ai.profiles)) out.ai.profiles = [];
  const profs = out.ai.profiles;
  const copySecret = (dst, src) => {
    if (!dst || !src || aiHasSecret(dst)) return;
    if (src.apiKey) dst.apiKey = String(src.apiKey);
    if (src.apiKeyEnc) { dst.apiKeyEnc = src.apiKeyEnc; dst.apiKeyVault = src.apiKeyVault; }
  };
  for (const lp of legacyKeyed) {
    if (!lp || typeof lp !== 'object') continue;
    let target = lp.id ? profs.find((p) => p && p.id === lp.id) : null;
    if (!target && profs.length === 1 && legacyKeyed.length === 1) target = profs[0];
    if (target) copySecret(target, lp);
    else if (!profs.length && legacyKeyed.length === 1) copySecret(out.ai, lp);
  }
  if (legacyTop) {
    if (profs.length) {
      const target = profs.find((p) => p && p.id === legacy.ai.activeProfileId)
        || profs.find((p) => p && p.id === out.ai.activeProfileId)
        || profs.find((p) => p && !aiHasSecret(p)) || profs[0];
      copySecret(target, legacy.ai);
    } else {
      copySecret(out.ai, legacy.ai);
    }
  }
  return out;
}

export function loadSettings() {
  try {
    let parsed = readRawSettings();
    parsed = recoverNativeKeyFromLegacy(parsed);
    if (parsed && parsed.ai && typeof parsed.ai === 'object') {
      if (Array.isArray(parsed.ai.profiles)) {
        for (const rp of parsed.ai.profiles) {
          if (rp && rp.id && rp.apiKeyEnc) sealedVaultArchive.set(String(rp.id), rp.apiKeyEnc);
        }
      }
    }
    const merged = deepMerge(DEFAULT_SETTINGS, parsed || {});
    let aiProfilesMigrate = false;
    if (merged.ai) {
      // Multiple API profiles / models. Older versions stored a single baseUrl + apiKey + model
      // under `ai`; migrate those into a profile on first load. Plaintext keys only live in memory
      // after unlock (disk stores per-profile `apiKeyEnc`, see the vault below).
      const rawAi = (parsed && parsed.ai && typeof parsed.ai === 'object') ? parsed.ai : {};
      const rawProfiles = Array.isArray(rawAi.profiles) ? rawAi.profiles : [];
      const profiles = [];
      for (const rp of rawProfiles) {
        if (!rp || typeof rp !== 'object') continue;
        profiles.push(normalizeAiProfile(rp));
      }
      if (!profiles.length) {
        aiProfilesMigrate = true;
        const provider = String(rawAi.provider || merged.ai.provider || 'deepseek');
        const models = normalizeAiModels(rawAi.models, rawAi.model || merged.ai.model || 'deepseek-chat');
        const prof = normalizeAiProfile({
          id: 'default',
          name: AI_PROVIDER_LABELS[provider] || (provider === 'custom' ? '自定义服务' : provider),
          provider,
          baseUrl: rawAi.baseUrl || merged.ai.baseUrl || 'https://api.deepseek.com/v1',
          model: models[0],
          models,
          apiKey: rawAi.apiKey ? String(rawAi.apiKey) : '',
          apiKeyEnc: rawAi.apiKeyEnc || null,
        });
        profiles.push(prof);
      }
      merged.ai.profiles = profiles;
      const savedActive = profiles.find((p) => p.id === merged.ai.activeProfileId);
      if (!savedActive || savedActive.enabled === false) {
        const firstEnabled = profiles.find((p) => p.enabled !== false);
        merged.ai.activeProfileId = firstEnabled ? firstEnabled.id : (savedActive ? savedActive.id : (profiles[0]?.id || ''));
      }
      // Never lose a stored ciphertext just because an update/migration rebuilt the profile objects.
      for (const p of profiles) {
        if (p.apiKeyEnc) sealedVaultArchive.set(p.id, p.apiKeyEnc);
        else if (sealedVaultArchive.has(p.id)) p.apiKeyEnc = sealedVaultArchive.get(p.id);
      }
      if (!merged.ai.tools || typeof merged.ai.tools !== 'object' || Array.isArray(merged.ai.tools)) merged.ai.tools = {};
      // 统一 Harness：旧版的 quickzone / classic 二选一迁移为 Harness 档位；默认正常档。
      const rawTier = rawAi.harnessTier;
      merged.ai.harnessTier = (rawTier === 'frugal' || rawTier === 'normal') ? rawTier : 'normal';
      merged.ai.engine = 'harness';
      const qzBudget = Number(merged.ai.quickzoneBudget);
      merged.ai.quickzoneBudget = Number.isFinite(qzBudget) && qzBudget > 0 ? Math.max(1500, Math.min(6000, Math.round(qzBudget))) : 3200;
      const active = getActiveAiProfile(merged);
      // keep legacy single-profile fields mirrored for older callers (disk strips plaintext+enc)
      if (active) {
        merged.ai.provider = active.provider;
        merged.ai.baseUrl = active.baseUrl;
        merged.ai.model = active.model;
        merged.ai.apiKey = active.apiKey || '';
        merged.ai.apiKeyEnc = active.apiKeyEnc || null;
      }
    }
    // v1.8 editor defaults: font 12 / word wrap off / minimap off; migrate untouched legacy defaults once.
    const editorDefaultsMigrate = !!(parsed && !parsed.editorDefaultsV2);
    if (editorDefaultsMigrate) {
      if (Number(merged.fontSize) === 14) merged.fontSize = 12;
      if (merged.wordWrap === true) merged.wordWrap = false;
      merged.editorDefaultsV2 = true;
    }
    if (merged.minimap === 'auto' || (merged.minimap !== 'on' && merged.minimap !== 'off')) merged.minimap = 'off';
    if (!Array.isArray(merged.editorFonts)) merged.editorFonts = [];
    merged.editorFonts = merged.editorFonts.filter((f) => f && typeof f === 'object' && typeof f.id === 'string' && f.id
      && merged.editorFonts.indexOf(f) === merged.editorFonts.findIndex((x) => x && x.id === f.id));
    const builtinFontIds = ['jetbrains-mono', 'fira-code', 'source-code-pro', 'system-mono'];
    if (!builtinFontIds.includes(merged.fontFamily) && !merged.editorFonts.some((f) => f.id === merged.fontFamily)) merged.fontFamily = 'jetbrains-mono';
    if (![30, 60, 180, 300].includes(Number(merged.autoSaveInterval))) merged.autoSaveInterval = 60;
    else merged.autoSaveInterval = Number(merged.autoSaveInterval);
    let uiV2Migrate = false;
    if (parsed && !parsed.uiV2) {
      // one-time migration for the v1.2 mobile UI rework:
      //  - the v1.0 default purple seed -> WebNeo Blue
      //  - adopt the light IDE-style theme (can still be switched back in Settings)
      if (typeof parsed.seedColor === 'string' && parsed.seedColor.toLowerCase() === '#5e5ce6') merged.seedColor = DEFAULT_SEED;
      merged.blueMigrated = true;
      merged.themeMode = 'light';
      merged.uiV2 = true;
      uiV2Migrate = true;
    }
    if (!merged.uiV2) merged.uiV2 = true;
    const hasPlainKey = !!(merged.ai && Array.isArray(merged.ai.profiles) && merged.ai.profiles.some((p) => p.apiKey))
      || !!(parsed && parsed.ai && parsed.ai.apiKey && !parsed.ai.apiKeyEnc);
    if (hasPlainKey) {
      // Legacy plaintext key(s): keep them in memory and re-seal them (+ strip from disk).
      sealLegacyPlaintext(merged);
    } else if (uiV2Migrate || editorDefaultsMigrate || aiProfilesMigrate) {
      try { writeSettingsToDisk(merged); } catch { /* */ }
    }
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
const VAULT_BACKUP_PREFIX = 'vault:backup:';
const VAULT_BACKUP_KEY_ID = 'vault:backupKey';
const VAULT_BACKUP_AAD = 'webneo.secret.backup.v1';
let vaultKeyPromise = null;
let nativeBackupKeyPromise = null;
const backupFpArchive = new Map();   // profileId → fp|metaSignature of the last known native kv backup
let sealChain = Promise.resolve();
let secretsState = 'locked';   // 'locked' until unlockSettingsSecrets() settles — saves in that window must NOT wipe the stored ciphertext
const sealedVaultArchive = new Map();   // profileId → last known ciphertext, protects against update/migration races
const unlockedProfileIds = new Set();
const clearedProfileIds = new Set();   // profiles whose stored ciphertext was actually decrypted this session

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
    let sealed = null;
    if (Host.crypto && typeof Host.crypto.sealSync === 'function') {
      try { sealed = Host.crypto.sealSync(plain); } catch { sealed = null; }
    }
    if (!sealed) sealed = await Host.crypto.seal(plain);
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

/** True when the ciphertext was sealed by the vault available in the current runtime. */
function sealedMatchesHost(sealed) {
  if (!sealed || typeof sealed !== 'object') return false;
  return Host.native ? sealed.vault === 'android-keystore' : sealed.vault !== 'android-keystore';
}

/** Decrypt a WebCrypto AES-GCM payload with the legacy IndexedDB CryptoKey (pre-Keystore builds). */
async function openWebCryptoSecret(sealed) {
  if (!sealed || !sealed.iv || !sealed.ct) return '';
  try {
    const c = webCrypto();
    if (!c) return '';
    // In the native shell `db.get` points at the native store, so read the old WebView IndexedDB
    // directly when recovering a key sealed before the Android Keystore vault existed.
    const key = Host.native ? await legacyVaultKey() : await getVaultKey();
    if (!key) return '';
    const pt = await c.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(sealed.iv), additionalData: new TextEncoder().encode(VAULT_AAD) }, key, b64ToBytes(sealed.ct));
    return new TextDecoder().decode(pt);
  } catch (e) {
    console.warn('[WebNeo] secret unseal failed', e);
    return '';
  }
}

async function openSecret(sealed) {
  if (!sealed || !sealed.iv || !sealed.ct) return '';
  if (Host.native) {
    if (sealed.vault === 'android-keystore') {
      try { return String((await Host.crypto.open(sealed.iv, sealed.ct)) || ''); } catch { return ''; }
    }
    // Update path: builds before the native vault stored {iv, ct} sealed by WebCrypto in the WebView's
    // IndexedDB. That data survives APK updates, so recover it here; unlockSettingsSecrets() re-seals
    // it with Android Keystore right after, instead of showing an empty API key after an update.
    return await openWebCryptoSecret(sealed);
  }
  return await openWebCryptoSecret(sealed);
}

/** Read the pre-native CryptoKey from the WebView IndexedDB (bypassing the native db adapter). */
function legacyVaultKey() {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(DB_NAME);
      req.onerror = () => resolve(null);
      req.onsuccess = () => {
        const idb = req.result;
        try {
          if (!idb.objectStoreNames || !idb.objectStoreNames.contains('kv')) { idb.close(); return resolve(null); }
          const tx = idb.transaction('kv', 'readonly');
          const rq = tx.objectStore('kv').get(VAULT_KV_KEY);
          rq.onsuccess = () => {
            const rec = rq.result;
            const existing = rec && rec.v;
            try { idb.close(); } catch { /* */ }
            resolve(existing && existing.type === 'secret' && existing.algorithm && existing.algorithm.name === 'AES-GCM' ? existing : null);
          };
          rq.onerror = () => { try { idb.close(); } catch { /* */ } resolve(null); };
        } catch {
          try { idb.close(); } catch { /* */ }
          resolve(null);
        }
      };
    } catch { resolve(null); }
  });
}

/* ------------------------------------------------------------------ */
/*  Native key backup (independent of settings.json + Android Keystore) */
/*  An AES-GCM copy is kept in the native host kv store, encrypted by a  */
/*  random app backup key stored in a separate kv record. It survives   */
/*  APK updates even if the Keystore key becomes unusable or settings   */
/*  are lost, and is deleted whenever the user clears/deletes a key.    */
/* ------------------------------------------------------------------ */

function getNativeBackupKey() {
  if (nativeBackupKeyPromise) return nativeBackupKeyPromise;
  nativeBackupKeyPromise = (async () => {
    if (!Host.native) return null;
    const c = webCrypto();
    if (!c || !c.subtle) return null;
    let b64 = '';
    try {
      const rec = await Host.store.get('kv', VAULT_BACKUP_KEY_ID);
      b64 = rec && rec.v && typeof rec.v.key === 'string' ? rec.v.key : '';
    } catch { /* first run */ }
    let raw;
    if (b64) {
      try { raw = b64ToBytes(b64); } catch { raw = null; }
    }
    if (!raw || raw.length !== 32) {
      raw = c.getRandomValues(new Uint8Array(32));
      b64 = bytesToB64(raw);
      try {
        await Host.store.put('kv', { k: VAULT_BACKUP_KEY_ID, v: { v: 1, key: b64 } });
      } catch (e) {
        console.warn('[WebNeo] backup key persist failed', e);
        return null;
      }
    }
    return await c.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  })().catch((e) => {
    console.warn('[WebNeo] backup key unavailable', e);
    nativeBackupKeyPromise = null;
    return null;
  });
  return nativeBackupKeyPromise;
}

function backupProfileMeta(p) {
  return {
    id: String(p.id || ''),
    name: String(p.name || '未命名服务').slice(0, 60),
    provider: String(p.provider || 'custom'),
    baseUrl: String(p.baseUrl || ''),
    model: String(p.model || ''),
    models: Array.isArray(p.models) ? p.models.slice(0, 40).map(String) : [],
  };
}

/** Store an AES-GCM backup of the profile's plaintext key in the native kv store. */
async function writeNativeKeyBackup(p, fp, plainOverride) {
  if (!Host.native || !p || !p.id) return false;
  const plain = String(plainOverride !== undefined ? plainOverride : (p.apiKey || ''));
  if (!plain) return false;
  const fpNow = String(fp || Host.crypto.fingerprint(plain) || '');
  const meta = backupProfileMeta(p);
  const sig = `${fpNow}|${JSON.stringify(meta)}`;
  try {
    if (backupFpArchive.get(p.id) === sig) return true;
    // Cheap skip on boot: if a backup with the same key fingerprint + metadata already exists, reuse it.
    try {
      const existing = await Host.store.get('kv', VAULT_BACKUP_PREFIX + p.id);
      const ev = existing && existing.v;
      if (ev && ev.v === 1 && ev.iv && ev.ct && ev.fp === fpNow && JSON.stringify(ev.profile || null) === JSON.stringify(meta)) {
        backupFpArchive.set(p.id, sig);
        return true;
      }
    } catch { /* write a fresh backup below */ }
    const key = await getNativeBackupKey();
    const c = webCrypto();
    if (!key || !c || !c.subtle) return false;
    const iv = c.getRandomValues(new Uint8Array(12));
    const ct = await c.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(VAULT_BACKUP_AAD) },
      key,
      new TextEncoder().encode(plain),
    );
    await Host.store.put('kv', {
      k: VAULT_BACKUP_PREFIX + p.id,
      v: { v: 1, iv: bytesToB64(iv), ct: bytesToB64(new Uint8Array(ct)), fp: fpNow, profile: meta },
    });
    backupFpArchive.set(p.id, sig);
    return true;
  } catch (e) {
    console.warn('[WebNeo] native key backup failed', e);
    return false;
  }
}

async function readNativeKeyBackup(profileId) {
  if (!Host.native || !profileId) return null;
  try {
    const rec = await Host.store.get('kv', VAULT_BACKUP_PREFIX + profileId);
    const v = rec && rec.v;
    if (!v || v.v !== 1 || !v.iv || !v.ct) return null;
    const key = await getNativeBackupKey();
    const c = webCrypto();
    if (!key || !c || !c.subtle) return null;
    const pt = await c.subtle.decrypt(
      { name: 'AES-GCM', iv: b64ToBytes(v.iv), additionalData: new TextEncoder().encode(VAULT_BACKUP_AAD) },
      key,
      b64ToBytes(v.ct),
    );
    const plain = new TextDecoder().decode(pt);
    if (!plain) return null;
    return { plain, fp: String(v.fp || ''), profile: v.profile && typeof v.profile === 'object' ? v.profile : null };
  } catch (e) {
    return null;
  }
}

async function deleteNativeKeyBackup(profileId) {
  if (!Host.native) return;
  const id = String(profileId || '');
  if (!id) return;
  backupFpArchive.delete(id);
  try { await Host.store.delete('kv', VAULT_BACKUP_PREFIX + id); } catch (e) { console.warn('[WebNeo] backup delete failed', e); }
}

async function listNativeKeyBackupIds() {
  if (!Host.native) return [];
  try {
    const all = await Host.store.getAll('kv');
    const out = [];
    for (const rec of (Array.isArray(all) ? all : [])) {
      const k = rec && typeof rec.k === 'string' ? rec.k : '';
      if (k.startsWith(VAULT_BACKUP_PREFIX)) out.push(k.slice(VAULT_BACKUP_PREFIX.length));
    }
    return out;
  } catch { return []; }
}

/** Remove every native key backup (used by 清空全部数据). */
export async function clearNativeKeyBackups() {
  if (!Host.native) return;
  backupFpArchive.clear();
  try {
    const ids = await listNativeKeyBackupIds();
    for (const id of ids) { try { await Host.store.delete('kv', VAULT_BACKUP_PREFIX + id); } catch { /* */ } }
    try { await Host.store.delete('kv', VAULT_BACKUP_KEY_ID); } catch { /* */ }
    nativeBackupKeyPromise = null;
  } catch { /* */ }
}

/** Native synchronous Keystore seal before the first disk write, closing the async gap. */
function sealPlaintextSynchronously(settings) {
  if (!Host.native || !settings || !settings.ai) return;
  const sealSync = Host.crypto && typeof Host.crypto.sealSync === 'function' ? Host.crypto.sealSync : null;
  if (!sealSync) return;
  const profiles = Array.isArray(settings.ai.profiles) ? settings.ai.profiles : [];
  for (const p of profiles) {
    if (!p || typeof p !== 'object' || !p.apiKey) continue;
    const plain = String(p.apiKey);
    try {
      const fp = String(Host.crypto.fingerprint(plain) || '');
      if (p.apiKeyEnc && sealedMatchesHost(p.apiKeyEnc) && fp && p.apiKeyEnc.fp === fp) {
        sealedVaultArchive.set(p.id, p.apiKeyEnc);
        continue;
      }
      const sealed = sealSync(plain);
      if (sealed && typeof sealed === 'object' && sealed.iv && sealed.ct) {
        if (!sealed.fp) sealed.fp = fp;
        p.apiKeyEnc = sealed;
        p.apiKeyVault = sealed.vault || 'android-keystore';
        sealedVaultArchive.set(p.id, sealed);
      } else {
        // Never leave a ciphertext for an older key in place when this key could not be sealed:
        // next boot would decrypt the old key instead of restoring the backup. The async backup
        // in the kv store still holds the new key.
        if (p.apiKeyEnc) { p.apiKeyEnc = null; p.apiKeyVault = undefined; }
        sealedVaultArchive.delete(p.id);
      }
    } catch (e) {
      console.warn('[WebNeo] sync seal failed', e);
      if (p.apiKeyEnc) { p.apiKeyEnc = null; p.apiKeyVault = undefined; }
      sealedVaultArchive.delete(p.id);
    }
  }
}

/** Write settings to localStorage with the API key stripped (ciphertext only). */
function writeSettingsToDisk(settings) {
  const disk = JSON.parse(JSON.stringify(settings));
  if (disk.ai) {
    disk.ai.apiKey = '';
    disk.ai.apiKeyEnc = null;
    if (Array.isArray(disk.ai.profiles)) {
      const src = Array.isArray(settings.ai.profiles) ? settings.ai.profiles : [];
      disk.ai.profiles = disk.ai.profiles.map((p) => {
        const orig = src.find((x) => x && x.id === p.id);
        let enc = orig && orig.apiKeyEnc ? orig.apiKeyEnc : null;
        // Only fall back to the archived ciphertext when there is no in-memory plaintext (locked
        // state). With a plaintext key present, an old archived ciphertext would be a stale key.
        if (!enc && !(orig && orig.apiKey)) enc = sealedVaultArchive.get(p.id) || null;
        return { ...p, apiKey: '', apiKeyEnc: enc };
      });
    }
  }
  if (Host.native) {
    return Host.settings.saveRaw(JSON.stringify(disk));
  }
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(disk));
  return true;
}

/** Re-seal the in-memory plaintext key whenever it changed; serialized through `sealChain`. */
function scheduleSeal(settings) {
  if (!settings || !settings.ai) return Promise.resolve();
  const ai = settings.ai;
  const profiles = Array.isArray(ai.profiles) ? ai.profiles : [];
  sealChain = sealChain.then(async () => {
    let changed = false;
    let touched = false;
    for (const p of profiles) {
      if (!p || typeof p !== 'object') continue;
      const plain = p.apiKey ? String(p.apiKey) : '';
      if (!plain) {
        // Empty plaintext only means the user really cleared the key if this session decrypted that profile.
        // While locked — or if decryption failed — keep the stored ciphertext untouched.
        if (secretsState === 'locked' || !unlockedProfileIds.has(p.id)) continue;
        const hadSecret = !!(p.apiKeyEnc || sealedVaultArchive.has(p.id) || clearedProfileIds.has(p.id));
        if (p.apiKeyEnc) { p.apiKeyEnc = null; p.apiKeyVault = undefined; }
        sealedVaultArchive.delete(p.id);
        clearedProfileIds.delete(p.id);
        await deleteNativeKeyBackup(p.id);
        if (hadSecret) changed = true;
        continue;
      }
      touched = true;
      let fp = '';
      try {
        fp = await fingerprint(plain);
        if (p.apiKey !== plain) continue;
        // Re-seal when the stored ciphertext belongs to the other vault (e.g. legacy WebCrypto key
        // recovered inside the native shell); a matching fingerprint alone is not enough.
        if (p.apiKeyEnc && sealedMatchesHost(p.apiKeyEnc) && fp && p.apiKeyEnc.fp === fp) {
          sealedVaultArchive.set(p.id, p.apiKeyEnc);
          await writeNativeKeyBackup(p, fp, plain);
          continue;
        }
        if (!Host.native && !webCrypto()) { p.apiKeyEnc = null; p.apiKeyVault = 'unavailable'; changed = true; continue; }
        const sealed = await sealSecret(plain, fp);
        if (!sealed || p.apiKey !== plain) continue;
        p.apiKeyEnc = sealed;
        p.apiKeyVault = sealed.vault || 'sealed';
        sealedVaultArchive.set(p.id, sealed);
        changed = true;
      } catch (e) {
        console.warn('[WebNeo] seal failed', e);
        // Drop a stale ciphertext for an older key so it cannot shadow the kv backup on next boot.
        if (fp && p.apiKey === plain && p.apiKeyEnc && p.apiKeyEnc.fp && p.apiKeyEnc.fp !== fp) {
          p.apiKeyEnc = null; p.apiKeyVault = undefined;
          sealedVaultArchive.delete(p.id);
          changed = true;
        }
      }
      // Even if Keystore sealing failed, keep the AES-GCM backup so the key can be recovered next boot.
      if (p.apiKey === plain) { try { await writeNativeKeyBackup(p, fp, plain); } catch { /* */ } }
    }
    if (changed || touched) {
      let saved = false;
      try { saved = writeSettingsToDisk(settings); } catch { /* */ }
      // Once a new/cleared key is persisted to the native settings.json, the legacy localStorage
      // copy is no longer needed and must not resurrect an intentionally cleared key on next launch.
      if (saved && Host.native && changed) { try { localStorage.removeItem(SETTINGS_KEY); } catch { /* */ } }
    }
  });
  return sealChain;
}

function sealLegacyPlaintext(settings) {
  // Keep the legacy plaintext on disk until the async seal succeeds (boot awaits secretsSettled),
  // instead of stripping it immediately and risking an empty key if the app is closed/updated.
  scheduleSeal(settings);
}

export function saveSettings(settings) {
  // Native: seal synchronously BEFORE the first disk write so settings.json never goes out with a
  // null ciphertext while the async seal is still in flight (a kill/update right then lost the key).
  sealPlaintextSynchronously(settings);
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
  let needsReseal = false;
  try {
    let ok = false;
    const profiles = Array.isArray(ai.profiles) ? ai.profiles : [];
    for (const p of profiles) {
      if (!p || typeof p !== 'object') continue;
      if (p.apiKey) {
        ok = true; unlockedProfileIds.add(p.id);
        if (p.apiKeyEnc && !sealedMatchesHost(p.apiKeyEnc)) needsReseal = true;
        continue;
      }
      let plain = '';
      let fromStored = false;
      if (p.apiKeyEnc) {
        plain = await openSecret(p.apiKeyEnc);
        fromStored = !!plain;
      }
      if (!plain && Host.native && p.id) {
        // Keystore key may be unusable after an OS/update change, or settings.json lost its ciphertext.
        const backup = await readNativeKeyBackup(p.id);
        if (backup && backup.plain) {
          plain = backup.plain;
          needsReseal = true; // rewrite with the current Keystore (and refresh settings.json)
        }
      }
      if (plain) {
        p.apiKey = plain; ok = true; unlockedProfileIds.add(p.id);
        if (!fromStored || !p.apiKeyEnc || !sealedMatchesHost(p.apiKeyEnc)) needsReseal = true;
      }
    }
    // Recover profiles entirely missing from settings.json from their native backups.
    let restoredAny = false;
    if (Host.native) {
      const ids = await listNativeKeyBackupIds();
      for (const id of ids) {
        if (!id || profiles.some((p) => p && p.id === id)) continue;
        const backup = await readNativeKeyBackup(id);
        if (!backup || !backup.plain) continue;
        const meta = backup.profile && typeof backup.profile === 'object' ? backup.profile : {};
        const prof = normalizeAiProfile({ ...meta, id, apiKey: backup.plain, apiKeyEnc: null });
        prof.apiKey = backup.plain;
        prof.apiKeyEnc = null;
        profiles.push(prof);
        unlockedProfileIds.add(id);
        ok = true; restoredAny = true; needsReseal = true;
      }
      if (restoredAny) {
        // Drop the placeholder DeepSeek profile created by DEFAULT_SETTINGS when settings.json was lost.
        const emptyDefault = profiles.findIndex((p) => p && p.id === 'default' && !p.apiKey && !p.apiKeyEnc
          && (p.baseUrl || '') === 'https://api.deepseek.com/v1' && (p.name === 'DeepSeek' || p.name === '未命名服务'));
        if (emptyDefault >= 0 && profiles.length > 1 && profiles.some((p) => p && p.apiKey)) profiles.splice(emptyDefault, 1);
        ai.profiles = profiles;
      }
    }
    // Legacy fallback (only if a profile somehow lacks a key and old field is present)
    if (!ok && ai.apiKeyEnc) {
      const plain = await openSecret(ai.apiKeyEnc);
      if (plain) { ai.apiKey = plain; ok = true; if (!sealedMatchesHost(ai.apiKeyEnc)) needsReseal = true; }
    }
    if (profiles.length) {
      let active = profiles.find((p) => p.id === ai.activeProfileId) || profiles[0];
      if (restoredAny && active && !active.apiKey) {
        const withKey = profiles.find((p) => p && p.apiKey);
        if (withKey) { active = withKey; ai.activeProfileId = withKey.id; }
      }
      if (active) {
        if (!ai.activeProfileId || !profiles.some((p) => p.id === ai.activeProfileId)) ai.activeProfileId = active.id;
        ai.apiKey = active.apiKey || '';
        if (active.apiKey && (!active.apiKeyEnc || !sealedMatchesHost(active.apiKeyEnc))) needsReseal = true;
      }
    }
    // Make sure every unlocked native key has an AES-GCM backup in the native kv store.
    if (Host.native) {
      for (const p of profiles) {
        if (!p || !p.id || !p.apiKey || !unlockedProfileIds.has(p.id)) continue;
        try { await writeNativeKeyBackup(p, String(Host.crypto.fingerprint(p.apiKey) || ''), p.apiKey); } catch { /* */ }
      }
    }
    return ok;
  } finally {
    secretsState = 'ready';
    // Re-seal recovered legacy (WebCrypto)/backup keys with the current host vault and persist settings.json.
    if (needsReseal) scheduleSeal(settings);
  }
}

/** Explicitly forget a profile's stored secret (only when the user clears/deletes the key). */
export function clearProfileSecret(profileId) {
  if (!profileId) return;
  const id = String(profileId);
  unlockedProfileIds.add(id);
  clearedProfileIds.add(id);
  sealedVaultArchive.delete(id);
  deleteNativeKeyBackup(id);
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
  binaries = {}, minSdk = 24, targetSdk = 34, iconPath = '', port = 8080, dirs = [],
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
    dirs: [...new Set((Array.isArray(dirs) ? dirs : []).map((d) => String(d || '').replace(/^\/+|\/+$/g, '')).filter((d) => d && !d.includes('..') && !d.startsWith('/')))].sort(),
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
  if (settings.ai) {
    settings.ai.apiKey = ''; settings.ai.apiKeyEnc = null; settings.ai.apiKeyVault = undefined;
    if (Array.isArray(settings.ai.profiles)) {
      settings.ai.profiles = settings.ai.profiles.map((p) => ({ ...p, apiKey: '', apiKeyEnc: null, apiKeyVault: undefined }));
    }
  }
  return {
    app: 'WebNeo',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings,
    projects: await db.getAll('projects'),
    plugins: await db.getAll('plugins'),
  };
}
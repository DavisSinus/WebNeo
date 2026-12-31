// WebNeo · WebappManifest.json (project-level packaging descriptor)
// WebApp projects keep this file at the project root; the APK compiler reads it so a
// project can be re-opened / re-packed later with exactly the same package identity.

export const MANIFEST_NAME = 'WebappManifest.json';
export const WEBAPP_SOURCE_DIR = 'native';

export const PROJECT_TYPES = ['APK', 'PWA'];
export const PACKAGING_MODES = ['COMPILE', 'ONLINE'];
export const RESOURCE_MODES = ['BUNDLED_ASSETS', 'REMOTE'];
export const PERF_MODES = ['BALANCED', 'SPEED', 'SIZE'];

function normEnum(value, allowed, fallback) {
  const v = String(value || '').trim().toUpperCase();
  return allowed.includes(v) ? v : fallback;
}

function normRelPath(value) {
  return String(value || '').trim().replace(/^\/+|\/+$/g, '');
}

function clampSdk(value, fallback, min, max) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

export function formatDate(ts) {
  const d = new Date(ts || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function uuidv4() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  (c || { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256); return a; } }).getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Build a fresh descriptor with the exact field order the IDE writes. */
export function createWebappManifest(opts = {}) {
  const now = Date.now();
  // Explicit empty string means the web root is the project root (converted pure-Web projects);
  // only an omitted value falls back to the WebApp default `native` directory.
  const src = (opts.webSourcePath === undefined || opts.webSourcePath === null)
    ? WEBAPP_SOURCE_DIR
    : normRelPath(opts.webSourcePath);
  const appName = String(opts.appName || 'ApkProject').trim() || 'ApkProject';
  const minSdk = clampSdk(opts.minSdk, 24, 24, 35);
  const targetSdk = Math.max(minSdk, clampSdk(opts.targetSdk, 34, 24, 35));
  return {
    appName,
    packageName: String(opts.packageName || 'com.example.app').trim(),
    versionName: String(opts.versionName || '1.0').trim() || '1.0',
    versionCode: Math.max(1, parseInt(opts.versionCode, 10) || 1),
    projectType: normEnum(opts.projectType, PROJECT_TYPES, 'APK'),
    websiteUrl: String(opts.websiteUrl || '').trim(),
    iconPath: normRelPath(opts.iconPath),
    splashImagePath: normRelPath(opts.splashImagePath),
    webSourcePath: src,
    entryFileName: String(opts.entryFileName || 'index.html').trim().replace(/^\/+/, '') || 'index.html',
    packagingMode: normEnum(opts.packagingMode, PACKAGING_MODES, 'COMPILE'),
    resourceMode: normEnum(opts.resourceMode, RESOURCE_MODES, 'BUNDLED_ASSETS'),
    startupPerformanceMode: normEnum(opts.startupPerformanceMode, PERF_MODES, 'BALANCED'),
    minSdk,
    targetSdk,
    shortName: String(opts.shortName || '').trim(),
    description: String(opts.description || '').trim(),
    themeColor: String(opts.themeColor || '').trim(),
    createTime: Number(opts.createTime) || now,
    createDate: opts.createDate || formatDate(now),
    lastModified: now,
    generatedBy: opts.generatedBy || 'WebNeo IDE',
    id: opts.id || uuidv4(),
  };
}

/** Parse WebappManifest.json out of a project's file map (root only). */
export function readWebappManifest(files) {
  const raw = files && files[MANIFEST_NAME];
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object') return null;
    // Protection fields were removed from the schema; silently strip them from old manifests.
    const { enablePackageProtection, protectionOptions, ...rest } = obj;
    const appName = String(obj.appName || '').trim();
    const minSdkRaw = obj.minSdk !== undefined && obj.minSdk !== null ? parseInt(obj.minSdk, 10) : undefined;
    const targetSdkRaw = obj.targetSdk !== undefined && obj.targetSdk !== null ? parseInt(obj.targetSdk, 10) : undefined;
    return {
      ...rest,
      appName,
      packageName: String(obj.packageName || '').trim(),
      versionName: String(obj.versionName || '1.0').trim() || '1.0',
      versionCode: Math.max(1, parseInt(obj.versionCode, 10) || 1),
      projectType: normEnum(obj.projectType, PROJECT_TYPES, 'APK'),
      websiteUrl: String(obj.websiteUrl || '').trim(),
      iconPath: normRelPath(obj.iconPath),
      splashImagePath: normRelPath(obj.splashImagePath),
      webSourcePath: normRelPath(obj.webSourcePath),
      entryFileName: String(obj.entryFileName || 'index.html').trim().replace(/^\/+/, '') || 'index.html',
      packagingMode: normEnum(obj.packagingMode, PACKAGING_MODES, 'COMPILE'),
      resourceMode: normEnum(obj.resourceMode, RESOURCE_MODES, 'BUNDLED_ASSETS'),
      startupPerformanceMode: normEnum(obj.startupPerformanceMode, PERF_MODES, 'BALANCED'),
      minSdk: Number.isFinite(minSdkRaw) ? Math.max(24, Math.min(35, minSdkRaw)) : null,
      targetSdk: Number.isFinite(targetSdkRaw) ? Math.max(24, Math.min(35, targetSdkRaw)) : null,
      shortName: String(obj.shortName || '').trim(),
      description: String(obj.description || '').trim(),
      themeColor: String(obj.themeColor || '').trim(),
      generatedBy: String(obj.generatedBy || 'WebNeo IDE').trim() || 'WebNeo IDE',
    };
  } catch {
    return null;
  }
}

/** Merge a patch into the manifest file inside a project's file map (returns new files map). */
export function writeWebappManifest(files, patch = {}) {
  const current = readWebappManifest(files);
  const next = createWebappManifest({ ...(current || {}), ...patch, createTime: current?.createTime, createDate: current?.createDate, id: current?.id });
  return { ...files, [MANIFEST_NAME]: JSON.stringify(next, null, 2) + '\n' };
}

/** Entry path inside the project file map for a WebApp project. */
export function webappEntryPath(manifest) {
  const dir = String(manifest?.webSourcePath || '').replace(/^\/+|\/+$/g, '');
  const entry = String(manifest?.entryFileName || 'index.html').replace(/^\/+/, '');
  return dir ? `${dir}/${entry}` : entry;
}

/** Prefix every template file with the WebApp source dir (native/...). */
export function scaffoldWebappFiles(templateFiles, sourceDir = WEBAPP_SOURCE_DIR) {
  const out = {};
  for (const [path, content] of Object.entries(templateFiles || {})) {
    out[`${sourceDir}/${path}`.replace(/\/+/g, '/')] = content;
  }
  return out;
}

/**
 * A "web view" of the project: WebApp source dir flattened to the root, so the PWA
 * packager / single-file exporter see a normal static site.
 */
export function flattenWebappProject(project) {
  const mf = readWebappManifest(project.files);
  if (!mf || project.appType !== 'webapp') return project;
  const dir = String(mf.webSourcePath || '').replace(/^\/+|\/+$/g, '');
  const files = {};
  for (const [path, content] of Object.entries(project.files || {})) {
    if (path === MANIFEST_NAME) continue;
    if (dir && path.startsWith(dir + '/')) files[path.slice(dir.length + 1)] = content;
    else if (!dir) files[path] = content;
  }
  if (!Object.keys(files).length) return project;
  return { ...project, files, entry: mf.entryFileName || 'index.html', manifest: mf, sourceRoot: dir };
}

export function isValidPackageName(pkg) {
  const s = String(pkg || '').trim();
  if (!s || s.length > 120) return false;
  return /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(s) && !s.includes('..');
}

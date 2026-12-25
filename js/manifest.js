// WebNeo · WebappManifest.json (project-level packaging descriptor)
// WebApp projects keep this file at the project root; the APK compiler reads it so a
// project can be re-opened / re-packed later with exactly the same package identity.

export const MANIFEST_NAME = 'WebappManifest.json';
export const WEBAPP_SOURCE_DIR = 'native';

export const PACKAGING_MODES = ['COMPILE', 'ONLINE'];
export const RESOURCE_MODES = ['BUNDLED_ASSETS', 'REMOTE'];
export const PERF_MODES = ['BALANCED', 'SPEED', 'SIZE'];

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
  const src = String(opts.webSourcePath || WEBAPP_SOURCE_DIR).replace(/^\/+|\/+$/g, '') || WEBAPP_SOURCE_DIR;
  return {
    appName: opts.appName || 'ApkProject',
    packageName: opts.packageName || 'com.example.app',
    versionName: opts.versionName || '1.0',
    versionCode: Number(opts.versionCode) || 1,
    projectType: opts.projectType || 'APK',
    websiteUrl: opts.websiteUrl || '',
    iconPath: opts.iconPath || '',
    splashImagePath: opts.splashImagePath || '',
    webSourcePath: src,
    entryFileName: opts.entryFileName || 'index.html',
    packagingMode: opts.packagingMode || 'COMPILE',
    resourceMode: opts.resourceMode || 'BUNDLED_ASSETS',
    enablePackageProtection: !!opts.enablePackageProtection,
    protectionOptions: typeof opts.protectionOptions === 'string' ? opts.protectionOptions : JSON.stringify(opts.protectionOptions || []),
    startupPerformanceMode: opts.startupPerformanceMode || 'BALANCED',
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
    return {
      ...obj,
      appName: String(obj.appName || '').trim(),
      packageName: String(obj.packageName || '').trim(),
      versionName: String(obj.versionName || '1.0').trim(),
      versionCode: Math.max(1, parseInt(obj.versionCode, 10) || 1),
      webSourcePath: String(obj.webSourcePath || '').replace(/^\/+|\/+$/g, ''),
      entryFileName: String(obj.entryFileName || 'index.html').trim(),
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
  return { ...project, files, entry: mf.entryFileName || 'index.html' };
}

export function isValidPackageName(pkg) {
  const s = String(pkg || '').trim();
  if (!s || s.length > 120) return false;
  return /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(s) && !s.includes('..');
}

// WebNeo · PHP runtime (php-wasm 0.2.0, PHP 8.4 compiled to WebAssembly).
//
// The runtime is lazy: nothing is downloaded or started until a project actually contains a
// `.php` file. From then on every preview render of that project runs through real PHP
// (include/require, $_GET/$_POST/$_COOKIE/$_SERVER, echo, functions, classes …) instead of
// handing raw PHP source to the browser.
//
// The vendored php-wasm build is an Asyncify (single-threaded) module: it does NOT need
// SharedArrayBuffer or cross-origin isolation (COOP/COEP), so it runs in any WebView —
// including Android WebView, which cannot enable cross-origin isolation.
const VENDOR_ENTRY = '../vendor/php-wasm/PhpWeb.mjs';
const PHP_VERSION = '8.4';
const ROOT = '/app';

let runtimePromise = null;
let php = null;
let pgliteCtorPromise = null;
const pglitePool = new Map();   // dataDir -> Promise<PGlite>（PDO 的 pglite 驱动后端，跨请求共享）
let outChunks = [];
let errChunks = [];
// Per-project cookie jar: the preview host has no real HTTP response headers, so PHP sessions
// are bridged explicitly — the runner reports its active session_id back, and it is injected
// as PHPSESSID cookie into the next request (so $_SESSION survives navigation/re-renders).
const cookieJar = new Map();
let runChain = Promise.resolve();
const synced = new Map();   // rel path -> last synced content

/** True when the project contains at least one .php file. */
export function projectHasPhp(project) {
  const files = project?.files || {};
  return Object.keys(files).some((p) => /\.php$/i.test(p));
}

/** All .php paths in a project (sorted, entry-ish files first). */
export function phpFiles(project) {
  const files = project?.files || {};
  return Object.keys(files).filter((p) => /\.php$/i.test(p)).sort((a, b) => {
    const rank = (p) => (/^index\.php$/i.test(p) ? 0 : /\//.test(p) ? 2 : 1);
    return rank(a) - rank(b) || a.localeCompare(b);
  });
}

/** Pick the script a PHP project previews first: the project entry if it's a .php file,
 *  otherwise index.php, otherwise the first .php file. */
export function phpEntryFor(project) {
  const files = project?.files || {};
  if (project?.entry && /\.php$/i.test(project.entry) && files[project.entry] !== undefined) return project.entry;
  if (files['index.php'] !== undefined) return 'index.php';
  return phpFiles(project)[0] || '';
}

/** Auto-promoted PHP entry: when the project has PHP files and an `index.php` sits next to the
 *  current entry (root index.php for Web projects, native/index.php for WebApp projects), preview
 *  runs that script automatically — no manual step needed in either project type. */
export function phpAutoEntry(project) {
  if (!projectHasPhp(project)) return '';
  const files = project.files || {};
  const entry = project.entry && files[project.entry] !== undefined ? project.entry : '';
  if (entry && /\.php$/i.test(entry)) return entry;
  const dir = entry.includes('/') ? entry.slice(0, entry.lastIndexOf('/') + 1) : '';
  if (files[`${dir}index.php`] !== undefined) return `${dir}index.php`;
  return '';
}

/** Effective preview entry: the PHP-auto entry when one applies, otherwise the stored entry. */
export function previewEntryFor(project) {
  return phpAutoEntry(project) || (project && project.entry) || 'index.html';
}

/** Whether this environment can host the PHP runtime at all (needs WebAssembly only). */
export function phpRuntimeSupported() {
  return typeof WebAssembly !== 'undefined' && typeof WebAssembly.instantiate === 'function';
}

function phpError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

function b64(str) {
  const bytes = new TextEncoder().encode(String(str));
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  }
  return btoa(bin);
}

/** Lazy PGlite class loader (only fetched the first time a PDO connection opens). */
function loadPGlite() {
  if (!pgliteCtorPromise) {
    pgliteCtorPromise = import('../vendor/pglite/index.js').then((m) => m.PGlite).catch((e) => {
      pgliteCtorPromise = null;
      throw e;
    });
  }
  return pgliteCtorPromise;
}

/** One PGlite database per dataDir (memory:// / idb://name), shared across requests so PDO
 *  connections in every preview render reuse the same database instead of booting Postgres again. */
function pgliteBackend(dataDir) {
  const key = dataDir || 'memory://';
  if (!pglitePool.has(key)) {
    const p = loadPGlite().then((PGlite) => new PGlite(key));
    p.catch(() => pglitePool.delete(key));
    pglitePool.set(key, p);
  }
  return pglitePool.get(key);
}

/**
 * Passed to the php-wasm Module as `PGlite`. php's pdo_pglite driver does
 *   const db = new Module.PGlite(dataDir); await db.waitReady; await db.query(...) / db.exec(...);
 * and calls db.close() when the PDO handle goes away. This wrapper hands out a per-dataDir
 * shared instance and makes close() a no-op, so the database survives between preview renders
 * (and php request resets).
 */
class SharedPGlite {
  constructor(dataDir) {
    const backend = pgliteBackend(dataDir);
    const base = {
      waitReady: backend.then(() => undefined),
      close: async () => {},
      query: async (...args) => (await backend).query(...args),
      exec: async (...args) => (await backend).exec(...args),
      transaction: async (...args) => (await backend).transaction(...args),
    };
    return new Proxy(base, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (prop === 'then') return undefined;
        return (...args) => backend.then(async (db) => {
          const v = db[prop];
          return typeof v === 'function' ? v.apply(db, args) : v;
        });
      },
    });
  }
}

async function startRuntime() {
  if (!phpRuntimeSupported()) {
    throw phpError('EPHPENV', '当前环境不支持 WebAssembly，无法加载内置 PHP 运行时。请在 WebNeo 客户端内预览 PHP 项目。');
  }
  const mod = await import(VENDOR_ENTRY);
  const inst = new mod.PhpWeb({ version: PHP_VERSION, PGlite: SharedPGlite });
  inst.onoutput = (e) => { if (e && e.detail) outChunks.push(...e.detail); };
  inst.onerror = (e) => { if (e && e.detail) errChunks.push(...e.detail); };
  // Warm up so the wasm binary + worker are ready before the first script runs.
  outChunks = [];
  await inst.run('<?php echo "";');
  await resetRequest(inst);
  return inst;
}

/**
 * End the current PHP request and start a clean one inside the same wasm process.
 * php-wasm keeps one long-lived request, so without this every function/class declared by a
 * script would leak into the next preview render ("Cannot redeclare function …"). The virtual
 * filesystem survives the reset, so project files don't need re-syncing.
 * Returns false when the runtime can't be reset (caller then drops the instance).
 */
async function resetRequest(inst) {
  try {
    const mod = await inst.binary;
    mod.ccall('php_embed_shutdown', null, [], []);
    mod.ccall('pib_init', 'number', ['string'], ['embed']);
    return true;
  } catch (e) {
    console.warn('[WebNeo] PHP 请求上下文重置失败，将重建运行时:', e);
    return false;
  }
}

async function ensureRuntime() {
  if (php) return php;
  if (!runtimePromise) {
    runtimePromise = startRuntime().then((inst) => {
      php = inst;
      synced.clear();
      return inst;
    }).catch((e) => {
      runtimePromise = null;
      throw e;
    });
  }
  return runtimePromise;
}

/** Drop the current instance (PHP `exit`/`die` terminates the wasm process; the next render
 *  transparently starts a fresh one). */
function resetRuntime() {
  php = null;
  runtimePromise = null;
  synced.clear();
}

async function ensureRoot(inst) {
  const st = await inst.analyzePath(ROOT).catch(() => null);
  if (!st || !st.exists) {
    try { await inst.mkdir(ROOT); } catch { /* already there */ }
  }
}

/** Mirror the project's text files into the PHP virtual filesystem under /app (incremental). */
async function syncProjectFiles(inst, project) {
  const files = project.files || {};
  const next = new Map();
  for (const [raw, val] of Object.entries(files)) {
    let rel = String(raw).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel || rel.split('/').includes('..')) continue;
    next.set(rel, String(val ?? ''));
  }
  await ensureRoot(inst);
  // php-wasm 的 _enqueue 不会吞掉 fs 操作抛出的异常：先查存在性再增删，避免 EEXIST/ENOENT 变成未处理拒绝
  const exists = async (full) => {
    try { const st = await inst.analyzePath(full); return !!(st && st.exists); } catch { return false; }
  };
  for (const rel of [...synced.keys()]) {
    if (!next.has(rel)) {
      const full = `${ROOT}/${rel}`;
      if (await exists(full)) {
        try { await inst.unlink(full); } catch { /* missing */ }
      }
      synced.delete(rel);
    }
  }
  const dirs = new Set();
  for (const rel of next.keys()) {
    const parts = rel.split('/');
    parts.pop();
    let acc = '';
    for (const seg of parts) {
      acc = acc ? `${acc}/${seg}` : seg;
      dirs.add(acc);
    }
  }
  for (const d of [...dirs].sort((a, b) => a.length - b.length)) {
    const full = `${ROOT}/${d}`;
    if (await exists(full)) continue;
    try { await inst.mkdir(full); } catch { /* exists */ }
  }
  for (const [rel, content] of next) {
    if (synced.get(rel) === content) continue;
    try {
      await inst.writeFile(`${ROOT}/${rel}`, content, { encoding: 'utf8' });
      synced.set(rel, content);
    } catch (e) {
      console.warn('[WebNeo] PHP 同步文件失败:', rel, e);
    }
  }
}

function splitUrl(url) {
  const raw = String(url || '').trim();
  const qIdx = raw.indexOf('?');
  const pathPart = qIdx >= 0 ? raw.slice(0, qIdx) : raw;
  const queryPart = qIdx >= 0 ? raw.slice(qIdx + 1) : '';
  const query = {};
  if (queryPart) {
    for (const pair of queryPart.split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      const k = eq >= 0 ? pair.slice(0, eq) : pair;
      const v = eq >= 0 ? pair.slice(eq + 1) : '';
      try { query[decodeURIComponent(k.replace(/\+/g, ' '))] = decodeURIComponent(v.replace(/\+/g, ' ')); } catch { /* keep raw */ }
    }
  }
  return { pathPart, query };
}

/** Normalize a root-relative project path ("/a/../b.php" → "b.php"); never escapes the root. */
function normalizePath(pathPart) {
  let p = String(pathPart || '').trim();
  p = p.split('#')[0];
  try { p = decodeURIComponent(p); } catch { /* keep raw */ }
  if (/^[a-z][a-z0-9+.-]*:/i.test(p) || p.startsWith('//')) return '';
  const parts = [];
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

function buildRunner({ entry, method, get, post, cookie, server, timezone }) {
  const payload = b64(JSON.stringify({ entry: `${ROOT}/${entry}`, method, get, post, cookie, server, timezone }));
  // The payload is embedded base64-encoded so quotes/newlines/non-ASCII in request data can never
  // break out of the PHP source. `require` runs in global scope, like a real front controller.
  return `<?php
error_reporting(E_ALL & ~E_DEPRECATED);
ini_set('display_errors', '1');
ini_set('html_errors', '0');
$__wn = json_decode(base64_decode('${payload}'), true);
if (!is_array($__wn)) { echo 'WebNeo PHP: 请求数据解析失败'; return; }
if (!empty($__wn['timezone'])) { @date_default_timezone_set($__wn['timezone']); }
$_GET = $__wn['get'];
$_POST = $__wn['post'];
$_COOKIE = $__wn['cookie'];
$_REQUEST = array_merge($_GET, $_POST);
$_SERVER = array_merge($_SERVER, $__wn['server']);
$__wnEntry = $__wn['entry'];
chdir(dirname($__wnEntry));
require $__wnEntry;
if (function_exists('session_status') && session_status() === PHP_SESSION_ACTIVE) {
  echo "\n<!--__WEBNEO_SID__" . session_id() . "__-->";
}`;
}

/**
 * Execute a PHP script from the project and capture what it prints.
 * opts: { path?, method?, query?, body?, cookie?, port? }
 * returns { usedPhp: true, path, method, html, errors, exitCode }
 * throws Error with .code = 'EPHPENV' when the environment can't host the runtime.
 */
export function runPhpProject(project, opts = {}) {
  const task = async () => {
    const { pathPart, query: urlQuery } = splitUrl(opts.path || '');
    const entry = normalizePath(pathPart) || phpEntryFor(project);
    const files = project.files || {};
    if (!entry || files[entry] === undefined) {
      return {
        usedPhp: true, path: entry, method: 'GET', exitCode: 0, errors: '',
        html: `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>404</title></head><body style="margin:0;min-height:100vh;display:grid;place-items:center;font-family:-apple-system,'PingFang SC',sans-serif;background:#faf9ff;color:#49454f"><div style="text-align:center;padding:24px"><h1 style="margin:0 0 8px;font-size:46px">404</h1><p style="margin:0;font-size:14px">项目中找不到 PHP 文件：${String(entry || '(空)').replace(/[<>&]/g, '')}</p></div></body></html>`,
      };
    }
    const method = String(opts.method || 'GET').toUpperCase();
    const get = { ...urlQuery, ...(opts.query || {}) };
    const post = opts.body && typeof opts.body === 'object' ? { ...opts.body } : {};
    const jarKey = project?.id || project?.name || 'default';
    const jar = cookieJar.get(jarKey) || {};
    const cookie = { ...jar, ...(opts.cookie && typeof opts.cookie === 'object' ? opts.cookie : {}) };
    const port = parseInt(opts.port, 10) || 8080;
    const queryStr = Object.entries(get).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');

    let inst;
    try {
      inst = await ensureRuntime();
    } catch (e) {
      if (e && e.code) throw e;
      throw phpError('EPHPLOAD', `PHP 运行时加载失败：${e && e.message ? e.message : e}`);
    }

    await syncProjectFiles(inst, project);

    outChunks = [];
    errChunks = [];
    let rc = 0;
    try {
      let timezone = 'UTC';
      try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { /* keep UTC */ }
      rc = await inst.run(buildRunner({
        entry, method, get, post, cookie, timezone,
        server: {
          REQUEST_METHOD: method,
          REQUEST_URI: `/${entry}${queryStr ? `?${queryStr}` : ''}`,
          QUERY_STRING: queryStr,
          SCRIPT_NAME: `/${entry}`,
          PHP_SELF: `/${entry}`,
          SCRIPT_FILENAME: `${ROOT}/${entry}`,
          DOCUMENT_ROOT: ROOT,
          SERVER_NAME: 'localhost',
          SERVER_PORT: String(port),
          HTTP_HOST: `localhost:${port}`,
          HTTP_USER_AGENT: 'WebNeo-Preview',
          REQUEST_TIME: Math.floor(Date.now() / 1000),
        },
      }));
    } catch (e) {
      rc = 1;
      errChunks.push(String(e && e.message ? e.message : e));
    }
    let html = outChunks.join('');
    const errors = errChunks.join('');
    outChunks = [];
    errChunks = [];
    const sid = html.match(/\n?<!--__WEBNEO_SID__([A-Za-z0-9,-]{1,160})__-->\s*$/);
    if (sid) {
      html = html.slice(0, sid.index);
      cookieJar.set(jarKey, { ...jar, PHPSESSID: sid[1] });
    }

    // Reset the request context after every run: clears leaked function/class declarations and
    // superglobals, and recovers the process after exit/die or a fatal error.
    const resetOk = await resetRequest(inst);
    if (!resetOk) resetRuntime();

    return {
      usedPhp: true,
      path: entry,
      method,
      exitCode: Number.isFinite(rc) ? rc : (rc ? 1 : 0),
      html,
      errors,
    };
  };

  const run = runChain.then(task, task);
  runChain = run.catch(() => {});
  return run;
}

/**
 * Syntax-check PHP source with the bundled PHP 8.4 compiler (token_get_all + TOKEN_PARSE).
 * Used by the editor's PHP language service for real parser diagnostics.
 * Resolves to { ok: true } (no syntax error), { ok: false, line, message } (ParseError),
 * or { ok: true, skipped: true, reason } when the runtime isn't available or failed to start.
 * Never throws; serialized with preview requests so the wasm runtime is never re-entered.
 */
export function lintPhpSource(code) {
  const task = async () => {
    let inst;
    try {
      inst = await ensureRuntime();
    } catch (e) {
      return { ok: true, skipped: true, reason: String(e && e.message ? e.message : e) };
    }
    const payload = b64(String(code ?? ''));
    const runner = `<?php
error_reporting(E_ALL & ~E_DEPRECATED);
ini_set('display_errors', '0');
$__wnCode = base64_decode('${payload}');
try {
  token_get_all($__wnCode, TOKEN_PARSE);
  echo 'WNEOLINT:OK';
} catch (ParseError $__e) {
  echo 'WNEOLINT:ERR:' . base64_encode(json_encode(['line' => $__e->getLine(), 'message' => $__e->getMessage()]));
} catch (Throwable $__e) {
  echo 'WNEOLINT:ERR:' . base64_encode(json_encode(['line' => $__e->getLine(), 'message' => $__e->getMessage()]));
}`;
    outChunks = [];
    errChunks = [];
    try { await inst.run(runner); } catch (e) { errChunks.push(String(e && e.message ? e.message : e)); }
    const out = outChunks.join('');
    const err = errChunks.join('');
    outChunks = [];
    errChunks = [];
    const resetOk = await resetRequest(inst);
    if (!resetOk) resetRuntime();
    const okIdx = out.lastIndexOf('WNEOLINT:OK');
    const errIdx = out.lastIndexOf('WNEOLINT:ERR:');
    if (okIdx >= 0 && okIdx > errIdx) return { ok: true };
    if (errIdx >= 0) {
      try {
        const raw = out.slice(errIdx + 'WNEOLINT:ERR:'.length).replace(/[^A-Za-z0-9+/=].*$/s, '');
        const info = JSON.parse(atob(raw));
        const msg = String(info.message || 'syntax error');
        const line = parseInt(info.line, 10);
        return { ok: false, line: Number.isFinite(line) && line > 0 ? line : 1, message: msg };
      } catch { /* fall through */ }
    }
    if (err && /Cannot redeclare|already defined/i.test(err)) return { ok: true, skipped: true, reason: 'runtime-busy' };
    return { ok: true, skipped: true, reason: err || 'no-result' };
  };
  const run = runChain.then(task, task);
  runChain = run.catch(() => {});
  return run;
}

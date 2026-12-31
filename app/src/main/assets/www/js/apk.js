// WebNeo · browser-facing APK compiler.
// The bundled WebView shell (vendor/apk-shell/shell.apk) is a pre-linked, unsigned APK
// whose entries are all STORED, so it can be re-assembled byte by byte in the browser.
// This module performs the equivalent of the Android build chain without any server:
//   aapt2   → patch binary AndroidManifest.xml (package / versionName / versionCode / label)
//             and resources.arsc (app_name string)
//   d8      → reuse the pre-dexed generic shell (classes.dex ships inside the template)
//   zip     → re-assemble a STORED + 4-byte-aligned archive and inject assets/www/**
//   apksigner → APK Signature Scheme v2 signature with the embedded RSA-2048 key
import { download } from './ui.js';
import { readStoredZip, injectProjectIntoTemplate, buildSignedApk, b64ToBytes } from './apk-core.js';
import { patchManifestBinary, describeManifest, validatePackageName } from './apk-axml.js';
import { readWebappManifest, webappEntryPath, PROJECT_TYPES, PACKAGING_MODES, RESOURCE_MODES, PERF_MODES } from './manifest.js';

export { validatePackageName };

let templateCache = null;

/** Fetch the shell template with XHR fallback (some WebViews behave badly with fetch+arrayBuffer). */
async function fetchBytes(url) {
  try {
    const res = await fetch(url, { cache: 'no-cache' });
    if (res.ok) return new Uint8Array(await res.arrayBuffer());
    if (res.status !== 404) throw new Error('HTTP ' + res.status);
  } catch (err) {
    if (err && /HTTP \d+/.test(err.message)) throw err;
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url, true);
    xhr.responseType = 'arraybuffer';
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300 && xhr.response && xhr.response.byteLength > 1000) resolve(new Uint8Array(xhr.response));
      else reject(new Error('读取 APK 壳模板失败（HTTP ' + xhr.status + '）'));
    };
    xhr.onerror = () => reject(new Error('读取 APK 壳模板失败（网络错误）'));
    xhr.send();
  });
}

export async function loadShellTemplate() {
  if (templateCache) return templateCache;
  const url = new URL('../vendor/apk-shell/shell.apk', import.meta.url).href;
  const bytes = await fetchBytes(url);
  try {
    templateCache = readStoredZip(bytes);
  } catch (err) {
    throw new Error('APK 壳模板损坏：' + (err.message || err));
  }
  return templateCache;
}

/* ------------------------------ PHP APK runtime ------------------------------ */

// The packaged shell is a plain WebView, so PHP projects need their own runtime inside the
// APK. We embed the same php-wasm runtime the preview uses (plus PGlite when the project
// touches PDO) and ship a tiny loader page that executes index.php and routes links/forms
// back through WebNeo's PHP runner. Runtime files keep php.js's relative layout:
//   assets/www/__webneo_php__/js/php.js
//   assets/www/__webneo_php__/vendor/php-wasm/*
//   assets/www/__webneo_php__/vendor/pglite/*  (only when PDO is used)
const PHP_RUNTIME_DIR = '__webneo_php__';
const PHP_WASM_FILES = [
  '6733ae879e026f8b36961884052b87de4def4e15.wasm',
  '_Event.mjs', 'fsOps.mjs', 'LICENSE', 'LICENSE-GPL', 'NOTICE', 'OutputBuffer.mjs',
  'php8.4-web.mjs', 'PhpBase.mjs', 'PhpWebBase.mjs', 'PhpWeb.mjs',
  'resolveDependencies.mjs', 'webTransactions.mjs',
];
const PGLITE_FILES = [
  'chunk-3LNCYGQA.js', 'chunk-7UUTIDJI.js', 'chunk-BVTJVUF5.js', 'chunk-CN4FP43F.js',
  'chunk-I3XONW5N.js', 'chunk-M6BQQ6KB.js', 'chunk-QYLHZBC4.js', 'chunk-TOAXALXS.js',
  'chunk-YUK7XDDU.js', 'index.js', 'initdb.js', 'initdb.wasm', 'LICENSE', 'pglite.data',
  'pglite.js', 'pglite.wasm',
];
const phpAssetCache = new Map();

/** Fetch an app asset for embedding (generic error labels instead of the shell-template ones). */
async function fetchAppAsset(rel) {
  if (phpAssetCache.has(rel)) return phpAssetCache.get(rel);
  const url = new URL('../' + rel, import.meta.url).href;
  const job = (async () => {
    try {
      const res = await fetch(url, { cache: 'no-cache' });
      if (res.ok) return new Uint8Array(await res.arrayBuffer());
      if (res.status !== 404) throw new Error('HTTP ' + res.status);
    } catch (err) {
      if (err && /HTTP \d+/.test(String(err.message))) throw new Error(`读取运行时资源 ${rel} 失败（${err.message}）`);
    }
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.responseType = 'arraybuffer';
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300 && xhr.response && xhr.response.byteLength) resolve(new Uint8Array(xhr.response));
        else reject(new Error(`读取运行时资源 ${rel} 失败（HTTP ${xhr.status}）`));
      };
      xhr.onerror = () => reject(new Error(`读取运行时资源 ${rel} 失败（网络错误）`));
      xhr.send();
    });
  })();
  phpAssetCache.set(rel, job);
  job.catch(() => { if (phpAssetCache.get(rel) === job) phpAssetCache.delete(rel); });
  return job;
}

function projectNeedsPglite(files) {
  return Object.entries(files || {}).some(([p, c]) => /\.php$/i.test(p) && /\bPDO\b/i.test(String(c ?? '')));
}

/**
 * Inline loader script that runs inside the APK's WebView. Kept as a real function so its
 * source can be embedded verbatim; it must remain self-contained (no outer references).
 */
async function phpApkRuntimeMain() {
  const dataEl = document.getElementById('wn-php-project');
  const DATA = JSON.parse((dataEl && dataEl.textContent) || '{}');
  const project = {
    id: 'apk-php-' + (DATA.name || 'app'),
    name: DATA.name || 'app',
    entry: DATA.entry || 'index.php',
    files: DATA.files || {},
    port: 80,
  };
  let current = project.entry || 'index.php';
  let running = false;
  const origin = location.origin;

  function escText(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function showFatal(title, detail) {
    document.body.innerHTML = '<div style="min-height:100vh;display:grid;place-items:center;padding:24px;box-sizing:border-box;font-family:-apple-system,\'PingFang SC\',sans-serif;background:#faf9ff;color:#49454f">'
      + '<div style="max-width:560px;text-align:center"><div style="font-size:30px;font-weight:700;color:#1e8fff;margin-bottom:8px">PHP</div>'
      + '<h1 style="margin:0 0 8px;font-size:17px">' + escText(title) + '</h1>'
      + '<pre style="text-align:left;white-space:pre-wrap;word-break:break-all;margin:0;padding:10px 12px;border-radius:10px;background:#f1f0f8;color:#6b1f1f;font-size:12px;line-height:1.55">' + escText(detail) + '</pre></div></div>';
  }

  function dirBase(path) {
    const p = String(path || '').replace(/^\/+/, '');
    const i = p.lastIndexOf('/');
    return i < 0 ? '/' : '/' + p.slice(0, i + 1);
  }

  async function runScripts(container) {
    const nodes = Array.from(container.querySelectorAll('script'));
    const waits = [];
    for (const old of nodes) {
      const s = document.createElement('script');
      for (const attr of Array.from(old.attributes)) s.setAttribute(attr.name, attr.value);
      if (old.src) {
        const src = old.src;
        waits.push(new Promise((resolve) => { s.onload = resolve; s.onerror = resolve; }));
        s.src = src;
        old.parentNode.replaceChild(s, old);
      } else {
        s.textContent = old.textContent;
        old.parentNode.replaceChild(s, old);
      }
    }
    if (waits.length) await Promise.all(waits);
  }

  async function install(res) {
    const html = res && res.html ? res.html : '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body></body></html>';
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    const htmlEl = document.documentElement;
    if (parsed.documentElement) {
      for (const attr of Array.from(htmlEl.attributes)) htmlEl.removeAttribute(attr.name);
      for (const attr of Array.from(parsed.documentElement.attributes)) htmlEl.setAttribute(attr.name, attr.value);
    }
    let head = document.head;
    if (!head) head = htmlEl.insertBefore(document.createElement('head'), document.body || null);
    let body = document.body;
    if (!body) body = htmlEl.appendChild(document.createElement('body'));
    const ph = parsed.head || parsed.createElement('head');
    if (!ph.querySelector('base')) {
      const b = parsed.createElement('base');
      b.setAttribute('href', dirBase(current));
      ph.insertBefore(b, ph.firstChild);
    }
    if (!ph.querySelector('meta[charset]')) {
      const m = parsed.createElement('meta');
      m.setAttribute('charset', 'utf-8');
      ph.insertBefore(m, ph.firstChild);
    }
    head.innerHTML = ph.innerHTML;
    body.innerHTML = parsed.body ? parsed.body.innerHTML : '';
    document.title = parsed.title || DATA.name || 'App';
    try { window.scrollTo(0, 0); } catch (err) { /* ignore */ }
    await runScripts(head);
    await runScripts(body);
    try {
      document.dispatchEvent(new Event('DOMContentLoaded', { bubbles: true }));
      window.dispatchEvent(new Event('load'));
    } catch (err) { /* ignore */ }
  }

  function resolveUrl(raw, basePath) {
    try {
      const base = origin + '/' + String(basePath || current || project.entry).replace(/^\/+/, '');
      const u = new URL(String(raw == null ? '' : raw), base);
      if (u.origin !== origin) return { external: u.href };
      let p = u.pathname.replace(/^\/+/, '');
      try { p = decodeURIComponent(p); } catch (err) { /* keep raw */ }
      if (!p) p = project.entry || 'index.php';
      else if (p.charAt(p.length - 1) === '/') p += 'index.php';
      return { path: p + u.search, rawPath: p, search: u.search, href: u.href };
    } catch (err) {
      return null;
    }
  }

  async function go(pathWithQuery, method, body) {
    if (running) return;
    running = true;
    try {
      const res = await mod.runPhpProject(project, {
        path: pathWithQuery,
        method: method || 'GET',
        body: body || {},
        port: 80,
      });
      current = res.path || String(pathWithQuery).split('?')[0];
      const out = res.html || '';
      if (!out.trim() && res.errors) {
        showFatal('PHP 运行出错', res.errors);
        return;
      }
      if (res.errors) { try { console.error('[WebNeo PHP] ' + res.errors); } catch (err) { /* ignore */ } }
      await install(res);
    } catch (err) {
      showFatal('PHP 运行时错误', (err && err.message) || String(err));
    } finally {
      running = false;
    }
  }

  let mod;
  try {
    mod = await import('./js/php.js');
  } catch (err) {
    showFatal('PHP 运行时加载失败', (err && err.message) || String(err));
    return;
  }

  document.addEventListener('click', (e) => {
    const el = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!el) return;
    if (el.target === '_blank' || el.hasAttribute('download')) return;
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const href = el.getAttribute('href') || '';
    if (!href || href.charAt(0) === '#' || /^(mailto|tel|javascript|blob|data):/i.test(href)) return;
    const r = resolveUrl(href, current);
    if (!r) return;
    if (r.external) { e.preventDefault(); try { window.location.href = r.external; } catch (err) { /* ignore */ } return; }
    if (!/\.php$/i.test(r.rawPath)) return;
    e.preventDefault();
    go(r.path, 'GET', {});
  }, true);

  document.addEventListener('submit', (e) => {
    const form = e.target;
    if (!form || form.tagName !== 'FORM') return;
    const method = String(form.getAttribute('method') || 'GET').toUpperCase();
    const action = form.getAttribute('action') || '';
    const r = resolveUrl(action || current, current);
    if (!r) return;
    e.preventDefault();
    if (r.external) { try { window.location.href = r.external; } catch (err) { /* ignore */ } return; }
    let body = {};
    try {
      new FormData(form).forEach((v, k) => {
        if (typeof v !== 'string') return;
        if (k.indexOf('[]') > -1) {
          const key = k.slice(0, -2);
          if (!Array.isArray(body[key])) body[key] = [];
          body[key].push(v);
          return;
        }
        if (k in body) { if (!Array.isArray(body[k])) body[k] = [body[k]]; body[k].push(v); }
        else body[k] = v;
      });
    } catch (err) { /* ignore */ }
    let url = r.path;
    if (method === 'GET') {
      const qs = Object.keys(body).map((k) => {
        const v = body[k];
        if (Array.isArray(v)) return v.map((x) => encodeURIComponent(k + '[]') + '=' + encodeURIComponent(x)).join('&');
        return encodeURIComponent(k) + '=' + encodeURIComponent(v);
      }).join('&');
      if (qs) url += (url.indexOf('?') >= 0 ? '&' : '?') + qs;
      body = {};
    }
    go(url, method, body);
  }, true);

  await go(project.entry || 'index.php', 'GET', {});
}

function buildPhpLoaderHtml(meta) {
  const payload = JSON.stringify(meta)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>正在启动 PHP…</title>
<style>html,body{height:100%;margin:0}body{display:grid;place-items:center;background:#faf9ff;color:#49454f;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}.wn-boot{padding:24px;text-align:center}.wn-boot b{display:block;font-size:15px;margin-bottom:6px}.wn-boot span{font-size:12.5px;color:#7a778f}</style>
</head>
<body>
<div class="wn-boot"><b>正在启动 PHP 8.4 运行时…</b><span>首次打开需要加载内置引擎，请稍候</span></div>
<script id="wn-php-project" type="application/json">${payload}</script>
<script type="module">(${phpApkRuntimeMain.toString()})();</script>
</body>
</html>`;
}

/** Load the runtime files and assemble the loader + asset entries for a PHP APK. */
async function buildPhpApkBundle(files, binaries, phpEntry, appName, onStep) {
  const usePglite = projectNeedsPglite(files);
  const binaryPaths = new Set(Object.keys(binaries || {}).map((p) => String(p).replace(/^\/+/, '')));
  onStep({ id: 'php', label: '嵌入 PHP 8.4 运行时', state: 'run' });
  const list = [
    { src: 'js/php.js', dst: 'js/php.js' },
    ...PHP_WASM_FILES.map((f) => ({ src: `vendor/php-wasm/${f}`, dst: `vendor/php-wasm/${f}` })),
    ...(usePglite ? PGLITE_FILES.map((f) => ({ src: `vendor/pglite/${f}`, dst: `vendor/pglite/${f}` })) : []),
  ];
  const runtime = await Promise.all(list.map(async (item) => {
    const data = await fetchAppAsset(item.src);
    return { name: `assets/www/${PHP_RUNTIME_DIR}/${item.dst}`, data };
  }));
  const runtimeBytes = runtime.reduce((sum, e) => sum + e.data.length, 0);

  const loaderFiles = {};
  for (const [rawPath, content] of Object.entries(files)) {
    let clean = String(rawPath).replace(/^\/+/, '');
    if (!clean || clean.includes('..')) continue;
    if (clean === 'WebappManifest.json' || clean.startsWith('build/') || clean.startsWith(PHP_RUNTIME_DIR + '/')) continue;
    if (binaryPaths.has(clean)) continue;
    loaderFiles[clean] = String(content ?? '');
  }
  const loaderHtml = buildPhpLoaderHtml({
    name: appName,
    entry: phpEntry,
    files: loaderFiles,
    base: phpEntry.includes('/') ? '/' + phpEntry.slice(0, phpEntry.lastIndexOf('/') + 1) : '/',
  });
  runtime.push({ name: `assets/www/${PHP_RUNTIME_DIR}/index.html`, data: new TextEncoder().encode(loaderHtml) });

  const extra = [];
  for (const [rawPath, content] of Object.entries(files)) {
    let clean = String(rawPath).replace(/^\/+/, '');
    if (!clean || clean.includes('..')) continue;
    if (clean === 'WebappManifest.json' || clean.startsWith('build/') || clean.startsWith(PHP_RUNTIME_DIR + '/')) continue;
    if (binaryPaths.has(clean)) continue;
    extra.push({ name: 'assets/www/' + clean, data: typeof content === 'string' ? new TextEncoder().encode(content) : content });
  }
  onStep({
    id: 'php', label: '嵌入 PHP 8.4 运行时', state: 'done',
    detail: `${(runtimeBytes / 1048576).toFixed(1)} MB${usePglite ? ' · 含 PDO 数据库引擎' : ''}`,
  });
  return { runtime, projectAssets: extra, usePglite };
}

const LAUNCHER_ICON_RE = /^res\/mipmap-(mdpi|hdpi|xhdpi|xxhdpi|xxxhdpi)-v4\/ic_launcher(_round)?\.png$/;
const ICON_SIZES = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };

/** Draw `img` (ImageBitmap or HTMLImageElement) onto a square canvas (cover-crop) → PNG bytes. */
function drawIcon(img, size) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建画布（canvas 不可用）');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const sw = img.width || img.naturalWidth || size;
  const sh = img.height || img.naturalHeight || size;
  const scale = Math.max(size / sw, size / sh);
  const dw = sw * scale;
  const dh = sh * scale;
  ctx.drawImage(img, (size - dw) / 2, (size - dh) / 2, dw, dh);
  // toBlob is unavailable in a few old WebViews → fall back to a data URL.
  return new Promise((resolve, reject) => {
    const fromDataUrl = () => {
      try {
        const url = canvas.toDataURL('image/png');
        const b64 = url.slice(url.indexOf(',') + 1);
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        if (!bytes.length) reject(new Error('图标编码失败'));
        else resolve(bytes);
      } catch (err) {
        reject(new Error('图标编码失败：' + (err && err.message ? err.message : err)));
      }
    };
    if (typeof canvas.toBlob !== 'function') { fromDataUrl(); return; }
    try {
      canvas.toBlob((blob) => {
        if (!blob) { fromDataUrl(); return; }
        blob.arrayBuffer().then((buf) => resolve(new Uint8Array(buf))).catch(fromDataUrl);
      }, 'image/png');
    } catch { fromDataUrl(); }
  });
}

/**
 * Decode an image blob into a drawable source.
 * `createImageBitmap` is fastest but some Android WebViews refuse Blob sources, so fall back to
 * `<img>` + object URL. Returns `{ source, cleanup }` — always call `cleanup()` when done.
 */
async function decodeIconImage(blob) {
  const reasons = [];
  const type = (blob && blob.type) || '';
  if (blob && blob.size === 0) throw new Error('图标文件是空的');

  if (typeof createImageBitmap === 'function') {
    try {
      // SVG 走 <img> 更稳，createImageBitmap 在部分内核不支持 SVG Blob
      if (!/svg/i.test(type)) {
        const bmp = await createImageBitmap(blob);
        if (bmp && (bmp.width || bmp.height)) return { source: bmp, cleanup: () => { try { bmp.close && bmp.close(); } catch { /* ignore */ } } };
        if (bmp && bmp.close) bmp.close();
        reasons.push('createImageBitmap 返回空图像');
      }
    } catch (err) {
      reasons.push('createImageBitmap: ' + (err && err.message ? err.message : err));
    }
  }

  const url = URL.createObjectURL(blob);
  const img = new Image();
  let settled = false;
  const loaded = new Promise((resolve, reject) => {
    img.onload = () => { settled = true; resolve(); };
    img.onerror = () => { settled = true; reject(new Error('图片解码失败（格式不支持或文件已损坏）')); };
  });
  try {
    img.decoding = 'sync';
    img.src = url;
    if (typeof img.decode === 'function') {
      try { await img.decode(); } catch (err) { reasons.push('img.decode: ' + (err && err.message ? err.message : err)); }
    }
    if (!settled) { try { await loaded; } catch { /* 交给下面的宽度判断 */ } }
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('图片无法解码，请换成 PNG / JPG（建议 512×512）');
    return {
      source: img,
      cleanup: () => { img.onload = img.onerror = null; img.removeAttribute('src'); URL.revokeObjectURL(url); },
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    const detail = reasons.length ? `（${reasons.join('；')}）` : '';
    throw new Error((err && err.message ? err.message : '图片无法解码') + detail);
  }
}

/**
 * Render every launcher density (mdpi…xxxhdpi) from an arbitrary image.
 * Mirrors what aapt2 would do with `res/mipmap-*dpi/ic_launcher.png` sources.
 */
export async function renderLauncherIcons(blob) {
  const { source, cleanup } = await decodeIconImage(blob);
  const out = {};
  try {
    for (const [density, size] of Object.entries(ICON_SIZES)) out[density] = await drawIcon(source, size);
  } finally {
    cleanup();
  }
  return out;
}

function safeFileName(name) {
  return String(name || 'webneo-app').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '') || 'webneo-app';
}

/** Lightweight structural self-check of the produced package (mirrors apksigner/zipalign checks). */
export function verifyApk(bytes, expect = {}) {
  const checks = [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  checks.push({ label: 'ZIP 结构', ok: eocd > 0, detail: eocd > 0 ? 'EOCD 正常' : 'EOCD 缺失' });
  let signed = false;
  if (eocd > 0) {
    const cdOffset = dv.getUint32(eocd + 16, true);
    const magic = new TextDecoder().decode(bytes.subarray(cdOffset - 16, cdOffset));
    signed = magic === 'APK Sig Block 42';
  }
  checks.push({ label: 'APK Signature Scheme v2', ok: signed, detail: signed ? '签名块已写入' : '签名块缺失' });
  try {
    const entries = readStoredZip(bytes);
    const manifest = entries.find((e) => e.name === 'AndroidManifest.xml');
    const info = manifest ? describeManifest(manifest.data) : null;
    const pkgOk = !expect.packageName || (info && info.packageName === expect.packageName);
    checks.push({
      label: 'AndroidManifest',
      ok: !!info && pkgOk,
      detail: info ? `包名 ${info.packageName} · 版本 ${info.versionName} (${info.versionCode}) · 名称 ${info.label || '—'}` : '读取失败',
    });
    if (info && info.minSdk) {
      checks.push({
        label: 'SDK 版本',
        ok: !expect.minSdk || Number(info.minSdk) === Number(expect.minSdk),
        detail: `minSdk ${info.minSdk} · targetSdk ${info.targetSdk}`,
      });
    }
    const icons = entries.filter((e) => LAUNCHER_ICON_RE.test(e.name));
    if (icons.length) checks.push({ label: '启动图标', ok: true, detail: `${icons.length} 个密度` });
    const dex = entries.find((e) => e.name === 'classes.dex');
    checks.push({ label: 'classes.dex', ok: !!dex && dex.data.length > 1000, detail: dex ? `${(dex.data.length / 1024).toFixed(1)} KB` : '缺失' });
    const assets = entries.filter((e) => e.name.startsWith('assets/www/'));
    checks.push({ label: '网页资源', ok: assets.length > 0, detail: `${assets.length} 个文件` });
  } catch (err) {
    checks.push({ label: '内容校验', ok: false, detail: err.message || String(err) });
  }
  return checks;
}

/**
 * Compile the project into an installable, self-signed APK.
 * @param {object} project
 * @param {object} config { appName, packageName, versionName, versionCode, webSourcePath, entryFileName, onStep }
 */
function normalizeHttpUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  try {
    const u = new URL(text);
    if (!/^https?:$/i.test(u.protocol) || !u.hostname) return '';
    return u.href;
  } catch { return ''; }
}

function htmlAttrEscape(v) {
  return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function injectHtmlHead(html, snippet) {
  const text = String(html ?? '');
  if (!snippet) return text;
  if (/<head\b[^>]*>/i.test(text)) return text.replace(/<head\b[^>]*>/i, (m) => `${m}\n${snippet}`);
  return `${snippet}\n${text}`;
}

function isDevAssetPath(path, entry) {
  const clean = String(path || '').replace(/^\/+/, '');
  if (!clean || clean === entry) return false;
  const base = clean.split('/').pop().toLowerCase();
  if (/\.(map|md)$/i.test(base)) return true;
  if (/^(readme|license|licence|notice|changelog|authors|contributing)(\.|$)/i.test(base)) return true;
  if (/(^|\/)docs?\//i.test(clean)) return true;
  return false;
}

function findBinary(project, targetPath) {
  const wanted = String(targetPath || '').replace(/^\/+/, '');
  if (!wanted) return null;
  const bins = (project && project.binaries) || {};
  if (bins[wanted]) return { path: wanted, rec: bins[wanted] };
  for (const [path, rec] of Object.entries(bins)) {
    if (String(path).replace(/^\/+/, '') === wanted) return { path, rec };
  }
  return null;
}

function binaryRecordBlob(rec, path) {
  if (!rec || typeof rec.b64 !== 'string' || !rec.b64) return null;
  const ext = String(path || '').split('.').pop().toLowerCase();
  const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml' }[ext]
    || rec.mime || 'application/octet-stream';
  const bytes = b64ToBytes(rec.b64);
  return new Blob([bytes], { type: mime });
}

/**
 * Compile the project into an installable, self-signed APK.
 * When a WebappManifest.json exists, every build parameter comes from that manifest;
 * config is only a legacy fallback for manifest-less projects.
 */
export async function buildProjectApk(project, config = {}) {
  const onStep = typeof config.onStep === 'function' ? config.onStep : () => {};
  const files = { ...(project.files || {}) };
  const manifest = readWebappManifest(files);

  const cfg = manifest ? {
    appName: manifest.appName || String(config.appName || project.name || 'WebNeo App').trim(),
    packageName: manifest.packageName,
    versionName: manifest.versionName,
    versionCode: manifest.versionCode,
    webSourcePath: manifest.webSourcePath,
    entryFileName: manifest.entryFileName,
    projectType: manifest.projectType || 'APK',
    websiteUrl: manifest.websiteUrl || '',
    iconPath: manifest.iconPath || '',
    splashImagePath: manifest.splashImagePath || '',
    packagingMode: manifest.packagingMode || 'COMPILE',
    resourceMode: manifest.resourceMode || 'BUNDLED_ASSETS',
    startupPerformanceMode: manifest.startupPerformanceMode || 'BALANCED',
    minSdk: manifest.minSdk ?? project.minSdk ?? config.minSdk,
    targetSdk: manifest.targetSdk ?? project.targetSdk ?? config.targetSdk,
  } : {
    appName: String(config.appName || project.name || 'WebNeo App').trim(),
    packageName: String(config.packageName || 'com.webneo.app').trim(),
    versionName: config.versionName,
    versionCode: config.versionCode,
    webSourcePath: config.webSourcePath,
    entryFileName: config.entryFileName,
    projectType: config.projectType || 'APK',
    websiteUrl: config.websiteUrl || '',
    iconPath: config.iconPath || '',
    splashImagePath: config.splashImagePath || '',
    packagingMode: config.packagingMode || 'COMPILE',
    resourceMode: config.resourceMode || 'BUNDLED_ASSETS',
    startupPerformanceMode: config.startupPerformanceMode || 'BALANCED',
    minSdk: config.minSdk ?? project.minSdk,
    targetSdk: config.targetSdk ?? project.targetSdk,
  };

  const appName = String(cfg.appName || project.name || 'WebNeo App').trim().slice(0, 40) || 'WebNeo App';
  const packageName = String(cfg.packageName || '').trim();
  const pkgErr = validatePackageName(packageName);
  if (pkgErr) throw new Error(pkgErr);
  const versionName = String(cfg.versionName || '1.0').trim() || '1.0';
  const versionCode = Math.max(1, Math.min(2100000000, parseInt(cfg.versionCode, 10) || 1));
  const webSourcePath = String(cfg.webSourcePath || '').replace(/^\/+|\/+$/g, '');
  const clampSdk = (v, fallback) => Math.max(24, Math.min(35, parseInt(v, 10) || fallback));
  const minSdk = clampSdk(cfg.minSdk, 24);
  const targetSdk = Math.max(minSdk, clampSdk(cfg.targetSdk, 34));

  const projectType = PROJECT_TYPES.includes(String(cfg.projectType || '').toUpperCase()) ? String(cfg.projectType).toUpperCase() : 'APK';
  const packagingMode = PACKAGING_MODES.includes(String(cfg.packagingMode || '').toUpperCase()) ? String(cfg.packagingMode).toUpperCase() : 'COMPILE';
  const resourceMode = RESOURCE_MODES.includes(String(cfg.resourceMode || '').toUpperCase()) ? String(cfg.resourceMode).toUpperCase() : 'BUNDLED_ASSETS';
  const startupPerformanceMode = PERF_MODES.includes(String(cfg.startupPerformanceMode || '').toUpperCase()) ? String(cfg.startupPerformanceMode).toUpperCase() : 'BALANCED';
  const websiteRaw = String(cfg.websiteUrl || '').trim();
  const websiteUrl = normalizeHttpUrl(websiteRaw);
  if (manifest && projectType !== 'APK') {
    throw new Error(`WebappManifest.json 的 projectType 为 ${projectType}，不能编译 APK（请改为 APK 或选择打包为 PWA）`);
  }
  if (websiteRaw && !websiteUrl) throw new Error('WebappManifest.json 的 websiteUrl 不是有效的 http/https 地址');
  if (packagingMode === 'ONLINE' && !websiteUrl) throw new Error('打包模式为 ONLINE，必须在 WebappManifest.json 中填写有效的 websiteUrl');
  if (resourceMode === 'REMOTE' && !websiteUrl) throw new Error('资源模式为 REMOTE，必须在 WebappManifest.json 中填写有效的 websiteUrl');

  const onlineMode = packagingMode === 'ONLINE';
  const remoteMode = resourceMode === 'REMOTE';
  const sizeMode = startupPerformanceMode === 'SIZE';

  // Entry selection:
  //   WebApp → follow WebappManifest.json (webSourcePath + entryFileName) exactly.
  //   Web    → use the configured entry file (any .html/.htm/.php), falling back to index.* or the first page.
  const isWebApp = project.appType === 'webapp' || !!manifest;
  let entry = '';
  let phpEntry = '';
  if (isWebApp) {
    if (manifest) {
      const expected = webappEntryPath(manifest);
      const cand = String(expected || '').trim().replace(/^\/+/, '');
      if (onlineMode && remoteMode) {
        entry = cand; // pure online shell: nothing local to load
      } else if (cand && files[cand] !== undefined) {
        entry = cand;
      } else if (onlineMode) {
        entry = cand || 'index.html'; // online-first without bundled entry
      } else {
        throw new Error(`WebApp 入口文件不存在：${cand || '(空)'}（来自 WebappManifest.json 的 entryFileName）`);
      }
    } else {
      // WebApp without a manifest: keep honouring the configured entry (no index.* rule here).
      let cand = String(cfg.entryFileName || project.entry || '').trim().replace(/^\/+/, '');
      if (cand && files[cand] === undefined && cfg.entryFileName) {
        const pref = webSourcePath ? webSourcePath + '/' : '';
        const alt = pref + cand;
        if (files[alt] !== undefined) cand = alt;
      }
      if (cand && files[cand] !== undefined) entry = cand;
      else if (onlineMode) entry = cand || 'index.html';
      else throw new Error(`WebApp 入口文件不存在：${cand || '(未配置)'}（请检查 WebappManifest.json 或项目入口）`);
    }
    if (/\.php$/i.test(entry)) phpEntry = entry;
  } else {
    const wanted = String(cfg.entryFileName || project.entry || '').trim().replace(/^\/+/, '');
    const pages = Object.keys(files).filter((f) => /\.(html?|php)$/i.test(f));
    const candidates = [wanted, 'index.php', 'index.html', ...pages];
    entry = candidates.find((name) => name && files[name] !== undefined) || '';
    if (!entry) {
      const shown = String(cfg.entryFileName || project.entry || '').trim();
      throw new Error(`Web 项目没有可用的 HTML / PHP 入口文件，请先添加页面文件或在打包面板填写入口${shown ? `（当前入口：${shown}）` : ''}`);
    }
    if (/\.php$/i.test(entry)) phpEntry = entry;
  }
  const localEntryExists = !!entry && files[entry] !== undefined;

  if (remoteMode && packagingMode === 'COMPILE' && phpEntry) {
    throw new Error('资源模式 REMOTE 仅支持静态 HTML 入口，PHP 项目请使用 BUNDLED_ASSETS 或 ONLINE 模式');
  }

  // Icon and splash images are taken from the manifest paths and resolved inside project binaries.
  let iconBlob = null;
  let iconChoice = '';
  if (manifest) {
    iconChoice = String(manifest.iconPath || '').trim();
    if (iconChoice) {
      const found = findBinary(project, iconChoice);
      const blob = found ? binaryRecordBlob(found.rec, found.path) : null;
      if (!blob || !blob.size) throw new Error(`WebappManifest.json 的 iconPath 指向的图标不存在：${iconChoice}`);
      iconBlob = blob;
    }
  } else if (config.iconBlob) {
    iconBlob = config.iconBlob;
  }

  let splashAsset = '';
  let splashBytes = null;
  if (manifest && manifest.splashImagePath) {
    const found = findBinary(project, manifest.splashImagePath);
    const blob = found ? binaryRecordBlob(found.rec, found.path) : null;
    if (!blob || !blob.size) throw new Error(`WebappManifest.json 的 splashImagePath 指向的启动图不存在：${manifest.splashImagePath}`);
    splashBytes = new Uint8Array(await blob.arrayBuffer());
    const ext = (String(found.path).split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
    splashAsset = `__webneo_splash__/splash.${ext}`;
  }

  // Path of the entry relative to its own directory (what the shell will load).
  const entryDir = entry.includes('/') ? entry.slice(0, entry.lastIndexOf('/')) : '';
  // Strip the manifest's webSourcePath prefix only when the entry actually lives inside it.
  const assetRoot = (webSourcePath && entry.startsWith(webSourcePath + '/')) ? webSourcePath : entryDir;

  onStep({ id: 'aapt2', label: 'aapt2 · 编译清单与资源', state: 'run' });
  const tpl = await loadShellTemplate();
  let customIcons = null;
  if (iconBlob) {
    onStep({ id: 'res', label: 'aapt2 · 生成启动图标', state: 'run' });
    try {
      customIcons = await renderLauncherIcons(iconBlob);
      const drawn = Object.keys(customIcons).filter((k) => customIcons[k] && customIcons[k].length);
      if (!drawn.length) throw new Error('没有生成任何尺寸的图标');
      onStep({ id: 'res', label: 'aapt2 · 生成启动图标', state: 'done', detail: `${drawn.length} 个密度` });
    } catch (err) {
      onStep({ id: 'res', label: 'aapt2 · 生成启动图标', state: 'error', detail: '图标处理失败' });
      throw new Error(`应用图标处理失败：${(err && err.message) || err}。请换一张 PNG / JPG（建议 512×512）后重试。`);
    }
  }
  const out = [];
  let patchedManifest = null;
  for (const e of tpl) {
    if (e.name.startsWith('assets/www/')) continue;
    if (e.name === 'AndroidManifest.xml') {
      patchedManifest = patchManifestBinary(e.data, {
        packageName, versionCode, versionName, label: appName, minSdk, targetSdk,
      });
      out.push({ name: e.name, data: patchedManifest });
    } else if (customIcons) {
      const m = LAUNCHER_ICON_RE.exec(e.name);
      const density = m && m[1];
      out.push(density && customIcons[density] ? { name: e.name, data: customIcons[density] } : e);
    } else {
      out.push(e);
    }
  }
  if (!patchedManifest) throw new Error('APK 壳模板缺少 AndroidManifest.xml');
  const info = describeManifest(patchedManifest);
  if (info.packageName !== packageName) throw new Error('清单包名写入失败：' + info.packageName);
  onStep({ id: 'aapt2', label: 'aapt2 · 编译清单与资源', state: 'done', detail: info.packageName });

  onStep({ id: 'assets', label: '打包网页资源', state: 'run' });
  const added = [];
  let entryForShell = '';
  const bundleLocal = resourceMode === 'BUNDLED_ASSETS';
  const remoteLocalEntry = remoteMode && !onlineMode; // COMPILE + REMOTE: local entry HTML, remote base

  if (remoteLocalEntry && !localEntryExists) {
    throw new Error(`资源模式为 REMOTE 且打包模式为 COMPILE，需要本地入口文件：${entry}`);
  }

  if (phpEntry && localEntryExists && bundleLocal) {
    // PHP project: keep original project paths under assets/www so the runtime's virtual
    // filesystem paths, <base href>, and static asset URLs agree; load the embedded loader.
    const bundle = await buildPhpApkBundle(files, project.binaries || {}, phpEntry, appName, onStep);
    const projectAssets = sizeMode
      ? bundle.projectAssets.filter((e) => !isDevAssetPath(e.name.slice('assets/www/'.length), phpEntry))
      : bundle.projectAssets;
    added.push(...projectAssets, ...bundle.runtime);
    for (const [path, rec] of Object.entries(project.binaries || {})) {
      const clean = String(path).replace(/^\/+/, '');
      if (!clean || clean.includes('..') || clean.startsWith('build/') || clean.startsWith(PHP_RUNTIME_DIR + '/')) continue;
      if (sizeMode && isDevAssetPath(clean, phpEntry)) continue;
      if (!rec || typeof rec.b64 !== 'string' || !rec.b64) continue;
      try { added.push({ name: 'assets/www/' + clean, data: b64ToBytes(rec.b64) }); }
      catch (err) { console.warn('[WebNeo] 跳过无法解码的资源文件:', clean, err); }
    }
    entryForShell = `${PHP_RUNTIME_DIR}/index.html`;
  } else if (remoteLocalEntry || (bundleLocal && localEntryExists)) {
    const prefix = 'assets/www/' + (assetRoot ? assetRoot + '/' : '');
    const binaryPaths = new Set(Object.keys(project.binaries || {}).map((p) => String(p).replace(/^\/+/, '')));
    for (const [path, content] of Object.entries(files)) {
      let clean = String(path).replace(/^\/+/, '');
      if (!clean || clean.includes('..')) continue;
      if (clean === 'WebappManifest.json' || clean.startsWith('build/')) continue;
      if (binaryPaths.has(clean)) continue;
      if (sizeMode && isDevAssetPath(clean, entry)) continue;
      if (remoteLocalEntry && clean !== entry) continue; // REMOTE: only the entry HTML, rest stays on the website
      if (assetRoot && clean.startsWith(assetRoot + '/')) clean = clean.slice(assetRoot.length + 1);
      let text = typeof content === 'string' ? content : null;
      if (text !== null && path === entry) {
        let snippet = '';
        if (remoteLocalEntry) snippet += `<base href="${htmlAttrEscape(websiteUrl.endsWith('/') ? websiteUrl : websiteUrl + '/')}">`;
        if (websiteUrl) snippet += `<link rel="canonical" href="${htmlAttrEscape(websiteUrl)}">`;
        if (snippet) text = injectHtmlHead(text, snippet);
      }
      const data = text !== null ? new TextEncoder().encode(text) : content;
      added.push({ name: prefix + clean, data });
    }
    if (!remoteLocalEntry) {
      // Binary assets (images / fonts / media) were previously dropped from APKs; carry them too.
      for (const [path, rec] of Object.entries(project.binaries || {})) {
        let clean = String(path).replace(/^\/+/, '');
        if (!clean || clean.includes('..') || clean.startsWith('build/')) continue;
        if (sizeMode && isDevAssetPath(clean, entry)) continue;
        if (assetRoot && clean.startsWith(assetRoot + '/')) clean = clean.slice(assetRoot.length + 1);
        if (!rec || typeof rec.b64 !== 'string' || !rec.b64) continue;
        try { added.push({ name: prefix + clean, data: b64ToBytes(rec.b64) }); }
        catch (err) { console.warn('[WebNeo] 跳过无法解码的资源文件:', clean, err); }
      }
    }
    entryForShell = entry;
  } else {
    // ONLINE + REMOTE: thin shell; configured websiteUrl is loaded by ShellActivity.
    entryForShell = entry || 'index.html';
  }

  if (splashBytes) added.push({ name: 'assets/www/' + splashAsset, data: splashBytes });
  const buildConfig = {
    schema: 1,
    id: manifest?.id || '',
    appName, packageName, versionName, versionCode,
    projectType, websiteUrl,
    webSourcePath, entryFileName: manifest?.entryFileName || entry,
    packagingMode, resourceMode, startupPerformanceMode,
    entry: entryForShell,
    splashAsset,
    iconPath: iconChoice,
    generatedBy: manifest?.generatedBy || 'WebNeo IDE',
    createTime: manifest?.createTime ?? null,
    createDate: manifest?.createDate || '',
    lastModified: manifest?.lastModified ?? null,
    builtAt: Date.now(),
  };
  added.push({ name: 'assets/www/.webneo-config.json', data: new TextEncoder().encode(JSON.stringify(buildConfig, null, 2) + '\n') });
  added.push({ name: 'assets/www/.webneo-entry', data: new TextEncoder().encode(entryForShell + '\n') });
  const all = out.concat(added);
  onStep({ id: 'assets', label: '打包网页资源', state: 'done', detail: `${added.length} 个文件` });

  // 图标自检：选了图标就必须真的换掉壳模板里的 PNG，否则直接报错而不是交付一个假图标包
  let iconFileCount = 0;
  if (customIcons) {
    const probe = 'res/mipmap-xxxhdpi-v4/ic_launcher.png';
    const tplIcon = tpl.find((e) => e.name === probe);
    const outIcon = all.find((e) => e.name === probe);
    const same = !tplIcon || !outIcon || outIcon.data === tplIcon.data;
    iconFileCount = all.filter((e) => {
      const m = LAUNCHER_ICON_RE.exec(e.name);
      return m && customIcons[m[1]] && e.data === customIcons[m[1]];
    }).length;
    if (same || !iconFileCount) throw new Error('启动图标没有写进 APK（图标替换失败），请重试或换一张图片');
    onStep({ id: 'res', label: 'aapt2 · 写入启动图标', state: 'done', detail: `${iconFileCount} 个图标文件` });
  }

  onStep({ id: 'd8', label: 'd8 · 组装 classes.dex', state: 'run' });
  const dex = all.find((e) => e.name === 'classes.dex');
  if (!dex) throw new Error('壳模板缺少 classes.dex');
  onStep({ id: 'd8', label: 'd8 · 组装 classes.dex', state: 'done', detail: `${(dex.data.length / 1024).toFixed(1)} KB` });

  onStep({ id: 'zip', label: 'zipalign · 4 字节对齐打包', state: 'run' });
  onStep({ id: 'zip', label: 'zipalign · 4 字节对齐打包', state: 'done' });

  onStep({ id: 'sign', label: 'apksigner · v2 签名', state: 'run' });
  const bytes = await buildSignedApk(all);
  const checks = verifyApk(bytes, { packageName, minSdk });
  const ok = checks.every((c) => c.ok);
  onStep({ id: 'sign', label: 'apksigner · v2 签名', state: ok ? 'done' : 'error' });
  if (!ok) {
    const bad = checks.find((c) => !c.ok);
    throw new Error('APK 自检失败：' + (bad ? `${bad.label}（${bad.detail}）` : '未知错误'));
  }

  const blob = new Blob([bytes], { type: 'application/vnd.android.package-archive' });
  return {
    blob,
    filename: `${safeFileName(appName)}.apk`,
    files: added.filter((e) => !e.name.endsWith('.webneo-entry')).map((e) => e.name.slice('assets/www/'.length)),
    totalBytes: blob.size,
    appName, packageName, versionName, versionCode,
    projectType, packagingMode, resourceMode, startupPerformanceMode,
    websiteUrl: websiteUrl || '',
    splashApplied: !!splashAsset, splashAsset, iconPath: iconChoice,
    iconApplied: !!customIcons, iconFileCount,
    minSdk, targetSdk,
    customIcon: !!customIcons,
    checks,
    entry: entryForShell,
    projectEntry: entry,
    sourceRoot: assetRoot,
    entryFileName: (assetRoot && entry.startsWith(assetRoot + '/')) ? entry.slice(assetRoot.length + 1) : entry,
  };
}

export function downloadApk(result) {
  download(result.filename, result.blob, 'application/vnd.android.package-archive');
}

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
import { readStoredZip, injectProjectIntoTemplate, buildSignedApk } from './apk-core.js';
import { patchManifestBinary, describeManifest, validatePackageName } from './apk-axml.js';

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
export async function buildProjectApk(project, config = {}) {
  const onStep = typeof config.onStep === 'function' ? config.onStep : () => {};
  const files = { ...(project.files || {}) };
  const appName = String(config.appName || project.name || 'WebNeo App').trim().slice(0, 40) || 'WebNeo App';
  const packageName = String(config.packageName || 'com.webneo.app').trim();
  const pkgErr = validatePackageName(packageName);
  if (pkgErr) throw new Error(pkgErr);
  const versionName = String(config.versionName || '1.0').trim() || '1.0';
  const versionCode = Math.max(1, Math.min(2100000000, parseInt(config.versionCode, 10) || 1));
  const webSourcePath = String(config.webSourcePath || '').replace(/^\/+|\/+$/g, '');
  const clampSdk = (v, fallback) => Math.max(24, Math.min(35, parseInt(v, 10) || fallback));
  const minSdk = clampSdk(config.minSdk, 24);
  const targetSdk = Math.max(minSdk, clampSdk(config.targetSdk, 34));

  let entry = String(config.entryFileName || '').trim();
  if (!entry || files[entry] === undefined) {
    entry = project.entry && files[project.entry] !== undefined ? project.entry : '';
  }
  if (!entry) entry = Object.keys(files).find((f) => /(^|\/)index\.html?$/i.test(f)) || Object.keys(files).find((f) => /\.html?$/i.test(f)) || '';
  if (!entry) throw new Error('项目里没有 HTML 文件，无法打包 APK');

  // Path of the entry relative to its own directory (what the shell will load).
  const entryDir = entry.includes('/') ? entry.slice(0, entry.lastIndexOf('/')) : '';
  const entryName = entryDir ? entry.slice(entryDir.length + 1) : entry;
  // Strip the manifest's webSourcePath prefix from the entry when the project stores it that way.
  const assetRoot = webSourcePath || entryDir;

  onStep({ id: 'aapt2', label: 'aapt2 · 编译清单与资源', state: 'run' });
  const tpl = await loadShellTemplate();
  // aapt2 also copies res/mipmap-*dpi/ic_launcher.png — re-render them from the chosen icon.
  let customIcons = null;
  if (config.iconBlob) {
    onStep({ id: 'res', label: 'aapt2 · 生成启动图标', state: 'run' });
    try {
      customIcons = await renderLauncherIcons(config.iconBlob);
      const drawn = Object.keys(customIcons).filter((k) => customIcons[k] && customIcons[k].length);
      if (!drawn.length) throw new Error('没有生成任何尺寸的图标');
      onStep({ id: 'res', label: 'aapt2 · 生成启动图标', state: 'done', detail: `${drawn.length} 个密度` });
    } catch (err) {
      // 绝不静默回退默认图标：否则用户会得到一个「图标没换」的 APK 却看不到任何报错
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
        packageName,
        versionCode,
        versionName,
        label: appName,
        minSdk,
        targetSdk,
        // authority 必须跟包名一起改，否则装进应用会与已装的 WebNeo 冲突
        // （INSTALL_FAILED_CONFLICTING_PROVIDER）
        providerAuthority: packageName + '.apkprovider',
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
  const prefix = 'assets/www/' + (assetRoot ? assetRoot + '/' : '');
  for (const [path, content] of Object.entries(files)) {
    let clean = String(path).replace(/^\/+/, '');
    if (!clean || clean.includes('..')) continue;
    // the packaging descriptor itself is a project-side file, not a web asset
    if (clean === 'WebappManifest.json') continue;
    if (assetRoot && clean.startsWith(assetRoot + '/')) clean = clean.slice(assetRoot.length + 1);
    const data = typeof content === 'string' ? new TextEncoder().encode(content) : content;
    added.push({ name: prefix + clean, data });
  }
  // Tell the shell which document to load (relative to assets/www).
  const entryForShell = (assetRoot ? assetRoot + '/' : '') + entryName;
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
    appName,
    packageName,
    versionName,
    versionCode,
    iconApplied: !!customIcons,
    iconFileCount,
    minSdk,
    targetSdk,
    customIcon: !!customIcons,
    checks,
    entry: entryForShell,
  };
}

export function downloadApk(result) {
  download(result.filename, result.blob, 'application/vnd.android.package-archive');
}

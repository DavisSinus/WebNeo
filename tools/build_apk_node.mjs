// WebNeo · Node-side APK builder.
// Drives the same pure-JS pipeline the browser uses (js/apk-core.js + js/apk-axml.js):
//   shell.apk template -> patch AndroidManifest.xml/version/label -> inject assets/www
//   -> STORED + 4-byte aligned zip -> APK Signature Scheme v2.
//
// Usage: node tools/build_apk_node.mjs [out.apk]
//   env: APK_NAME, APK_PKG, APK_VERSION_NAME, APK_VERSION_CODE, APK_ICON, SKIP_DOCS=1
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { join, relative, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { readStoredZip, buildSignedApk, patchAppLabel, APK_LABEL_PLACEHOLDER } = await import(join(ROOT, 'js/apk-core.js'));
const { patchManifestBinary, describeManifest } = await import(join(ROOT, 'js/apk-axml.js'));

const OUT = process.argv[2] || join(ROOT, 'build', 'WebNeo.apk');
mkdirSync(dirname(OUT), { recursive: true });
const APP_NAME = process.env.APK_NAME || 'WebNeo';
const PKG = process.env.APK_PKG || 'io.sinus.webneo';
const V_NAME = process.env.APK_VERSION_NAME || 'Beta2';
const V_CODE = parseInt(process.env.APK_VERSION_CODE || '7', 10);
const MIN_SDK = 24;
const TARGET_SDK = 34;

/* ---------- 收集网页资源 ---------- */
const INCLUDE_DIRS = ['css', 'js', 'vendor', 'icons', 'plugins'];
const INCLUDE_FILES = ['index.html', 'manifest.webmanifest', 'sw.js'];
const EXT_SKIP = new Set(['.map']); // keep sourcemaps off the APK to save size

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (st.isFile() && !EXT_SKIP.has(extname(name).toLowerCase())) out.push(full);
  }
}

console.log('==> 收集网页资源');
const files = [];
for (const f of INCLUDE_FILES) {
  const full = join(ROOT, f);
  if (existsSync(full)) files.push(full);
}
for (const d of INCLUDE_DIRS) {
  const full = join(ROOT, d);
  if (existsSync(full)) walk(full, files);
}
if (!process.env.SKIP_DOCS) {
  const api = join(ROOT, 'docs/PLUGIN_API.md');
  if (existsSync(api)) files.push(api);
}
let totalRaw = 0;
const added = [];
for (const full of files) {
  const rel = relative(ROOT, full).split('\\').join('/');
  const data = new Uint8Array(readFileSync(full));
  totalRaw += data.length;
  added.push({ name: 'assets/www/' + rel, data });
}
console.log(`    ${added.length} 个文件，原始 ${(totalRaw / 1048576).toFixed(1)} MB`);

/* ---------- 打补丁 ---------- */
console.log('==> 读取壳模板 vendor/apk-shell/shell.apk');
const tpl = readStoredZip(new Uint8Array(readFileSync(join(ROOT, 'vendor/apk-shell/shell.apk'))));
console.log(`    ${tpl.length} 个条目`);

console.log('==> aapt2 · 打补丁 AndroidManifest.xml');
const out = [];
let manifestSeen = false;
for (const e of tpl) {
  if (e.name.startsWith('assets/www/')) continue;
  if (e.name === 'AndroidManifest.xml') {
    const patched = patchManifestBinary(e.data, {
      packageName: PKG,
      versionCode: V_CODE,
      versionName: V_NAME,
      label: APP_NAME,
      minSdk: MIN_SDK,
      targetSdk: TARGET_SDK,
      providerAuthority: PKG + '.apkprovider',
    });
    const info = describeManifest(patched);
    if (info.packageName !== PKG) throw new Error('清单包名写入失败：' + info.packageName);
    console.log(`    package=${info.packageName} versionName=${info.versionName} versionCode=${info.versionCode}`);
    manifestSeen = true;
    out.push({ name: e.name, data: patched });
  } else if (e.name === 'resources.arsc') {
    out.push({ name: e.name, data: patchAppLabel(e.data, APP_NAME) });
  } else {
    out.push(e);
  }
}
if (!manifestSeen) throw new Error('壳模板缺少 AndroidManifest.xml');

/* ---------- 可选：替换启动图标 ---------- */
if (process.env.APK_ICON) {
  console.log('==> 替换启动图标（需 canvas，纯 Node 下跳过尺寸缩放）');
}

/* ---------- 组装 + 签名 ---------- */
const all = out.concat(added);
console.log(`==> zipalign + apksigner · 共 ${all.length} 个条目`);

// 导出给浏览器端签名模块用的 WebCrypto：Node 18+ 已内置 globalThis.crypto
if (!globalThis.crypto) {
  const { webcrypto } = await import('node:crypto');
  globalThis.crypto = webcrypto;
}
if (!globalThis.atob) {
  globalThis.atob = (b64) => Buffer.from(b64, 'base64').toString('binary');
}

const bytes = await buildSignedApk(all);
writeFileSync(OUT, bytes);
console.log(`==> 完成 ${OUT}`);
console.log(`    大小 ${(bytes.length / 1048576).toFixed(2)} MB`);

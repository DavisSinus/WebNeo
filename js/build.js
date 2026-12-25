// WebNeo · WebApp (PWA) packager: manifest, service worker, generated icons, ZIP writer
import { download, esc, toast } from './ui.js';
import { uid } from './store.js';

/* ------------------------------ CRC32 + ZIP (store) ------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const enc = new TextEncoder();

function dosDateTime(d = new Date()) {
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f);
  const date = (((d.getFullYear() - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { time, date };
}

/**
 * Build an uncompressed (STORE) ZIP archive in the browser.
 * @param {{path: string, data: Uint8Array|string}[]} entries
 * @returns {Blob}
 */
export function createZip(entries) {
  const { time, date } = dosDateTime();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = enc.encode(entry.path);
    const data = typeof entry.data === 'string' ? enc.encode(entry.data) : entry.data;
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);            // version needed
    lv.setUint16(6, 0x0800, true);        // UTF-8 filename flag
    lv.setUint16(8, 0, true);             // method: store
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    parts.push(local, data);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);            // version made by
    cv.setUint16(6, 20, true);            // version needed
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    central.push(cd);
    offset += local.length + data.length;
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);
  return new Blob([...parts, ...central, eocd], { type: 'application/zip' });
}

/* ------------------------------ icons via Canvas ------------------------------ */

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return [94, 92, 230];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function makeIcon(size, { name = 'WebNeo', color = '#1E8FFF', maskable = false } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');
  const [r, g, b] = hexToRgb(color);
  const grad = ctx.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, `rgb(${Math.min(255, r + 40)},${Math.min(255, g + 35)},${Math.min(255, b + 50)})`);
  grad.addColorStop(1, `rgb(${Math.round(r * 0.55)},${Math.round(g * 0.55)},${Math.round(b * 0.72)})`);
  if (maskable) {
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  } else {
    const rad = size * 0.22;
    roundRect(ctx, 0, 0, size, size, rad);
    ctx.fillStyle = grad;
    ctx.fill();
  }
  // subtle inner highlight
  const glow = ctx.createRadialGradient(size * 0.25, size * 0.18, 0, size * 0.25, size * 0.18, size * 0.8);
  glow.addColorStop(0, 'rgba(255,255,255,0.28)');
  glow.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, size, size);

  // code brackets + slash glyph, matching the WebNeo logo
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = size * 0.068;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const s = maskable ? 0.34 : 0.4;
  const cx = size / 2, cy = size / 2;
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.07, cy - size * s * 0.5);
  ctx.lineTo(cx - size * s * 0.72, cy);
  ctx.lineTo(cx - size * 0.07, cy + size * s * 0.5);
  ctx.moveTo(cx + size * 0.07, cy - size * s * 0.5);
  ctx.lineTo(cx + size * s * 0.72, cy);
  ctx.lineTo(cx + size * 0.07, cy + size * s * 0.5);
  ctx.moveTo(cx + size * 0.045, cy - size * s * 0.62);
  ctx.lineTo(cx - size * 0.045, cy + size * s * 0.62);
  ctx.stroke();

  // small name initial badge not needed; glyph is the brand
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Try to load the packaged project's first image as the app icon; otherwise generate. */
async function pickIconSource(project) {
  const html = project.files?.[project.entry] || '';
  const m = /<link[^>]+rel=["'][^"']*icon[^"']*["'][^>]*href=["']([^"']+)["']/i.exec(html) || /<link[^>]+href=["']([^"']+)["'][^>]+rel=["'][^"']*icon/i.exec(html);
  if (m && /^https?:\/\//i.test(m[1])) {
    try {
      const img = await loadImage(m[1]);
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      return c.toDataURL('image/png');
    } catch { /* fall through */ }
  }
  return '';
}

function roundedIconFromDataUrl(dataUrl, size, color) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = size; c.height = size;
      const ctx = c.getContext('2d');
      roundRect(ctx, 0, 0, size, size, size * 0.22);
      ctx.clip();
      const [r, g, b] = hexToRgb(color);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(0, 0, size, size);
      const scale = Math.max(size / img.width, size / img.height);
      const w = img.width * scale, h = img.height * scale;
      ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
      c.toBlob(async (blob) => resolve(new Uint8Array(await blob.arrayBuffer())), 'image/png');
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

/* ------------------------------ PWA artefacts ------------------------------ */

function simpleHash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

function injectHead(html, snippet) {
  if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, `${snippet}\n</head>`);
  return snippet + '\n' + html;
}

function buildServiceWorker(version, assets) {
  return `// WebNeo generated Service Worker — offline-ready PWA
const CACHE = 'webneo-app-${version}';
const ASSETS = ${JSON.stringify(assets, null, 2)};

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy));
        }
        return res;
      }).catch(() => caches.match('./index.html'));
    })
  );
});
`;
}

/**
 * Package the current project as an installable PWA (WebApp) ZIP.
 * @returns {{ blob: Blob, filename: string, files: string[], totalBytes: number }}
 */
export async function buildWebAppZip(project, config = {}) {
  const name = (config.name || project.name || 'WebNeo App').trim().slice(0, 40);
  const shortName = (config.shortName || name).trim().slice(0, 12);
  const themeColor = config.themeColor || '#1E8FFF';
  const description = (config.description || project.description || `${name} · 由 WebNeo 打包的 WebApp`).slice(0, 120);

  const files = { ...project.files };
  // entry must be index.html
  const entryPath = project.entry && files[project.entry] !== undefined ? project.entry : (files['index.html'] !== undefined ? 'index.html' : Object.keys(files).find((f) => /\.html?$/i.test(f)));
  if (!entryPath) throw new Error('项目里没有 HTML 文件，无法打包');
  if (entryPath !== 'index.html') {
    files['index.html'] = files[entryPath];
  }

  // icons
  let icons = {};
  const dataUrl = await pickIconSource(project);
  if (dataUrl) {
    const i192 = await roundedIconFromDataUrl(dataUrl, 192, themeColor);
    const i512 = await roundedIconFromDataUrl(dataUrl, 512, themeColor);
    if (i192 && i512) icons = { 'icons/icon-192.png': i192, 'icons/icon-512.png': i512 };
  }
  if (!icons['icons/icon-192.png']) {
    icons = {
      'icons/icon-192.png': await makeIcon(192, { name, color: themeColor }),
      'icons/icon-512.png': await makeIcon(512, { name, color: themeColor }),
      'icons/icon-maskable-512.png': await makeIcon(512, { name, color: themeColor, maskable: true }),
    };
  }
  const iconList = Object.keys(icons);
  const manifest = {
    name,
    short_name: shortName,
    description,
    lang: 'zh-CN',
    start_url: './index.html',
    scope: './',
    display: 'standalone',
    orientation: 'any',
    background_color: '#141218',
    theme_color: themeColor,
    icons: iconList.map((p) => ({
      src: './' + p,
      sizes: p.includes('192') ? '192x192' : '512x512',
      type: 'image/png',
      purpose: p.includes('maskable') ? 'maskable' : 'any',
    })),
  };

  const assetList = ['index.html', ...Object.keys(files).filter((f) => f !== 'index.html' && f !== entryPath).map((f) => encodeURI(f)), ...iconList, 'manifest.webmanifest'];
  const version = simpleHash(name + JSON.stringify(Object.keys(files)) + Date.now()).slice(0, 8);
  const sw = buildServiceWorker(version, assetList);
  const headSnippet = [
    '<link rel="manifest" href="./manifest.webmanifest">',
    `<meta name="theme-color" content="${esc(themeColor)}">`,
    `<meta name="description" content="${esc(description)}">`,
    '<meta name="mobile-web-app-capable" content="yes">',
    '<meta name="apple-mobile-web-app-capable" content="yes">',
    '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">',
    `<meta name="apple-mobile-web-app-title" content="${esc(shortName)}">`,
    '<link rel="icon" type="image/png" href="./icons/icon-192.png">',
    '<link rel="apple-touch-icon" href="./icons/icon-192.png">',
    '<script>if("serviceWorker" in navigator && location.protocol.indexOf("http")===0){window.addEventListener("load",function(){navigator.serviceWorker.register("./sw.js").catch(function(){})});}<\/script>',
  ].join('\n');
  let html = files['index.html'];
  // avoid double-injection if user previously exported and re-imported
  if (!/<link[^>]+rel=["']manifest["']/.test(html)) html = injectHead(html, headSnippet);
  files['index.html'] = html;

  const readme = `WebNeo WebApp 打包说明
========================

应用名称：${name}
入口文件：index.html

这个压缩包是一个可离线运行的 PWA（渐进式 WebApp）。
1. 将解压后的全部文件部署到任意 HTTPS 静态服务器（如 GitHub Pages、Vercel、Netlify、Cloudflare Pages）。
2. 在手机或桌面浏览器打开网址。
   · Android Chrome：菜单 →「添加到主屏幕 / 安装应用」
   · iPhone Safari：分享 →「添加到主屏幕」
   · 桌面 Chrome / Edge：地址栏右侧安装图标
3. 安装后即可全屏运行，并在离线时继续访问（由 sw.js 缓存全部静态资源）。

文件清单：
${Object.keys(files).concat(iconList, ['manifest.webmanifest', 'sw.js']).map((f) => '  - ' + f).join('\n')}

由 WebNeo 生成。
`;

  const entries = [];
  for (const [path, content] of Object.entries(files)) {
    if (path === entryPath && entryPath !== 'index.html') continue;
    entries.push({ path, data: content });
  }
  for (const [path, bytes] of Object.entries(icons)) entries.push({ path, data: bytes });
  entries.push({ path: 'manifest.webmanifest', data: JSON.stringify(manifest, null, 2) });
  entries.push({ path: 'sw.js', data: sw });
  entries.push({ path: 'README.txt', data: readme });

  const blob = createZip(entries);
  const filename = `webneo-${(shortName || 'app').replace(/[\\/:*?"<>|\s]+/g, '-')}-webapp.zip`;
  return { blob, filename, files: entries.map((e) => e.path), totalBytes: blob.size, manifest };
}

export function downloadWebApp(result) {
  download(result.filename, result.blob, 'application/zip');
}

/* ------------------------------ project import/export ------------------------------ */

export function exportProjectJson(project) {
  const payload = { app: 'WebNeo', type: 'project', version: 1, exportedAt: new Date().toISOString(), project };
  return JSON.stringify(payload, null, 2);
}

/**
 * Parse an imported file (HTML or WebNeo JSON) into a project draft.
 * @returns {{ name: string, files: Record<string,string>, entry: string, description?: string } | null}
 */
export function parseImportedFile(filename, text) {
  const lower = (filename || '').toLowerCase();
  if (lower.endsWith('.json')) {
    try {
      const data = JSON.parse(text);
      const p = data.project || data;
      if (p && p.files && typeof p.files === 'object') {
        const files = {};
        for (const [k, v] of Object.entries(p.files)) if (typeof v === 'string') files[k] = v;
        if (!Object.keys(files).length) return null;
        const entry = files[p.entry] !== undefined ? p.entry : (files['index.html'] !== undefined ? 'index.html' : Object.keys(files).find((f) => /\.html?$/i.test(f)) || Object.keys(files)[0]);
        return { name: p.name || filename.replace(/\.[^.]+$/, ''), files, entry, description: p.description || '' };
      }
    } catch { /* fall through */ }
    return null;
  }
  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    const base = filename.replace(/\.[^.]+$/, '');
    return { name: base || '导入的网页', files: { 'index.html': text }, entry: 'index.html', description: '通过 HTML 文件导入' };
  }
  return null;
}
// WebNeo · ZIP reader for "导入 ZIP 项目"
// Supports STORED (0) and DEFLATE (8) entries. DEFLATE goes through the built-in
// DecompressionStream('deflate-raw'), which every modern Chromium WebView provides.
// Hardened: every entry path is normalized (rejects "../", absolute and control-char paths),
// duplicate names are dropped, and entry count / per-file / total-uncompressed size are capped
// (with a streaming cap while inflating, so a zip bomb cannot exhaust memory).
import { sanitizeZipPath } from './sanitize.js';

export const ZIP_LIMITS = { maxEntries: 1500, maxFileBytes: 4 * 1024 * 1024, maxTotalBytes: 32 * 1024 * 1024 };

function u16(dv, o) { return dv.getUint16(o, true); }
function u32(dv, o) { return dv.getUint32(o, true); }

function findEocd(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const min = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= min; i--) {
    if (u32(dv, i) === 0x06054b50) return { dv, offset: i };
  }
  throw new Error('不是有效的 ZIP 文件（找不到目录结尾记录）');
}

const utf8 = new TextDecoder('utf-8');

async function inflateRaw(data, maxBytes) {
  if (typeof DecompressionStream === 'function') {
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) { try { await reader.cancel(); } catch { /* */ } throw new Error('压缩包内单个文件解压后超过大小上限'); }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    return out;
  }
  throw new Error('当前 WebNeo 版本不支持解压 DEFLATE（请升级系统 WebView）');
}

/**
 * List + extract every file entry of a ZIP archive.
 * @returns {Promise<{name: string, data: Uint8Array, dir: boolean}[]>}
 */
export async function unzipBytes(bytes, limits = ZIP_LIMITS) {
  const { dv, offset: eocd } = findEocd(bytes);
  const count = u16(dv, eocd + 10);
  if (count > limits.maxEntries) throw new Error(`压缩包条目过多（${count} 个，上限 ${limits.maxEntries} 个文件）`);
  const cdOffset = u32(dv, eocd + 16);
  const out = [];
  const rejected = [];
  const seen = new Set();
  let totalBytes = 0;
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || u32(dv, p) !== 0x02014b50) break;
    const flags = u16(dv, p + 8);
    const method = u16(dv, p + 10);
    const compSize = u32(dv, p + 20);
    const uncompSize = u32(dv, p + 24);
    const nameLen = u16(dv, p + 28);
    const extraLen = u16(dv, p + 30);
    const commentLen = u16(dv, p + 32);
    const localOffset = u32(dv, p + 42);
    const nameBytes = bytes.subarray(p + 46, p + 46 + nameLen);
    let rawName = utf8.decode(nameBytes);
    if (!(flags & 0x800)) {
      // legacy archives: try GBK for Chinese file names before giving up on UTF-8
      try { rawName = new TextDecoder('gbk').decode(nameBytes); } catch { /* keep utf-8 */ }
    }
    rawName = rawName.replace(/\\/g, '/');
    const dirEntry = rawName.endsWith('/');
    const name = sanitizeZipPath(dirEntry ? rawName.replace(/\/+$/, '') : rawName);
    p += 46 + nameLen + extraLen + commentLen;
    if (!name) { rejected.push(rawName); continue; }              // "../", absolute, control chars, over-long → drop
    if (seen.has(name)) { rejected.push(rawName); continue; }     // duplicate names → keep the first only
    seen.add(name);
    if (dirEntry) { out.push({ name: name + '/', data: new Uint8Array(0), dir: true }); continue; }
    if (localOffset + 30 > bytes.length || u32(dv, localOffset) !== 0x04034b50) continue;
    if (uncompSize > limits.maxFileBytes) { rejected.push(rawName); continue; }
    const lNameLen = u16(dv, localOffset + 26);
    const lExtraLen = u16(dv, localOffset + 28);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    const raw = bytes.subarray(start, start + compSize);
    let data;
    try {
      if (method === 0) data = raw;
      else if (method === 8) data = await inflateRaw(raw, limits.maxFileBytes);
      else continue;
    } catch (e) {
      rejected.push(rawName);
      continue;
    }
    if (data.length > limits.maxFileBytes) { rejected.push(rawName); continue; }
    totalBytes += data.length;
    if (totalBytes > limits.maxTotalBytes) throw new Error(`解压后的总大小超过 ${Math.round(limits.maxTotalBytes / 1024 / 1024)}MB 上限`);
    out.push({ name, data, dir: false });
  }
  out.rejected = rejected;
  return out;
}

const BINARY_EXT = /\.(png|apng|jpe?g|jfif|gif|webp|ico|bmp|avif|woff2?|ttf|otf|eot|mp3|wav|ogg|mp4|webm|pdf|zip|apk|aab|jar|wasm)$/i;

const BINARY_MIME = {
  png: 'image/png', apng: 'image/apng', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon', bmp: 'image/bmp', avif: 'image/avif',
  woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
  pdf: 'application/pdf', zip: 'application/zip', apk: 'application/vnd.android.package-archive',
  aab: 'application/octet-stream', jar: 'application/java-archive', wasm: 'application/wasm',
};

function bytesToB64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(s);
}

/** Split extracted entries into text files + binary assets (images / icon fonts / media). */
export function entriesToFiles(entries) {
  const files = {};
  const binaries = {};
  const skipped = [];
  const rejected = [...(entries.rejected || [])];
  for (const e of entries) {
    if (e.dir) continue;
    if (/(^|\/)(__MACOSX|\.git|node_modules)\//.test(e.name)) continue;
    if (/(^|\/)(\.DS_Store|Thumbs\.db)$/.test(e.name)) continue;
    const safe = sanitizeZipPath(e.name);       // defense in depth (imported entry arrays can come from anywhere)
    if (!safe) { rejected.push(e.name); continue; }
    if (BINARY_EXT.test(safe)) {
      const ext = safe.split('.').pop().toLowerCase();
      const bytes = e.data instanceof Uint8Array ? e.data : new Uint8Array(e.data || []);
      binaries[safe] = { mime: BINARY_MIME[ext] || 'application/octet-stream', size: bytes.length, b64: bytesToB64(bytes) };
      continue;
    }
    try {
      files[safe] = utf8.decode(e.data);
    } catch {
      const bytes = e.data instanceof Uint8Array ? e.data : new Uint8Array(e.data || []);
      binaries[safe] = { mime: 'application/octet-stream', size: bytes.length, b64: bytesToB64(bytes) };
    }
  }
  return { files, binaries, skipped, rejected };
}

/** Drop a single wrapping folder (`site/index.html` → `index.html`) when every entry shares it. */
export function stripCommonRoot(files) {
  const paths = Object.keys(files).filter((p) => !p.startsWith('__MACOSX/'));
  if (paths.length < 1) return files;
  const first = paths[0].split('/')[0];
  if (!paths.every((p) => p.includes('/') && p.split('/')[0] === first)) return files;
  const out = {};
  for (const p of paths) out[p.slice(first.length + 1)] = files[p];
  return out;
}

/** Same common-root stripping for the binaries map; root is derived from files + binaries together. */
export function stripCommonRootPair(files, binaries) {
  const all = [...Object.keys(files), ...Object.keys(binaries)].filter((p) => !p.startsWith('__MACOSX/'));
  if (!all.length) return { files, binaries };
  const first = all[0].split('/')[0];
  if (!all.every((p) => p.includes('/') && p.split('/')[0] === first)) return { files, binaries };
  const cut = (src) => { const out = {}; for (const p of Object.keys(src)) if (p.startsWith(first + '/')) out[p.slice(first.length + 1)] = src[p]; return out; };
  return { files: cut(files), binaries: cut(binaries) };
}

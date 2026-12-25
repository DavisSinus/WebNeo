// WebNeo · ZIP reader for "导入 ZIP 项目"
// Supports STORED (0) and DEFLATE (8) entries. DEFLATE goes through the built-in
// DecompressionStream('deflate-raw'), which every modern Chromium WebView provides.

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

async function inflateRaw(data) {
  if (typeof DecompressionStream === 'function') {
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  throw new Error('当前浏览器不支持解压 DEFLATE（请升级系统 WebView）');
}

/**
 * List + extract every file entry of a ZIP archive.
 * @returns {Promise<{name: string, data: Uint8Array, dir: boolean}[]>}
 */
export async function unzipBytes(bytes) {
  const { dv, offset: eocd } = findEocd(bytes);
  const count = u16(dv, eocd + 10);
  const cdOffset = u32(dv, eocd + 16);
  const out = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || u32(dv, p) !== 0x02014b50) break;
    const flags = u16(dv, p + 8);
    const method = u16(dv, p + 10);
    const compSize = u32(dv, p + 20);
    const nameLen = u16(dv, p + 28);
    const extraLen = u16(dv, p + 30);
    const commentLen = u16(dv, p + 32);
    const localOffset = u32(dv, p + 42);
    const nameBytes = bytes.subarray(p + 46, p + 46 + nameLen);
    let name = utf8.decode(nameBytes);
    if (!(flags & 0x800)) {
      // legacy archives: try GBK for Chinese file names before giving up on UTF-8
      try { name = new TextDecoder('gbk').decode(nameBytes); } catch { /* keep utf-8 */ }
    }
    name = name.replace(/\\/g, '/');
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) { out.push({ name, data: new Uint8Array(0), dir: true }); continue; }
    if (localOffset + 30 > bytes.length || u32(dv, localOffset) !== 0x04034b50) continue;
    const lNameLen = u16(dv, localOffset + 26);
    const lExtraLen = u16(dv, localOffset + 28);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    const raw = bytes.subarray(start, start + compSize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) data = await inflateRaw(raw);
    else continue;
    out.push({ name, data, dir: false });
  }
  return out;
}

const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|bmp|avif|woff2?|ttf|otf|eot|mp3|wav|ogg|mp4|webm|pdf|zip|apk|aab|jar|wasm)$/i;

/** Split extracted entries into text files (project files map) + skipped binaries. */
export function entriesToFiles(entries) {
  const files = {};
  const skipped = [];
  for (const e of entries) {
    if (e.dir) continue;
    if (/(^|\/)(__MACOSX|\.git|node_modules)\//.test(e.name)) continue;
    if (/(^|\/)(\.DS_Store|Thumbs\.db)$/.test(e.name)) continue;
    if (BINARY_EXT.test(e.name)) { skipped.push(e.name); continue; }
    try {
      files[e.name] = utf8.decode(e.data);
    } catch {
      skipped.push(e.name);
    }
  }
  return { files, skipped };
}

/** Drop a single wrapping folder (`site/index.html` → `index.html`) when every entry shares it. */
export function stripCommonRoot(files) {
  const paths = Object.keys(files);
  if (paths.length < 1) return files;
  const first = paths[0].split('/')[0];
  if (!paths.every((p) => p.includes('/') && p.split('/')[0] === first)) return files;
  const out = {};
  for (const p of paths) out[p.slice(first.length + 1)] = files[p];
  return out;
}

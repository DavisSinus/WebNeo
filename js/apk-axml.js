// WebNeo · Binary AndroidManifest.xml (AXML) patcher
// ---------------------------------------------------------------------------
// WebNeo's in-browser APK compiler needs to rewrite package name / versions /
// application label inside the *compiled* (binary XML) manifest of the
// pre-built WebView shell. This module is a small AXML writer that does exactly
// what `aapt2 link` would have produced for those attributes:
//   · decode the ResStringPool (UTF-8 or UTF-16)
//   · append / replace strings
//   · patch typed attribute values in place inside ResXMLTree nodes
//   · re-emit the string pool and shift the remaining chunks
// All functions are pure (Uint8Array in → Uint8Array out) so they run both in
// the browser and in Node tests.

const RES_STRING_POOL_TYPE = 0x0001;
const RES_XML_TYPE = 0x0003;
const RES_XML_START_ELEMENT_TYPE = 0x0102;
const RES_XML_END_ELEMENT_TYPE = 0x0103;

const TYPE_REFERENCE = 0x01;
const TYPE_STRING = 0x03;
const TYPE_INT_DEC = 0x10;
const TYPE_INT_HEX = 0x11;

const utf8Decoder = new TextDecoder('utf-8');
const utf8Encoder = new TextEncoder();

function u16(v, off) { return v.getUint16(off, true); }
function u32(v, off) { return v.getUint32(off, true); }

/** Decode one string from a string pool data area. */
function readPoolString(bytes, start, utf8) {
  let p = start;
  if (utf8) {
    let len = bytes[p++];
    if (len & 0x80) len = ((len & 0x7f) << 8) | bytes[p++];
    let byteLen = bytes[p++];
    if (byteLen & 0x80) byteLen = ((byteLen & 0x7f) << 8) | bytes[p++];
    return utf8Decoder.decode(bytes.subarray(p, p + byteLen));
  }
  let len = bytes[p] | (bytes[p + 1] << 8);
  p += 2;
  if (len & 0x8000) {
    len = ((len & 0x7fff) << 16) | (bytes[p] | (bytes[p + 1] << 8));
    p += 2;
  }
  const out = new Uint16Array(len);
  for (let i = 0; i < len; i++) out[i] = bytes[p + i * 2] | (bytes[p + i * 2 + 1] << 8);
  let s = '';
  for (let i = 0; i < len; i++) s += String.fromCharCode(out[i]);
  return s;
}

/** Parse a ResStringPool chunk. Returns { strings, utf8, end }. */
export function readStringPool(bytes, chunkStart) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const type = u16(view, chunkStart);
  if (type !== RES_STRING_POOL_TYPE) throw new Error('不是字符串池');
  const size = u32(view, chunkStart + 4);
  const stringCount = u32(view, chunkStart + 8);
  const styleCount = u32(view, chunkStart + 12);
  const flags = u32(view, chunkStart + 16);
  const stringsStart = u32(view, chunkStart + 20);
  const utf8 = (flags & 0x100) !== 0;
  const strings = [];
  for (let i = 0; i < stringCount; i++) {
    const off = u32(view, chunkStart + 28 + i * 4);
    strings.push(readPoolString(bytes, chunkStart + stringsStart + off, utf8));
  }
  return { strings, utf8, styleCount, size, end: chunkStart + size };
}

/** Encode a string pool chunk (UTF-8 or UTF-16LE). */
export function buildStringPool(strings, utf8 = true) {
  const encoded = strings.map((s) => {
    if (utf8) {
      const raw = utf8Encoder.encode(s);
      const charLen = s.length;
      const parts = [];
      if (charLen > 0x7f) parts.push(0x80 | (charLen >> 8), charLen & 0xff);
      else parts.push(charLen);
      if (raw.length > 0x7f) parts.push(0x80 | (raw.length >> 8), raw.length & 0xff);
      else parts.push(raw.length);
      return [...parts, ...raw, 0];
    }
    const parts = [];
    // UTF-16 string pool lengths are little-endian (low byte first).
    if (s.length > 0x7fff) {
      const hi = (s.length >> 16) | 0x8000;
      const lo = s.length & 0xffff;
      parts.push(hi & 0xff, (hi >> 8) & 0xff, lo & 0xff, (lo >> 8) & 0xff);
    } else {
      parts.push(s.length & 0xff, (s.length >> 8) & 0xff);
    }
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      parts.push(c & 0xff, (c >> 8) & 0xff);
    }
    parts.push(0, 0);
    return parts;
  });
  let dataLen = 0;
  for (const e of encoded) dataLen += e.length;
  const offsetsLen = strings.length * 4;
  const headerSize = 28;
  let dataStart = headerSize + offsetsLen;
  dataStart += (4 - (dataStart % 4)) % 4;
  let total = dataStart + dataLen;
  total += (4 - (total % 4)) % 4;
  const buf = new Uint8Array(total);
  const view = new DataView(buf.buffer);
  view.setUint16(0, RES_STRING_POOL_TYPE, true);
  view.setUint16(2, headerSize, true);
  view.setUint32(4, total, true);
  view.setUint32(8, strings.length, true);
  view.setUint32(12, 0, true); // styleCount
  view.setUint32(16, utf8 ? 0x100 : 0x000, true);
  view.setUint32(20, dataStart, true);
  view.setUint32(24, 0, true); // stylesStart
  let cursor = dataStart;
  encoded.forEach((e, i) => {
    view.setUint32(headerSize + i * 4, cursor - dataStart, true);
    buf.set(e, cursor);
    cursor += e.length;
  });
  return buf;
}

/**
 * Patch a binary AndroidManifest.xml.
 * opts: { packageName, versionCode, versionName, label, targetSdk, minSdk }
 * Only attributes present in the source manifest are patched (missing ones are added
 * to the matching element when the value is provided and the attribute already exists).
 */
export function patchManifestBinary(input, opts = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (u16(view, 0) !== RES_XML_TYPE) throw new Error('不是 AXML 清单文件');
  const fileSize = u32(view, 4);

  let poolStart = 8;
  const pool = readStringPool(bytes, poolStart);
  const strings = pool.strings.slice();
  const patchOps = [];

  const strIndex = (s) => {
    const i = strings.indexOf(s);
    if (i >= 0) return i;
    strings.push(s);
    return strings.length - 1;
  };

  // Walk all sub-chunks after the string pool.
  let p = pool.end;
  while (p < fileSize - 8) {
    const type = u16(view, p);
    const headerSize = u16(view, p + 2);
    const size = u32(view, p + 4);
    if (size <= 0) break;
    if (type === RES_XML_START_ELEMENT_TYPE) {
      const nsIdx = u32(view, p + 16);
      const nameIdx = u32(view, p + 20);
      const name = strings[nameIdx] || '';
      const attrStart = u16(view, p + 24);
      const attrSize = u16(view, p + 26) || 20;
      const attrCount = u16(view, p + 28);
      const apply = (attrName, kind) => {
        for (let i = 0; i < attrCount; i++) {
          const a = p + 16 + attrStart + i * attrSize;
          const an = strings[u32(view, a + 4)] || '';
          if (an !== attrName) continue;
          const tv = a + 12;
          const dataType = view.getUint8(tv + 3);
          const data = u32(view, tv + 4);
          const rawIdx = u32(view, a + 8);
          patchOps.push({ offset: a, name, attrName, kind, dataType, data, rawIdx });
          return true;
        }
        return false;
      };
      if (name === 'manifest') {
        if (opts.packageName) apply('package', 'package');
        if (opts.versionCode !== undefined) apply('versionCode', 'versionCode');
        if (opts.versionName !== undefined) apply('versionName', 'versionName');
      } else if (name === 'application') {
        if (opts.label) apply('label', 'label');
      } else if (name === 'uses-sdk') {
        if (opts.minSdk !== undefined) apply('minSdkVersion', 'minSdk');
        if (opts.targetSdk !== undefined) apply('targetSdkVersion', 'targetSdk');
      } else if (name === 'provider') {
        // <provider authorities=... name=...>：authority 必须跟着包名改，否则装第二份包时
        // Android 会报 INSTALL_FAILED_CONFLICTING_PROVIDER
        if (opts.providerAuthority !== undefined) apply('authorities', 'authority');
        if (opts.providerName !== undefined) apply('name', 'providerName');
      }
      void nsIdx;
    }
    p += size;
  }

  // Resolve patched values to final string indices before the pool is written.
  const tailStart = pool.end;
  const tail = bytes.slice(tailStart);
  const tailView = new DataView(tail.buffer);
  for (const op of patchOps) {
    const rel = op.offset - tailStart;
    const tv = rel + 12;
    if (op.kind === 'package' && opts.packageName) {
      const idx = strIndex(String(opts.packageName));
      tailView.setUint32(rel + 8, idx, true);
      tailView.setUint8(tv + 3, TYPE_STRING);
      tailView.setUint32(tv + 4, idx, true);
    } else if (op.kind === 'versionName' && opts.versionName !== undefined) {
      const idx = strIndex(String(opts.versionName));
      tailView.setUint32(rel + 8, idx, true);
      tailView.setUint8(tv + 3, TYPE_STRING);
      tailView.setUint32(tv + 4, idx, true);
    } else if (op.kind === 'label' && opts.label) {
      const idx = strIndex(String(opts.label));
      tailView.setUint32(rel + 8, idx, true);
      tailView.setUint8(tv + 3, TYPE_STRING);
      tailView.setUint32(tv + 4, idx, true);
    } else if (op.kind === 'authority' && opts.providerAuthority !== undefined) {
      const idx = strIndex(String(opts.providerAuthority));
      tailView.setUint32(rel + 8, idx, true);
      tailView.setUint8(tv + 3, TYPE_STRING);
      tailView.setUint32(tv + 4, idx, true);
    } else if (op.kind === 'providerName' && opts.providerName !== undefined) {
      const idx = strIndex(String(opts.providerName));
      tailView.setUint32(rel + 8, idx, true);
      tailView.setUint8(tv + 3, TYPE_STRING);
      tailView.setUint32(tv + 4, idx, true);
    } else if (op.kind === 'versionCode' && opts.versionCode !== undefined) {
      if (op.dataType === TYPE_INT_DEC || op.dataType === TYPE_INT_HEX) {
        tailView.setUint32(tv + 4, Number(opts.versionCode) >>> 0, true);
      } else {
        const idx = strIndex(String(opts.versionCode));
        tailView.setUint32(rel + 8, idx, true);
        tailView.setUint8(tv + 3, TYPE_STRING);
        tailView.setUint32(tv + 4, idx, true);
      }
    } else if ((op.kind === 'minSdk' || op.kind === 'targetSdk')) {
      const value = op.kind === 'minSdk' ? opts.minSdk : opts.targetSdk;
      if (op.dataType === TYPE_INT_DEC || op.dataType === TYPE_INT_HEX) {
        tailView.setUint32(tv + 4, Number(value) >>> 0, true);
      }
    } else if (op.kind === 'package') {
      // nothing to do
    } else if (op.kind === 'label') {
      // label reference left untouched when no label was requested
    }
  }

  const newPool = buildStringPool(strings, pool.utf8);
  const total = 8 + newPool.length + tail.length;
  const out = new Uint8Array(total);
  const outView = new DataView(out.buffer);
  outView.setUint16(0, RES_XML_TYPE, true);
  outView.setUint16(2, 8, true);
  outView.setUint32(4, total, true);
  out.set(newPool, 8);
  out.set(tail, 8 + newPool.length);
  return out;
}

/** Read package / versions / label back out of a binary manifest (used for self-check). */
export function describeManifest(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fileSize = u32(view, 4);
  const pool = readStringPool(bytes, 8);
  const strings = pool.strings;
  const info = {};
  let p = pool.end;
  while (p < fileSize - 8) {
    const type = u16(view, p);
    const size = u32(view, p + 4);
    if (size <= 0) break;
    if (type === RES_XML_START_ELEMENT_TYPE) {
      const name = strings[u32(view, p + 20)] || '';
      const attrStart = u16(view, p + 24);
      const attrSize = u16(view, p + 26) || 20;
      const attrCount = u16(view, p + 28);
      for (let i = 0; i < attrCount; i++) {
        const a = p + 16 + attrStart + i * attrSize;
        const an = strings[u32(view, a + 4)] || '';
        const dataType = view.getUint8(a + 15);
        const data = u32(view, a + 16);
        const rawIdx = u32(view, a + 8);
        const resolve = () => (dataType === TYPE_STRING || dataType === TYPE_REFERENCE
          ? (strings[data] !== undefined ? strings[data] : `@0x${data.toString(16)}`)
          : (dataType === TYPE_INT_DEC || dataType === TYPE_INT_HEX ? String(data) : `0x${data.toString(16)}`));
        if (name === 'manifest' && an === 'package') info.packageName = resolve();
        else if (name === 'manifest' && an === 'versionCode') info.versionCode = Number(data);
        else if (name === 'manifest' && an === 'versionName') info.versionName = resolve();
        else if (name === 'application' && an === 'label') info.label = resolve();
        else if (name === 'uses-sdk' && an === 'minSdkVersion') info.minSdk = Number(data);
        else if (name === 'uses-sdk' && an === 'targetSdkVersion') info.targetSdk = Number(data);
        else if (name === 'provider' && an === 'authorities') info.providerAuthority = resolve();
        else if (name === 'provider' && an === 'name') info.providerName = resolve();
        void rawIdx;
      }
    }
    p += size;
  }
  return info;
}

/** Sanity check used by the packaging self-test. */
export function validatePackageName(name) {
  const s = String(name || '').trim();
  if (!s) return '请输入软件包名';
  if (s.length > 80) return '包名过长';
  if (!/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(s)) return '包名需为反向域名格式，如 com.example.app（至少两段，仅字母数字下划线）';
  if (/^(android|com\.android|java|javax)\./i.test(s)) return '不能使用系统保留包名';
  return '';
}

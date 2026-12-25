// WebNeo · pure helpers for building an APK entirely in the browser:
//  - stored (uncompressed) ZIP writer with resources.arsc alignment
//  - APK Signature Scheme v2 signing via WebCrypto (RSASSA-PKCS1-v1_5 + SHA-256)
// No DOM dependencies so it can also be exercised from Node for verification.
import { APK_SIGN_KEY } from './apk-key.js';

const enc = new TextEncoder();
const dec = new TextDecoder();
export const APK_LABEL_PLACEHOLDER = 'WebNeoAppNamePlaceholder0000';
export const V2_BLOCK_ID = 0x7109871a;
const SIG_ALGO_RSA_PKCS1_SHA256 = 0x0103;
const CHUNK_SIZE = 1024 * 1024;
const MAGIC = enc.encode('APK Sig Block 42');

/* ------------------------------- byte helpers ------------------------------- */

export function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function concatBytes(...parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

function u32(n) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, true);
  return b;
}

function u64(n) {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(n), true);
  return b;
}

function lp(bytes) {
  return concatBytes(u32(bytes.length), bytes);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // 2026-01-01

/* ------------------------------ stored ZIP reader ------------------------------ */

/** Read a STORED-only zip (the bundled shell template) into [{ name, data }]. */
export function readStoredZip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('模板 APK 损坏（找不到 EOCD）');
  const count = dv.getUint16(eocd + 10, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('模板 APK 损坏（中央目录）');
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOff = dv.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    if (method !== 0) throw new Error('模板 APK 条目未按 STORED 存储：' + name);
    const lNameLen = dv.getUint16(localOff + 26, true);
    const lExtraLen = dv.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    entries.push({ name, data: bytes.slice(dataStart, dataStart + compSize) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/* ------------------------------ stored ZIP writer ------------------------------ */

/**
 * Serialize entries as STORED zip sections.
 * @returns {{ entriesPart: Uint8Array, centralPart: Uint8Array, count: number }}
 */
export function buildStoredZipSections(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const data = typeof entry.data === 'string' ? enc.encode(entry.data) : entry.data;
    const crc = crc32(data);
    // Keep every stored entry 4-byte aligned (required for resources.arsc on
    // targetSdk >= 30 and equivalent to running zipalign -p 4 on the package).
    let extra = new Uint8Array(0);
    {
      const base = offset + 30 + nameBytes.length;
      const needed = (4 - (base % 4)) % 4;
      const extraLen = needed === 0 ? 0 : (needed < 4 ? needed + 4 : needed);
      if (extraLen) {
        extra = new Uint8Array(extraLen);
        const ev = new DataView(extra.buffer);
        ev.setUint16(0, 0xd935, true);
        ev.setUint16(2, extraLen - 4, true);
      }
    }
    const local = new Uint8Array(30 + nameBytes.length + extra.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, DOS_TIME, true);
    lv.setUint16(12, DOS_DATE, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, extra.length, true);
    local.set(nameBytes, 30);
    if (extra.length) local.set(extra, 30 + nameBytes.length);
    localParts.push(local, data);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, DOS_TIME, true);
    cv.setUint16(14, DOS_DATE, true);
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
    centralParts.push(cd);
    offset += local.length + data.length;
  }
  return { entriesPart: concatBytes(...localParts), centralPart: concatBytes(...centralParts), count: entries.length };
}

function makeEocd(count, cdSize, cdOffset) {
  const b = new Uint8Array(22);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, 0x06054b50, true);
  dv.setUint16(4, 0, true);
  dv.setUint16(6, 0, true);
  dv.setUint16(8, count, true);
  dv.setUint16(10, count, true);
  dv.setUint32(12, cdSize, true);
  dv.setUint32(16, cdOffset, true);
  dv.setUint16(20, 0, true);
  return b;
}

/* ------------------------------ APK v2 signing ------------------------------ */

async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

async function computeContentDigest(sections) {
  const chunkDigests = [];
  for (const section of sections) {
    for (let off = 0; off < section.length; off += CHUNK_SIZE) {
      const len = Math.min(CHUNK_SIZE, section.length - off);
      const header = new Uint8Array(5);
      header[0] = 0xa5;
      new DataView(header.buffer).setUint32(1, len, true);
      chunkDigests.push(await sha256(concatBytes(header, section.subarray(off, off + len))));
    }
  }
  const header = new Uint8Array(5);
  header[0] = 0x5a;
  new DataView(header.buffer).setUint32(1, chunkDigests.length, true);
  return sha256(concatBytes(header, ...chunkDigests));
}

function derSequenceLen(der) {
  // just sanity holder (not needed for signing; kept for potential debugging)
  return der.length;
}

async function importSignKey() {
  const pkcs8 = b64ToBytes(APK_SIGN_KEY.pkcs8);
  return crypto.subtle.importKey('pkcs8', pkcs8, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
}

function buildV2Block(digest, signature) {
  const cert = b64ToBytes(APK_SIGN_KEY.cert);
  const publicKey = b64ToBytes(APK_SIGN_KEY.publicKey);
  const digestRecord = concatBytes(u32(SIG_ALGO_RSA_PKCS1_SHA256), lp(digest));
  const digestsSeq = lp(lp(digestRecord));
  const certsSeq = lp(lp(cert));
  const attrsSeq = lp(new Uint8Array(0));
  const signedDataContent = concatBytes(digestsSeq, certsSeq, attrsSeq);
  const signedDataField = lp(signedDataContent);
  const signatureRecord = concatBytes(u32(SIG_ALGO_RSA_PKCS1_SHA256), lp(signature));
  const signaturesSeq = lp(lp(signatureRecord));
  const publicKeyField = lp(publicKey);
  const signer = concatBytes(signedDataField, signaturesSeq, publicKeyField);
  const value = lp(lp(signer));
  const pair = concatBytes(u64(4 + value.length), u32(V2_BLOCK_ID), value);
  const size = pair.length + 8 + 16;
  return concatBytes(u64(size), pair, u64(size), MAGIC);
}

/**
 * Turn template entries (plus injected assets) into a v2-signed APK.
 * @param {{name: string, data: Uint8Array}[]} entries
 * @returns {Promise<Uint8Array>}
 */
export async function buildSignedApk(entries) {
  const { entriesPart, centralPart, count } = buildStoredZipSections(entries);
  const key = await importSignKey();
  const zeroDigest = new Uint8Array(32);
  const zeroSig = new Uint8Array(256);
  const probeBlock = buildV2Block(zeroDigest, zeroSig);
  // During digesting, the EOCD central-directory offset is the start of the signing
  // block (i.e. the offset the ZIP had before the signing block was inserted).
  const eocdForDigest = makeEocd(count, centralPart.length, entriesPart.length);
  const digest = await computeContentDigest([entriesPart, centralPart, eocdForDigest]);
  // signature covers the signed-data field contents (digests || certificates || attributes)
  const cert = b64ToBytes(APK_SIGN_KEY.cert);
  const signedDataContent = concatBytes(
    lp(lp(concatBytes(u32(SIG_ALGO_RSA_PKCS1_SHA256), lp(digest)))),
    lp(lp(cert)),
    lp(new Uint8Array(0)),
  );
  const sigRaw = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, signedDataContent));
  const block = buildV2Block(digest, sigRaw);
  if (block.length !== probeBlock.length) throw new Error('APK 签名块长度不一致');
  // In the signed APK the EOCD points past the signing block to the real central directory.
  const eocdFinal = makeEocd(count, centralPart.length, entriesPart.length + block.length);
  return concatBytes(entriesPart, block, centralPart, eocdFinal);
}

/* ------------------------------ template patching ------------------------------ */

/** Replace the placeholder app label inside resources.arsc (same UTF-8 byte length). */
export function patchAppLabel(arsc, name) {
  const pos = indexOfBytes(arsc, enc.encode(APK_LABEL_PLACEHOLDER));
  if (pos < 0) return arsc; // template without placeholder: keep as-is
  const out = arsc.slice();
  const maxBytes = APK_LABEL_PLACEHOLDER.length; // 28 ASCII bytes
  // Pad/truncate to exactly maxBytes UTF-8 bytes without splitting a character.
  let bytes = new Uint8Array(0);
  let utf16Len = 0;
  for (const ch of String(name || 'WebNeo App').trim() || 'WebNeo App') {
    const b = enc.encode(ch);
    if (b.length + bytes.length > maxBytes) break;
    bytes = concatBytes(bytes, b);
    utf16Len += ch.length; // surrogate pairs count as 2 UTF-16 code units
  }
  const padded = new Uint8Array(maxBytes);
  padded.fill(0x20);
  padded.set(bytes);
  // In ResStringPool UTF-8 encoding the two single-byte varints before the bytes are
  // UTF-16 length and UTF-8 byte length. Both are < 128 here.
  if (out[pos - 2] === maxBytes && out[pos - 1] === maxBytes) out[pos - 2] = utf16Len;
  out.set(padded, pos);
  return out;
}

function indexOfBytes(haystack, needle) {
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

/**
 * Inject project files into the template entries.
 * @param {{name: string, data: Uint8Array}[]} templateEntries
 * @param {Record<string, string>} files
 * @param {{name?: string, entry?: string}} config
 */
export function injectProjectIntoTemplate(templateEntries, files, config = {}) {
  const out = [];
  for (const e of templateEntries) {
    if (e.name.startsWith('assets/www/')) continue;
    if (e.name === 'resources.arsc') out.push({ name: e.name, data: config.labelInArsc === false ? e.data : patchAppLabel(e.data, config.name || 'WebNeo App') });
    else out.push(e);
  }
  const entry = config.entry && files[config.entry] !== undefined ? config.entry : null;
  const added = [];
  for (const [path, content] of Object.entries(files || {})) {
    const clean = String(path).replace(/^\/+/, '');
    if (!clean || clean.includes('..')) continue;
    added.push({ name: 'assets/www/' + clean, data: typeof content === 'string' ? enc.encode(content) : content });
  }
  if (!files || files['index.html'] === undefined) {
    if (entry && files[entry] !== undefined) {
      added.unshift({ name: 'assets/www/index.html', data: enc.encode(files[entry]) });
    }
  }
  return out.concat(added);
}

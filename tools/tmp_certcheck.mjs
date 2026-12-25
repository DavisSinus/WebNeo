// Inspect an APK: list a few entries, extract v2 signing cert, print its SHA-256 fingerprint
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const file = process.argv[2];
const bytes = new Uint8Array(readFileSync(file));
const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

// find EOCD
let eocd = -1;
for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
  if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
}
console.log('size', bytes.length, 'eocd', eocd);
const count = dv.getUint16(eocd + 10, true);
const cdOffset = dv.getUint32(eocd + 16, true);
console.log('entries', count, 'cdOffset', cdOffset);

const dec = new TextDecoder();
const names = [];
let p = cdOffset;
for (let i = 0; i < count; i++) {
  const method = dv.getUint16(p + 10, true);
  const compSize = dv.getUint32(p + 20, true);
  const nameLen = dv.getUint16(p + 28, true);
  const extraLen = dv.getUint16(p + 30, true);
  const commentLen = dv.getUint16(p + 32, true);
  const localOff = dv.getUint32(p + 42, true);
  const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
  names.push({ name, method, compSize, localOff });
  p += 46 + nameLen + extraLen + commentLen;
}

// v2 block: located right before central directory
const magic = dec.decode(bytes.subarray(cdOffset - 16, cdOffset));
console.log('magic at cd-16:', JSON.stringify(magic));

function readEocdBefore() {}
// locate signing block start using the size field at cdOffset-24
let blockStart = -1;
if (magic === 'APK Sig Block 42') {
  const size = Number(new DataView(bytes.buffer, bytes.byteOffset).getBigUint64(cdOffset - 24, true));
  blockStart = cdOffset - size - 8;
  console.log('sig block size', size, 'start', blockStart, 'field', dv.getBigUint64(blockStart, true));
}
if (blockStart >= 0) {
  let off = blockStart + 8;
  const end = cdOffset - 24;
  while (off < end) {
    const pairLen = Number(dv.getBigUint64(off, true));
    const id = dv.getUint32(off + 8, true);
    const valueStart = off + 12;
    console.log('pair id', '0x' + id.toString(16), 'len', pairLen);
    if (id === 0x7109871a) {
      // v2 value: lp(signer[]) ... parse leniently
      const v = bytes.subarray(valueStart, off + 8 + pairLen);
      // find certificate: DER SEQUENCE starting with 0x30 0x82
      for (let i = 0; i < v.length - 4; i++) {
        if (v[i] === 0x30 && v[i + 1] === 0x82) {
          const certLen = ((v[i + 2] << 8) | v[i + 3]) + 4;
          if (i + certLen <= v.length && (i === 0 || v[i] !== 0)) {
            const cert = v.subarray(i, i + certLen);
            const sha = createHash('sha256').update(cert).digest('hex');
            console.log('  cert candidate at', i, 'len', certLen, 'sha256', sha);
            break;
          }
        }
      }
    }
    off += 8 + pairLen;
  }
}
console.log('first entries:', names.slice(0, 12).map(n => n.name + (n.method ? '[def]' : '[stored]')).join('\n  '));
console.log('has assets/www?', names.filter(n => n.name.startsWith('assets/www/')).length);

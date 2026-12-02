'use strict';
// Test helper (synthetic only): a tiny PNG encoder and a decoder for 8-bit RGB/RGBA non-interlaced PNGs, so tests can prove pixel evidence without any external image tool.
const zlib = require('node:zlib');
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const t = Buffer.from(type, 'ascii'); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, c]); };
// fn(x, y) -> [r, g, b, a]; alpha=false emits colour type 2 (no alpha channel).
function encodePng(w, h, fn, { alpha = true } = {}) {
  const ch = alpha ? 4 : 3; const raw = Buffer.alloc((w * ch + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * ch + 1)] = 0; for (let x = 0; x < w; x++) { const p = fn(x, y); for (let c = 0; c < ch; c++) raw[y * (w * ch + 1) + 1 + x * ch + c] = p[c] === undefined ? 255 : p[c]; } }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = alpha ? 6 : 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function decodePng(buf) {
  let off = 8, w, h, ct; const idat = [];
  while (off < buf.length) { const len = buf.readUInt32BE(off); const type = buf.toString('ascii', off + 4, off + 8); const data = buf.subarray(off + 8, off + 8 + len); if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); ct = data[9]; if (data[8] !== 8 || data[12] !== 0) throw new Error('unsupported png'); } if (type === 'IDAT') idat.push(data); off += 12 + len; }
  const ch = ct === 6 ? 4 : ct === 2 ? 3 : null; if (!ch) throw new Error('unsupported colour type'); const raw = zlib.inflateSync(Buffer.concat(idat)); const stride = w * ch; const out = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) { const f = raw[y * (stride + 1)]; for (let i = 0; i < stride; i++) { const x = raw[y * (stride + 1) + 1 + i]; const a = i >= ch ? out[y * stride + i - ch] : 0; const b = y ? out[(y - 1) * stride + i] : 0; const c = i >= ch && y ? out[(y - 1) * stride + i - ch] : 0; let v;
    if (f === 0) v = x; else if (f === 1) v = x + a; else if (f === 2) v = x + b; else if (f === 3) v = x + ((a + b) >> 1); else { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); } out[y * stride + i] = v & 255; } }
  return { width: w, height: h, channels: ch, at: (x, y) => Array.from(out.subarray(y * stride + x * ch, y * stride + x * ch + ch)), data: out };
}
module.exports = { encodePng, decodePng };

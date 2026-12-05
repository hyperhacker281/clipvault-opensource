// Rasterises the app icon to PNG without dependencies (supersampled signed-distance shapes).
const fs = require('fs'), zlib = require('zlib'), path = require('path');
function crc32(b) { let c, t = []; for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  let crc = -1; for (const x of b) crc = (crc >>> 8) ^ t[(crc ^ x) & 255]; return (crc ^ -1) >>> 0; }
function chunk(type, data) { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([l, td, c]); }
const rr = (x, y, cx, cy, w, h, r) => { const qx = Math.abs(x - cx) - w / 2 + r, qy = Math.abs(y - cy) - h / 2 + r; return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r; };
function shade(x, y, full) { // coordinates in 512 space; returns [r,g,b,a]
  const bg = full ? -1 : rr(x, y, 256, 256, 512, 512, 112);
  if (bg > 0) return [0, 0, 0, 0];
  const t = (x + y) / 1024; const base = [99 + (67 - 99) * t, 102 + (56 - 102) * t, 241 + (202 - 241) * t];
  const board = Math.abs(rr(x, y, 256, 267, 220, 270, 30)) - 15;
  const clip = rr(x, y, 256, 133, 120, 58, 16);
  const dot = Math.hypot(x - 256, y - 282) - 34;
  const stem = rr(x, y, 256, 326, 24, 52, 10);
  return Math.min(board, clip, dot, stem) <= 0 ? [255, 255, 255, 255] : [...base, 255];
}
function png(size, full) {
  const S = 4, raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) { const acc = [0, 0, 0, 0];
      for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
        const p = shade((x + (sx + .5) / S) * 512 / size, (y + (sy + .5) / S) * 512 / size, full);
        acc[0] += p[0] * p[3]; acc[1] += p[1] * p[3]; acc[2] += p[2] * p[3]; acc[3] += p[3]; }
      const o = y * (size * 4 + 1) + 1 + x * 4, a = acc[3];
      raw[o] = a ? acc[0] / a : 0; raw[o + 1] = a ? acc[1] / a : 0; raw[o + 2] = a ? acc[2] / a : 0; raw[o + 3] = a / (S * S); } }
  const ih = Buffer.alloc(13); ih.writeUInt32BE(size, 0); ih.writeUInt32BE(size, 4); ih[8] = 8; ih[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const out = path.join(__dirname, '..', 'public');
fs.writeFileSync(path.join(out, 'icon-180.png'), png(180, true)); // iOS rounds the corners itself
fs.writeFileSync(path.join(out, 'icon-192.png'), png(192, false));
fs.writeFileSync(path.join(out, 'icon-512.png'), png(512, true));

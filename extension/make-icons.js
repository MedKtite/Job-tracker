// Generates extension/icons/icon-{16,32,48,128}.png (no dependencies).
// Usage: node extension/make-icons.js
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// Distance from point to segment
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function draw(size) {
  const S = 4; // supersampling
  const buf = Buffer.alloc(size * size * 4);
  const from = [79, 70, 229], to = [124, 58, 237]; // indigo -> violet
  const r = 0.22; // corner radius (fraction)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let a = 0, w = 0, cr = 0, cg = 0, cb = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const u = (x + (sx + 0.5) / S) / size, v = (y + (sy + 0.5) / S) / size;
          // rounded square
          const qx = Math.max(Math.abs(u - 0.5) - (0.5 - r), 0), qy = Math.max(Math.abs(v - 0.5) - (0.5 - r), 0);
          if (Math.hypot(qx, qy) > r) continue;
          a++;
          // check mark
          const stroke = size <= 16 ? 0.085 : 0.065;
          const d = Math.min(segDist(u, v, 0.27, 0.53, 0.43, 0.69), segDist(u, v, 0.43, 0.69, 0.74, 0.35));
          if (d < stroke) { w++; continue; }
          const t = (u + v) / 2;
          cr += from[0] + (to[0] - from[0]) * t; cg += from[1] + (to[1] - from[1]) * t; cb += from[2] + (to[2] - from[2]) * t;
        }
      }
      const i = (y * size + x) * 4, n = S * S;
      if (!a) continue;
      const bg = a - w;
      buf[i] = Math.round((cr + w * 255) / a);
      buf[i + 1] = Math.round((cg + w * 255) / a);
      buf[i + 2] = Math.round((cb + w * 255) / a);
      buf[i + 3] = Math.round((a / n) * 255);
      void bg;
    }
  }
  return png(size, buf);
}

const dir = path.join(__dirname, 'icons');
fs.mkdirSync(dir, { recursive: true });
for (const s of [16, 32, 48, 128]) fs.writeFileSync(path.join(dir, `icon-${s}.png`), draw(s));
console.log('wrote extension/icons/icon-{16,32,48,128}.png');

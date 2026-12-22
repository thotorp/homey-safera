'use strict';

// Lager alle bildene appen trenger, uten avhengigheter:
//   SVG-ikoner (app, driver og kapabiliteter) i 100x100 med svart fyll og evenodd,
//   og de seks PNG-størrelsene Homey krever (app 250x175, 500x350, 1000x700,
//   driver 75x75, 500x500, 1000x1000).
// Motivet er eget: en koketopp med fire soner. Ingen av Saferas egne bilder brukes.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const root = path.join(__dirname, '..');

// --------------------------------------------------------------- SVG

const circle = (cx, cy, r) => `M${cx - r},${cy}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0Z`;
const ring = (cx, cy, outer, inner) => `${circle(cx, cy, outer)}${circle(cx, cy, inner)}`;
const rect = (x, y, w, h) => `M${x},${y}h${w}v${h}h${-w}Z`;
const rounded = (x, y, w, h, r) => `M${x + r},${y}h${w - 2 * r}a${r},${r} 0 0,1 ${r},${r}v${h - 2 * r}a${r},${r} 0 0,1 ${-r},${r}h${-(w - 2 * r)}a${r},${r} 0 0,1 ${-r},${-r}v${-(h - 2 * r)}a${r},${r} 0 0,1 ${r},${-r}Z`;
const poly = (points) => `M${points.map((p) => p.join(',')).join('L')}Z`;

function svg(paths) {
  const body = paths.map((d) => `  <path fill="#000000" fill-rule="evenodd" d="${d}"/>`).join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">\n${body}\n</svg>\n`;
}

const hob = [
  `${rounded(8, 8, 84, 84, 14)}${rounded(15, 15, 70, 70, 8)}`,
  ring(35, 35, 13, 7), ring(65, 35, 10, 5), ring(35, 65, 10, 5), ring(65, 65, 13, 7),
];
// Driverikonet må være et annet enn appikonet: én sone med en vaktring rundt.
const guard = [ring(50, 50, 42, 35), ring(50, 50, 24, 16), circle(50, 50, 7)];

const icons = {
  'assets/icon.svg': hob,
  'drivers/safera-cloud/assets/icon.svg': guard,
  'assets/cooking.svg': [rounded(18, 42, 64, 40, 8), rect(14, 32, 72, 7), rect(42, 22, 16, 8), rect(4, 48, 12, 7), rect(84, 48, 12, 7)],
  'assets/error.svg': [`${poly([[50, 8], [94, 88], [6, 88]])}${rect(46, 36, 8, 28)}${circle(50, 75, 5)}`],
  'assets/tvoc.svg': [circle(30, 62, 18), circle(68, 66, 13), circle(58, 30, 15), poly([[32, 50], [52, 34], [58, 42], [38, 58]]), poly([[40, 60], [62, 62], [62, 70], [40, 68]])],
  'assets/aqi.svg': [`M8,70a42,42 0 0,1 84,0h-10a32,32 0 0,0 -64,0Z`, poly([[47, 70], [70, 34], [55, 72]]), circle(50, 70, 7)],
  'assets/cooking-time.svg': [ring(50, 54, 38, 30), rect(46, 30, 8, 26), poly([[50, 50], [70, 62], [66, 68], [46, 57]]), rect(40, 6, 20, 8)],
  'assets/energy.svg': [poly([[58, 6], [22, 56], [46, 56], [38, 94], [78, 40], [53, 40]])],
  'assets/alarm-count.svg': [`M50,10a26,26 0 0,1 26,26v24l10,14h-72l10,-14v-24a26,26 0 0,1 26,-26Z`, `M40,80h20a10,10 0 0,1 -20,0Z`],
  'assets/quality.svg': [rect(12, 62, 16, 26), rect(42, 40, 16, 48), rect(72, 14, 16, 74)],
  'assets/battery.svg': [`${rounded(28, 16, 44, 76, 8)}${rounded(35, 23, 30, 62, 4)}`, rect(40, 8, 20, 8), rect(40, 66, 20, 14)],
  'assets/clock.svg': [ring(50, 50, 42, 34), rect(46, 24, 8, 28), poly([[50, 46], [72, 60], [68, 66], [46, 53]])],
};

for (const [file, paths] of Object.entries(icons)) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), svg(paths));
}

// --------------------------------------------------------------- PNG

const SAMPLES = 4;
const TOP = [0x2b, 0x84, 0xd0];
const BOTTOM = [0x12, 0x3f, 0x6e];
const WHITE = [0xff, 0xff, 0xff];

const inRounded = (x, y, x0, y0, w, h, r) => {
  if (x < x0 || x > x0 + w || y < y0 || y > y0 + h) return false;
  const cx = Math.min(Math.max(x, x0 + r), x0 + w - r);
  const cy = Math.min(Math.max(y, y0 + r), y0 + h - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};
const inRing = (x, y, cx, cy, outer, inner) => {
  const d = (x - cx) ** 2 + (y - cy) ** 2;
  return d <= outer * outer && d >= inner * inner;
};

function insideHob(x, y) {
  if (inRounded(x, y, 8, 8, 84, 84, 14) && !inRounded(x, y, 15, 15, 70, 70, 8)) return true;
  return inRing(x, y, 35, 35, 13, 7) || inRing(x, y, 65, 35, 10, 5) || inRing(x, y, 35, 65, 10, 5) || inRing(x, y, 65, 65, 13, 7);
}
function insideGuard(x, y) {
  return inRing(x, y, 50, 50, 42, 35) || inRing(x, y, 50, 50, 24, 16) || inRing(x, y, 50, 50, 7, 0);
}

function render(width, height, inside, fill) {
  const scale = (height * fill) / 100;
  const ox = width / 2 - 50 * scale;
  const oy = height / 2 - 50 * scale;
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    const t = height === 1 ? 0 : y / (height - 1);
    const bg = TOP.map((c, i) => Math.round(c + (BOTTOM[i] - c) * t));
    for (let x = 0; x < width; x++) {
      let hits = 0;
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          if (inside((x + (sx + 0.5) / SAMPLES - ox) / scale, (y + (sy + 0.5) / SAMPLES - oy) / scale)) hits++;
        }
      }
      const alpha = hits / (SAMPLES * SAMPLES);
      const o = (y * width + x) * 3;
      for (let c = 0; c < 3; c++) pixels[o + c] = Math.round(bg[c] + (WHITE[c] - bg[c]) * alpha);
    }
  }
  return pixels;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, tail]);
}
function writePng(file, width, height, pixels) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) pixels.copy(raw, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, png);
}

const targets = [
  ['assets/images/small.png', 250, 175, insideHob, 0.62],
  ['assets/images/large.png', 500, 350, insideHob, 0.62],
  ['assets/images/xlarge.png', 1000, 700, insideHob, 0.62],
  ['drivers/safera-cloud/assets/images/small.png', 75, 75, insideGuard, 0.7],
  ['drivers/safera-cloud/assets/images/large.png', 500, 500, insideGuard, 0.7],
  ['drivers/safera-cloud/assets/images/xlarge.png', 1000, 1000, insideGuard, 0.7],
];
for (const [file, w, h, inside, fill] of targets) writePng(path.join(root, file), w, h, render(w, h, inside, fill));
console.log(`Wrote ${Object.keys(icons).length} SVG icons and ${targets.length} PNG images`);

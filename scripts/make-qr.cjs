// Writes a QR code as PNG and SVG for any URL, with the highest error correction and a quiet zone.
// It reuses the QR encoder that ships inside the Expo CLI (toqr), like scripts/demo-qr.cjs, so it
// adds no dependency, and it encodes the PNG with Node's own zlib.
//
// Usage: node scripts/make-qr.cjs <url> <output-path-without-extension> [H|Q|M|L]
// The error correction level defaults to H; a long URL gives a smaller, easier to scan code with M.
// Example: node scripts/make-qr.cjs https://njangitrust-web.vercel.app docs/qr/njangitrust-web
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { createRequire } = require('node:module');

const EC_LEVELS = { M: 0, L: 1, H: 2, Q: 3 }; // toqr's numbering
const QUIET_ZONE = 4; // modules; the QR specification asks for at least 4
const TARGET_PIXELS = 1000; // the PNG is about this wide, with a whole number of pixels per module

const [url, outBase, levelName = 'H'] = process.argv.slice(2);
if (!url || !outBase || !(levelName in EC_LEVELS)) {
  process.stderr.write(
    'Usage: node scripts/make-qr.cjs <url> <output-path-without-extension> [H|Q|M|L]\n',
  );
  process.exit(1);
}

const cliQr = path.join(__dirname, '..', 'node_modules', '@expo', 'cli', 'build', 'src', 'utils');
const { toQR } = createRequire(path.join(cliQr, 'qr.js'))('toqr');

const modules = toQR(url, EC_LEVELS[levelName]); // extent * extent bytes, one per module
const extent = Math.round(Math.sqrt(modules.length));
if (extent * extent !== modules.length) throw new Error('Unexpected QR matrix size');

const isDark = (row, col) => modules[row * extent + col] === 1; // 1 = dark module

const total = extent + 2 * QUIET_ZONE;
const scale = Math.max(4, Math.floor(TARGET_PIXELS / total));
const size = total * scale;

// ---- PNG (8-bit grayscale) ----
const raw = Buffer.alloc((size + 1) * size, 255);
for (let y = 0; y < size; y++) {
  raw[y * (size + 1)] = 0; // filter type: none
  const row = Math.floor(y / scale) - QUIET_ZONE;
  if (row < 0 || row >= extent) continue;
  for (let x = 0; x < size; x++) {
    const col = Math.floor(x / scale) - QUIET_ZONE;
    if (col >= 0 && col < extent && isDark(row, col)) raw[y * (size + 1) + 1 + x] = 0;
  }
}
const chunk = (type, data) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(size, 0);
ihdr.writeUInt32BE(size, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 0; // colour type: grayscale
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

// ---- SVG (one rectangle per horizontal run of dark modules) ----
let rects = '';
for (let row = 0; row < extent; row++) {
  let col = 0;
  while (col < extent) {
    if (!isDark(row, col)) {
      col++;
      continue;
    }
    const start = col;
    while (col < extent && isDark(row, col)) col++;
    rects += `M${start + QUIET_ZONE} ${row + QUIET_ZONE}h${col - start}v1h-${col - start}z`;
  }
}
const label = url.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const svg =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" shape-rendering="crispEdges" role="img" aria-label="QR code for ${label}">` +
  `<title>QR code for ${label}</title>` +
  `<rect width="${total}" height="${total}" fill="#ffffff"/>` +
  `<path d="${rects}" fill="#000000"/></svg>\n`;

fs.mkdirSync(path.dirname(path.resolve(outBase)), { recursive: true });
fs.writeFileSync(`${outBase}.png`, png);
fs.writeFileSync(`${outBase}.svg`, svg);
process.stdout.write(
  `Wrote ${outBase}.png (${size}x${size}px) and ${outBase}.svg: ${extent}x${extent} modules, ` +
    `error correction ${levelName}, quiet zone ${QUIET_ZONE} modules.\n`,
);

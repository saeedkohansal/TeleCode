import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

const SIZES = [16, 32, 48, 64, 128, 256];
const SS = 4;

function mix(a, b, t) {
  return a + (b - a) * t;
}

function roundedRectDistance(px, py, cx, cy, halfWidth, halfHeight, radius) {
  const dx = Math.abs(px - cx) - halfWidth + radius;
  const dy = Math.abs(py - cy) - halfHeight + radius;
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return outside + inside - radius;
}

function segmentDistance(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / (vx * vx + vy * vy)));
  return Math.hypot(wx - t * vx, wy - t * vy);
}

function sample(px, py) {
  const shape = roundedRectDistance(px, py, 0.5, 0.5, 0.48, 0.48, 0.2);
  if (shape > 0) return [0, 0, 0, 0];

  const background = [
    Math.round(mix(7, 14, py)),
    Math.round(mix(16, 42, py)),
    Math.round(mix(28, 60, py)),
  ];
  let color = background;
  let alpha = 255;

  // Inner panel: a terminal window with a prompt.
  const bubble = roundedRectDistance(px, py, 0.5, 0.48, 0.35, 0.26, 0.08);
  if (bubble <= 0) color = [11, 26, 40];

  const cyan = [56, 208, 255];
  const light = [234, 246, 255];
  const outline =
    Math.abs(shape + 0.006) < 0.004 || (bubble <= 0 && bubble > -0.012);
  if (outline) color = cyan;

  const chevron =
    segmentDistance(px, py, 0.36, 0.34, 0.48, 0.46) < 0.034 ||
    segmentDistance(px, py, 0.48, 0.46, 0.36, 0.58) < 0.034;
  const bar = segmentDistance(px, py, 0.56, 0.58, 0.68, 0.58) < 0.03;
  if (chevron) color = cyan;
  if (bar) color = light;

  return [color[0], color[1], color[2], alpha];
}

function render(size) {
  const dim = size * SS;
  const pixels = new Uint8ClampedArray(dim * dim * 4);
  for (let y = 0; y < dim; y += 1) {
    for (let x = 0; x < dim; x += 1) {
      const [r, g, b, a] = sample((x + 0.5) / dim, (y + 0.5) / dim);
      const index = (y * dim + x) * 4;
      pixels[index] = r;
      pixels[index + 1] = g;
      pixels[index + 2] = b;
      pixels[index + 3] = a;
    }
  }

  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SS; sy += 1) {
        for (let sx = 0; sx < SS; sx += 1) {
          const index = ((y * SS + sy) * dim + (x * SS + sx)) * 4;
          r += pixels[index];
          g += pixels[index + 1];
          b += pixels[index + 2];
          a += pixels[index + 3];
        }
      }
      const total = SS * SS;
      const offset = (y * size + x) * 4;
      out[offset] = Math.round(r / total);
      out[offset + 1] = Math.round(g / total);
      out[offset + 2] = Math.round(b / total);
      out[offset + 3] = Math.round(a / total);
    }
  }
  return out;
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = -1;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const header = Buffer.alloc(4);
  header.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([header, body, crc]);
}

function png(rgba, size) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export async function generatePng(filePath, size = 512) {
  const dimension = Number.parseInt(size, 10);
  if (!Number.isInteger(dimension) || dimension < 16 || dimension > 2048) {
    throw new Error('PNG size must be an integer between 16 and 2048.');
  }
  const data = png(render(dimension), dimension);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, data);
  return { path: filePath, bytes: data.length, size: dimension };
}

export async function generateIcon(filePath) {
  const images = SIZES.map((size) => ({ size, data: png(render(size), size) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + images.length * 16;
  for (const image of images) {
    const entry = Buffer.alloc(16);
    entry[0] = image.size === 256 ? 0 : image.size;
    entry[1] = image.size === 256 ? 0 : image.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(image.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += image.data.length;
  }
  const ico = Buffer.concat([header, ...entries, ...images.map((image) => image.data)]);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, ico);
  return { path: filePath, bytes: ico.length, sizes: SIZES };
}

if (process.argv[1] && process.argv[1].endsWith('icon.js')) {
  const args = process.argv.slice(2);
  const pngIndex = args.indexOf('--png');
  const task =
    pngIndex === -1
      ? generateIcon(path.resolve(args[0] || 'build/telecode.ico'))
      : generatePng(
          path.resolve(args[pngIndex + 1] || 'assets/TeleCode-logo.png'),
          Number.parseInt(args[pngIndex + 2] || '512', 10),
        );
  task
    .then((result) => {
      const label = result.size ? `Logo ${result.size}x${result.size}` : 'Icon';
      process.stdout.write(`${label}: ${result.path} (${result.bytes} bytes)\n`);
    })
    .catch((error) => {
      process.stderr.write(`icon failed: ${error.message}\n`);
      process.exitCode = 1;
    });
}

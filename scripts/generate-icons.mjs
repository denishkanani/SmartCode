/**
 * Generates crisp, deterministic SmartCode desktop icons:
 * - build/icon.svg (vector master)
 * - build/icon.png (256x256 RGBA PNG)
 * - build/icon.ico (valid Windows ICO embedding 256x256, 64x64, 32x32, 16x16 PNG frames)
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const BUILD_DIR = path.resolve('build');
fs.mkdirSync(BUILD_DIR, { recursive: true });

const SVG_CONTENT = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0F172A"/>
      <stop offset="100%" stop-color="#1E3A8A"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#38BDF8"/>
      <stop offset="100%" stop-color="#3B82F6"/>
    </linearGradient>
  </defs>
  <rect x="12" y="12" width="232" height="232" rx="48" fill="url(#bg)" stroke="#3B82F6" stroke-width="6"/>
  <path d="M98 84 L54 128 L98 172" fill="none" stroke="url(#accent)" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M158 84 L202 128 L158 172" fill="none" stroke="url(#accent)" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/>
  <line x1="140" y1="74" x2="116" y2="182" stroke="#E2E8F0" stroke-width="14" stroke-linecap="round"/>
</svg>
`;

fs.writeFileSync(path.join(BUILD_DIR, 'icon.svg'), SVG_CONTENT, 'utf8');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

function renderIconPng(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const scale = size / 256;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter type 0
    for (let x = 0; x < size; x++) {
      const ux = (x + 0.5) / scale;
      const uy = (y + 0.5) / scale;

      // Rounded rect mask: [12..244], radius 48
      const rx = Math.max(0, Math.abs(ux - 128) - (116 - 48));
      const ry = Math.max(0, Math.abs(uy - 128) - (116 - 48));
      const cornerDist = Math.hypot(rx, ry);
      const inside = cornerDist <= 48;
      const border = cornerDist >= 42 && cornerDist <= 48;

      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      if (inside) {
        const gradT = Math.max(0, Math.min(1, (ux + uy) / 512));
        r = Math.round(15 + (30 - 15) * gradT);
        g = Math.round(23 + (58 - 23) * gradT);
        b = Math.round(42 + (138 - 42) * gradT);
        a = 255;

        if (border) {
          r = 59;
          g = 130;
          b = 246;
        }

        // Left chevron: (98,84)-(54,128)-(98,172)
        const dLeft = Math.min(
          distToSegment(ux, uy, 98, 84, 54, 128),
          distToSegment(ux, uy, 54, 128, 98, 172),
        );
        // Right chevron: (158,84)-(202,128)-(158,172)
        const dRight = Math.min(
          distToSegment(ux, uy, 158, 84, 202, 128),
          distToSegment(ux, uy, 202, 128, 158, 172),
        );
        // Center slash: (140,74)-(116,182)
        const dSlash = distToSegment(ux, uy, 140, 74, 116, 182);

        if (dLeft <= 9.5 || dRight <= 9.5) {
          r = 56;
          g = 189;
          b = 248;
        } else if (dSlash <= 7.5) {
          r = 226;
          g = 232;
          b = 240;
        }
      }

      const px = rowStart + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 9 });
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIco(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // ICO type
  header.writeUInt16LE(frames.length, 4);

  const dirEntries = [];
  let offset = 6 + frames.length * 16;

  for (const frame of frames) {
    const entry = Buffer.alloc(16);
    entry[0] = frame.size >= 256 ? 0 : frame.size;
    entry[1] = frame.size >= 256 ? 0 : frame.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(frame.png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += frame.png.length;
    dirEntries.push(entry);
  }

  return Buffer.concat([header, ...dirEntries, ...frames.map((f) => f.png)]);
}

const sizes = [16, 32, 64, 256];
const frames = sizes.map((size) => ({ size, png: renderIconPng(size) }));
const png256 = frames.find((f) => f.size === 256).png;
const icoBuffer = buildIco(frames);

fs.writeFileSync(path.join(BUILD_DIR, 'icon.png'), png256);
fs.writeFileSync(path.join(BUILD_DIR, 'icon.ico'), icoBuffer);

console.log(`Generated build/icon.svg, build/icon.png (${png256.length} bytes), and build/icon.ico (${icoBuffer.length} bytes)`);

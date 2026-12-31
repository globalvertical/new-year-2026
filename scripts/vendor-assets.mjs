#!/usr/bin/env node
/**
 * Build-time asset vendoring.
 *
 * Why: this repository is pushed through a text-only snapshot channel that
 * rejects binary files, so WASM / model / font / PNG assets are NOT committed.
 * Instead they are materialised here, at build time (prebuild / predev),
 * from pinned sources, and served from the site's own sub-path at runtime.
 * Nothing is loaded from a CDN in the browser.
 *
 *  - MediaPipe WASM: copied from the locked @mediapipe/tasks-vision npm dep.
 *  - hand_landmarker.task: downloaded from the official MediaPipe model
 *    storage and verified against a pinned SHA-256.
 *  - Noto Serif SC subset WOFF2: extracted from the locked
 *    @fontsource/noto-serif-sc npm dep, only the unicode-range slices that
 *    cover characters actually used in src/ + index.html.
 *  - og.png / apple-touch-icon.png: drawn & PNG-encoded here in pure JS.
 */
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import {
  copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync,
  statSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = join(root, 'public');
const log = (...a) => console.log('[vendor]', ...a);

const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const MODEL_SHA256 = 'fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1';

function ensureDir(p) { mkdirSync(p, { recursive: true }); }
function sha256(buf) { return createHash('sha256').update(buf).digest('hex'); }

/* ---------------- MediaPipe WASM + model ---------------- */
async function vendorMediaPipe() {
  const wasmSrc = join(root, 'node_modules/@mediapipe/tasks-vision/wasm');
  const wasmDst = join(pub, 'mediapipe/wasm');
  ensureDir(wasmDst);
  ensureDir(join(pub, 'mediapipe/models'));
  for (const f of [
    'vision_wasm_internal.js', 'vision_wasm_internal.wasm',
    'vision_wasm_module_internal.js', 'vision_wasm_module_internal.wasm',
  ]) {
    copyFileSync(join(wasmSrc, f), join(wasmDst, f));
  }
  const lic = join(root, 'node_modules/@mediapipe/tasks-vision/LICENSE');
  if (existsSync(lic)) copyFileSync(lic, join(pub, 'mediapipe/LICENSE-Apache-2.0.txt'));
  log('MediaPipe WASM copied from @mediapipe/tasks-vision');

  const modelPath = join(pub, 'mediapipe/models/hand_landmarker.task');
  if (existsSync(modelPath) && sha256(readFileSync(modelPath)) === MODEL_SHA256) {
    log('hand_landmarker.task already present, SHA-256 OK');
    return;
  }
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      log(`downloading hand_landmarker.task (attempt ${attempt})`);
      const res = await fetch(MODEL_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const digest = sha256(buf);
      if (digest !== MODEL_SHA256) throw new Error(`SHA-256 mismatch: ${digest}`);
      writeFileSync(modelPath, buf);
      log(`hand_landmarker.task verified (${buf.length} bytes)`);
      return;
    } catch (err) {
      lastErr = err;
      log('download failed:', err.message);
    }
  }
  throw new Error(`Could not vendor hand_landmarker.task: ${lastErr?.message}`);
}

/* ---------------- Fonts ---------------- */
function collectUsedCodepoints() {
  const chars = new Set();
  for (let c = 32; c < 127; c++) chars.add(c);
  const scan = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) scan(p);
      else if (/\.(tsx?|css|html)$/.test(name)) {
        for (const ch of readFileSync(p, 'utf8')) chars.add(ch.codePointAt(0));
      }
    }
  };
  scan(join(root, 'src'));
  for (const ch of readFileSync(join(root, 'index.html'), 'utf8')) chars.add(ch.codePointAt(0));
  // a few likely future glyphs
  for (const ch of '年月日时分秒跨新快乐光同距离还有北京时间手势蓄力释放烟花夜空轻触开启摄像头声音分享') {
    chars.add(ch.codePointAt(0));
  }
  return chars;
}

function parseUnicodeRange(range) {
  const out = [];
  for (const part of range.split(',')) {
    const m = part.trim().match(/^U\+([0-9A-Fa-f]+)(?:-([0-9A-Fa-f]+))?$/);
    if (!m) continue;
    out.push([parseInt(m[1], 16), m[2] ? parseInt(m[2], 16) : parseInt(m[1], 16)]);
  }
  return out;
}

function vendorFonts() {
  const pkg = join(root, 'node_modules/@fontsource/noto-serif-sc');
  const dst = join(pub, 'fonts');
  ensureDir(dst);
  const used = collectUsedCodepoints();
  const blocks = [];
  let copied = 0;
  for (const weight of [400, 600]) {
    const css = readFileSync(join(pkg, `${weight}.css`), 'utf8');
    for (const match of css.matchAll(/@font-face\s*{([^}]+)}/g)) {
      const body = match[1];
      const file = body.match(/url\(\.\/files\/([^)]+)\)/)?.[1];
      const range = body.match(/unicode-range:\s*([^;]+);/)?.[1];
      if (!file || !range) continue;
      const ranges = parseUnicodeRange(range);
      const covered = [...used].filter((cp) => ranges.some(([a, b]) => cp >= a && cp <= b));
      if (!covered.length) continue;
      copyFileSync(join(pkg, 'files', file), join(dst, file));
      copied++;
      // declare only the codepoints we actually use: smaller CSS, same glyphs
      const declared = covered.sort((a, b) => a - b)
        .map((cp) => 'U+' + cp.toString(16).toUpperCase()).join(',');
      blocks.push(
        `@font-face{font-family:'Noto Serif SC';font-style:normal;font-display:swap;` +
        `font-weight:${weight};src:url(./${file}) format('woff2');unicode-range:${declared};}`,
      );
    }
  }
  writeFileSync(join(dst, 'fonts.css'), blocks.join('\n') + '\n');
  const lic = join(pkg, 'LICENSE');
  if (existsSync(lic)) copyFileSync(lic, join(dst, 'LICENSE-OFL.txt'));
  log(`Noto Serif SC: ${copied} subset WOFF2 files for ${used.size} used codepoints`);
}

/* ---------------- PNG generation (pure JS) ---------------- */
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0; // filter: none
    rgba.copy(raw, y * (1 + width * 4) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// tiny 5x7 bitmap font for the characters we draw
const GLYPHS = {
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '>': ['10000', '01000', '00100', '00010', '00100', '01000', '10000'],
};

function makeCanvas(w, h) {
  const buf = Buffer.alloc(w * h * 4);
  const set = (x, y, r, g, b, a = 255) => {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = (y * w + x) * 4;
    const af = a / 255;
    buf[i] = Math.min(255, buf[i] * (1 - af) + r * af);
    buf[i + 1] = Math.min(255, buf[i + 1] * (1 - af) + g * af);
    buf[i + 2] = Math.min(255, buf[i + 2] * (1 - af) + b * af);
    buf[i + 3] = 255;
  };
  const disc = (cx, cy, rad, r, g, b, a) => {
    for (let y = cy - rad; y <= cy + rad; y++)
      for (let x = cx - rad; x <= cx + rad; x++)
        if ((x - cx) ** 2 + (y - cy) ** 2 <= rad * rad) set(x, y, r, g, b, a);
  };
  const line = (x0, y0, x1, y1, r, g, b, a) => {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      set(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, r, g, b, a * (1 - t * 0.75));
    }
  };
  const text = (str, cx, cy, scale, r, g, b) => {
    const gw = 6 * scale;
    let x = cx - (str.length * gw - scale) / 2;
    for (const ch of str) {
      const glyph = GLYPHS[ch] ?? GLYPHS[' '];
      glyph.forEach((row, gy) => {
        [...row].forEach((bit, gx) => {
          if (bit === '1') {
            for (let dy = 0; dy < scale; dy++)
              for (let dx = 0; dx < scale; dx++)
                set(x + gx * scale + dx, cy + gy * scale + dy, r, g, b, 235);
          }
        });
      });
      x += gw;
    }
  };
  return { buf, set, disc, line, text };
}

function drawScene(w, h, withText) {
  const c = makeCanvas(w, h);
  // night gradient: ink -> midnight -> ink
  for (let y = 0; y < h; y++) {
    const t = y / h;
    const mid = Math.exp(-((t - 0.42) ** 2) / 0.09);
    const r = 5 + 6 * mid, g = 6 + 12 * mid, b = 11 + 25 * mid;
    for (let x = 0; x < w; x++) c.set(x, y, r, g, b, 255);
  }
  // deterministic stars
  let seed = 1234567;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < w * 0.35; i++) {
    const x = rnd() * w, y = rnd() * h * 0.72, b = 90 + rnd() * 165;
    c.set(x, y, b, b * 0.94, b * 0.82, 200);
  }
  const waterY = h * 0.82;
  const bursts = [
    { x: w * 0.24, y: h * 0.30, rad: h * 0.24, col: [255, 199, 107] },
    { x: w * 0.76, y: h * 0.24, rad: h * 0.20, col: [255, 140, 122] },
    { x: w * 0.58, y: h * 0.42, rad: h * 0.15, col: [158, 217, 255] },
    { x: w * 0.42, y: h * 0.18, rad: h * 0.13, col: [245, 235, 221] },
  ];
  for (const burst of bursts) {
    const [r, g, b] = burst.col;
    for (let i = 0; i < 90; i++) {
      const a = (i / 90) * Math.PI * 2 + rnd() * 0.05;
      const len = burst.rad * (0.72 + rnd() * 0.34);
      const ex = burst.x + Math.cos(a) * len;
      const ey = burst.y + Math.sin(a) * len + len * 0.10; // slight droop
      c.line(burst.x, burst.y, ex, ey, r, g, b, 150);
      c.disc(ex, ey, Math.max(1.4, h * 0.004), 255, 244, 214, 230);
      // reflection streak
      const ry = waterY + (waterY - ey) * 0.32;
      if (ry < h) c.line(ex - 3, ry, ex + 3, ry, r, g, b, 90);
    }
    c.disc(burst.x, burst.y, h * 0.016, 255, 248, 226, 240);
  }
  // water sheen
  for (let x = 0; x < w; x++) c.set(x, waterY, 214, 179, 106, 70);
  if (withText) {
    c.text('2026 > 2027', w / 2, h * 0.56, Math.max(4, Math.round(h * 0.016)), 245, 235, 221);
    c.text('HAPPY NEW YEAR', w / 2, h * 0.70, Math.max(3, Math.round(h * 0.010)), 214, 179, 106);
  }
  return encodePng(w, h, c.buf);
}

function vendorImages() {
  ensureDir(pub);
  const og = drawScene(1200, 630, true);
  writeFileSync(join(pub, 'og.png'), og);
  const icon = drawScene(180, 180, false);
  writeFileSync(join(pub, 'apple-touch-icon.png'), icon);
  log(`og.png ${og.length} bytes, apple-touch-icon.png ${icon.length} bytes`);
}

await vendorMediaPipe();
vendorFonts();
vendorImages();
log('done');

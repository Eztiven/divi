// Genera los iconos PNG de la PWA sin dependencias externas.
// Usa solo modulos nativos de Node (zlib) para codificar PNG RGBA.
//
//   node scripts/gen-icons.mjs
//
// Salidas en public/icons/: icon-32, icon-180, icon-192, icon-512, icon-512-maskable.

import zlib from "node:zlib";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(__dirname, "..", "public", "icons");

// ---- Codificador PNG (color type 6 = RGBA, 8 bits) ----
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  // Cada scanline lleva un byte de filtro (0 = none) al inicio.
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const idatData = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", idatData),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---- Dibujo del icono ----
// Una D hecha con dos flechas que se persiguen: verde (BCV) y ambar (Binance),
// sobre fondo claro. Lienzo de 256; es el mismo trazo que el <svg> de la
// cabecera en public/index.html: si cambia uno, cambia el otro.

const FONDO = [0xf4, 0xfa, 0xf8];
const VERDE = [0x1f, 0xb5, 0x96];
const AMBAR = [0xff, 0xb4, 0x3a];
const GROSOR = 16;   // medio trazo
const CX = 118, CY = 128, RADIO = 72;   // centro y radio de la panza de la D

const enCaja = (x, y, x0, y0, x1, y1) => x >= x0 && x <= x1 && y >= y0 && y <= y1;

function distSegmento(x, y, [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

// Triangulo con las esquinas redondeadas (radio 4)
function enPunta(x, y, v) {
  const lado = (a, b) => (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
  const l = [lado(v[0], v[1]), lado(v[1], v[2]), lado(v[2], v[0])];
  if (l.every((n) => n >= 0) || l.every((n) => n <= 0)) return true;
  return v.some((a, i) => distSegmento(x, y, a, v[(i + 1) % 3]) <= 4);
}

const enAnillo = (x, y) => Math.abs(Math.hypot(x - CX, y - CY) - RADIO) <= GROSOR;
const PUNTA_VERDE = [[165, 128], [215, 128], [190, 158]];
const PUNTA_AMBAR = [[41, 164], [91, 164], [66, 134]];
const CORTE = Math.atan2(186 - CY, 161 - CX);   // donde empieza la flecha de abajo

function colorEn(x, y) {
  if (enCaja(x, y, 50, 56, 82, 112) || enCaja(x, y, 66, 40, CX, 72) || Math.hypot(x - 66, y - 56) <= GROSOR
    || (x >= CX && y <= CY && enAnillo(x, y)) || enPunta(x, y, PUNTA_VERDE)) return VERDE;
  if (enCaja(x, y, 50, 162, 82, 200) || enCaja(x, y, 66, 184, CX, 216) || Math.hypot(x - 66, y - 200) <= GROSOR
    || (x >= CX && Math.atan2(y - CY, x - CX) >= CORTE && enAnillo(x, y)) || enPunta(x, y, PUNTA_AMBAR)) return AMBAR;
  return null;
}

// escala: cuanto del icono ocupa la D. esquina: redondeo propio (0 = lo recorta el telefono)
function drawIcon(size, { escala = 0.74, esquina = 0 } = {}) {
  const rgba = Buffer.alloc(size * size * 4);
  const SS = 6, n = SS * SS, r = esquina * 256;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const suma = [0, 0, 0];
      let dentro = 0;
      for (let k = 0; k < n; k++) {
        const px = ((x + ((k % SS) + 0.5) / SS) / size) * 256;
        const py = ((y + (Math.floor(k / SS) + 0.5) / SS) / size) * 256;
        const ex = Math.max(r - px, px - (256 - r), 0), ey = Math.max(r - py, py - (256 - r), 0);
        if (r && Math.hypot(ex, ey) > r) continue;
        const c = colorEn(128 + (px - 128) / escala, 128 + (py - 128) / escala) || FONDO;
        dentro++;
        for (let i = 0; i < 3; i++) suma[i] += c[i];
      }
      const i = (y * size + x) * 4;
      for (let k = 0; k < 3; k++) rgba[i + k] = dentro ? Math.round(suma[k] / dentro) : 0;
      rgba[i + 3] = Math.round((dentro / n) * 255);
    }
  }
  return rgba;
}

fs.mkdirSync(OUT_DIR, { recursive: true });

const targets = [
  { name: "icon-32.png", size: 32, escala: 1.05, esquina: 0.2 },   // pestaña del navegador: la D casi llena el cuadro
  { name: "icon-180.png", size: 180 },
  { name: "icon-192.png", size: 192 },
  { name: "icon-512.png", size: 512 },
  { name: "icon-512-maskable.png", size: 512, escala: 0.66 },   // Android lo recorta en circulo
];

for (const t of targets) {
  const rgba = drawIcon(t.size, t);
  const png = encodePNG(t.size, t.size, rgba);
  fs.writeFileSync(path.join(OUT_DIR, t.name), png);
  console.log(`  ${t.name} (${png.length} bytes)`);
}

console.log("Iconos generados en public/icons/");

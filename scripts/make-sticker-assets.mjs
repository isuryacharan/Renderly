// Writes the pictures of the app's own stickers (packs/builtin/stickers) and of the sticker
// template (packages/cli/templates/sticker): a still PNG, an animated PNG and a Lottie file, all
// drawn here from simple shapes, so they are our own (Apache-2.0) and the same every run.
//
//   node scripts/make-sticker-assets.mjs
//
// Pixels are computed per pixel with 4×4 supersampling and written with our own PNG and APNG
// writer (zlib from Node); no image library.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";

const root = join(import.meta.dirname, "..");

// ---- PNG and APNG ----

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
const u32 = (...values) => {
  const b = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => b.writeUInt32BE(v, i * 4));
  return b;
};
/** Rows of 8-bit straight RGBA, each with filter byte 0, deflated. */
function imageData(rgba, width, height) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++)
    Buffer.from(rgba.buffer, y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  return deflateSync(raw, { level: 9 });
}
function header(width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA
  return [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr)];
}
function png(rgba, width, height) {
  return Buffer.concat([
    ...header(width, height),
    chunk("IDAT", imageData(rgba, width, height)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
/** An animated PNG: every frame full size, `delay` = num/den seconds, looping forever. */
function apng(frames, width, height, num, den) {
  const parts = [...header(width, height), chunk("acTL", u32(frames.length, 0))];
  let sequence = 0;
  frames.forEach((rgba, i) => {
    const fctl = Buffer.alloc(26);
    fctl.writeUInt32BE(sequence++, 0);
    fctl.writeUInt32BE(width, 4);
    fctl.writeUInt32BE(height, 8);
    fctl.writeUInt32BE(0, 12);
    fctl.writeUInt32BE(0, 16);
    fctl.writeUInt16BE(num, 20);
    fctl.writeUInt16BE(den, 22);
    fctl[24] = 0; // dispose: none
    fctl[25] = 0; // blend: source (frames are whole)
    parts.push(chunk("fcTL", fctl));
    const data = imageData(rgba, width, height);
    if (i === 0) parts.push(chunk("IDAT", data));
    else parts.push(chunk("fdAT", Buffer.concat([u32(sequence++), data])));
  });
  parts.push(chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
}

// ---- drawing ----

/** Pixels from a coverage-and-colour function of (x, y) in 0..1, supersampled 4×4. */
function paint(width, height, shade) {
  const rgba = new Uint8Array(width * height * 4);
  const n = 4;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < n; sy++)
        for (let sx = 0; sx < n; sx++) {
          const [cr, cg, cb, ca] = shade(
            (x + (sx + 0.5) / n) / width,
            (y + (sy + 0.5) / n) / height,
          );
          r += cr * ca;
          g += cg * ca;
          b += cb * ca;
          a += ca;
        }
      const i = (y * width + x) * 4;
      if (a > 0) {
        rgba[i] = Math.round((r / a) * 255);
        rgba[i + 1] = Math.round((g / a) * 255);
        rgba[i + 2] = Math.round((b / a) * 255);
      }
      rgba[i + 3] = Math.round((a / (n * n)) * 255);
    }
  return rgba;
}

/** Inside a five-pointed star centred at (0.5, 0.5), outer radius `R`, inner `r`. */
function inStar(x, y, R, r) {
  const dx = x - 0.5;
  const dy = y - 0.5;
  const angle = Math.atan2(dx, -dy);
  const d = Math.hypot(dx, dy);
  const sector = (2 * Math.PI) / 5;
  let a = ((angle % sector) + sector) % sector;
  if (a > sector / 2) a = sector - a;
  // The edge between an outer point (angle 0, R) and an inner one (sector/2, r), in polar form.
  const px = 0;
  const py = R;
  const qx = r * Math.sin(sector / 2);
  const qy = r * Math.cos(sector / 2);
  const ex = qx - px;
  const ey = qy - py;
  const sx = d * Math.sin(a);
  const sy = d * Math.cos(a);
  return ex * (sy - py) - ey * (sx - px) <= 0;
}

const GOLD = [1, 0.78, 0.2];
const EDGE = [0.85, 0.45, 0.05];

function star(size) {
  return paint(size, size, (x, y) => {
    if (inStar(x, y, 0.46, 0.2)) return inStar(x, y, 0.4, 0.17) ? [...GOLD, 1] : [...EDGE, 1];
    return [0, 0, 0, 0];
  });
}

/** Frame `i` of `count` of a ring that grows and fades, with a dot that stays. */
function pulse(size, i, count) {
  const p = i / count;
  const radius = 0.12 + 0.3 * p;
  const alpha = 1 - p;
  return paint(size, size, (x, y) => {
    const d = Math.hypot(x - 0.5, y - 0.5);
    if (d < 0.1) return [1, 0.36, 0.42, 1];
    if (Math.abs(d - radius) < 0.035) return [1, 0.36, 0.42, alpha];
    return [0, 0, 0, 0];
  });
}

// ---- Lottie ----

const property = (k) => ({ a: 0, k });
const keyed = (...keys) => ({ a: 1, k: keys });
const easeKey = (t, s) => ({ t, s, o: { x: [0.33], y: [0] }, i: { x: [0.67], y: [1] } });

/** Eight rays bursting out from the centre and back, over one second at 30 frames a second. */
function burst() {
  const rays = [];
  for (let i = 0; i < 8; i++)
    rays.push({
      ty: "gr",
      nm: `Ray ${i + 1}`,
      it: [
        { ty: "rc", p: property([0, -60]), s: property([14, 50]), r: property(7) },
        {
          ty: "fl",
          c: property(i % 2 ? [0.2, 0.75, 1, 1] : [1, 0.8, 0.2, 1]),
          o: property(100),
          r: 1,
        },
        {
          ty: "tr",
          p: property([0, 0]),
          a: property([0, 0]),
          s: property([100, 100]),
          r: property(i * 45),
          o: property(100),
        },
      ],
    });
  return {
    v: "5.7.0",
    nm: "Burst",
    fr: 30,
    ip: 0,
    op: 30,
    w: 256,
    h: 256,
    ddd: 0,
    assets: [],
    layers: [
      {
        ty: 4,
        nm: "Core",
        ind: 1,
        ip: 0,
        op: 30,
        st: 0,
        ks: {
          p: property([128, 128]),
          s: keyed(easeKey(0, [60, 60]), easeKey(15, [100, 100]), { t: 30, s: [60, 60] }),
          o: property(100),
        },
        shapes: [
          {
            ty: "gr",
            it: [
              { ty: "el", p: property([0, 0]), s: property([56, 56]) },
              {
                ty: "st",
                c: property([1, 1, 1, 1]),
                o: property(100),
                w: property(6),
                lc: 2,
                lj: 2,
              },
              { ty: "fl", c: property([1, 0.36, 0.42, 1]), o: property(100), r: 1 },
              { ty: "tr", p: property([0, 0]) },
            ],
          },
        ],
      },
      {
        ty: 4,
        nm: "Rays",
        ind: 2,
        ip: 0,
        op: 30,
        st: 0,
        ks: {
          p: property([128, 128]),
          r: keyed(easeKey(0, [0]), { t: 30, s: [90] }),
          s: keyed(easeKey(0, [40, 40]), easeKey(15, [100, 100]), { t: 30, s: [40, 40] }),
          o: keyed(easeKey(0, [30]), easeKey(15, [100]), { t: 30, s: [30] }),
        },
        shapes: rays,
      },
    ],
  };
}

// ---- files ----

function write(path, data) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
  console.log(`${path}: ${data.length} bytes`);
}

const SIZE = 256;
write("packs/builtin/stickers/stickers/star/star.png", png(star(SIZE), SIZE, SIZE));
const PULSE_FRAMES = 12;
write(
  "packs/builtin/stickers/stickers/pulse/pulse.png",
  apng(
    Array.from({ length: PULSE_FRAMES }, (_, i) => pulse(SIZE, i, PULSE_FRAMES)),
    SIZE,
    SIZE,
    1,
    12,
  ),
);
write("packs/builtin/stickers/stickers/burst/burst.json", `${JSON.stringify(burst(), null, 1)}\n`);
write("packages/cli/templates/sticker/stickers/my-sticker/sticker.png", png(star(64), 64, 64));

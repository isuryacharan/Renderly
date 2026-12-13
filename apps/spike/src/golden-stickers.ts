// Golden frames and checks for stickers (S3.10), used by golden-page.ts. Each sticker is made here
// at the golden size (320×180), so the compositor's fit is exact and the CPU reference can take
// the picture as it is:
// - a still picture (a PNG with transparency, written here pixel by pixel) placed and turned over
//   a clip, against the reference with the same pixels;
// - an animated picture (an animated PNG of four 0.2 s frames, written here) at 0.25 s and 0.7 s,
//   and at 1.05 s (looped back to the second frame), each against the frame it must show;
// - a Lottie file at frame 12: against the same scene drawn by the page's own 2D canvas. That
//   checks the upload and the compositing, not the Lottie geometry (which the lottie.ts unit tests
//   check); the Lottie and the animated picture also get the determinism check (frame N rendered
//   cold equals frame N after rendering frames 0 to N, byte for byte).

import {
  drawLottie,
  toTransform,
  type Image,
  type ReferenceLayer,
  type StickerData,
} from "@renderly/engine";
import { lottieFrameAt, lottieInfo } from "@renderly/packs";

const S = 705_600_000;

const STILL = "golden.stickers/still@1.0.0";
const ANIMATED = "golden.stickers/animated@1.0.0";
const LOTTIE = "golden.stickers/lottie@1.0.0";

// ---- PNG and APNG, written here (zlib through CompressionStream) ----

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes: Uint8Array) => {
  let c = 0xffffffff;
  for (const b of bytes) c = (CRC[(c ^ b) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
const words = (...values: number[]) => {
  const out = new Uint8Array(values.length * 4);
  values.forEach((v, i) => new DataView(out.buffer).setUint32(i * 4, v));
  return out;
};
async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart])
    .stream()
    .pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function imageData(rgba: Uint8Array, width: number, height: number): Promise<Uint8Array> {
  const raw = new Uint8Array((width * 4 + 1) * height);
  for (let y = 0; y < height; y++)
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  return deflate(raw);
}
const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
function head(width: number, height: number): Uint8Array[] {
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, width);
  new DataView(ihdr.buffer).setUint32(4, height);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr)];
}
export async function png(rgba: Uint8Array, width: number, height: number): Promise<Uint8Array> {
  return concat([
    ...head(width, height),
    chunk("IDAT", await imageData(rgba, width, height)),
    chunk("IEND", new Uint8Array()),
  ]);
}
/** An RGB PNG of any size, compressed row by row (`row(y)` gives each row's bytes). */
export async function rowsPng(
  width: number,
  height: number,
  row: (y: number) => Uint8Array,
): Promise<Uint8Array> {
  let y = 0;
  const rows = new ReadableStream<BufferSource>({
    pull(controller) {
      if (y === height) return controller.close();
      const line = new Uint8Array(width * 3 + 1);
      line.set(row(y++), 1);
      controller.enqueue(line);
    },
  });
  const data = await new Response(rows.pipeThrough(new CompressionStream("deflate"))).arrayBuffer();
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, width);
  new DataView(ihdr.buffer).setUint32(4, height);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const [signature] = head(width, height);
  return concat([
    signature as Uint8Array,
    chunk("IHDR", ihdr),
    chunk("IDAT", new Uint8Array(data)),
    chunk("IEND", new Uint8Array()),
  ]);
}
/** Frames of `delay` = 1/den s each, looping. */
export async function apng(frames: Uint8Array[], width: number, height: number, den: number) {
  const parts = [...head(width, height), chunk("acTL", words(frames.length, 0))];
  let sequence = 0;
  for (const [i, rgba] of frames.entries()) {
    const fctl = new Uint8Array(26);
    const view = new DataView(fctl.buffer);
    view.setUint32(0, sequence++);
    view.setUint32(4, width);
    view.setUint32(8, height);
    view.setUint16(20, 1);
    view.setUint16(22, den);
    parts.push(chunk("fcTL", fctl));
    const data = await imageData(rgba, width, height);
    parts.push(i === 0 ? chunk("IDAT", data) : chunk("fdAT", concat([words(sequence++), data])));
  }
  parts.push(chunk("IEND", new Uint8Array()));
  return concat(parts);
}

// ---- pictures ----

/** 8-bit straight RGBA from a function of the pixel: only alphas 0, 128 and 255. */
export function picture(width: number, height: number, shade: (x: number, y: number) => number[]) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) rgba.set(shade(x, y), (y * width + x) * 4);
  return rgba;
}

/** Straight 8-bit RGBA as the reference's premultiplied picture. */
export function premultiplied(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
): Image {
  const data = new Float32Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const a = (rgba[i * 4 + 3] as number) / 255;
    for (let c = 0; c < 3; c++) data[i * 4 + c] = ((rgba[i * 4 + c] as number) / 255) * a;
    data[i * 4 + 3] = a;
  }
  return { width, height, data };
}

/** A gold disc with a half-transparent blue band through it, on nothing. */
export function still(width: number, height: number) {
  return picture(width, height, (x, y) => {
    const dx = (x + 0.5 - width / 2) / (height * 0.4);
    const dy = (y + 0.5 - height / 2) / (height * 0.4);
    if (Math.abs(y - height / 2) < 10) return [40, 90, 220, 128];
    if (dx * dx + dy * dy < 1) return [250, 190, 40, 255];
    return [0, 0, 0, 0];
  });
}

/** Frame `i` of four: a square in another corner and colour each frame. */
export function animatedFrame(width: number, height: number, i: number) {
  const colours = [
    [230, 60, 60],
    [60, 200, 90],
    [60, 110, 230],
    [240, 200, 40],
  ];
  const cx = i % 2 === 0 ? width * 0.3 : width * 0.7;
  const cy = i < 2 ? height * 0.35 : height * 0.65;
  return picture(width, height, (x, y) =>
    Math.abs(x + 0.5 - cx) < 40 && Math.abs(y + 0.5 - cy) < 30
      ? [...(colours[i] as number[]), 255]
      : [0, 0, 0, 0],
  );
}

/** A Lottie at the golden size: a turning, growing rounded square with a stroked ring. */
function lottie(width: number, height: number) {
  const prop = (k: unknown) => ({ a: 0, k });
  return {
    v: "5.7.0",
    fr: 30,
    ip: 0,
    op: 30,
    w: width,
    h: height,
    layers: [
      {
        ty: 4,
        ind: 1,
        ip: 0,
        op: 30,
        st: 0,
        ks: {
          p: prop([width / 2, height / 2]),
          r: {
            a: 1,
            k: [
              { t: 0, s: [0], o: { x: [0.4], y: [0] }, i: { x: [0.6], y: [1] } },
              { t: 30, s: [180] },
            ],
          },
          s: {
            a: 1,
            k: [
              { t: 0, s: [60, 60] },
              { t: 30, s: [120, 120] },
            ],
          },
        },
        shapes: [
          {
            ty: "gr",
            it: [
              { ty: "el", p: prop([0, 0]), s: prop([110, 110]) },
              { ty: "st", c: prop([1, 1, 1, 1]), o: prop(100), w: prop(6) },
              { ty: "tr", p: prop([0, 0]) },
            ],
          },
          { ty: "rc", p: prop([0, 0]), s: prop([70, 70]), r: prop(12) },
          { ty: "fl", c: prop([0.9, 0.3, 0.5, 1]), o: prop(80) },
        ],
      },
    ],
  };
}

export interface StickerGolden {
  stickers: StickerData[];
  cases: Record<string, { layers: ReferenceLayer[] }>;
  /** Layers for the determinism check at frame `n` of a 30 fps timeline. */
  determinism: Record<string, (n: number) => ReferenceLayer[]>;
}

export async function stickerGolden(
  base: Image,
  width: number,
  height: number,
): Promise<StickerGolden> {
  const stillRgba = still(width, height);
  const frames = [0, 1, 2, 3].map((i) => animatedFrame(width, height, i));
  const doc = lottie(width, height);
  const lottieBytes = new TextEncoder().encode(JSON.stringify(doc));
  const stickers: StickerData[] = [
    {
      key: STILL,
      kind: "image",
      bytes: await png(stillRgba, width, height),
      mime: "image/png",
      loop: true,
    },
    {
      key: ANIMATED,
      kind: "animated",
      bytes: await apng(frames, width, height, 5),
      mime: "image/png",
      loop: true,
    },
    { key: LOTTIE, kind: "lottie", bytes: lottieBytes, mime: "application/json", loop: true },
  ];

  // The Lottie's frame 12, drawn by this page's own 2D canvas.
  const lottieAt = (seconds: number) => {
    const canvas = new OffscreenCanvas(width, height);
    const g = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
    drawLottie(g, doc, lottieFrameAt(lottieInfo(doc), seconds, true), 1);
    return premultiplied(g.getImageData(0, 0, width, height).data, width, height);
  };

  const placed = toTransform({ x: 0.12, y: -0.05, scale: 0.7, rotation: 14, opacity: 0.9 });
  const clip: ReferenceLayer = { image: base, transform: toTransform({}) };
  const sticker = (
    key: string,
    seconds: number,
    image: Image,
    transform = placed,
  ): ReferenceLayer => ({
    image,
    transform,
    sticker: { key, time: Math.round(seconds * S) },
  });
  const frame = (i: number) => premultiplied(frames[i] as Uint8Array, width, height);

  const cases = {
    "sticker: still picture placed and turned over a clip": {
      layers: [clip, sticker(STILL, 0, premultiplied(stillRgba, width, height))],
    },
    "sticker: animated picture at 0.25 s (second frame)": {
      layers: [clip, sticker(ANIMATED, 0.25, frame(1))],
    },
    "sticker: animated picture at 0.7 s (fourth frame)": {
      layers: [clip, sticker(ANIMATED, 0.7, frame(3))],
    },
    "sticker: animated picture at 1.05 s (looped to the second frame)": {
      layers: [clip, sticker(ANIMATED, 1.05, frame(1), toTransform({}))],
    },
    "sticker: Lottie at frame 12 (against the page's own canvas)": {
      layers: [clip, sticker(LOTTIE, 12 / 30, lottieAt(12 / 30))],
    },
  };
  const at = (key: string) => (n: number) => [clip, sticker(key, n / 30, base)];
  return {
    stickers,
    cases,
    determinism: { "sticker: animated picture": at(ANIMATED), "sticker: Lottie": at(LOTTIE) },
  };
}

// Scopes against the CPU reference (S6.4): known pictures are given to the GPU scopes as float
// textures (as the composite is), their raw counts read back and compared bin by bin with
// `scopesReference`. `pnpm test:golden` runs these; so does the scopes browser check.

import * as THREE from "three";
import { ScopeRenderer } from "./scopes-gpu";
import { scopeStrengths, scopesReference, type ScopeImage, type ScopeKind } from "./scopes";

export interface ScopePicture {
  name: string;
  width: number;
  height: number;
  /** RGBA floats, rows bottom first. */
  pixels: Float32Array;
}

export interface ScopeComparison {
  name: string;
  samples: number;
  /** Samples the GPU put in another bin than the CPU did, per scope (half the sum of |diff|). */
  moved: { histogram: number; waveform: number; vectorscope: number };
  /** Total counts equal on both sides (no sample lost or counted twice). */
  totals: boolean;
  /** 32-bit float blending was there (else counts above 2048 a bin are approximate). */
  exact: boolean;
  /** The asynchronous path (pictures read back without waiting) gave its pictures. */
  pictures: boolean;
  /**
   * Largest difference (0..255) between those pictures and the same pictures worked out on the
   * CPU from the GPU's own counts: checks the display passes and the packing on their own.
   */
  pictureError: number;
}

const moved = (a: Float32Array, b: Float32Array) => {
  let n = 0;
  for (let i = 0; i < a.length; i++) n += Math.abs((a[i] ?? 0) - (b[i] ?? 0));
  return n / 2;
};
/** Largest difference between two pictures' strengths (255 when one is missing or a size differs). */
const difference = (a: ScopeImage | undefined, b: ScopeImage) => {
  if (!a || a.width !== b.width || a.height !== b.height || a.stride !== b.stride) return 255;
  let n = 0;
  for (let y = 0; y < b.height; y++)
    for (let x = 0; x < b.width; x++) {
      const i = y * b.stride + x;
      n = Math.max(n, Math.abs((a.strength[i] ?? 0) - (b.strength[i] ?? 0)));
    }
  return n;
};
const total = (a: Float32Array) => a.reduce((n, v) => n + v, 0);

/** Compares the GPU scopes of each picture with the CPU's, on one renderer. */
export async function compareScopes(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  pictures: Iterable<ScopePicture>,
): Promise<ScopeComparison[]> {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false });
  renderer.autoClear = false;
  const scopes = new ScopeRenderer(renderer);
  const kinds: ScopeKind[] = ["histogram", "waveform", "parade", "vectorscope"];
  scopes.set(kinds);
  const out: ScopeComparison[] = [];
  try {
    for (const picture of pictures) {
      const texture = new THREE.DataTexture(
        picture.pixels,
        picture.width,
        picture.height,
        THREE.RGBAFormat,
        THREE.FloatType,
      );
      texture.colorSpace = THREE.NoColorSpace;
      texture.needsUpdate = true;
      const gpu = scopes.readCounts(texture);
      const cpu = scopesReference(picture.pixels, picture.width, picture.height);
      // The waveform target is RGBA per (level, column), as the reference lays it out.
      const histogram = moved(gpu.histogram, cpu.histogram);
      const waveform = moved(gpu.waveform, cpu.waveform);
      const vectorscope = moved(gpu.vectorscope, cpu.vectorscope);
      const samples = cpu.grid.columns * cpu.grid.rows;
      // The path the editor uses: counted, drawn and read back without waiting.
      scopes.run(texture);
      let frame = scopes.poll();
      for (let i = 0; i < 200 && !frame; i++) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        frame = scopes.poll();
      }
      out.push({
        name: picture.name,
        samples,
        moved: { histogram, waveform, vectorscope },
        totals:
          total(gpu.histogram) === samples * 4 &&
          total(gpu.waveform) === samples * 4 &&
          total(gpu.vectorscope) === samples,
        exact: scopes.exact,
        pictures:
          frame !== null &&
          frame.histogram?.length === 256 * 4 &&
          frame.waveform?.width === cpu.grid.columns &&
          frame.parade !== undefined &&
          frame.vectorscope?.width === 256 &&
          (frame.waveform?.strength.some((v) => v > 0) ?? false),
        pictureError: Math.max(
          ...(["waveform", "parade", "vectorscope"] as const).map((kind) =>
            difference(frame?.[kind], scopeStrengths(kind, gpu)),
          ),
        ),
      });
      texture.dispose();
    }
  } finally {
    scopes.dispose();
    renderer.dispose();
  }
  return out;
}

/** Seeded, so a failure can be run again: lowbias32 of the index, 0..1. */
const hash = (n: number) => {
  let x = n >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
};

function make(
  name: string,
  width: number,
  height: number,
  colour: (x: number, y: number) => [number, number, number],
): ScopePicture {
  const pixels = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [r, g, b] = colour(x, y);
      const i = (y * width + x) * 4;
      pixels[i] = r;
      pixels[i + 1] = g;
      pixels[i + 2] = b;
      pixels[i + 3] = 1;
    }
  return { name, width, height, pixels };
}

/**
 * The known pictures: flat colour, grey ramp, colour bars at 1080p, noise, out of range, hues.
 * Made one at a time as they are read, so a page short of memory (a 32-bit browser after the
 * other golden cases) never holds more than one large picture.
 */
export function* scopeTestPictures(): Generator<ScopePicture> {
  const bars: [number, number, number][] = [
    [1, 1, 1],
    [1, 1, 0],
    [0, 1, 1],
    [0, 1, 0],
    [1, 0, 1],
    [1, 0, 0],
    [0, 0, 1],
  ];
  const pictures: (() => ScopePicture)[] = [
    () => make("flat colour", 64, 36, () => [200 / 255, 100 / 255, 50 / 255]),
    () => make("grey ramp", 256, 16, (x) => [x / 255, x / 255, x / 255]),
    () =>
      make("75% colour bars at 1920x1080", 1920, 1080, (x) => {
        const bar = bars[Math.min(6, Math.floor((x * 7) / 1920))] as [number, number, number];
        return [bar[0] * 0.75, bar[1] * 0.75, bar[2] * 0.75];
      }),
    () =>
      make("noise at 640x360", 640, 360, (x, y) => {
        const i = (y * 640 + x) * 3;
        return [hash(i), hash(i + 1), hash(i + 2)];
      }),
    () =>
      make("out of range", 300, 20, (x) => {
        const v = (x / 299) * 2 - 0.5;
        return [v, 1 - v, v * 0.5];
      }),
    () =>
      make("hue sweep at 1280x720", 1280, 720, (x, y) => {
        const h = (x / 1280) * 6;
        const s = y / 719;
        const c = [Math.abs(h - 3) - 1, 2 - Math.abs(h - 2), 2 - Math.abs(h - 4)].map(
          (v) => Math.min(1, Math.max(0, v)) * s + (1 - s) * 0.5,
        );
        return c as [number, number, number];
      }),
  ];
  for (const picture of pictures) yield picture();
}

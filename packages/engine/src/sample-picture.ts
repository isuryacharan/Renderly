// The fixed sample picture the effects library's thumbnails are rendered on (S3.4): a small
// landscape drawn by a formula (no image file), with what most effects need to show themselves:
// a sky gradient, a bright sun (flares and glows), soft hills, skin-like and saturated colours (a
// red ball for colour isolation, a blue box), deep shadows and edges. Pure: the same picture
// every time, at any size.

import type { Image } from "./reference";

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
type RGB = [number, number, number];
const blend = (base: RGB, top: RGB, t: number): RGB => [
  mix(base[0], top[0], t),
  mix(base[1], top[1], t),
  mix(base[2], top[2], t),
];

/** The sample picture at `width` × `height`: opaque, rows top first, values 0 to 1. */
export function samplePicture(width: number, height: number): Image {
  const data = new Float32Array(width * height * 4);
  const aspect = width / height;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const v = (y + 0.5) / height;
      // Sky: deep blue at the top, warm at the horizon.
      const sky = smooth(0, 0.62, v);
      let c: RGB = [mix(0.12, 0.96, sky), mix(0.25, 0.66, sky), mix(0.55, 0.42, sky)];
      // The sun and its glow.
      const sun = Math.hypot((u - 0.72) * aspect, v - 0.36);
      c = blend(c, [1, 0.86, 0.62], 0.55 * Math.exp(-sun * 7));
      c = blend(c, [1, 0.98, 0.92], 1 - smooth(0.06, 0.075, sun));
      // Far hills, then the near ground.
      const far = 0.6 - 0.05 * Math.sin(u * 9 + 1) - 0.03 * Math.sin(u * 23);
      c = blend(c, [0.36, 0.42, 0.5], smooth(far - 0.004, far + 0.004, v));
      const near = 0.68 - 0.04 * Math.sin(u * 5 + 2.5);
      const ground: RGB = [mix(0.28, 0.08, (v - near) * 2.5), mix(0.5, 0.2, (v - near) * 2.5), 0.2];
      c = blend(c, ground, smooth(near - 0.004, near + 0.004, v));
      // A red ball with a highlight, and a blue box: saturated colours.
      const ball = Math.hypot((u - 0.3) * aspect, v - 0.78);
      const lit = 1 - 0.45 * smooth(0, 0.09, Math.hypot((u - 0.28) * aspect, v - 0.75));
      c = blend(c, [0.86 * lit, 0.14 * lit, 0.12 * lit], 1 - smooth(0.085, 0.095, ball));
      const box = Math.max(Math.abs((u - 0.13) * aspect), Math.abs(v - 0.82));
      c = blend(c, [0.12, 0.32, 0.86], 1 - smooth(0.06, 0.066, box));
      const o = (y * width + x) * 4;
      data[o] = clamp01(c[0]);
      data[o + 1] = clamp01(c[1]);
      data[o + 2] = clamp01(c[2]);
      data[o + 3] = 1;
    }
  return { width, height, data };
}

/**
 * The second sample picture, what transition thumbnails go into: the sample picture mirrored and
 * at dusk (darker, cooler), so the two sides of a transition can be told apart. Pure.
 */
export function samplePictureTo(width: number, height: number): Image {
  const day = samplePicture(width, height);
  const data = new Float32Array(day.data.length);
  const tint = [0.34, 0.42, 0.78];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const from = (y * width + (width - 1 - x)) * 4;
      const to = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) data[to + c] = (day.data[from + c] ?? 0) * (tint[c] ?? 1);
      data[to + 3] = 1;
    }
  return { width, height, data };
}

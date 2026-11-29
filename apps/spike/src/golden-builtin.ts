// Golden frames and checks for the app's own effects (builtin.effects, S3.4), used by
// golden-page.ts:
// - CPU versions of the items whose formula is per pixel and simple enough to mirror exactly:
//   vignette, the five looks and colour isolation. Their golden cases compare the compositor
//   with these within the usual tolerance.
// - Every item (those too) in the determinism check: frame N rendered cold equals frame N after
//   rendering frames 0 to N, byte for byte, and the item changes the picture. Items without a CPU
//   version (RGB glitch, FPS lag's jolt, film grain, light leaks, dust and scratches, VHS tape,
//   cinema bars, lens flare) are checked for that only.

import { effectItemKey, flicksPerFrame, type EffectUse } from "@renderly/core";
import {
  loadEffectPack,
  paramValue,
  samplePicture,
  toTransform,
  type EffectItemData,
  type Image,
  type ReferenceLayer,
} from "@renderly/engine";
import { colorToRgba, type Param } from "@renderly/packs";

const FILES = import.meta.glob("../../../packs/builtin/effects/**/*", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

export async function loadBuiltin(): Promise<EffectItemData[]> {
  const files = Object.fromEntries(
    Object.entries(FILES).map(([path, text]) => [
      path.replace("../../../packs/builtin/effects/", ""),
      text,
    ]),
  );
  const loaded = await loadEffectPack(files, { builtin: true });
  if (!loaded.ok) throw new Error(`builtin.effects: ${loaded.problems.join("; ")}`);
  return loaded.items;
}

const RATE: [number, number] = [30, 1];
const FRAME = flicksPerFrame(RATE);

function builtinUse(item: EffectItemData, params: EffectUse["params"] = {}): EffectUse {
  return {
    id: "b".padEnd(16, "0"),
    pack: item.pack,
    item: item.item.id,
    version: item.version,
    hash: "",
    params,
    seed: 0x0b111e55,
    rate: RATE,
  };
}

// ---- CPU versions (the shaders' formulas, in the same order) ----

type RGB = [number, number, number];
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const luma = (c: RGB) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const saturate = (c: RGB, s: number): RGB => {
  const l = luma(c);
  return [mix(l, c[0], s), mix(l, c[1], s), mix(l, c[2], s)];
};
const fract = (x: number) => x - Math.floor(x);

const LOOKS: Record<string, (c: RGB) => RGB> = {
  "warm-film": (c) => {
    const p: RGB = [c[0] ** 0.95 * 1.06, c[1], c[2] ** 1.08 * 0.9];
    const add = [0.03, 0.02, 0];
    return p.map((v, i) => (v / (1 + v * 0.12)) * 1.1 + (add[i] ?? 0)) as RGB;
  },
  "teal-orange": (c) => {
    const l = luma(c);
    const sh = 1 - smoothstep(0, 0.5, l);
    const hi = smoothstep(0.35, 1, l);
    const shift: RGB = [0.1 * hi, 0.08 * sh + 0.03 * hi, 0.1 * sh - 0.06 * hi];
    const s = saturate([c[0] + shift[0], c[1] + shift[1], c[2] + shift[2]], 1.2);
    return s.map((v) => (v - 0.5) * 1.08 + 0.5) as RGB;
  },
  "faded-vintage": (c) => {
    const s = saturate(c, 0.7);
    const tinted: RGB = [s[0] * 1.05, s[1] * 0.98, s[2] * 0.85];
    const lo: RGB = [0.1, 0.08, 0.1];
    const hi: RGB = [0.95, 0.92, 0.85];
    return tinted.map((v, i) => mix(lo[i] ?? 0, hi[i] ?? 0, v)) as RGB;
  },
  noir: (c) => {
    const l = smoothstep(0.05, 0.95, luma(c)) ** 1.15;
    return [l, l, l];
  },
  cyberpunk: (c) => {
    const l = smoothstep(0.2, 0.8, luma(c));
    const a: RGB = [c[0] * 0.4, c[1] * 0.9, c[2] * 1.2];
    const b: RGB = [c[0] * 1.3, c[1] * 0.6, c[2] * 1.25];
    return saturate([mix(a[0], b[0], l), mix(a[1], b[1], l), mix(a[2], b[2], l)], 1.35);
  },
};

function hsv(c: RGB): RGB {
  const hi = Math.max(c[0], c[1], c[2]);
  const lo = Math.min(c[0], c[1], c[2]);
  const d = hi - lo;
  let h = 0;
  if (d > 0) {
    if (hi === c[0]) {
      const x = (c[1] - c[2]) / d;
      h = x - 6 * Math.floor(x / 6);
    } else if (hi === c[1]) h = (c[2] - c[0]) / d + 2;
    else h = (c[0] - c[1]) / d + 4;
  }
  return [h / 6, hi > 0 ? d / hi : 0, hi];
}

/** Runs `pixel` over every pixel of `picture` on straight colour; `uv` has its origin bottom-left. */
function perPixel(picture: Image, pixel: (c: RGB, u: number, v: number) => RGB): Image {
  const { width, height } = picture;
  const data = new Float32Array(picture.data.length);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const a = picture.data[o + 3] ?? 0;
      const c: RGB =
        a > 0
          ? [
              (picture.data[o] ?? 0) / a,
              (picture.data[o + 1] ?? 0) / a,
              (picture.data[o + 2] ?? 0) / a,
            ]
          : [0, 0, 0];
      const out = pixel(c, (x + 0.5) / width, 1 - (y + 0.5) / height);
      data[o] = out[0] * a;
      data[o + 1] = out[1] * a;
      data[o + 2] = out[2] * a;
      data[o + 3] = a;
    }
  return { width, height, data };
}

/** The CPU version of a builtin item, or null when it has none. */
export function builtinReference(
  items: readonly EffectItemData[],
  use: EffectUse,
  picture: Image,
): Image | null {
  if (use.pack !== "builtin.effects") return null;
  const item = items.find((i) => i.item.id === use.item);
  if (!item) return null;
  const value = (key: string) =>
    paramValue(item.item.params.find((p) => p.key === key) as Param, use.params[key]);
  const num = (key: string) => value(key) as number;
  const aspect = picture.width / picture.height;
  const look = LOOKS[use.item];
  if (look) {
    const intensity = num("intensity");
    return perPixel(picture, (c) => {
      const g = look([Math.max(c[0], 0), Math.max(c[1], 0), Math.max(c[2], 0)]);
      return c.map((v, i) => clamp(mix(v, g[i] ?? 0, intensity), 0, 1)) as RGB;
    });
  }
  if (use.item === "vignette") {
    const color = colorToRgba(value("color") as string);
    const amount = num("amount");
    const inner = mix(0.75, 0.05, num("softness"));
    const corner = Math.hypot(0.5 * aspect, 0.5);
    return perPixel(picture, (c, u, v) => {
      const d = Math.hypot((u - 0.5) * aspect, v - 0.5) / corner;
      const w = amount * smoothstep(inner, 1, d);
      return [mix(c[0], color[0], w), mix(c[1], color[1], w), mix(c[2], color[2], w)];
    });
  }
  if (use.item === "colour-isolation") {
    const color = colorToRgba(value("color") as string);
    const hue = hsv([color[0], color[1], color[2]])[0];
    const range = num("hueRange");
    const soft = num("softness");
    const minSat = num("minSaturation");
    const rest = num("backgroundColour");
    const contrast = num("contrast");
    const brightness = num("brightness");
    const boost = num("boost");
    return perPixel(picture, (raw) => {
      const c = raw.map((v) => clamp(v, 0, 1)) as RGB;
      const p = hsv(c);
      const dh = Math.abs(fract(p[0] - hue + 0.5) - 0.5) * 360;
      const keep =
        (1 - smoothstep(range, range + soft + 0.001, dh)) *
        smoothstep(minSat * 0.6, minSat + 0.001, p[1]) *
        smoothstep(0.04, 0.12, p[2]);
      const g = clamp((luma(c) - 0.5) * contrast + 0.5, 0, 1) * brightness;
      const l = luma(c);
      return c.map((v, i) => {
        const background = mix(g, v * brightness, rest);
        const kept = Math.max(mix(l, v, boost), 0);
        return clamp(mix(background, kept, keep), 0, 1);
      }) as RGB;
    });
  }
  return null;
}

// ---- cases ----

export interface BuiltinCase {
  layers: ReferenceLayer[];
}

const find = (items: readonly EffectItemData[], id: string) => {
  const item = items.find((i) => i.item.id === id);
  if (!item) throw new Error(`no builtin item ${id}`);
  return item;
};

/** Golden cases of the items with a CPU version. */
export function builtinCases(
  items: readonly EffectItemData[],
  base: Image,
  overlay: Image,
): Record<string, BuiltinCase> {
  const sample = samplePicture(base.width, base.height);
  const one = (id: string, params: EffectUse["params"] = {}, image = sample): BuiltinCase => ({
    layers: [
      {
        image,
        transform: toTransform({ effects: [builtinUse(find(items, id), params)] }),
        clipTime: 0,
      },
    ],
  });
  const cases: Record<string, BuiltinCase> = {
    "builtin vignette: defaults": one("vignette"),
    "builtin vignette: hard, warm, over a turned part-transparent clip": {
      layers: [
        { image: base, transform: toTransform({}) },
        {
          image: overlay,
          clipTime: 5 * FRAME,
          transform: toTransform({
            rotation: 10,
            scale: 0.8,
            effects: [
              builtinUse(find(items, "vignette"), { amount: 1, softness: 0.1, color: "#ff8030" }),
            ],
          }),
        },
      ],
    },
    "builtin colour isolation: the red kept": one("colour-isolation"),
    "builtin colour isolation: blue kept, some colour left, wide and soft": one(
      "colour-isolation",
      {
        color: "#2050d0",
        hueRange: 40,
        softness: 30,
        backgroundColour: 0.3,
        contrast: 1.6,
        brightness: 1.1,
      },
    ),
  };
  for (const id of Object.keys(LOOKS)) {
    cases[`builtin look ${id}: full`] = one(id);
    cases[`builtin look ${id}: 40%, on the test pattern`] = one(id, { intensity: 0.4 }, base);
  }
  return cases;
}

/** Determinism cases: every builtin item, with its defaults and with other choices. */
export function builtinDeterminism(
  items: readonly EffectItemData[],
  base: Image,
): Record<string, (n: number) => ReferenceLayer[]> {
  const sample = samplePicture(base.width, base.height);
  const variants: [string, EffectUse["params"]][] = [
    ["rgb-glitch", {}],
    ["rgb-glitch", { direction: "radial", intensity: 1, rate: 8, split: 1 }],
    ["rgb-glitch", { direction: "random", intensity: 1, rate: 6 }],
    ["fps-lag", {}],
    ["fps-lag", { fps: 5, stutter: 1, jolt: 1 }],
    ["film-grain", {}],
    ["film-grain", { grain: 1, size: 2.5 }],
    ["light-leaks", {}],
    ["dust-scratches", { amount: 1 }],
    ["vhs-tape", {}],
    ["vignette", {}],
    ["cinema-bars", {}],
    ["cinema-bars", { ratio: "flat", color: "#203040" }],
    ["warm-film", {}],
    ["teal-orange", {}],
    ["faded-vintage", {}],
    ["noir", {}],
    ["cyberpunk", {}],
    ["colour-isolation", {}],
    ["lens-flare", {}],
    ["lens-flare", { mode: "sweep", lens: "anamorphic", intensity: 2 }],
    ["lens-flare", { lens: "prism", position: [0.3, 0.6] }],
  ];
  const cases: Record<string, (n: number) => ReferenceLayer[]> = {};
  for (const [id, params] of variants) {
    const item = find(items, id);
    const name = `${effectItemKey(builtinUse(item))}${Object.keys(params).length ? ` ${JSON.stringify(params)}` : ""}`;
    cases[name] = (n) => [
      {
        image: sample,
        clipTime: n * FRAME,
        transform: toTransform({ effects: [builtinUse(item, params)] }),
      },
    ];
  }
  return cases;
}

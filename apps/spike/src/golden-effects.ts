// Golden frames and checks for the pack runtime (S3.2), used by golden-page.ts:
// - a small test pack ("test.runtime") whose effect exercises what the runtime does (a half-size
//   target, a ping-pong target, a shaped uniform, a pass uniform, colour, point, range and toggle
//   parameters, seeded random from the prelude, time and frame), with its CPU version for the
//   reference, and a second item whose shader does not compile;
// - the example pack Retro VHS, which has no CPU version: it is checked for running without an
//   error, changing the picture, animating, and determinism;
// - the determinism check for every built-in item and both packs: frame N rendered on its own
//   equals frame N after rendering frames 0 to N in turn, byte for byte.

import {
  DEFAULT_MASK_VALUES,
  effectItemKey,
  FLICKS_PER_SECOND,
  flicksPerFrame,
  NO_GRADE_VALUES,
  type EffectUse,
} from "@renderly/core";
import {
  effectClock,
  loadEffectPack,
  paramValue,
  sampleBilinear,
  toTransform,
  type EffectItemData,
  type Image,
  type ReferenceEffect,
  type ReferenceLayer,
} from "@renderly/engine";
import { colorToRgba, randomAt, random01, type Param } from "@renderly/packs";

const RATE: [number, number] = [30, 1];
export const FRAME = flicksPerFrame(RATE);

const TEST_PACK: Record<string, string> = {
  "pack.json": JSON.stringify({
    format: "renderly-pack",
    formatVersion: 1,
    id: "test.runtime",
    version: "1.0.0",
    name: "Runtime test",
    author: { name: "Renderly tests" },
    license: "CC0-1.0",
    items: [
      { type: "effect", path: "effects/two-pass/effect.json" },
      { type: "effect", path: "effects/broken/effect.json" },
      { type: "effect", path: "effects/stripes/effect.json" },
    ],
  }),
  "effects/two-pass/effect.json": JSON.stringify({
    id: "two-pass",
    name: "Two pass",
    shader: "glsl300es",
    params: [
      { key: "amount", type: "range", min: 0, max: 1, default: 0.5 },
      { key: "tint", type: "color", default: "#ff8040" },
      { key: "center", type: "point", default: [0.4, 0.6] },
      { key: "invert", type: "toggle", default: false },
    ],
    uniforms: { u_gain: "mix(0.5, 1.5, amount)" },
    targets: [
      { name: "half", scale: 0.5 },
      { name: "acc", pingPong: true },
    ],
    passes: [
      { frag: "half.frag", inputs: ["source"], target: "half" },
      { frag: "up.frag", inputs: ["half"], target: "acc" },
      { frag: "swap.frag", inputs: ["acc"], target: "acc", uniforms: { u_turn: "frame" } },
      { frag: "out.frag", inputs: ["source", "acc"], target: "out" },
    ],
  }),
  "effects/two-pass/half.frag": `void main() {
  o_color = clamp(texture(u_source, v_uv) * u_gain, 0.0, 1.0);
}
`,
  "effects/two-pass/up.frag": `void main() {
  o_color = texture(t_half, v_uv);
}
`,
  "effects/two-pass/swap.frag": `// Reads the target it writes (ping-pong): red and blue swap on even frames.
void main() {
  vec4 c = texture(t_acc, v_uv);
  if (mod(u_turn, 2.0) < 0.5) c = c.bgra;
  if (p_invert) c.rgb = c.a - c.rgb;
  o_color = c;
}
`,
  "effects/two-pass/out.frag": `void main() {
  vec4 s = texture(u_source, v_uv);
  vec4 a = texture(t_acc, v_uv);
  float w = p_amount * (1.0 - smoothstep(0.0, 0.6, distance(v_uv, p_center)));
  vec4 c = mix(s, vec4(a.rgb * p_tint.rgb, a.a), w);
  float n = (rl_random(ivec2(gl_FragCoord.xy)) - 0.5) * 0.06 + (u_random - 0.5) * 0.04 +
            0.02 * sin(u_time * 2.0);
  c.rgb = clamp(c.rgb + n * c.a, 0.0, c.a);
  o_color = c;
}
`,
  // Reads u_layerScale (S7.4): stripes 6 pixels wide at no magnification, following a camera's.
  "effects/stripes/effect.json": JSON.stringify({
    id: "stripes",
    name: "Stripes",
    shader: "glsl300es",
    passes: [{ frag: "stripes.frag", inputs: ["source"], target: "out" }],
  }),
  "effects/stripes/stripes.frag": `void main() {
  vec4 c = texture(u_source, v_uv);
  float x = gl_FragCoord.x / (6.0 * u_layerScale);
  o_color = vec4(c.rgb * (mod(x, 2.0) < 1.0 ? 1.0 : 0.4), c.a);
}
`,
  "effects/broken/effect.json": JSON.stringify({
    id: "broken",
    name: "Broken",
    shader: "glsl300es",
    passes: [{ frag: "broken.frag", inputs: ["source"], target: "out" }],
  }),
  "effects/broken/broken.frag": `void main() {
  vec4 c = texture(u_source, v_uv);
  o_color = c * notDeclaredAnywhere;
}
`,
};

const EXAMPLES = import.meta.glob("../../../docs/packs/examples/retro-vhs/**/*", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;
const VHS_FILES = Object.fromEntries(
  Object.entries(EXAMPLES).map(([path, text]) => [
    path.replace("../../../docs/packs/examples/retro-vhs/", ""),
    text,
  ]),
);

export interface EffectPacks {
  items: EffectItemData[];
  twoPass: EffectItemData;
  broken: EffectItemData;
  stripes: EffectItemData;
  vhs: EffectItemData;
}

export async function loadPacks(): Promise<EffectPacks> {
  const test = await loadEffectPack(TEST_PACK);
  const vhs = await loadEffectPack(VHS_FILES);
  if (!test.ok) throw new Error(`test pack: ${test.problems.join("; ")}`);
  if (!vhs.ok) throw new Error(`retro-vhs: ${vhs.problems.join("; ")}`);
  const find = (items: EffectItemData[], id: string) => {
    const item = items.find((i) => i.item.id === id);
    if (!item) throw new Error(`no item ${id}`);
    return item;
  };
  return {
    items: [...test.items, ...vhs.items],
    twoPass: find(test.items, "two-pass"),
    broken: find(test.items, "broken"),
    stripes: find(test.items, "stripes"),
    vhs: find(vhs.items, "retro-vhs"),
  };
}

/** A use of `item` with `params`, as core's evaluator makes one. */
export function use(
  item: EffectItemData,
  params: EffectUse["params"] = {},
  seed = 0x5eed1234,
): EffectUse {
  return {
    id: "e".padEnd(16, "0"),
    pack: item.pack,
    item: item.item.id,
    version: item.version,
    hash: item.hash,
    params,
    seed,
    rate: RATE,
  };
}

// ---- the CPU version of "two-pass" ----

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

function mapImage(
  width: number,
  height: number,
  pixel: (u: number, v: number, x: number, y: number) => number[],
): Image {
  const data = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      data.set(pixel((x + 0.5) / width, (y + 0.5) / height, x, y), (y * width + x) * 4);
  return { width, height, data };
}

function twoPassReference(
  item: EffectItemData,
  effect: EffectUse,
  source: Image,
  clipTime: number,
) {
  const value = (key: string) => {
    const param = item.item.params.find((p) => p.key === key) as Param;
    return paramValue(param, effect.params[key]);
  };
  const amount = value("amount") as number;
  const tint = colorToRgba(value("tint") as string);
  const [cx, cy] = value("center") as [number, number];
  const invert = value("invert") as boolean;
  const { frame, time } = effectClock(clipTime, effect.rate);
  const gain = 0.5 + amount; // mix(0.5, 1.5, amount)
  const { width, height } = source;
  // Images here are rows top first; v below is from the top.
  const half = mapImage(Math.round(width / 2), Math.round(height / 2), (u, v) =>
    sampleBilinear(source, u, v).map((c) => clamp(c * gain, 0, 1)),
  );
  const acc = mapImage(width, height, (u, v) => {
    let c: number[] = sampleBilinear(half, u, v);
    if (frame % 2 === 0) c = [c[2] ?? 0, c[1] ?? 0, c[0] ?? 0, c[3] ?? 0];
    if (invert) c = [0, 1, 2].map((k) => (c[3] ?? 0) - (c[k] ?? 0)).concat(c[3] ?? 0);
    return c;
  });
  const random = random01(effect.seed >>> 0, frame);
  return mapImage(width, height, (u, v, x, y) => {
    const o = (y * width + x) * 4;
    const s = Array.from(source.data.subarray(o, o + 4));
    const a = Array.from(acc.data.subarray(o, o + 4));
    // v_uv has its origin at the bottom; the point is [x, 1 - y] there (as stored, from the top).
    const w = amount * (1 - smoothstep(0, 0.6, Math.hypot(u - cx, 1 - v - (1 - cy))));
    const tinted = [(a[0] ?? 0) * tint[0], (a[1] ?? 0) * tint[1], (a[2] ?? 0) * tint[2], a[3] ?? 0];
    const c = s.map((sv, k) => sv + ((tinted[k] ?? 0) - sv) * w);
    const n =
      (randomAt(x, height - 1 - y, frame, effect.seed >>> 0) - 0.5) * 0.06 +
      (random - 0.5) * 0.04 +
      0.02 * Math.sin(time * 2);
    const alpha = c[3] ?? 0;
    return [0, 1, 2].map((k) => clamp((c[k] ?? 0) + n * alpha, 0, alpha)).concat(alpha);
  });
}

/**
 * The reference's effects: two-pass has a CPU version; anything else (broken, missing, another
 * copy than the one pinned) draws nothing.
 */
export function referenceEffect(packs: EffectPacks): ReferenceEffect {
  return (effect, picture, clipTime, layerScale) =>
    effectItemKey(effect) === effectItemKey(use(packs.stripes))
      ? mapImage(picture.width, picture.height, (_u, _v, x, y) => {
          const o = (y * picture.width + x) * 4;
          const [r = 0, g = 0, b = 0, a = 0] = picture.data.subarray(o, o + 4);
          const k = ((x + 0.5) / (6 * layerScale)) % 2 < 1 ? 1 : 0.4;
          return [r * k, g * k, b * k, a];
        })
      : effectItemKey(effect) === effectItemKey(use(packs.twoPass)) &&
          effect.hash === packs.twoPass.hash
        ? twoPassReference(packs.twoPass, effect, picture, clipTime)
        : picture;
}

// ---- cases ----

const S = FLICKS_PER_SECOND;

export interface EffectCase {
  layers: ReferenceLayer[];
}

export function effectCases(
  packs: EffectPacks,
  base: Image,
  overlay: Image,
  negative: Image,
): Record<string, EffectCase> {
  const twoPass = (params: EffectUse["params"] = {}) => use(packs.twoPass, params);
  return {
    "effect: two passes, a half-size and a ping-pong target, 1.5 s into the clip": {
      layers: [
        {
          image: base,
          transform: toTransform({ effects: [twoPass({ amount: 0.8, invert: true })] }),
          clipTime: 1.5 * S,
        },
      ],
    },
    "effect: on a turned, graded, masked clip at 80%, multiplied over a base": {
      layers: [
        { image: base, transform: toTransform({}) },
        {
          image: negative,
          clipTime: 7 * FRAME,
          transform: toTransform({
            x: 0.05,
            scale: 0.75,
            rotation: 9,
            opacity: 0.8,
            blend: "multiply",
            grade: { ...NO_GRADE_VALUES, contrast: 0.4, saturation: 0.3 },
            mask: {
              ...DEFAULT_MASK_VALUES,
              shape: "ellipse",
              x: 0,
              y: 0,
              width: 0.8,
              height: 0.8,
              rotation: 0,
              feather: 0.1,
              expand: 0,
              radius: 0,
              invert: false,
            },
            effects: [twoPass({ tint: "#60c0ff", center: [0.6, 0.3] })],
          }),
        },
      ],
    },
    "effect: on an adjustment layer with its grade, at 70%": {
      layers: [
        { image: base, transform: toTransform({}) },
        { image: overlay, transform: toTransform({ x: -0.2, scale: 0.5 }) },
        {
          image: base,
          adjustment: true,
          seed: 4,
          clipTime: 3 * FRAME,
          transform: toTransform({
            opacity: 0.7,
            grade: { ...NO_GRADE_VALUES, saturation: -0.5, vignette: 0.5 },
            effects: [twoPass({ amount: 1 })],
          }),
        },
      ],
    },
    "effect: a shader that does not compile is skipped (the clip is drawn without it)": {
      layers: [
        { image: base, transform: toTransform({ scale: 0.8, effects: [use(packs.broken)] }) },
      ],
    },
    // S3.5: an item missing from the project folder, the cache and the store is passed through,
    // with its stored values; so is another copy of a pinned version (same number, other files).
    "effect: a missing item is passed through (the clip is drawn without it)": {
      layers: [
        {
          image: base,
          transform: toTransform({
            scale: 0.8,
            effects: [{ ...twoPass({ amount: 1 }), pack: "test.missing" }],
          }),
        },
      ],
    },
    "effect: another copy of the pinned version is not run": {
      layers: [
        {
          image: base,
          transform: toTransform({
            scale: 0.8,
            effects: [{ ...twoPass({ amount: 1 }), hash: "sha256-another-copy" }],
          }),
        },
      ],
    },
  };
}

// ---- determinism ----

/** A layer list at frame `n` of a clip that starts at 0 (grain moves 120 times a second). */
export type Timed = (n: number) => ReferenceLayer[];

export function determinismCases(packs: EffectPacks, base: Image, overlay: Image) {
  const t = (n: number) => n * FRAME;
  const grain = (n: number) => Math.floor(t(n) / 5_880_000);
  const cases: Record<string, Timed> = {
    "builtin.color on a clip (grain, sharpen, LUT-free grade)": (n) => [
      {
        image: base,
        seed: grain(n),
        clipTime: t(n),
        transform: toTransform({
          rotation: 4,
          scale: 0.9,
          grade: { ...NO_GRADE_VALUES, grain: 0.6, sharpen: 0.5, exposure: 0.2, vignette: 0.4 },
        }),
      },
    ],
    "builtin.color on an adjustment layer": (n) => [
      { image: base, transform: toTransform({}) },
      { image: overlay, transform: toTransform({ scale: 0.5 }) },
      {
        image: base,
        adjustment: true,
        seed: grain(n),
        clipTime: t(n),
        transform: toTransform({
          opacity: 0.9,
          grade: { ...NO_GRADE_VALUES, grain: 0.5, contrast: 0.3, saturation: -0.4 },
        }),
      },
    ],
    "test.runtime/two-pass (targets, ping-pong, random, time)": (n) => [
      {
        image: base,
        clipTime: t(n),
        transform: toTransform({ effects: [use(packs.twoPass, { amount: 0.9 })] }),
      },
    ],
    "example.retro-vhs/retro-vhs": (n) => [
      {
        image: base,
        clipTime: t(n),
        transform: toTransform({
          effects: [use(packs.vhs, { intensity: 0.9, tracking: 0.8 })],
        }),
      },
    ],
  };
  return cases;
}

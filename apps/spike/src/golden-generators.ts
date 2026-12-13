// Golden frames and checks for the app's own generators (builtin.generators, S12.1), used by
// golden-page.ts: a CPU version of each item's shader, pixel by pixel with the prelude's CPU
// mirrors, against what the compositor makes; and every item in the determinism check (frame N
// rendered cold equals frame N after rendering frames 0 to N, byte for byte).

import { DEFAULT_MASK_VALUES, flicksPerFrame, type EffectUse } from "@renderly/core";
import {
  loadEffectPack,
  paramValue,
  toTransform,
  type EffectItemData,
  type Image,
  type ReferenceLayer,
} from "@renderly/engine";
import {
  bakeGradient,
  colorToRgba,
  fbm2,
  hashWords,
  noise2,
  noise3,
  unit,
  type Param,
} from "@renderly/packs";

const FILES = import.meta.glob("../../../packs/builtin/generators/**/*", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

export async function loadGenerators(): Promise<EffectItemData[]> {
  const files = Object.fromEntries(
    Object.entries(FILES).map(([path, text]) => [
      path.replace("../../../packs/builtin/generators/", ""),
      text,
    ]),
  );
  const loaded = await loadEffectPack(files, { builtin: true });
  if (!loaded.ok) throw new Error(`builtin.generators: ${loaded.problems.join("; ")}`);
  return loaded.items;
}

const RATE: [number, number] = [30, 1];
const FRAME = flicksPerFrame(RATE);
const SECOND = 30;
const SEED = 0x5eed1234;

type Params = EffectUse["params"];
type RGBA = [number, number, number, number];
/** One pixel of a generator: `u`, `v` as v_uv (from the bottom left), the aspect, the seconds. */
type Shade = (u: number, v: number, aspect: number, time: number) => RGBA;

const clamp = (x: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const mix = (a: number, b: number, t: number) => a * (1 - t) + b * t;
const fract = (x: number) => x - Math.floor(x);
const step = (edge: number, x: number) => (x < edge ? 0 : 1);
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const premultiply = ([r, g, b, a]: RGBA): RGBA => [r * a, g * a, b * a, a];
const TAU = 2 * Math.PI;

/** Each item's shader on the CPU: from its values (`get` reads one) to the colour of a pixel. */
const SHADERS: Record<string, (get: (key: string) => unknown) => Shade> = {
  solid: (get) => {
    const c = premultiply(colorToRgba(get("color") as string));
    return () => c;
  },
  gradient: (get) => {
    const ramp = bakeGradient(get("gradient") as { at: number; color: string }[]);
    const mode = get("mode") as string;
    const angle = ((get("angle") as number) * Math.PI) / 180;
    const [cx, top] = get("center") as [number, number];
    const scale = get("scale") as number;
    const offset = get("offset") as number;
    const dir = [Math.cos(angle), -Math.sin(angle)] as const;
    return (u, v, aspect) => {
      const x = (u - cx) * aspect;
      const y = v - (1 - top);
      let t: number;
      if (mode === "linear")
        t =
          (x * dir[0] + y * dir[1]) / ((Math.abs(dir[0]) * aspect + Math.abs(dir[1])) * scale) +
          0.5;
      else if (mode === "radial") t = Math.hypot(x, y) / (0.5 * Math.hypot(aspect, 1) * scale);
      else
        t = fract(Math.atan2(x * dir[1] - y * dir[0], x * dir[0] + y * dir[1]) / TAU + 1) / scale;
      const at = clamp(t + offset) * 255;
      const i = Math.min(254, Math.floor(at));
      const c = (k: number) => mix(ramp[i * 4 + k] ?? 0, ramp[(i + 1) * 4 + k] ?? 0, at - i);
      return [c(0), c(1), c(2), c(3)];
    };
  },
  noise: (get) => {
    const a = premultiply(colorToRgba(get("color") as string));
    const b = premultiply(colorToRgba(get("secondaryColor") as string));
    const scale = get("scale") as number;
    const octaves = Math.floor((get("detail") as number) + 0.5);
    const gain = mix(1, 4, get("contrast") as number);
    const speed = get("speed") as number;
    return (u, v, aspect, time) => {
      let x = (u - 0.5) * aspect * scale;
      let y = (v - 0.5) * scale;
      let z = time * speed;
      let [sum, weight, total] = [0, 0.5, 0];
      for (let k = 0; k < octaves; k++) {
        sum += weight * noise3(x + k * 17, y + k * 17, z + k * 5, SEED);
        total += weight;
        x *= 2;
        y *= 2;
        z *= 1.5;
        weight *= 0.5;
      }
      const n = clamp((sum / total - 0.5) * gain + 0.5);
      return a.map((c, i) => mix(c, b[i] as number, n)) as RGBA;
    };
  },
  paper: (get) => {
    const color = colorToRgba(get("color") as string);
    const amount = get("amount") as number;
    const scale = get("scale") as number;
    const height = (x: number, y: number) => {
      let h = 0.5 * fbm2(x * 60, y * 60, 3, SEED);
      for (let k = 0; k < 3; k++) {
        const a = 0.4 + k * 1.1;
        const [c, s] = [Math.cos(a), Math.sin(a)];
        h += 0.25 * noise2((x * c + y * s) * 9 + k * 31, (-x * s + y * c) * 110 + k * 31, SEED);
      }
      return h;
    };
    return (u, v, aspect) => {
      const x = ((u - 0.5) * aspect) / scale;
      const y = (v - 0.5) / scale;
      const slope = height(x, y) - height(x - 0.003, y + 0.003);
      const pulp = fbm2(x * 3 + 50, y * 3 + 50, 4, SEED) - 0.5;
      const light = 1 + amount * (0.45 * slope + 0.18 * pulp);
      return [clamp(color[0] * light), clamp(color[1] * light), clamp(color[2] * light), 1];
    };
  },
  film: (get) => {
    const n = (key: string) => get(key) as number;
    return (u, v, aspect, time) => {
      const tick = Math.floor(time * 24 + 0.01);
      const pick = (what: number, at: number) => unit(hashWords(what, at, SEED));
      const px = u * aspect;
      let [c, a] = [0, 0];
      const over = (white: number, alpha: number) => {
        c = white * alpha + c * (1 - alpha);
        a = alpha + a * (1 - alpha);
      };
      const f = pick(1, tick) - 0.5;
      over(step(0, f), Math.abs(f) * 0.3 * n("flicker"));
      const cells = 540 / n("size");
      const g =
        unit(
          hashWords(Math.floor(px * cells), Math.floor(v * cells), tick, (SEED ^ 0x9e3779b9) >>> 0),
        ) - 0.5;
      over(step(0, g), Math.abs(g) * 0.7 * n("grain"));
      for (let k = 0; k < 4; k++) {
        const life = Math.floor((tick + k * 3) / 12);
        if (pick(20 + k, life) >= n("scratches")) continue;
        const x = pick(30 + k, life) * aspect + (pick(40 + k, tick) - 0.5) * 0.004;
        const line = 1 - smoothstep(0.0006, 0.0026, Math.abs(px - x));
        over(step(0.4, pick(50 + k, life)), line * 0.5);
      }
      for (let k = 0; k < 10; k++) {
        if (pick(100 + k, tick) >= n("dust") * 0.6) continue;
        const radius = mix(0.002, 0.009, pick(160 + k, tick) ** 3);
        const edge = Math.hypot(
          px - pick(120 + k, tick) * aspect,
          (v - pick(140 + k, tick)) * (1 + pick(180 + k, tick)),
        );
        over(
          step(0.5, pick(200 + k, tick)),
          (1 - smoothstep(radius * 0.5, radius + 0.002, edge)) * 0.85,
        );
      }
      return [c, c, c, a];
    };
  },
  "light-rays": (get) => {
    const color = colorToRgba(get("color") as string);
    const [cx, top] = get("center") as [number, number];
    const density = get("density") as number;
    const edge = mix(0.08, 0.5, get("softness") as number);
    return (u, v, aspect, time) => {
      const x = (u - cx) * aspect;
      const y = v - (1 - top);
      const r = Math.hypot(x, y);
      const [dx, dy] = [x / Math.max(r, 1e-4), y / Math.max(r, 1e-4)];
      const drift = time * (get("speed") as number) * 0.4;
      const at = (k: number, add: number, z: number) =>
        noise3(dx * density * k + add, dy * density * k + add, z, SEED);
      let beams = 0.6 * at(1, 40, drift) + 0.4 * at(2.3, 80, drift * 1.7 + 9);
      beams = smoothstep(0.55 - edge, 0.55 + edge, beams);
      const fall = clamp(1 - r / (get("length") as number));
      const alpha = color[3] * (get("intensity") as number) * beams * fall * Math.sqrt(fall);
      return [color[0] * alpha, color[1] * alpha, color[2] * alpha, alpha];
    };
  },
};

/** The golden cases and determinism cases of the app's generators. */
export function generatorGolden(
  items: readonly EffectItemData[],
  base: Image,
  width: number,
  height: number,
) {
  const item = (id: string) => items.find((i) => i.item.id === id) as EffectItemData;
  const use = (id: string, params: Params): EffectUse => ({
    id: "g".padEnd(16, "0"),
    pack: item(id).pack,
    item: id,
    version: item(id).version,
    hash: "",
    params,
    seed: SEED,
    rate: RATE,
  });
  const picture = (id: string, params: Params, frame: number): Image => {
    const declared = item(id).item.params as readonly Param[];
    const shade = (SHADERS[id] as (typeof SHADERS)[string])((key) =>
      paramValue(declared.find((p) => p.key === key) as Param, params[key]),
    );
    const data = new Float32Array(width * height * 4);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        data.set(
          shade((x + 0.5) / width, 1 - (y + 0.5) / height, width / height, frame / SECOND),
          (y * width + x) * 4,
        );
    return { width, height, data };
  };
  const clip = (
    id: string,
    params: Params = {},
    frame = 0,
    transform: Parameters<typeof toTransform>[0] = {},
    reference = true,
  ): ReferenceLayer => ({
    image: reference ? picture(id, params, frame) : base,
    transform: toTransform(transform),
    generator: { use: use(id, params), time: frame * FRAME },
    clipTime: frame * FRAME,
  });
  const below: ReferenceLayer = { image: base, transform: toTransform({}) };
  const placed = {
    x: 0.05,
    scale: 0.7,
    rotation: 12,
    opacity: 0.8,
    blend: "multiply" as const,
    mask: { ...DEFAULT_MASK_VALUES, shape: "ellipse" as const, width: 0.9, height: 0.9 },
  };
  const cases: Record<string, { layers: ReferenceLayer[]; reference?: ReferenceLayer[] }> = {
    "generator solid: see-through over a clip": {
      layers: [below, clip("solid", { color: "#3a7bd580" })],
    },
    "generator gradient: straight at 30°": {
      layers: [clip("gradient", { angle: 30, scale: 0.8, offset: 0.1 })],
    },
    "generator gradient: round, off centre": {
      layers: [clip("gradient", { mode: "radial", center: [0.3, 0.6] })],
    },
    "generator gradient: angular": {
      layers: [clip("gradient", { mode: "angular", angle: -45 })],
    },
    "generator noise at 1.5 s": { layers: [clip("noise", {}, 45)] },
    "generator noise: see-through, over a clip": {
      layers: [
        below,
        clip("noise", { color: "#00000000", secondaryColor: "#ffffffcc", scale: 7, detail: 6 }, 10),
      ],
    },
    "generator paper": { layers: [clip("paper", { amount: 1 })] },
    "generator film over a clip at 0.8 s": {
      layers: [below, clip("film", { grain: 1, dust: 1, scratches: 1, flicker: 1, size: 2 }, 24)],
    },
    "generator light-rays over a clip at 1 s": {
      layers: [below, clip("light-rays", { density: 12, softness: 0.2 }, 30)],
    },
    "generator noise: turned, masked, multiplied over a clip": {
      layers: [below, clip("noise", { contrast: 1 }, 20, placed)],
    },
    "generator missing: the clip draws nothing": {
      layers: [
        below,
        {
          ...clip("solid"),
          generator: { use: { ...use("solid", {}), pack: "someone.gone" }, time: 0 },
        },
      ],
      reference: [below],
    },
  };
  const at =
    (id: string, params: Params = {}) =>
    (n: number) => [below, clip(id, params, n, {}, false)];
  const determinism: Record<string, (n: number) => ReferenceLayer[]> = {
    "builtin.generators/solid": at("solid"),
    "builtin.generators/gradient": at("gradient"),
    "builtin.generators/paper": at("paper"),
    "moving builtin.generators/noise": at("noise"),
    "moving builtin.generators/film": at("film"),
    "moving builtin.generators/light-rays": at("light-rays"),
  };
  return { cases, determinism };
}

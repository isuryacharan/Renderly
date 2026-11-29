// Golden frames and checks for transitions (S3.3), used by golden-page.ts:
// - cases against the CPU reference (reference.ts `transitionReference`) for the simple built-in
//   transitions, crossfade, dip, wipe and slide, at progress 0, 0.5 and 1, on full-frame clips and
//   on a turned clip into a letterboxed one;
// - for every built-in transition (the shader-heavy ones have no CPU version): progress 0 renders
//   exactly the outgoing clip and progress 1 exactly the incoming clip (against the plain clips,
//   within one 8-bit step), progress 0.5 differs from both, and the determinism check (frame N
//   rendered on its own equals frame N after rendering frames 0 to N in turn, byte for byte).

import { flicksPerFrame, type TransitionUse } from "@renderly/core";
import {
  loadTransitionPack,
  renderGolden,
  renderGoldenFrames,
  toTransform,
  type CutPair,
  type EffectItemData,
  type GoldenOptions,
  type Image,
  type ReferenceLayer,
} from "@renderly/engine";

const RATE: [number, number] = [30, 1];
const FRAME = flicksPerFrame(RATE);
/** Windows here are 24 frames: frame 12 is progress 0.5, the window's end is progress 1. */
const FRAMES = 24;

const FILES = import.meta.glob("../../../packs/builtin/transitions/**/*", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

export async function loadTransitions(): Promise<EffectItemData[]> {
  const files = Object.fromEntries(
    Object.entries(FILES).map(([path, text]) => [
      path.replace("../../../packs/builtin/transitions/", ""),
      text,
    ]),
  );
  const loaded = await loadTransitionPack(files, { builtin: true });
  if (!loaded.ok) throw new Error(`builtin.transitions: ${loaded.problems.join("; ")}`);
  return loaded.items;
}

/** A use of a built-in transition, linear (so frame k of 24 is progress k / 24). */
function use(item: string, params: TransitionUse["params"] = {}): TransitionUse {
  return {
    pack: "builtin.transitions",
    item,
    version: "1.0.0",
    hash: "",
    params,
    easing: "linear",
    overlap: true,
    seed: 0x7a11e5,
    rate: RATE,
  };
}

const pairOf = (u: TransitionUse): CutPair => ({
  layer: 0,
  start: 0,
  at: FRAMES * FRAME,
  end: FRAMES * FRAME,
  use: u,
});

/** `from` going into `to` at `progress` (0, 0.5 or 1: frame 0, 12 or the window's end). */
function transition(from: ReferenceLayer, to: ReferenceLayer, u: TransitionUse, progress: number) {
  return {
    ...from,
    transition: { to, pair: pairOf(u), t: Math.round(progress * FRAMES) * FRAME },
  };
}

export interface TransitionCase {
  layers: ReferenceLayer[];
}

/** Cases with a CPU reference: the simple transitions. */
export function transitionCases(
  base: Image,
  negative: Image,
  letterboxed: Image,
): Record<string, TransitionCase> {
  const a = { image: base, transform: toTransform({}) };
  const b = { image: negative, transform: toTransform({}) };
  const cases: Record<string, TransitionCase> = {};
  const add = (name: string, u: TransitionUse, progresses = [0, 0.5, 1]) => {
    for (const p of progresses)
      cases[`transition: ${name} at ${p}`] = { layers: [transition(a, b, u, p)] };
  };
  add("crossfade", use("crossfade"));
  add("dip to black", use("dip"));
  add("dip to a colour", use("dip", { color: "#3366cc" }), [0.25, 0.5, 0.75]);
  for (const direction of ["left", "right", "up", "down"]) {
    add(`wipe ${direction}`, use("wipe", { direction }), [0.5]);
    add(`slide ${direction}`, use("slide", { direction }), [0.5]);
  }
  add("wipe", use("wipe"), [0, 1]);
  add("soft wipe", use("wipe", { softness: 0.8, direction: "up" }), [0.3]);
  add("slide", use("slide"), [0, 1]);
  add("cover slide up", use("slide", { direction: "up", mode: "cover" }), [0.4]);
  // Placed clips: a turned, scaled clip at 90% into a letterboxed one, over a base layer.
  const turned = {
    image: negative,
    transform: toTransform({ scale: 0.8, rotation: 10, opacity: 0.9 }),
  };
  const boxed = { image: letterboxed, transform: toTransform({}) };
  for (const [name, u] of [
    ["crossfade", use("crossfade")],
    ["wipe", use("wipe", { softness: 0.3 })],
    ["slide", use("slide", { direction: "right" })],
  ] as const)
    for (const p of [0, 0.5, 1])
      cases[`transition: ${name}, turned clip into a letterboxed one, at ${p}`] = {
        layers: [a, transition(turned, boxed, u, p)],
      };
  return cases;
}

const same = (x: Uint8Array | undefined, y: Uint8Array | undefined) =>
  x !== undefined && y !== undefined && x.length === y.length && x.every((v, i) => v === y[i]);

/** The largest difference of any channel between two pictures, in 8-bit steps. */
function largest(x: Uint8Array, y: Uint8Array): number {
  let max = 0;
  for (let i = 0; i < x.length; i++) max = Math.max(max, Math.abs((x[i] ?? 0) - (y[i] ?? 0)));
  return max;
}

export interface TransitionCheck {
  name: string;
  /** Largest difference from the plain outgoing clip at progress 0, and the incoming at 1. */
  start: number;
  end: number;
  /** Progress 0.5 differs from both ends. */
  middleDiffers: boolean;
  /** Frame N rendered cold equals frame N after frames 0 to N. */
  identical: boolean;
  /** The frames before and after the middle differ (it moves). */
  animates: boolean;
}

/**
 * The endpoint, middle and determinism checks for every built-in transition, on full-frame clips
 * and on a turned clip at 90% into a letterboxed one over a base.
 */
export function transitionChecks(
  items: readonly EffectItemData[],
  base: Image,
  negative: Image,
  letterboxed: Image,
  width: number,
  height: number,
  options: GoldenOptions,
): TransitionCheck[] {
  const canvas = () => document.createElement("canvas");
  const render = (layers: ReferenceLayer[]) =>
    renderGolden(canvas(), width, height, layers, undefined, options);
  const out: TransitionCheck[] = [];
  const settings: [string, ReferenceLayer[], ReferenceLayer, ReferenceLayer][] = [
    [
      "full frame",
      [],
      { image: base, transform: toTransform({}) },
      { image: negative, transform: toTransform({}) },
    ],
    [
      "placed",
      [{ image: base, transform: toTransform({}) }],
      { image: negative, transform: toTransform({ scale: 0.8, rotation: 10, opacity: 0.9 }) },
      { image: letterboxed, transform: toTransform({}) },
    ],
  ];
  for (const item of items)
    for (const [setting, under, from, to] of settings) {
      const u = use(item.item.id);
      const at = (frame: number): ReferenceLayer[] => [
        ...under,
        { ...from, transition: { to, pair: pairOf(u), t: frame * FRAME } },
      ];
      const plainFrom = render([...under, from]);
      const plainTo = render([...under, to]);
      const start = render(at(0));
      const end = render(at(FRAMES));
      const middle = render(at(FRAMES / 2));
      const n = FRAMES / 2 + 1;
      const played = renderGoldenFrames(
        canvas(),
        width,
        height,
        Array.from({ length: n + 1 }, (_, k) => at(k)),
        undefined,
        options,
      );
      out.push({
        name: `${item.item.id} (${setting})`,
        start: largest(start, plainFrom),
        end: largest(end, plainTo),
        middleDiffers: !same(middle, plainFrom) && !same(middle, plainTo),
        identical: same(render(at(n)), played[n]),
        animates: !same(played[n - 2], played[n]),
      });
    }
  return out;
}

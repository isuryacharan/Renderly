import { FLICKS_PER_SECOND, IDENTITY_TRANSFORM, type TransitionUse } from "@renderly/core";
import { describe, expect, it } from "vitest";
import {
  bloomAmount,
  buildProgram,
  loadTransitionPack,
  passUniforms,
  resolvedParams,
  transitionHostValues,
} from "./effect-program";
import { frameDraws, runAnimates, toTimeline, type Cut } from "./timeline";

const S = FLICKS_PER_SECOND;

const use = (item: string, extra: Partial<TransitionUse> = {}): TransitionUse => ({
  pack: "test.fade",
  item,
  version: "1.0.0",
  hash: "",
  params: {},
  easing: "linear",
  overlap: true,
  seed: 7,
  rate: [30, 1],
  ...extra,
});

/** A one-item transition pack: a crossfade with bloom shaped by progress. */
const FADE_PACK = {
  "pack.json": JSON.stringify({
    format: "renderly-pack",
    formatVersion: 1,
    id: "test.fade",
    version: "1.0.0",
    name: "Fade",
    author: { name: "Tests" },
    license: "CC0-1.0",
    items: [{ type: "transition", path: "fade/transition.json" }],
  }),
  "fade/transition.json": JSON.stringify({
    id: "fade",
    name: "Fade",
    shader: "glsl300es",
    defaultDuration: 1,
    overlap: true,
    params: [{ key: "amount", type: "range", min: 0, max: 1, default: 1 }],
    uniforms: { u_mid: "progress * amount" },
    bloom: "progress > 0 ? (progress < 1 ? sin(progress * PI) * 0.3 : 0) : 0",
    passes: [{ frag: "fade.frag", inputs: ["from", "to"], target: "out" }],
  }),
  "fade/fade.frag": `void main() {
  o_color = mix(texture(u_from, v_uv), texture(u_to, v_uv), u_mid);
}
`,
};

describe("transition programs", () => {
  it("loads a transition pack, hashed, and builds it with the transition's host inputs", async () => {
    const loaded = await loadTransitionPack(FADE_PACK);
    if (!loaded.ok) throw new Error(loaded.problems.join("; "));
    const [item] = loaded.items;
    expect(item).toMatchObject({ kind: "transition", pack: "test.fade" });
    expect(item?.hash).toMatch(/^sha256-/);
    const built = item && buildProgram(item);
    if (!built?.ok) throw new Error("does not build");
    expect(built.program.kind).toBe("transition");
    const source = built.program.passes[0]?.source ?? "";
    expect(source).toMatch(/uniform sampler2D u_from;/);
    expect(source).toMatch(/uniform sampler2D u_to;/);
    expect(source).toMatch(/uniform float u_progress;/);
    expect(source).not.toMatch(/u_source/);
  });

  it("passes progress to the shader and to expressions, stepping by frames", async () => {
    const loaded = await loadTransitionPack(FADE_PACK);
    if (!loaded.ok) throw new Error(loaded.problems.join("; "));
    const built = buildProgram(loaded.items[0] as never);
    if (!built.ok) throw new Error(built.message);
    const program = built.program;
    const values = resolvedParams(program, { amount: 0.5 });
    const host = transitionHostValues({ start: 0, end: S }, use("fade"), S / 2 + 1000, 64, 36);
    expect(host).toMatchObject({ frame: 15, progress: 0.5, time: 0.5, seed: 7 });
    const uniforms = passUniforms(program, 0, values, host, [64, 36]);
    expect(uniforms["u_progress"]).toEqual({ kind: "float", value: 0.5 });
    expect(uniforms["u_mid"]).toEqual({ kind: "float", value: 0.25 });
    expect(bloomAmount(program, values, host)).toBeCloseTo(0.3);
    for (const progress of [0, 1])
      expect(bloomAmount(program, values, { ...host, progress })).toBe(0);
  });
});

describe("transitions in the timeline", () => {
  const pair = { layer: 0, start: 3 * S, at: 4 * S, end: 4 * S, use: use("crossfade") };
  const cuts: Cut[] = [
    { source: 0, in: 0, out: 4 * S, start: 0, layer: 0 },
    { source: 1, in: 10 * S, out: 14 * S, start: 4 * S, layer: 0 },
    // The incoming clip's head, on the pieces layer (1 + 0 for a sequence with one layer).
    { source: 1, in: 9 * S, out: 10 * S, start: 3 * S, layer: 1, origin: 4 * S, muted: true, pair },
  ];

  it("collects transitions and never merges their pieces", () => {
    const timeline = toTimeline(cuts);
    expect(timeline.transitions).toEqual([{ ...pair, pieces: 1 }]);
    const piece = timeline.runs.find((r) => r.layer === 1);
    expect(piece?.origin).toBe(4 * S);
    expect(piece && runAnimates(piece)).toBe(true);
  });

  it("pairs a layer's draw with its piece inside the window, and drops pieces alone", () => {
    const timeline = toTimeline(cuts);
    const draw = (layer: number) => ({ layer, transform: IDENTITY_TRANSFORM });
    const inside = frameDraws(timeline, [draw(0), draw(1)], 3.5 * S);
    expect(inside).toHaveLength(1);
    expect(inside[0]?.transition).toMatchObject({ from: { layer: 0 }, to: { layer: 1 } });
    expect(inside[0]?.transition?.t).toBe(3.5 * S);
    // Without the piece decoded yet, the layer draws as a plain cut.
    expect(frameDraws(timeline, [draw(0)], 3.5 * S)).toEqual([draw(0)]);
    // Outside the window the piece is never drawn.
    expect(frameDraws(timeline, [draw(0), draw(1)], 2 * S)).toEqual([draw(0)]);
  });

  it("swaps the roles after the cut for a transition across it", () => {
    const across = { ...pair, start: 3.5 * S, end: 4.5 * S };
    const timeline = toTimeline([
      cuts[0] as Cut,
      cuts[1] as Cut,
      { source: 1, in: 9.5 * S, out: 10 * S, start: 3.5 * S, layer: 1, pair: across },
      { source: 0, in: 4 * S, out: 4.5 * S, start: 4 * S, layer: 1, pair: across },
    ]);
    expect(timeline.transitions).toHaveLength(1);
    const draw = (layer: number) => ({ layer, transform: IDENTITY_TRANSFORM });
    const after = frameDraws(timeline, [draw(0), draw(1)], 4.2 * S);
    expect(after[0]?.transition).toMatchObject({ from: { layer: 1 }, to: { layer: 0 } });
  });
});

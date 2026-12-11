// Compound clips in the engine (S7.2, decision 0041): nested layers become sublayers of their
// track with a chain of placements, join the one edit list, and are grouped per frame.
import {
  CURRENT_VERSION,
  evaluateSequence,
  projectSchema,
  type Clip,
  type Project,
} from "@renderly/core";
import { applyMatrix, placedMatrix, type Mat3 } from "@renderly/core";
import { describe, expect, it } from "vitest";
import { footprintShare, placedBounds } from "./compositor";
import { cutsFromGraph } from "./project";
import { layerCoordinate, layerPlanes, referenceComposite, testPattern } from "./reference";
import {
  frameDraws,
  runDraw,
  runIdAt,
  runMatrixAt,
  runTransformAt,
  sourceTime,
  toTimeline,
  toTransform,
  wantedRuns,
  type FrameDraw,
  type Run,
  type Timeline,
} from "./timeline";

const SEC = 705_600_000;
const s = (seconds: number) => Math.round(seconds * SEC);
const id = (prefix: string) => prefix.padEnd(16, "0");
const MAIN = id("sq");
const NEST = id("nq");
const AV = id("mav");

const clip = (name: string, start: number, duration: number, extra: Partial<Clip> = {}): Clip => ({
  id: id(`c${name}`),
  media: AV,
  start: s(start),
  duration: s(duration),
  in: 0,
  speed: 1,
  enabled: true,
  components: [],
  ...extra,
});

/**
 * Main: V1 compound K [0,4) of Nest, its own transform `compound` · V2 plain p [0,4).
 * Nest: V1 a [0,4) at half size on the left · V2 b [1,3) at half size on the right.
 */
function project(compound: Record<string, unknown> = {}, speed = 1): Project {
  const half = (x: number) => ({ type: "transform", position: [x, 0], scale: [0.5, 0.5] });
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Compounds",
    revision: 0,
    media: [
      {
        id: AV,
        name: "av.mp4",
        link: "handle",
        path: "av.mp4",
        fingerprint: { size: 1, modified: 1, head: "x" },
        duration: s(60),
        video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" },
      },
    ],
    sequences: [
      {
        id: MAIN,
        name: "Main",
        width: 1920,
        height: 1080,
        fps: [30, 1],
        tracks: [
          {
            id: id("tv1"),
            kind: "video",
            clips: [
              clip("k", 0, 4, {
                media: undefined,
                sequence: NEST,
                speed,
                components: [{ type: "transform", ...compound }] as Clip["components"],
              }),
            ],
          },
          { id: id("tv2"), kind: "video", clips: [clip("p", 0, 4, { in: s(30) })] },
        ],
      },
      {
        id: NEST,
        name: "Nest",
        width: 1920,
        height: 1080,
        fps: [30, 1],
        tracks: [
          {
            id: id("tn1"),
            kind: "video",
            clips: [clip("a", 0, 4, { components: [half(-0.25)] as Clip["components"] })],
          },
          {
            id: id("tn2"),
            kind: "video",
            clips: [clip("b", 1, 2, { in: s(10), components: [half(0.25)] as Clip["components"] })],
          },
        ],
      },
    ],
  });
}

function timelineOf(p: Project): Timeline {
  return toTimeline(cutsFromGraph(evaluateSequence(p, MAIN), () => 0));
}

/** The draws of every layer at `t`, as the renderer gives `frameDraws`. */
function drawsAt(timeline: Timeline, t: number): FrameDraw[] {
  const out: FrameDraw[] = [];
  timeline.layers.forEach((layer, i) => {
    const run = runIdAt(timeline, i, t);
    if (run >= 0) out.push(runDraw(layer.layer, timeline.runs[run] as Run, t));
  });
  return frameDraws(timeline, out, t);
}

describe("compounds in the edit list", () => {
  it("make one sublayer per nested layer on the compound's track, below the next track", () => {
    const graph = evaluateSequence(project(), MAIN);
    expect(graph.layers.map((l) => [l.track, l.sublayer ?? 0, l.clips.map((c) => c.clip)])).toEqual(
      [
        [id("tv1"), 0, [id("ca")]],
        [id("tv1"), 1, [id("cb")]],
        [id("tv2"), 0, [id("cp")]],
      ],
    );
    const timeline = timelineOf(project());
    expect(timeline.layers.map((l) => l.layer)).toEqual([0, 1, 2]);
    expect(timeline.runs.map((r) => r.chain?.length ?? 0)).toEqual([1, 1, 0]);
  });

  it("nested runs join the decoder plan, top layer first", () => {
    const timeline = timelineOf(project());
    const wanted = wantedRuns(timeline, s(1.5), { minAhead: 1, lookahead: s(1.5), maxStreams: 8 });
    expect(wanted.current).toEqual([2, 1, 0]);
    const early = wantedRuns(timeline, s(0.2), { minAhead: 1, lookahead: s(1.5), maxStreams: 8 });
    expect(early.current).toEqual([2, 0]);
    expect(early.ahead).toEqual([1]);
  });

  it("map time through the compound's speed, exactly at the nested clip's edges", () => {
    const timeline = timelineOf(project({}, 2));
    const b = timeline.runs.find((r) => r.start === s(0.5)) as Run;
    expect(b).toBeDefined();
    expect(b.end).toBe(s(1.5));
    expect(sourceTime(b, s(0.5))).toBe(s(10));
    expect(sourceTime(b, s(1))).toBe(s(11));
  });

  it("place a nested layer through the chain: the compound's matrix over the clip's own", () => {
    const timeline = timelineOf(project({ position: [0.25, 0], scale: [0.5, 0.5] }));
    const a = timeline.runs[0] as Run;
    // a's centre is a quarter of the width left in the nest; the compound halves that and moves
    // it a quarter right: 960 + 480 − 240 = 1200 px.
    // The chain's matrix maps the nested frame: its top-left corner lands at 1440 − 480 px.
    const [ox, oy] = applyMatrix(runMatrixAt(a, s(1)), 0, 0);
    expect(ox).toBeCloseTo(960, 6);
    expect(oy).toBeCloseTo(270, 6);
    const m = placedMatrix(runTransformAt(a, s(1)), 1920, 1080);
    const [x, y] = applyMatrix(m, 0, 0);
    expect(x).toBeCloseTo(1200, 6);
    expect(y).toBeCloseTo(540, 6);
    // Its picture's left edge (half size in the nest, a quarter after the compound).
    const [cx] = applyMatrix(m, -960, -540);
    expect(cx).toBeCloseTo(1200 - 240, 6);
    // Its footprint and bounds follow the chain.
    const draw = drawsAt(timeline, s(0.5)).find((d) => d.layer === 0) as FrameDraw;
    expect(footprintShare(draw.transform, undefined)).toBeLessThanOrEqual(1);
    const size = { width: 1920, height: 1080 };
    const bounds = placedBounds(draw.transform, [1, 1], size, undefined)!;
    expect(bounds[0]).toBeGreaterThan(900);
    expect(bounds[2]).toBeLessThan(1500);
    for (const [px, py] of [
      [1000, 540],
      [1400, 500],
    ] as const)
      expect(layerCoordinate(draw.transform, 1920, 1080, px + 0.5, py + 0.5, [1, 1]) !== null).toBe(
        true,
      );
  });

  it("clip a nested layer to the compound's cropped box", () => {
    const p = project();
    (p.sequences[0]?.tracks[0]?.clips[0]?.components as unknown[]).push({
      type: "crop",
      left: 0.5,
      top: 0,
      right: 0,
      bottom: 0,
    });
    const draw = drawsAt(timelineOf(p), s(0.5)).find((d) => d.layer === 0) as FrameDraw;
    const planes = layerPlanes(draw.transform, 1920, 1080, 0);
    expect(planes).toHaveLength(12);
    const inside = (x: number, y: number) => {
      for (let i = 0; i < planes.length; i += 3)
        if ((planes[i] ?? 0) * x + (planes[i + 1] ?? 0) * y + (planes[i + 2] ?? 0) < 0)
          return false;
      return true;
    };
    expect(inside(400, 540)).toBe(false);
    expect(inside(1400, 540)).toBe(true);
    // Inside an isolated compound its own box is already applied: nothing left to test.
    expect(layerPlanes(draw.transform, 1920, 1080, 12)).toEqual([]);
  });
});

describe("compounds per frame", () => {
  it("inline a compound whose opacity reaches one drawing member", () => {
    const timeline = timelineOf(project({ opacity: 0.5 }));
    const draws = drawsAt(timeline, s(0.5));
    expect(draws.map((d) => [d.layer, d.group ? "group" : "draw"])).toEqual([
      [0, "draw"],
      [2, "draw"],
    ]);
    expect(draws[0]?.transform.opacity).toBe(0.5);
  });

  it("isolate it when its opacity covers two overlapping members", () => {
    const timeline = timelineOf(project({ opacity: 0.5 }));
    const draws = drawsAt(timeline, s(1.5));
    expect(draws.map((d) => [d.layer, d.group ? "group" : "draw"])).toEqual([
      [0, "group"],
      [2, "draw"],
    ]);
    const group = draws[0]?.group;
    expect(group?.depth).toBe(0);
    expect(group?.members.map((m) => [m.layer, m.transform.opacity])).toEqual([
      [0, 1],
      [1, 1],
    ]);
    expect(draws[0]?.transform.opacity).toBe(0.5);
  });

  it("isolate it for a blend mode of its own, and inline it at the identity", () => {
    expect(drawsAt(timelineOf(project({})), s(1.5)).some((d) => d.group)).toBe(false);
    const p = project();
    (p.sequences[0]?.tracks[0]?.clips[0]?.components as unknown[]).push({
      type: "blend",
      mode: "multiply",
    });
    const draws = drawsAt(timelineOf(p), s(0.5));
    expect(draws[0]?.group?.members).toHaveLength(1);
  });
});

describe("the reference draws a compound isolated, unlike its layers inlined", () => {
  const W = 64;
  const H = 36;
  const base = testPattern(W, H);
  const overlay = testPattern(W, H, true);
  const nest = { outer: [1, 0, 0, 0, 1, 0, 0, 0, 1] as Mat3, size: [W, H], frame: [W, H] } as const;
  const box = { ...nest, planes: [1, 0, 0, -1, 0, W, 0, 1, 0, 0, -1, H] };
  const member = (image: typeof base, input: Parameters<typeof toTransform>[0]) => ({
    image,
    transform: { ...toTransform(input), nest: box },
  });
  const differs = (a: { data: Float32Array }, b: { data: Float32Array }) =>
    a.data.some((v, i) => Math.abs(v - (b.data[i] ?? 0)) > 1 / 255);

  it("opacity over two overlapping layers: one picture faded, not each layer", () => {
    const members = [member(overlay, { scale: 0.8 }), member(base, { x: 0.1, scale: 0.6 })];
    const group = referenceComposite(W, H, [
      { image: base, transform: toTransform({}) },
      {
        image: base,
        transform: { ...toTransform({ opacity: 0.5 }), nest: { ...box } },
        group: { layers: members, depth: 0 },
      },
    ]);
    const inlined = referenceComposite(W, H, [
      { image: base, transform: toTransform({}) },
      ...members.map((m) => ({ ...m, transform: { ...m.transform, opacity: 0.5 } })),
    ]);
    expect(differs(group, inlined)).toBe(true);
  });

  it("a nested multiply layer blends with the compound's layers only", () => {
    const members = [
      member(overlay, { scale: 0.5 }),
      member(base, { x: 0.2, scale: 0.7, blend: "multiply" }),
    ];
    const group = referenceComposite(W, H, [
      { image: overlay, transform: toTransform({}) },
      {
        image: base,
        transform: { ...toTransform({}), nest: { ...box } },
        group: { layers: members, depth: 0 },
      },
    ]);
    const inlined = referenceComposite(W, H, [
      { image: overlay, transform: toTransform({}) },
      ...members,
    ]);
    expect(differs(group, inlined)).toBe(true);
  });
});

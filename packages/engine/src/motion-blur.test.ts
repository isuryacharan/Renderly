// Motion blur (S5.6, decision 0039) in the engine: cuts carry it, draws take the placements of
// the frame's samples (fewer below full preview quality), and the CPU reference averages them.

import {
  flicksPerFrame,
  IDENTITY_TRANSFORM,
  motionOffsets,
  motionPlacements,
  type GraphClip,
  type SequenceGraph,
} from "@renderly/core";
import { describe, expect, it } from "vitest";
import { cutsFromGraph } from "./project";
import { referenceComposite, testPattern } from "./reference";
import { frameDraws, runDraw, toRuns, toTimeline, type Run } from "./timeline";

const S = 705_600_000;
const FRAME = flicksPerFrame([30, 1]);
const keys = {
  position: [
    { t: 0, v: [-0.4, 0], ease: "linear" as const },
    { t: S, v: [0.4, 0], ease: "linear" as const },
  ],
};

const clip = (motionBlur: boolean): GraphClip => ({
  clip: "a",
  media: "m",
  in: 0,
  out: 2 * S,
  start: 0,
  duration: 2 * S,
  transform: IDENTITY_TRANSFORM,
  keys,
  ...(motionBlur ? { motionBlur: true as const } : {}),
});

const graph = (motionBlur: boolean): SequenceGraph => ({
  sequence: "s",
  width: 320,
  height: 180,
  fps: [30, 1],
  background: { kind: "color", color: "#000000", blur: 0.5 },
  motionBlur: { shutter: 270, samples: 12 },
  duration: 2 * S,
  skipped: [],
  layers: [{ track: "v", kind: "video", muted: false, clips: [clip(motionBlur)] }],
});

const runOf = (motionBlur: boolean): Run => {
  const run = toRuns(cutsFromGraph(graph(motionBlur), () => 0))[0];
  if (!run) throw new Error("no run");
  return run;
};

describe("motion blur in the engine", () => {
  it("gives a cut with blur on the sequence's frame, shutter and samples", () => {
    expect(cutsFromGraph(graph(true), () => 0)[0]?.motionBlur).toEqual({
      frame: FRAME,
      shutter: 270,
      samples: 12,
    });
    expect(cutsFromGraph(graph(false), () => 0)[0]?.motionBlur).toBeUndefined();
  });

  it("draws a moving clip at core's placements, all of them for export", () => {
    const t = 10 * FRAME;
    const draw = runDraw(0, runOf(true), t);
    expect(draw.motion).toEqual(
      motionPlacements(IDENTITY_TRANSFORM, keys, t, motionOffsets(FRAME, 270, 12)),
    );
    expect(draw.motion).toHaveLength(12);
    // The frame's own transform is the unblurred one.
    expect(draw.transform).toEqual(runDraw(0, runOf(false), t).transform);
    expect(runDraw(0, runOf(false), t).motion).toBeUndefined();
  });

  it("takes fewer samples below full preview quality", () => {
    const t = 10 * FRAME;
    expect(runDraw(0, runOf(true), t, 0.5).motion).toHaveLength(6);
    expect(runDraw(0, runOf(true), t, 0.25).motion).toHaveLength(3);
    const timeline = toTimeline(cutsFromGraph(graph(true), () => 0));
    const run = timeline.runs[0] as Run;
    expect(frameDraws(timeline, [runDraw(0, run, t, 0.5)], t, 0.5)[0]?.motion).toHaveLength(6);
  });

  it("draws once where nothing moves the clip", () => {
    expect(runDraw(0, runOf(true), 1.5 * S).motion).toBeUndefined();
  });

  it("blurs a still clip that a camera with blur on moves past (decision 0043)", () => {
    const still: GraphClip = { ...clip(false), keys: {} };
    const filmed = (motionBlur: boolean): SequenceGraph => ({
      ...graph(false),
      layers: [
        {
          track: "v",
          kind: "video",
          muted: false,
          clips: [
            {
              ...still,
              cameras: [
                {
                  clip: "camera",
                  transform: IDENTITY_TRANSFORM,
                  keys,
                  clock: { from: 0, at: 0, rate: 1 },
                  start: 0,
                  end: S,
                  frame: [320, 180],
                  ...(motionBlur ? { motionBlur: true as const } : {}),
                },
              ],
            },
          ],
        },
      ],
    });
    const draw = (motionBlur: boolean, t: number) =>
      runDraw(0, toRuns(cutsFromGraph(filmed(motionBlur), () => 0))[0] as Run, t);
    expect(draw(true, 10 * FRAME).motion).toHaveLength(12);
    expect(draw(false, 10 * FRAME).motion).toBeUndefined();
    // Past the camera's end nothing moves it.
    expect(draw(true, 1.5 * S).motion).toBeUndefined();
  });

  it("averages the samples in the reference: one placement repeated is the plain picture", () => {
    const image = testPattern(32, 18);
    const transform = { ...IDENTITY_TRANSFORM, x: 0.1, scaleX: 0.6, scaleY: 0.6, rotation: 10 };
    const plain = referenceComposite(32, 18, [{ image, transform }]);
    const repeated = referenceComposite(32, 18, [
      { image, transform, motion: [transform, transform, transform, transform] },
    ]);
    expect(Array.from(repeated.data)).toEqual(Array.from(plain.data));
    // Two placements: each pixel is the mean of the two single pictures (no blend underneath).
    const left = { ...transform, x: -0.2 };
    const right = { ...transform, x: 0.2 };
    const a = referenceComposite(32, 18, [{ image, transform: left }], {
      kind: "color",
      color: "#000000",
      blur: 0.5,
    });
    const b = referenceComposite(32, 18, [{ image, transform: right }]);
    const both = referenceComposite(32, 18, [{ image, transform, motion: [left, right] }]);
    for (let o = 0; o < both.data.length; o++)
      expect(both.data[o]).toBeCloseTo(((a.data[o] ?? 0) + (b.data[o] ?? 0)) / 2, 6);
  });
});

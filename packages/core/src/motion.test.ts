// Motion blur on transforms (S5.6, decision 0039): sample times, placements, the graph's flag,
// the sequence settings command and the 18 → 19 upgrade.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import "./basic-commands";
import "./sequence-commands";
import {
  evaluateSequence,
  frameAt,
  graphHash,
  IDENTITY_TRANSFORM,
  placementAt,
  transformAt,
} from "./evaluate";
import type { Key } from "./keyframes";
import { layerMatrix } from "./matrix";
import { upgrade23to24 } from "./migrate";
import {
  MAX_MOTION_SAMPLES,
  motionBlurOn,
  motionMatrices,
  motionOffsets,
  motionPlacements,
  previewSamples,
} from "./motion";
import { CURRENT_VERSION, projectSchema, type Clip, type Project } from "./schema";
import { ProjectStore } from "./store";
import { flicksPerFrame, SUPPORTED_RATES } from "./time";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const SEQ = id("sq");
const AV = id("mav");
const FRAME = flicksPerFrame([30, 1]);

const linear = (t: number, v: number | number[]): Key => ({ t, v, ease: "linear" }) as Key;

function project(motionBlur: boolean, keyed = true): Project {
  const transform = {
    type: "transform",
    position: [0, 0],
    motionBlur,
    ...(keyed ? { keys: { position: [linear(0, [-0.5, 0]), linear(2 * SEC, [0.5, 0])] } } : {}),
  };
  const clip = (name: string, components: unknown[]): Clip =>
    ({
      id: id(`c${name}`),
      media: AV,
      start: 0,
      duration: 2 * SEC,
      in: 0,
      speed: 1,
      enabled: true,
      components,
    }) as Clip;
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Blur",
    revision: 0,
    media: [
      {
        id: AV,
        name: "av.mp4",
        link: "handle",
        path: "av.mp4",
        fingerprint: { size: 1, modified: 1, head: "x" },
        duration: 60 * SEC,
        video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" },
      },
    ],
    sequences: [
      {
        id: SEQ,
        name: "Main",
        width: 1920,
        height: 1080,
        fps: [30, 1],
        tracks: [
          {
            id: id("tv1"),
            kind: "video",
            name: "",
            locked: false,
            hidden: false,
            muted: false,
            magnetic: false,
            clips: [clip("a", [transform])],
          },
        ],
      },
    ],
  }) as Project;
}

describe("motionOffsets", () => {
  it("spreads whole flicks evenly over the shutter, centred on the frame", () => {
    const offsets = motionOffsets(FRAME, 180, 4);
    expect(offsets).toEqual([-4_410_000, -1_470_000, 1_470_000, 4_410_000]);
    expect(motionOffsets(FRAME, 360, 2)).toEqual([-FRAME / 4, FRAME / 4]);
  });

  it("is integers, symmetric and inside the shutter at every rate, angle and count", () => {
    for (const rate of SUPPORTED_RATES)
      for (const shutter of [1, 45, 90, 172, 180, 270, 360, 720])
        for (let n = 2; n <= MAX_MOTION_SAMPLES; n++) {
          const frame = flicksPerFrame(rate);
          const offsets = motionOffsets(frame, shutter, n);
          expect(offsets).toHaveLength(n);
          const open = (frame * shutter) / 360;
          for (let i = 0; i < n; i++) {
            const o = offsets[i] as number;
            expect(Number.isInteger(o)).toBe(true);
            expect(Math.abs(o)).toBeLessThanOrEqual(open / 2);
            expect(o).toBe(-(offsets[n - 1 - i] as number) || 0);
            if (i > 0) expect(o).toBeGreaterThanOrEqual(offsets[i - 1] as number);
          }
        }
  });

  it("takes at most the programs' 16 matrices", () => {
    expect(motionOffsets(FRAME, 180, 64)).toHaveLength(MAX_MOTION_SAMPLES);
  });
});

describe("previewSamples", () => {
  it("takes every sample at full quality and a share, at least 2, below", () => {
    expect([1, 0.5, 0.25].map((s) => previewSamples(8, s))).toEqual([8, 4, 2]);
    expect([1, 0.5, 0.25].map((s) => previewSamples(16, s))).toEqual([16, 8, 4]);
    expect([1, 0.5, 0.25].map((s) => previewSamples(3, s))).toEqual([3, 2, 2]);
    expect(previewSamples(2, 0.25)).toBe(2);
  });
});

describe("motionPlacements", () => {
  const keys = { position: [linear(0, [-0.5, 0]), linear(SEC, [0.5, 0])] };

  it("evaluates the keys at each sub-frame time, exactly as transformAt does", () => {
    const offsets = motionOffsets(FRAME, 180, 8);
    const t = 10 * FRAME;
    const placements = motionPlacements(IDENTITY_TRANSFORM, keys, t, offsets);
    expect(placements).toHaveLength(8);
    placements?.forEach((p, i) => {
      const at = transformAt(IDENTITY_TRANSFORM, keys, t + (offsets[i] as number));
      expect(p).toEqual(placementAt(IDENTITY_TRANSFORM, keys, t + (offsets[i] as number)));
      expect([p.x, p.y, p.scaleX, p.rotation]).toEqual([at.x, at.y, at.scaleX, at.rotation]);
    });
    // Linear movement: the samples are centred on the frame's own place.
    const xs = placements?.map((p) => p.x) ?? [];
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(mean).toBeCloseTo(transformAt(IDENTITY_TRANSFORM, keys, t).x, 12);
  });

  it("is null for a clip that does not move in this frame", () => {
    const offsets = motionOffsets(FRAME, 180, 8);
    expect(motionPlacements(IDENTITY_TRANSFORM, undefined, 0, offsets)).toBeNull();
    // Opacity keys do not move it.
    const fading = { opacity: [linear(0, 0), linear(SEC, 1)] };
    expect(motionPlacements(IDENTITY_TRANSFORM, fading, 10 * FRAME, offsets)).toBeNull();
    // Past the last key it holds still.
    expect(motionPlacements(IDENTITY_TRANSFORM, keys, 5 * SEC, offsets)).toBeNull();
    // One sample is no blur.
    expect(motionPlacements(IDENTITY_TRANSFORM, keys, 10 * FRAME, [0])).toBeNull();
  });

  it("follows a position keyed per axis (S5.3) and keys that loop past their end (S5.2)", () => {
    const offsets = motionOffsets(FRAME, 180, 8);
    const perAxis = { positionX: [linear(0, -0.5), linear(SEC, 0.5)] };
    const xs = motionPlacements(IDENTITY_TRANSFORM, perAxis, 10 * FRAME, offsets)?.map((p) => p.x);
    expect(new Set(xs).size).toBe(8);
    const looping = {
      position: [linear(0, [-0.5, 0]), { ...linear(SEC, [0.5, 0]), after: "loop" } as Key],
    };
    // Held keys are still past the last one (above); looping ones keep moving, so they blur.
    expect(
      motionPlacements(IDENTITY_TRANSFORM, looping, 5 * SEC + 10 * FRAME, offsets),
    ).not.toBeNull();
  });

  it("gives the same samples for the same time, however it is reached", () => {
    const offsets = motionOffsets(FRAME, 270, 16);
    const cold = motionPlacements(IDENTITY_TRANSFORM, keys, 17 * FRAME, offsets);
    for (let f = 0; f < 17; f++) motionPlacements(IDENTITY_TRANSFORM, keys, f * FRAME, offsets);
    expect(motionPlacements(IDENTITY_TRANSFORM, keys, 17 * FRAME, offsets)).toEqual(cold);
  });

  it("makes each placement's matrix through layerMatrix", () => {
    const placements = motionPlacements(
      IDENTITY_TRANSFORM,
      keys,
      10 * FRAME,
      motionOffsets(FRAME, 180, 4),
    );
    if (!placements) throw new Error("expected placements");
    expect(motionMatrices(placements, 1920, 1080)).toEqual(
      placements.map((p) => layerMatrix(p, 1920, 1080)),
    );
  });
});

describe("evaluateSequence and motion blur", () => {
  it("flags a moving clip with motion blur on, and carries the sequence's settings", () => {
    const graph = evaluateSequence(project(true), SEQ);
    expect(graph.motionBlur).toEqual({ shutter: 180, samples: 8 });
    expect(graph.layers[0]?.clips[0]?.motionBlur).toBe(true);
  });

  it("flags a clip whose position is keyed per axis (S5.3)", () => {
    const blurred = project(true);
    const transform = blurred.sequences[0]?.tracks[0]?.clips[0]?.components[0] as {
      keys?: Record<string, Key[]>;
      separated?: string[];
    };
    transform.keys = { "position.x": [linear(0, -0.5), linear(2 * SEC, 0.5)] };
    transform.separated = ["position"];
    expect(evaluateSequence(blurred, SEQ).layers[0]?.clips[0]?.motionBlur).toBe(true);
  });

  it("leaves a clip unflagged when blur is off or nothing moves it", () => {
    expect(evaluateSequence(project(false), SEQ).layers[0]?.clips[0]?.motionBlur).toBeUndefined();
    expect(
      evaluateSequence(project(true, false), SEQ).layers[0]?.clips[0]?.motionBlur,
    ).toBeUndefined();
  });

  it("changes the graph's and the frame's hash with the switch and the settings", () => {
    const off = evaluateSequence(project(false), SEQ);
    const on = evaluateSequence(project(true), SEQ);
    const wide = project(true);
    wide.sequences[0]!.motionBlur.shutter = 270;
    const wider = evaluateSequence(wide, SEQ);
    expect(new Set([graphHash(off), graphHash(on), graphHash(wider)]).size).toBe(3);
    const t = 3_000_000;
    expect(new Set([off, on, wider].map((g) => frameAt(g, t).hash)).size).toBe(3);
  });

  it("says whether any clip of the sequence has motion blur on", () => {
    expect(motionBlurOn(project(true).sequences[0]!)).toBe(true);
    expect(motionBlurOn(project(true, false).sequences[0]!)).toBe(true);
    expect(motionBlurOn(project(false).sequences[0]!)).toBe(false);
  });
});

describe("motion blur commands", () => {
  it("turns a clip's motion blur on in one undo step", () => {
    const store = new ProjectStore(project(false));
    const before = store.undoLabels.length;
    const result = store.dispatch({
      type: "component.setMany",
      payload: { clips: [id("ca")], component: "transform", field: "motionBlur", value: true },
    });
    expect(result.ok).toBe(true);
    expect(store.undoLabels.length).toBe(before + 1);
    expect(evaluateSequence(store.project, SEQ).layers[0]?.clips[0]?.motionBlur).toBe(true);
    store.undo();
    expect(evaluateSequence(store.project, SEQ).layers[0]?.clips[0]?.motionBlur).toBeUndefined();
  });

  it("sets the shutter and samples in one undo step, and refuses values out of range", () => {
    const store = new ProjectStore(project(true));
    const before = store.undoLabels.length;
    const result = store.dispatch({
      type: "sequence.set",
      payload: { sequence: SEQ, motionBlur: { shutter: 270, samples: 16 } },
    });
    expect(result.ok).toBe(true);
    expect(store.undoLabels.length).toBe(before + 1);
    expect(store.undoLabels.at(-1)).toBe("Change motion blur");
    expect(store.project.sequences[0]?.motionBlur).toEqual({ shutter: 270, samples: 16 });
    // A field left out keeps its value.
    store.dispatch({
      type: "sequence.set",
      payload: { sequence: SEQ, motionBlur: { samples: 4 } },
    });
    expect(store.project.sequences[0]?.motionBlur).toEqual({ shutter: 270, samples: 4 });
    for (const motionBlur of [{ shutter: 0 }, { shutter: 721 }, { samples: 1 }, { samples: 17 }]) {
      const refused = store.dispatch({
        type: "sequence.set",
        payload: { sequence: SEQ, motionBlur },
      });
      expect(refused.ok).toBe(false);
    }
    store.undo();
    store.undo();
    expect(store.project.sequences[0]?.motionBlur).toEqual({ shutter: 180, samples: 8 });
  });
});

describe("23 → 24", () => {
  const v23 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v23.project.json"),
    "utf8",
  );

  it("gives every sequence the default shutter and samples, without touching the input", () => {
    const document = JSON.parse(v23) as Record<string, unknown>;
    const before = JSON.stringify(document);
    const upgraded = upgrade23to24(document) as { sequences: Record<string, unknown>[] };
    expect(JSON.stringify(document)).toBe(before);
    expect(upgraded.sequences.length).toBeGreaterThan(0);
    for (const sequence of upgraded.sequences)
      expect(sequence["motionBlur"]).toEqual({ shutter: 180, samples: 8 });
  });

  it("keeps settings a sequence already has, and is pure on a document with no sequences", () => {
    const own = { sequences: [{ id: "x", motionBlur: { shutter: 90, samples: 4 } }] };
    expect(upgrade23to24(own)).toEqual(own);
    expect(upgrade23to24({ format: "renderly" })).toEqual({ format: "renderly" });
  });
});

import { describe, expect, it } from "vitest";
import "./basic-commands";
import "./keyframe-commands";
import "./timeline-commands";
import type { Command } from "./commands";
import { componentDefaults } from "./components";
import { DEFAULT_MASK_VALUES, evaluateSequence, frameAt } from "./evaluate";
import { CURRENT_VERSION, projectSchema, type Project } from "./schema";
import { ProjectStore } from "./store";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const s = (seconds: number) => Math.round(seconds * SEC);
const SEQ = id("sq");
const AV = id("mav");
const CLIP = id("ca");

function project(): Project {
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Masks",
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
        id: SEQ,
        name: "Main",
        width: 1920,
        height: 1080,
        fps: [30, 1],
        tracks: [
          {
            id: id("tv1"),
            kind: "video",
            clips: [{ id: CLIP, media: AV, start: 0, duration: s(4), in: 0 }],
          },
        ],
      },
    ],
  }) as Project;
}

function setup() {
  const store = new ProjectStore(project());
  const ok = (command: Command) => {
    const result = store.dispatch(command);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
  };
  const fails = (command: Command) => {
    const result = store.dispatch(command);
    expect(result.ok).toBe(false);
    return result.ok ? undefined : result.error;
  };
  const set = (component: string, field: string, value: unknown, time?: number) =>
    ({
      type: "component.setMany",
      payload: {
        clips: [CLIP],
        component,
        field,
        value,
        ...(time === undefined ? {} : { time }),
      },
    }) as Command;
  const shown = (t = 0) => {
    const graph = evaluateSequence(store.project, SEQ);
    const layer = frameAt(graph, t).layers[0];
    if (!layer) throw new Error("nothing shown");
    return layer.transform;
  };
  return { store, ok, fails, set, shown };
}

describe("mask and chromaKey components", () => {
  it("default to off: no shape, no key", () => {
    expect(componentDefaults("mask")["shape"]).toBe("none");
    expect(componentDefaults("chromaKey")["enabled"]).toBe(false);
    const { ok, set, shown } = setup();
    expect(shown().mask).toBeNull();
    expect(shown().key).toBeNull();
    // A component at its defaults still draws as before.
    ok(set("mask", "feather", 0.2));
    ok(set("chromaKey", "tolerance", 0.4));
    expect(shown().mask).toBeNull();
    expect(shown().key).toBeNull();
  });

  it("evaluate to the layer's mask and key once on", () => {
    const { ok, set, shown } = setup();
    ok(set("mask", "shape", "ellipse"));
    ok(set("mask", "position", [0.1, -0.2]));
    ok(set("mask", "size", [0.3, 0.6]));
    ok(set("mask", "invert", true));
    ok(set("chromaKey", "enabled", true));
    ok(set("chromaKey", "color", "#10e020"));
    expect(shown().mask).toEqual({
      ...DEFAULT_MASK_VALUES,
      shape: "ellipse",
      x: 0.1,
      y: -0.2,
      width: 0.3,
      height: 0.6,
      rotation: 0,
      feather: 0,
      expand: 0,
      radius: 0,
      invert: true,
    });
    expect(shown().key).toEqual({
      color: "#10e020",
      tolerance: 0.25,
      softness: 0.1,
      spill: 0.5,
      smoothing: 0,
    });
  });

  it("evaluate a circle (version 11) with its size as stored", () => {
    const { ok, set, shown } = setup();
    ok(set("mask", "shape", "circle"));
    ok(set("mask", "size", [0.4, 0.4]));
    expect(shown().mask).toMatchObject({ shape: "circle", width: 0.4, height: 0.4 });
  });

  it("refuse values outside their ranges and colours that are not #rrggbb", () => {
    const { fails, set } = setup();
    expect(fails(set("mask", "feather", 1.5))?.code).toBe("invalid-result");
    expect(fails(set("mask", "expand", -2))?.code).toBe("invalid-result");
    expect(fails(set("mask", "shape", "hexagon"))?.code).toBe("invalid-result");
    expect(fails(set("mask", "points", 2))?.code).toBe("invalid-result");
    expect(fails(set("mask", "strokeColor", "white"))?.code).toBe("invalid-result");
    expect(fails(set("mask", "shadowOffset", [0, 1.5]))?.code).toBe("invalid-result");
    expect(fails(set("chromaKey", "color", "green"))?.code).toBe("invalid-result");
    expect(fails(set("chromaKey", "spill", -0.1))?.code).toBe("invalid-result");
  });

  it("animate every number through keyframes, and clamp what keys overshoot", () => {
    const { ok, set, shown } = setup();
    ok(set("mask", "shape", "rectangle"));
    ok(set("chromaKey", "enabled", true));
    const key = (component: string, fields: string[], time: number) =>
      ({ type: "keyframe.add", payload: { clips: [CLIP], component, fields, time } }) as Command;
    ok(key("mask", ["position", "rotation", "feather"], 0));
    ok(key("chromaKey", ["tolerance"], 0));
    ok(set("mask", "position", [0.2, 0.1], s(2)));
    ok(set("mask", "rotation", 90, s(2)));
    ok(set("mask", "feather", 0.4, s(2)));
    ok(set("chromaKey", "tolerance", 0.8, s(2)));
    ok({
      type: "keyframe.ease",
      payload: {
        clips: [CLIP],
        component: "mask",
        fields: ["position", "rotation", "feather"],
        time: 0,
        preset: "linear",
      },
    });
    ok({
      type: "keyframe.ease",
      payload: {
        clips: [CLIP],
        component: "chromaKey",
        fields: ["tolerance"],
        time: 0,
        preset: "linear",
      },
    });
    const half = shown(s(1));
    expect(half.mask?.x).toBeCloseTo(0.1, 6);
    expect(half.mask?.y).toBeCloseTo(0.05, 6);
    expect(half.mask?.rotation).toBeCloseTo(45, 6);
    expect(half.mask?.feather).toBeCloseTo(0.2, 6);
    expect(half.key?.tolerance).toBeCloseTo(0.525, 6);
    expect(shown(s(3)).mask?.rotation).toBeCloseTo(90, 6);
  });

  it("reset turns them off again, keys and all", () => {
    const { ok, set, shown } = setup();
    ok(set("mask", "shape", "mirror"));
    ok(set("chromaKey", "enabled", true));
    ok({ type: "component.reset", payload: { clips: [CLIP], component: "mask" } });
    ok({ type: "component.reset", payload: { clips: [CLIP], component: "chromaKey" } });
    expect(shown().mask).toBeNull();
    expect(shown().key).toBeNull();
  });

  it("evaluate the shapes, stroke and shadow of version 18", () => {
    const { ok, set, shown } = setup();
    ok(set("mask", "shape", "star"));
    ok(set("mask", "points", 7));
    ok(set("mask", "inner", 0.3));
    ok(set("mask", "strokeWidth", 0.02));
    ok(set("mask", "strokeColor", "#ff8800"));
    ok(set("mask", "shadowOpacity", 0.6));
    ok(set("mask", "shadowOffset", [0.03, 0.05]));
    ok(set("mask", "shadowBlur", 0.04));
    expect(shown().mask).toMatchObject({
      shape: "star",
      points: 7,
      inner: 0.3,
      strokeWidth: 0.02,
      strokeColor: "#ff8800",
      shadowOpacity: 0.6,
      shadowX: 0.03,
      shadowY: 0.05,
      shadowBlur: 0.04,
    });
    ok(set("mask", "shape", "text"));
    ok(set("mask", "text", "HELLO"));
    ok(set("mask", "fontFamily", "Geist Mono"));
    ok(set("mask", "fontWeight", 400));
    expect(shown().mask).toMatchObject({
      shape: "text",
      text: "HELLO",
      font: { family: "Geist Mono", weight: 400, italic: false },
    });
    for (const shape of ["heart", "polygon"] as const) {
      ok(set("mask", "shape", shape));
      expect(shown().mask?.shape).toBe(shape);
    }
  });

  it("key the stroke, the shadow and a star's inner corners", () => {
    const { ok, set, shown } = setup();
    ok(set("mask", "shape", "star"));
    ok({
      type: "keyframe.add",
      payload: {
        clips: [CLIP],
        component: "mask",
        fields: ["inner", "strokeWidth", "shadowOpacity", "shadowOffset", "shadowBlur"],
        time: 0,
      },
    });
    ok(set("mask", "inner", 0.9, s(2)));
    ok(set("mask", "strokeWidth", 0.1, s(2)));
    ok(set("mask", "shadowOpacity", 1, s(2)));
    ok(set("mask", "shadowOffset", [0.2, -0.4], s(2)));
    ok(set("mask", "shadowBlur", 0.2, s(2)));
    const end = shown(s(2)).mask;
    expect(end?.inner).toBeCloseTo(0.9, 6);
    expect(end?.strokeWidth).toBeCloseTo(0.1, 6);
    expect(end?.shadowOpacity).toBeCloseTo(1, 6);
    expect(end?.shadowX).toBeCloseTo(0.2, 6);
    expect(end?.shadowY).toBeCloseTo(-0.4, 6);
    expect(end?.shadowBlur).toBeCloseTo(0.2, 6);
    const start = shown(0).mask;
    expect(start?.inner).toBeCloseTo(0.5, 6);
    expect(start?.shadowX).toBeCloseTo(0, 6);
    // Between the keys, somewhere between.
    const half = shown(s(1)).mask;
    expect(half?.strokeWidth).toBeGreaterThan(0);
    expect(half?.strokeWidth).toBeLessThan(0.1);
  });

  it("change the graph hash, so the engine is sent the edit", () => {
    const { ok, set, store } = setup();
    const before = frameAt(evaluateSequence(store.project, SEQ), 0).hash;
    ok(set("mask", "shape", "linear"));
    const masked = frameAt(evaluateSequence(store.project, SEQ), 0).hash;
    expect(masked).not.toBe(before);
    ok(set("chromaKey", "enabled", true));
    expect(frameAt(evaluateSequence(store.project, SEQ), 0).hash).not.toBe(masked);
  });
});

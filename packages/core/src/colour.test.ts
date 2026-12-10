import { describe, expect, it } from "vitest";
import "./basic-commands";
import "./colour-commands";
import "./keyframe-commands";
import "./timeline-commands";
import type { Command } from "./commands";
import { componentDefaults } from "./components";
import { evaluateSequence, frameAt } from "./evaluate";
import { CURRENT_VERSION, projectSchema, type Project } from "./schema";
import { ProjectStore } from "./store";
import { checkTimeline } from "./timeline";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const s = (seconds: number) => Math.round(seconds * SEC);
const SEQ = id("sq");
const V1 = id("tv1");
const FX = id("tfx");
const AV = id("mav");
const LUT = id("kt1");

function project(): Project {
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Colour",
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
            id: V1,
            kind: "video",
            clips: [{ id: id("ca"), media: AV, start: 0, duration: s(4), in: 0 }],
          },
          { id: FX, kind: "effect" },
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
    expect(checkTimeline(store.project)).toEqual([]);
  };
  const fails = (command: Command) => {
    const result = store.dispatch(command);
    expect(result.ok).toBe(false);
    return result.ok ? undefined : result.error;
  };
  return { store, ok, fails };
}

const lut = { id: LUT, name: "Teal", size: 33, file: "luts/teal.cube" };

describe("adjust and lut components", () => {
  it("default to no change; signed fields run -1 to 1, the others 0 to 1", () => {
    const adjust = componentDefaults("adjust");
    expect(Object.values(adjust).filter((v) => typeof v === "number")).toHaveLength(14);
    expect(Object.entries(adjust).every(([k, v]) => k === "type" || v === 0)).toBe(true);
    const { ok, fails } = setup();
    const set = (field: string, value: number) => ({
      type: "component.setMany" as const,
      payload: { clips: [id("ca")], component: "adjust", field, value },
    });
    ok(set("temperature", -1));
    ok(set("grain", 1));
    expect(fails(set("grain", -0.5))?.code).toBe("invalid-result");
    expect(fails(set("exposure", 1.5))?.code).toBe("invalid-result");
  });

  it("a lut component must name one of the project's LUTs", () => {
    const { ok, fails, store } = setup();
    const use = {
      type: "component.setMany" as const,
      payload: { clips: [id("ca")], component: "lut", field: "lut", value: LUT },
    };
    expect(fails(use)?.message).toMatch(/refers to no LUT/);
    ok({ type: "lut.add", payload: lut });
    ok(use);
    ok({
      type: "component.setMany",
      payload: { clips: [id("ca")], component: "lut", field: "intensity", value: 0.4 },
    });
    // In use: removing it is refused; once unused it goes, and undo brings it back.
    expect(fails({ type: "lut.remove", payload: { ids: [LUT] } })?.code).toBe("rejected");
    ok({ type: "component.reset", payload: { clips: [id("ca")], component: "lut" } });
    ok({ type: "lut.remove", payload: { ids: [LUT] } });
    expect(store.project.luts).toEqual([]);
    store.undo();
    expect(store.project.luts).toEqual([lut]);
    expect(fails({ type: "lut.add", payload: lut })?.code).toBe("rejected");
  });
});

describe("adjustment layers", () => {
  const adjustment = { id: id("cj"), start: s(1), duration: s(2) };

  it("go on effect tracks only, and media does not", () => {
    const { ok, fails } = setup();
    expect(fails({ type: "clip.add", payload: { track: V1, clips: [adjustment] } })?.code).toBe(
      "rejected",
    );
    expect(
      fails({
        type: "clip.add",
        payload: { track: FX, clips: [{ id: id("cm"), media: AV, start: 0, duration: s(1) }] },
      })?.code,
    ).toBe("rejected");
    ok({ type: "clip.add", payload: { track: FX, clips: [adjustment] } });
  });

  it("have no source: trims are not limited by one", () => {
    const { ok, store } = setup();
    ok({ type: "clip.add", payload: { track: FX, clips: [adjustment] } });
    ok({
      type: "clip.trim",
      payload: { clips: [adjustment.id], edge: "start", delta: -s(1) },
    });
    ok({ type: "clip.trim", payload: { clips: [adjustment.id], edge: "end", delta: s(100) } });
    const clip = store.project.sequences[0]?.tracks[1]?.clips[0];
    expect([clip?.start, clip?.duration]).toEqual([0, s(103)]);
    ok({ type: "clip.split", payload: { clips: [adjustment.id], t: s(50) } });
    expect(store.project.sequences[0]?.tracks[1]?.clips).toHaveLength(2);
  });

  it("the schema refuses an adjustment layer off an effect track", () => {
    const bad = JSON.parse(JSON.stringify(project())) as Project;
    bad.sequences[0]?.tracks[0]?.clips.push({
      id: id("cx"),
      start: s(5),
      duration: s(1),
      in: 0,
      speed: 1,
      enabled: true,
      components: [],
    });
    const result = projectSchema().safeParse(bad);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(/effect track/);
  });
});

describe("evaluating colour", () => {
  it("puts adjustment layers in the stack in track order, with their grade", () => {
    const { ok, store } = setup();
    ok({
      type: "clip.add",
      payload: { track: FX, clips: [{ id: id("cj"), start: s(1), duration: s(2) }] },
    });
    ok({
      type: "component.setMany",
      payload: { clips: [id("cj")], component: "adjust", field: "saturation", value: -1 },
    });
    ok({
      type: "component.setMany",
      payload: { clips: [id("ca")], component: "adjust", field: "exposure", value: 0.5 },
    });
    const graph = evaluateSequence(store.project, SEQ);
    expect(graph.layers.map((l) => l.kind)).toEqual(["video", "adjustment"]);
    expect(graph.layers[1]?.clips[0]?.transform.grade.saturation).toBe(-1);
    expect(graph.layers[0]?.clips[0]?.transform.grade.exposure).toBe(0.5);
    const at = frameAt(graph, s(1.5));
    expect(at.layers.map((l) => l.media)).toEqual([AV, ""]);
    expect(at.sources).toEqual([AV]);
    // Outside the adjustment clip only the picture shows.
    expect(frameAt(graph, s(3.5)).layers).toHaveLength(1);
  });

  it("animates keyed adjust fields and the LUT intensity", () => {
    const { ok, store } = setup();
    ok({ type: "lut.add", payload: lut });
    for (const [component, field, value] of [
      ["lut", "lut", LUT],
      ["adjust", "contrast", 0],
    ] as const)
      ok({
        type: "component.setMany",
        payload: { clips: [id("ca")], component, field, value },
      });
    ok({
      type: "keyframe.add",
      payload: { clips: [id("ca")], component: "adjust", fields: ["contrast"], time: 0 },
    });
    ok({
      type: "component.setMany",
      payload: { clips: [id("ca")], component: "adjust", field: "contrast", value: 1, time: s(2) },
    });
    ok({
      type: "keyframe.add",
      payload: { clips: [id("ca")], component: "lut", fields: ["intensity"], time: 0 },
    });
    ok({
      type: "component.setMany",
      payload: { clips: [id("ca")], component: "lut", field: "intensity", value: 0, time: s(2) },
    });
    const graph = evaluateSequence(store.project, SEQ);
    const half = frameAt(graph, s(1)).layers[0]?.transform;
    expect(half?.grade.contrast).toBeCloseTo(0.5, 2);
    expect(half?.lutIntensity).toBeCloseTo(0.5, 2);
    expect(half?.lut).toBe(LUT);
  });
});

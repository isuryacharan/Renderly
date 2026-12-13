// The `cutout` component (version 35, S11.1, decision 0059).

import { describe, expect, it } from "vitest";
import "./basic-commands";
import "./keyframe-commands";
import "./timeline-commands";
import type { Command } from "./commands";
import { componentDefaults } from "./components";
import { evaluateSequence, frameAt, graphHash } from "./evaluate";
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
    name: "Cut-outs",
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

describe("the cutout component", () => {
  it("is off by default, and changes nothing until it is on", () => {
    expect(componentDefaults("cutout")).toMatchObject({ enabled: false, background: "none" });
    const { ok, set, shown } = setup();
    ok(set("cutout", "edge", 0.2));
    expect(shown().cutout).toBeUndefined();
  });

  it("evaluates to the layer's cut-out once on, and the graph's hash says so", () => {
    const { store, ok, set, shown } = setup();
    const hash = () => graphHash(evaluateSequence(store.project, SEQ));
    const before = hash();
    ok(set("cutout", "enabled", true));
    expect(shown().cutout).toEqual({
      background: "none",
      color: "#ffffff",
      blur: 0.5,
      edge: 0,
      outlineWidth: 0,
      outlineColor: "#ffffff",
    });
    expect(hash()).not.toBe(before);
    ok(set("cutout", "background", "color"));
    ok(set("cutout", "color", "#102030"));
    ok(set("cutout", "outlineWidth", 0.01));
    expect(shown().cutout).toMatchObject({
      background: "color",
      color: "#102030",
      outlineWidth: 0.01,
    });
  });

  it("refuses values outside their ranges", () => {
    const { fails, set } = setup();
    expect(fails(set("cutout", "blur", 1.1))?.code).toBe("invalid-result");
    expect(fails(set("cutout", "edge", -2))?.code).toBe("invalid-result");
    expect(fails(set("cutout", "outlineWidth", 0.2))?.code).toBe("invalid-result");
    expect(fails(set("cutout", "background", "picture"))?.code).toBe("invalid-result");
    expect(fails(set("cutout", "outlineColor", "red"))?.code).toBe("invalid-result");
  });

  it("animates its numbers through keyframes, and a split keeps the motion", () => {
    const { store, ok, set, shown } = setup();
    ok(set("cutout", "enabled", true));
    ok({
      type: "keyframe.add",
      payload: { clips: [CLIP], component: "cutout", fields: ["blur", "edge"], time: 0 },
    });
    ok(set("cutout", "blur", 1, s(2)));
    ok(set("cutout", "edge", -0.4, s(2)));
    ok({
      type: "keyframe.ease",
      payload: {
        clips: [CLIP],
        component: "cutout",
        fields: ["blur", "edge"],
        time: 0,
        preset: "linear",
      },
    });
    expect(shown(s(1)).cutout?.blur).toBeCloseTo(0.75, 6);
    expect(shown(s(1)).cutout?.edge).toBeCloseTo(-0.2, 6);
    ok({
      type: "clip.split",
      payload: { clips: [CLIP], t: s(1) },
    });
    expect(store.project.sequences[0]?.tracks[0]?.clips).toHaveLength(2);
    expect(shown(s(1.5)).cutout?.blur).toBeCloseTo(0.875, 6);
  });

  it("is taken away by a reset", () => {
    const { ok, set, shown } = setup();
    ok(set("cutout", "enabled", true));
    ok({ type: "component.reset", payload: { clips: [CLIP], component: "cutout" } });
    expect(shown().cutout).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import "./basic-commands";
import "./colour-commands";
import "./keyframe-commands";
import "./timeline-commands";
import type { Command } from "./commands";
import { componentDefaults } from "./components";
import { curvePointsProblem, depthValues, isIdentityCurve } from "./colour-depth";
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

const A = id("ca");
const setMany = (component: string, field: string, value: number | number[], time?: number) => ({
  type: "component.setMany" as const,
  payload: { clips: [A], component, field, value, ...(time === undefined ? {} : { time }) },
});
const grade = (store: ProjectStore, t = 0) =>
  frameAt(evaluateSequence(store.project, SEQ), t).layers[0]?.transform.grade;

describe("curves (S6.1)", () => {
  it("default to the identity on all four channels, and change nothing", () => {
    expect(componentDefaults("curves")).toEqual({
      type: "curves",
      luma: [
        [0, 0],
        [1, 1],
      ],
      red: [
        [0, 0],
        [1, 1],
      ],
      green: [
        [0, 0],
        [1, 1],
      ],
      blue: [
        [0, 0],
        [1, 1],
      ],
    });
    expect(depthValues({ curves: {} })).toEqual({});
    expect(
      isIdentityCurve([
        [0, 0],
        [0.3, 0.3],
        [1, 1],
      ]),
    ).toBe(true);
    expect(
      isIdentityCurve([
        [0, 0],
        [0.3, 0.4],
        [1, 1],
      ]),
    ).toBe(false);
  });

  it("refuse points that are not a curve", () => {
    expect(curvePointsProblem([[0, 0]])).toMatch(/two points/);
    expect(
      curvePointsProblem([
        [0.1, 0],
        [1, 1],
      ]),
    ).toMatch(/start at x 0/);
    expect(
      curvePointsProblem([
        [0, 0],
        [0.9, 1],
      ]),
    ).toMatch(/end at x 1/);
    expect(
      curvePointsProblem([
        [0, 0],
        [0.5, 0.2],
        [0.5, 0.4],
        [1, 1],
      ]),
    ).toMatch(/after/);
    expect(curvePointsProblem(Array.from({ length: 33 }, (_, i) => [i / 32, 0]))).toMatch(/32/);
    const { fails } = setup();
    const set = (points: number[][]) => ({
      type: "curves.set" as const,
      payload: { clips: [A], channel: "red" as const, points: points as [number, number][] },
    });
    expect(
      fails(
        set([
          [0, 0],
          [0.5, 1.2],
          [1, 1],
        ]),
      )?.code,
    ).toBe("invalid-payload");
    expect(
      fails(
        set([
          [0, 0],
          [0.6, 0.5],
          [0.4, 0.5],
          [1, 1],
        ]),
      )?.code,
    ).toBe("invalid-payload");
  });

  it("curves.set changes one channel of several clips in one step, and undo removes it", () => {
    const { ok, store } = setup();
    const before = JSON.stringify(store.project.sequences);
    const points: [number, number][] = [
      [0, 0.1],
      [0.5, 0.7],
      [1, 0.9],
    ];
    ok({ type: "curves.set", payload: { clips: [A], channel: "green", points } });
    const curves = store.project.sequences[0]?.tracks[0]?.clips[0]?.components.find(
      (c) => (c as { type: string }).type === "curves",
    ) as unknown as Record<string, unknown>;
    expect(curves["green"]).toEqual(points);
    expect(curves["luma"]).toEqual([
      [0, 0],
      [1, 1],
    ]);
    expect(grade(store)?.curves?.green).toEqual(points);
    expect(grade(store)?.curves?.red).toEqual([
      [0, 0],
      [1, 1],
    ]);
    store.undo();
    expect(JSON.stringify(store.project.sequences)).toBe(before);
    expect(grade(store)?.curves).toBeUndefined();
  });

  it("a gesture of many previews is one undo step", () => {
    const { store } = setup();
    const gesture = store.beginGesture("curve drag", "curves.set");
    for (let i = 1; i < 20; i++)
      gesture.preview({
        clips: [A],
        channel: "luma",
        points: [
          [0, 0],
          [0.5, i / 20],
          [1, 1],
        ],
      });
    const result = gesture.commit({
      clips: [A],
      channel: "luma",
      points: [
        [0, 0],
        [0.5, 0.75],
        [1, 1],
      ],
    });
    expect(result.ok).toBe(true);
    expect(store.canUndo).toBe(true);
    expect(grade(store)?.curves?.luma).toEqual([
      [0, 0],
      [0.5, 0.75],
      [1, 1],
    ]);
    store.undo();
    expect(store.canUndo).toBe(false);
  });
});

describe("HSL bands (S6.2)", () => {
  it("default to nothing; values run -1 to 1 per band", () => {
    const hsl = componentDefaults("hsl");
    expect(Object.keys(hsl)).toEqual([
      "type",
      "red",
      "orange",
      "yellow",
      "green",
      "aqua",
      "blue",
      "purple",
      "magenta",
    ]);
    const { ok, fails, store } = setup();
    ok({
      ...setMany("hsl", "aqua", 0.5),
      payload: { ...setMany("hsl", "aqua", 0.5).payload, index: 1 },
    });
    expect(grade(store)?.hsl?.aqua).toEqual([0, 0.5, 0]);
    expect(grade(store)?.hsl?.red).toEqual([0, 0, 0]);
    expect(fails(setMany("hsl", "red", [0, 1.5, 0]))?.code).toBe("invalid-result");
  });

  it("animate as triples", () => {
    const { ok, store } = setup();
    ok({
      type: "keyframe.add",
      payload: { clips: [A], component: "hsl", fields: ["blue"], time: 0 },
    });
    ok(setMany("hsl", "blue", [1, -1, 0.5], s(2)));
    const half = grade(store, s(1))?.hsl?.blue ?? [];
    expect(half[0]).toBeCloseTo(0.5, 2);
    expect(half[1]).toBeCloseTo(-0.5, 2);
    expect(half[2]).toBeCloseTo(0.25, 2);
  });
});

describe("colour wheels (S6.3)", () => {
  it("default to the centre; a point outside the wheel is refused", () => {
    expect(componentDefaults("wheels")).toEqual({
      type: "wheels",
      lift: [0, 0, 0],
      gamma: [0, 0, 0],
      gain: [0, 0, 0],
      offset: [0, 0, 0],
    });
    const { ok, fails, store } = setup();
    ok(setMany("wheels", "gain", [0.6, 0.8, 0.2]));
    expect(grade(store)?.wheels?.gain).toEqual([0.6, 0.8, 0.2]);
    expect(grade(store)?.wheels?.lift).toEqual([0, 0, 0]);
    expect(fails(setMany("wheels", "lift", [0.8, 0.8, 0]))?.code).toBe("invalid-result");
    expect(fails(setMany("wheels", "lift", [0, 0, -1.2]))?.code).toBe("invalid-result");
  });

  it("animate inside the wheel, and reset removes them", () => {
    const { ok, store } = setup();
    ok({
      type: "keyframe.add",
      payload: { clips: [A], component: "wheels", fields: ["lift"], time: 0 },
    });
    ok(setMany("wheels", "lift", [-1, 0, 1], s(2)));
    const half = grade(store, s(1))?.wheels?.lift ?? [];
    expect(Math.hypot(half[0] ?? 0, half[1] ?? 0)).toBeLessThanOrEqual(1);
    expect(half[0]).toBeCloseTo(-0.5, 2);
    expect(half[2]).toBeCloseTo(0.5, 2);
    ok({ type: "component.reset", payload: { clips: [A], component: "wheels" } });
    expect(grade(store, s(1))?.wheels).toBeUndefined();
  });

  it("an older picture's grade has none of the version 21 parts (its frame hash is unchanged)", () => {
    const { store } = setup();
    expect(Object.keys(grade(store) ?? {})).toHaveLength(14);
  });
});

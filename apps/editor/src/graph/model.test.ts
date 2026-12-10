import { describe, expect, it } from "vitest";
import { createId, newProject, ProjectStore, valueAt, type Key } from "@renderly/core";
import {
  handleFromSpeedPoint,
  handleFromValuePoint,
  handlesOf,
  mirrored,
  speedAt,
  speedHandlePoint,
  valueHandlePoint,
} from "./model";

const SEC = 705_600_000;

/** A seeded random number from 0 to 1 (the editor has no property-test library). */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}
const between = (r: () => number, low: number, high: number) => low + (high - low) * r();

/** A store with one 6-second clip keyed by `keys` on its rotation, or its position pair. */
function store(field: "rotation" | "position", keys: Key[]) {
  const project = newProject("Graph");
  const sequence = project.sequences[0];
  if (!sequence) throw new Error("no sequence");
  const s = new ProjectStore(project);
  const media = createId();
  const track = createId();
  const clip = createId();
  const run = (command: { type: string; payload: unknown }) => {
    const result = s.dispatch(command);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
  };
  run({
    type: "media.import",
    payload: {
      items: [
        {
          id: media,
          name: "a.mp4",
          link: "copy",
          path: "media/a.mp4",
          fingerprint: { size: 1, modified: 0, head: "x" },
          duration: 60 * SEC,
          video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" },
        },
      ],
    },
  });
  run({ type: "track.add", payload: { sequence: sequence.id, id: track, kind: "video" } });
  run({
    type: "clip.add",
    payload: { track, clips: [{ id: clip, media, start: 0, duration: 6 * SEC }] },
  });
  for (const key of keys)
    run({
      type: "keyframe.add",
      payload: { clips: [clip], component: "transform", fields: [field], time: key.t },
    });
  for (const key of keys)
    run({
      type: "keyframe.set",
      payload: { clip, component: "transform", field, time: key.t, value: key.v, ease: key.ease },
    });
  const read = () =>
    (
      s.project.sequences[0]?.tracks[0]?.clips[0]?.components.find(
        (c) => (c as { type: string }).type === "transform",
      ) as { keys: Record<string, Key[]> }
    ).keys[field] as Key[];
  return { s, clip, read };
}

const ROTATION: Key[] = [
  { t: 0, v: 0, ease: "auto" },
  { t: 2 * SEC, v: 90, ease: "auto" },
  { t: 5 * SEC, v: -30, ease: "auto" },
];

describe("dragging a handle in the value graph", () => {
  it("puts the handle where it was dropped, as one undo step, and the curve follows it", () => {
    const r = random(7);
    let checked = 0;
    for (let run = 0; run < 200; run++) {
      {
        const i = Math.floor(r() * 3);
        const side = r() < 0.5 ? ("in" as const) : ("out" as const);
        const reach = between(r, -0.4, 1.4);
        const value = between(r, -200, 200);
        {
          const { s, clip, read } = store("rotation", ROTATION);
          const keys = read();
          const current = handlesOf(keys, i)[side];
          if (!current) continue;
          checked++;
          const key = keys[i] as Key;
          const T =
            side === "out" ? (keys[i + 1] as Key).t - key.t : key.t - (keys[i - 1] as Key).t;
          const point = { t: key.t + (side === "out" ? 1 : -1) * reach * T, v: value };
          const handle = handleFromValuePoint(keys, i, side, point, current);
          const steps = s.undoLabels.length;
          const result = s.dispatch({
            type: "keyframe.set",
            payload: {
              clip,
              component: "transform",
              field: "rotation",
              time: key.t,
              [side]: handle,
            },
          });
          expect(result.ok).toBe(true);
          expect(s.undoLabels.length).toBe(steps + 1);
          const after = read();
          const shown = handlesOf(after, i)[side] as [number, number];
          const at = valueHandlePoint(after, i, side, shown);
          // Within the span, the handle lands where it was dropped (time to a flick).
          const inside = reach >= 0 && reach <= 1;
          if (inside) {
            expect(Math.abs(at.t - point.t)).toBeLessThanOrEqual(1);
            expect(at.v).toBeCloseTo(point.v, 6);
          }
          // The curve the graph draws is the one the property evaluates.
          expect(valueAt(after, key.t)).toBeCloseTo(key.v as number, 9);
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});

describe("dragging a handle in the speed graph", () => {
  it("gives its key the speed it was dropped at, as one undo step", () => {
    const r = random(11);
    for (let run = 0; run < 200; run++) {
      {
        const i = Math.floor(r() * 2);
        const reach = between(r, 0.05, 1);
        const speed = between(r, -300, 300);
        {
          const { s, clip, read } = store("rotation", ROTATION);
          const keys = read();
          const current = handlesOf(keys, i).out as [number, number];
          const key = keys[i] as Key;
          const T = (keys[i + 1] as Key).t - key.t;
          const handle = handleFromSpeedPoint(
            keys,
            i,
            "out",
            { t: key.t + reach * T, v: speed },
            current,
            [1],
          );
          const steps = s.undoLabels.length;
          expect(
            s.dispatch({
              type: "keyframe.set",
              payload: {
                clip,
                component: "transform",
                field: "rotation",
                time: key.t,
                out: handle,
              },
            }).ok,
          ).toBe(true);
          expect(s.undoLabels.length).toBe(steps + 1);
          const after = read();
          const shown = handlesOf(after, i).out as [number, number];
          expect(speedHandlePoint(after, i, "out", shown, [1]).v).toBeCloseTo(speed, 4);
          // The evaluated motion leaves the key at that speed.
          expect(speedAt(after, key.t + 1, [1])).toBeCloseTo(speed, 2);
        }
      }
    }
  });

  it("a pair's speed is its velocity's length in display units", () => {
    const keys: Key[] = [
      { t: 0, v: [0, 0], ease: "linear" },
      { t: 2 * SEC, v: [0.5, 0.5], ease: "linear" },
    ];
    // 960 px across and 540 down in 2 s.
    expect(speedAt(keys, SEC, [1920, 1080])).toBeCloseTo(Math.hypot(960, 540) / 2, 6);
  });

  it("a mirrored handle gives the key the same speed on its other side", () => {
    const keys: Key[] = ROTATION.map((k) => ({ ...k }));
    const out: [number, number] = [SEC / 2, 0.5];
    const other = mirrored(keys, 1, "out", out, [1]) as [number, number];
    const speedOut = speedHandlePoint(keys, 1, "out", out, [1]).v;
    const speedIn = speedHandlePoint(keys, 1, "in", other, [1]).v;
    expect(speedIn).toBeCloseTo(speedOut, 6);
    expect(mirrored(keys, 0, "out", out, [1])).toBeNull();
  });
});

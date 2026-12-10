import fc from "fast-check";
import { describe, expect, it } from "vitest";
import "./basic-commands";
import "./keyframe-commands";
import "./media-commands";
import "./timeline-commands";
import { evaluateSequence, frameAt } from "./evaluate";
import { createId } from "./ids";
import { insertKey, mix, shiftKeys, valueAt, type Ease, type Key } from "./keyframes";
import { bezierPoint, hasCurvedPath, pathPoint, smoothPath, spanControls } from "./motion-path";
import { newProject } from "./new-project";
import { ProjectStore } from "./store";

const S = 705_600_000;

/**
 * Eases that keep progress inside each span (no overshoot): past its end a path runs straight on,
 * so an insert where an ease overshoots keeps the motion only approximately (decision 0038).
 */
const ease = fc.constantFrom<Ease>("linear", "bezier", "hold");
const coordinate = fc.double({ min: -2, max: 2, noNaN: true });
const tangent = fc.option(
  fc.tuple(
    fc.double({ min: -1, max: 1, noNaN: true }),
    fc.double({ min: -1, max: 1, noNaN: true }),
  ),
  { nil: undefined },
);
const handle = (sign: 1 | -1) =>
  fc
    .tuple(
      fc.double({ min: 0, max: 0.45, noNaN: true }),
      fc.double({ min: 0, max: 1, noNaN: true }),
    )
    .map(([dt, dp]) => [Math.round(sign * dt * S), sign * dp] as [number, number]);

/** A position's keys with spatial tangents, as stored. */
const pathKeys = fc
  .uniqueArray(fc.integer({ min: 0, max: 600 }), { minLength: 2, maxLength: 6 })
  .chain((frames) =>
    fc.tuple(
      ...frames
        .sort((a, b) => a - b)
        .map((frame) =>
          fc.record({
            t: fc.constant((frame * S) / 60),
            v: fc.tuple(coordinate, coordinate),
            ease,
            in: fc.option(handle(-1), { nil: undefined }),
            out: fc.option(handle(1), { nil: undefined }),
            pathIn: tangent,
            pathOut: tangent,
          }),
        ),
    ),
  )
  .map((keys) =>
    keys.map((k) => {
      const key: Key = { t: k.t, v: [...k.v], ease: k.ease };
      for (const side of ["in", "out", "pathIn", "pathOut"] as const) {
        const value = k[side];
        if (value) key[side] = [...value] as [number, number];
      }
      return key;
    }),
  );

const samples = (keys: readonly Key[]) => {
  const first = (keys[0]?.t ?? 0) - S / 2;
  const last = (keys[keys.length - 1]?.t ?? 0) + S / 2;
  return Array.from({ length: 241 }, (_, i) => Math.round(first + ((last - first) * i) / 240));
};

/**
 * Positions are shares of the frame (±2 here): 1e-5 of the frame is a hundredth of a pixel at 1080p.
 * An insert re-measures each half of the path with its own table, which differs from the whole
 * span's table by far less than this.
 */
const TOLERANCE = 1e-5;
const close = (a: readonly number[], b: readonly number[], tolerance = TOLERANCE) =>
  a.every((v, i) => Math.abs(v - (b[i] ?? NaN)) <= tolerance);

describe("motion paths", () => {
  it("a span without tangents moves in a straight line, bit for bit as before", () => {
    const keys: Key[] = [
      { t: 0, v: [0, 0], ease: "auto" },
      { t: S, v: [0.4, -0.2], ease: "linear" },
      { t: 3 * S, v: [-0.1, 0.3], ease: "linear" },
    ];
    expect(hasCurvedPath(keys)).toBe(false);
    for (const t of [0, S / 3, S, 1.7 * S, 3 * S])
      expect(valueAt(keys, t)).toEqual(
        t >= 3 * S
          ? [-0.1, 0.3]
          : valueAt(
              keys.map((k) => ({ ...k })),
              t,
            ),
      );
    expect(valueAt(keys, 2 * S)).toEqual(mix([0.4, -0.2], [-0.1, 0.3], 0.5));
  });

  it("passes through its keys and moves at an even speed along the curve under a linear ease", () => {
    const keys: Key[] = [
      { t: 0, v: [0, 0], ease: "linear", pathOut: [0.5, 0] },
      { t: S, v: [1, 1], ease: "linear", pathIn: [0, -0.5] },
    ];
    expect(valueAt(keys, 0)).toEqual([0, 0]);
    expect(valueAt(keys, S)).toEqual([1, 1]);
    // Equal times are equal distances along the path.
    const points = Array.from({ length: 41 }, (_, i) => valueAt(keys, (S * i) / 40) as number[]);
    const steps = points
      .slice(1)
      .map((p, i) => Math.hypot(p[0]! - points[i]![0]!, p[1]! - points[i]![1]!));
    const mean = steps.reduce((a, b) => a + b) / steps.length;
    for (const step of steps) expect(Math.abs(step - mean) / mean).toBeLessThan(0.002);
    // The curve is symmetric about y = x: half way is on that line.
    const half = valueAt(keys, S / 2) as number[];
    expect(half[0]).toBeCloseTo(1 - half[1]!, 9);
  });

  it("inserting a key on the path keeps the motion at every sampled time", () => {
    fc.assert(
      fc.property(pathKeys, fc.integer({ min: -60, max: 660 }), (keys, frame) => {
        const t = Math.round((frame * S) / 60);
        const after = insertKey(keys, t);
        for (const at of samples(keys))
          if (!close(valueAt(after, at) as number[], valueAt(keys, at) as number[])) return false;
        return true;
      }),
      { numRuns: 1500 },
    );
  });

  it("trimming the start of a clip keeps the path's motion", () => {
    fc.assert(
      fc.property(pathKeys, fc.integer({ min: 1, max: 600 }), (keys, frame) => {
        const by = Math.round((frame * S) / 60);
        const after = shiftKeys(keys, by);
        for (const at of samples(keys).filter((x) => x >= by))
          if (!close(valueAt(after, at - by) as number[], valueAt(keys, at) as number[]))
            return false;
        return true;
      }),
      { numRuns: 1000 },
    );
  });

  it("the inserted key splits the curve: both halves lie on the old curve", () => {
    const keys: Key[] = [
      { t: 0, v: [0, 0], ease: "linear", pathOut: [0.3, -0.4] },
      { t: 2 * S, v: [1, 0], ease: "linear", pathIn: [-0.2, -0.6] },
    ];
    const after = insertKey(keys, S);
    expect(after).toHaveLength(3);
    const [a, m, b] = after as [Key, Key, Key];
    const whole = spanControls(keys[0]!, keys[1]!);
    const onCurve = (point: readonly number[]) => {
      let best = Infinity;
      for (let i = 0; i <= 4000; i++) {
        const q = bezierPoint(whole, i / 4000);
        best = Math.min(best, Math.hypot(q[0] - point[0]!, q[1] - point[1]!));
      }
      return best;
    };
    for (const [from, to] of [
      [a, m],
      [m, b],
    ] as const)
      for (const p of [0.2, 0.5, 0.8]) expect(onCurve(pathPoint(from, to, p))).toBeLessThan(2e-4);
  });

  it("smooth tangents pass through every key, leaving the ends towards their neighbour", () => {
    const keys: Key[] = [
      { t: 0, v: [0, 0], ease: "linear" },
      { t: S, v: [0.5, 0.5], ease: "linear" },
      { t: 2 * S, v: [1, 0], ease: "linear" },
    ];
    const smooth = smoothPath(keys);
    expect(smooth[0]?.pathIn).toBeUndefined();
    expect(smooth[2]?.pathOut).toBeUndefined();
    // Through the middle key horizontally (its neighbours are level).
    expect(smooth[1]?.pathOut?.[1]).toBeCloseTo(0, 12);
    expect(smooth[1]?.pathIn?.[0]).toBeLessThan(0);
    for (const k of smooth) expect(valueAt(smooth, k.t)).toEqual(k.v);
    expect(hasCurvedPath(smooth)).toBe(true);
  });
});

/** A clip with a moving position on a 1920×1080 sequence. */
function moving(keys: Key[]) {
  const store = new ProjectStore(newProject("Path"));
  const sequence = store.project.sequences[0];
  if (!sequence) throw new Error("no sequence");
  const run = (command: { type: string; payload: unknown }) => {
    const result = store.dispatch(command);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
  };
  const media = createId();
  const track = createId();
  const id = createId();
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
          duration: 60 * S,
          video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" },
        },
      ],
    },
  });
  run({ type: "track.add", payload: { sequence: sequence.id, id: track, kind: "video" } });
  run({
    type: "clip.add",
    payload: { track, clips: [{ id, media, start: 0, duration: 4 * S }] },
  });
  for (const key of keys) {
    run({
      type: "keyframe.add",
      payload: { clips: [id], component: "transform", fields: ["position"], time: key.t },
    });
    run({
      type: "keyframe.set",
      payload: {
        clip: id,
        component: "transform",
        field: "position",
        time: key.t,
        value: key.v,
        ease: key.ease,
        ...(key.pathIn ? { pathIn: key.pathIn } : {}),
        ...(key.pathOut ? { pathOut: key.pathOut } : {}),
      },
    });
  }
  const at = (t: number) =>
    frameAt(evaluateSequence(store.project, sequence.id), t).layers[0]?.transform;
  const transform = () =>
    store.project.sequences[0]?.tracks[0]?.clips[0]?.components.find(
      (c) => (c as { type: string }).type === "transform",
    ) as { keys?: Record<string, Key[]>; autoOrient?: boolean } | undefined;
  return { store, run, id, at, transform };
}

describe("auto-orient", () => {
  it("adds the path's direction on screen to the rotation, measured in pixels", () => {
    const { run, id, at } = moving([
      { t: 0, v: [0, 0], ease: "linear" },
      { t: S, v: [0.1, 0.1], ease: "linear" },
      { t: 2 * S, v: [0.1, 0.3], ease: "linear" },
    ]);
    expect(at(S / 2)?.rotation).toBe(0);
    run({
      type: "transform.autoOrient",
      payload: { clips: [id], on: true },
    });
    run({
      type: "component.setMany",
      payload: { clips: [id], component: "transform", field: "rotation", value: 10 },
    });
    // Down and right by the same share of a 16:9 frame: 1080 / 1920 of 45 degrees' slope.
    const diagonal = (Math.atan2(0.1 * 1080, 0.1 * 1920) * 180) / Math.PI;
    expect(at(S / 2)?.rotation).toBeCloseTo(10 + diagonal, 9);
    // Straight down: 90 degrees clockwise.
    expect(at(1.5 * S)?.rotation).toBeCloseTo(100, 9);
    // Before the first key and after the last, the end spans' directions.
    expect(at(0)?.rotation).toBeCloseTo(10 + diagonal, 9);
    expect(at(3 * S)?.rotation).toBeCloseTo(100, 9);
  });

  it("follows a curved path's tangent and is still where an ease stops", () => {
    const { run, id, at } = moving([
      { t: 0, v: [0, 0], ease: "bezier", pathOut: [0.2, 0] },
      { t: 2 * S, v: [0.2, 0.2], ease: "bezier", pathIn: [0, -0.2] },
    ]);
    run({
      type: "transform.autoOrient",
      payload: { clips: [id], on: true },
    });
    // Leaves to the right, arrives going down, even though the ease is at rest at both keys.
    expect(at(0)?.rotation).toBeCloseTo(0, 9);
    expect(at(2 * S)?.rotation).toBeCloseTo(90, 9);
    const middle = at(S)?.rotation ?? NaN;
    expect(middle).toBeGreaterThan(10);
    expect(middle).toBeLessThan(80);
  });

  it("past keys that ping-pong (S5.2) it turns with the motion going back", () => {
    const { run, id, at } = moving([
      { t: 0, v: [0, 0], ease: "linear" },
      { t: S, v: [0.2, 0], ease: "linear" },
    ]);
    run({
      type: "keyframe.behaviour",
      payload: { clips: [id], component: "transform", fields: ["position"], after: "pingPong" },
    });
    run({ type: "transform.autoOrient", payload: { clips: [id], on: true } });
    expect(at(S / 2)?.rotation).toBeCloseTo(0, 6);
    // Going back to the left over the second second, right again over the third.
    expect(Math.abs(at(1.5 * S)?.rotation ?? NaN)).toBeCloseTo(180, 6);
    expect(at(2.5 * S)?.rotation).toBeCloseTo(0, 6);
  });
});

describe("path commands", () => {
  const straight: Key[] = [
    { t: 0, v: [0, 0], ease: "linear" },
    { t: S, v: [0.3, 0.2], ease: "linear" },
    { t: 3 * S, v: [-0.2, 0.1], ease: "linear" },
  ];

  it("keyframe.path smooths and straightens in one undo step each", () => {
    const { store, run, id, transform } = moving(straight);
    const before = JSON.stringify(transform()?.keys);
    run({
      type: "keyframe.path",
      payload: { clips: [id], component: "transform", field: "position", shape: "smooth" },
    });
    expect(hasCurvedPath(transform()?.keys?.["position"] ?? [])).toBe(true);
    store.undo();
    expect(JSON.stringify(transform()?.keys)).toBe(before);
    store.redo();
    run({
      type: "keyframe.path",
      payload: { clips: [id], component: "transform", field: "position", shape: "straight" },
    });
    expect(JSON.stringify(transform()?.keys)).toBe(before);
  });

  it("keyframe.set writes and removes a tangent, only on a pair's key", () => {
    const { store, run, id, transform } = moving(straight);
    run({
      type: "keyframe.set",
      payload: {
        clip: id,
        component: "transform",
        field: "position",
        time: S,
        pathOut: [0.1, -0.05],
        pathIn: [-0.1, 0.05],
      },
    });
    expect(transform()?.keys?.["position"]?.[1]?.pathOut).toEqual([0.1, -0.05]);
    run({
      type: "keyframe.set",
      payload: { clip: id, component: "transform", field: "position", time: S, pathOut: null },
    });
    expect(transform()?.keys?.["position"]?.[1]?.pathOut).toBeUndefined();
    run({
      type: "keyframe.add",
      payload: { clips: [id], component: "transform", fields: ["rotation"], time: 0 },
    });
    const refused = store.dispatch({
      type: "keyframe.set",
      payload: { clip: id, component: "transform", field: "rotation", time: 0, pathOut: [1, 1] },
    });
    expect(refused.ok).toBe(false);
  });

  it("a pair on a curved path is not separated until its path is straight", () => {
    const { store, run, id } = moving(straight);
    run({
      type: "keyframe.path",
      payload: { clips: [id], component: "transform", field: "position", shape: "smooth" },
    });
    const refused = store.dispatch({
      type: "keyframe.separate",
      payload: { clips: [id], component: "transform", field: "position", separated: true },
    });
    expect(refused.ok).toBe(false);
  });

  it("splitting a clip on its path keeps the motion of both halves", () => {
    const { store, run, id, at } = moving(straight);
    run({
      type: "keyframe.path",
      payload: { clips: [id], component: "transform", field: "position", shape: "smooth" },
    });
    const times = Array.from({ length: 61 }, (_, i) => Math.round((i * 4 * S) / 60));
    const before = times.map((t) => at(t));
    const track = store.project.sequences[0]?.tracks[0]?.id ?? "";
    run({ type: "clip.split", payload: { clips: [id], t: Math.round(1.37 * S) } });
    expect(store.project.sequences[0]?.tracks.find((t) => t.id === track)?.clips).toHaveLength(2);
    const evaluated = evaluateSequence(store.project, store.project.sequences[0]?.id ?? "");
    times.forEach((t, i) => {
      const layer = frameAt(evaluated, Math.min(t, 4 * S - 1)).layers[0]?.transform;
      const old = before[i];
      if (t >= 4 * S) return;
      expect(Math.abs((layer?.x ?? NaN) - (old?.x ?? NaN))).toBeLessThan(TOLERANCE);
      expect(Math.abs((layer?.y ?? NaN) - (old?.y ?? NaN))).toBeLessThan(TOLERANCE);
    });
  });
});

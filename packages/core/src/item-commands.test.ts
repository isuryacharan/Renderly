// S3.10: sticker clips (schema version 12), animation presets as keyframes, and easing curve
// presets on keyframes. Each command is one undo step.

import { describe, expect, it } from "vitest";
import "./basic-commands";
import "./editing-commands";
import "./effect-commands";
import "./item-commands";
import "./keyframe-commands";
import "./timeline-commands";
import type { Command } from "./commands";
import { evaluateSequence, frameAt, graphHash } from "./evaluate";
import { valueAt, type Key } from "./keyframes";
import { serialiseProject } from "./migrate";

/** The project as saved, without its revision (which counts edits, undos included). */
const saved = (p: Project) => serialiseProject({ ...p, revision: 0 });
import { CURRENT_VERSION, projectSchema, type Project } from "./schema";
import { ProjectStore } from "./store";
import { checkTimeline } from "./timeline";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const s = (seconds: number) => Math.round(seconds * SEC);
const FRAME = SEC / 30;
const SEQ = id("sq");
const V1 = id("tv1");
const V2 = id("tv2");
const A1 = id("ta1");
const FX = id("tfx");
const AV = id("mav");
const CA = id("ca");
const ST = id("st");
const AU = id("ad");
const HASH = "sha256-AAAA";
const STAR = { pack: "builtin.stickers", item: "star", version: "1.0.0" };
const HEART = { pack: "someone.hearts", item: "heart", version: "1.2.0", hash: HASH };

function project(): Project {
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Items",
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
        audio: { sampleRate: 48000, channels: 2, codec: "aac" },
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
            clips: [{ id: CA, media: AV, start: 0, duration: s(3), in: 0 }],
          },
          { id: V2, kind: "video", clips: [] },
          { id: A1, kind: "audio", clips: [] },
          { id: FX, kind: "effect", clips: [] },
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
  const clip = (clipId: string) =>
    store.project.sequences[0]?.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  const transform = (clipId: string) =>
    clip(clipId)?.components.find((c) => (c as { type: string }).type === "transform") as
      (Record<string, unknown> & { keys?: Record<string, Key[]> }) | undefined;
  return { store, ok, fails, clip, transform };
}

const addSticker = (extra: Record<string, unknown> = {}): Command => ({
  type: "sticker.add",
  payload: { track: V2, id: ST, start: s(1), duration: s(2), ...STAR, ...extra },
});

describe("sticker clips (schema version 12)", () => {
  it("sticker.add puts a sticker on a video track at half size, in one undo step", () => {
    const { store, ok, clip } = setup();
    const before = saved(store.project);
    ok(addSticker());
    expect(clip(ST)).toMatchObject({ sticker: STAR, start: s(1), duration: s(2), in: 0 });
    expect(clip(ST)?.components[0]).toMatchObject({ type: "transform", scale: [0.5, 0.5] });
    expect(store.project.packs).toEqual([]); // the app's own packs are never pinned
    store.undo();
    expect(saved(store.project)).toBe(before);
  });

  it("pins another pack with its hash, and refuses one without", () => {
    const { store, ok, fails } = setup();
    expect(fails(addSticker({ ...HEART, hash: undefined }))?.message).toMatch(/content hash/);
    ok(addSticker(HEART));
    expect(store.project.packs).toEqual([{ id: HEART.pack, version: HEART.version, hash: HASH }]);
  });

  it("goes on video tracks only", () => {
    const { fails } = setup();
    expect(fails(addSticker({ track: A1 }))?.message).toMatch(/video track/);
    expect(fails(addSticker({ track: FX }))?.message).toMatch(/video track/);
  });

  it("is refused by the schema off a video track or with an unpinned pack", () => {
    const base = project() as unknown as {
      sequences: { tracks: { clips: unknown[] }[] }[];
    };
    const sticker = { id: ST, sticker: STAR, start: 0, duration: s(1), in: 0 };
    const onFx = structuredClone(base);
    onFx.sequences[0]!.tracks[3]!.clips.push(sticker);
    expect(projectSchema().safeParse(onFx).success).toBe(false);
    const unpinned = structuredClone(base);
    unpinned.sequences[0]!.tracks[1]!.clips.push({ ...sticker, sticker: HEART });
    const result = projectSchema().safeParse(unpinned);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toMatch(/not in the project's packs/);
    const both = structuredClone(base);
    both.sequences[0]!.tracks[1]!.clips.push({ ...sticker, media: AV });
    expect(projectSchema().safeParse(both).success).toBe(false);
  });

  it("trims past any end (it has none), and a split continues its time", () => {
    const { ok, clip, store } = setup();
    ok(addSticker());
    ok({ type: "clip.trim", payload: { clips: [ST], edge: "end", delta: s(600) } });
    expect(clip(ST)?.duration).toBe(s(602));
    ok({ type: "clip.split", payload: { clips: [ST], t: s(2) } });
    const right = store.project.sequences[0]!.tracks[1]!.clips[1]!;
    expect(right.sticker).toEqual(STAR);
    expect(right.in).toBe(s(1));
    // Rejoined: the sticker plays on as one clip.
    ok({ type: "clip.join", payload: { clips: [ST] } });
    expect(store.project.sequences[0]!.tracks[1]!.clips).toHaveLength(1);
  });

  it("is a picture layer in the evaluated graph, showing its own time", () => {
    const { ok, store } = setup();
    ok(addSticker());
    const graph = evaluateSequence(store.project, SEQ);
    const layer = graph.layers[1]!;
    expect(layer.clips[0]).toMatchObject({
      clip: ST,
      media: "",
      sticker: "builtin.stickers/star@1.0.0",
    });
    const frame = frameAt(graph, s(1.5));
    expect(frame.layers[1]).toMatchObject({
      sticker: "builtin.stickers/star@1.0.0",
      sourceTime: s(0.5),
    });
    expect(frame.sources).toEqual([AV]); // nothing to decode for a sticker
    // Another time of an animated sticker is another picture; another item is another graph.
    expect(frameAt(graph, s(1.6)).hash).not.toBe(frame.hash);
    const before = graphHash(graph);
    ok({ type: "clip.delete", payload: { clips: [ST] } });
    ok(addSticker({ item: "pulse" }));
    expect(graphHash(evaluateSequence(store.project, SEQ))).not.toBe(before);
  });
});

// --- animation presets ---

const fadeIn = {
  kind: "in",
  duration: s(0.5),
  keys: {
    opacity: [
      { t: 0, v: 0, ease: "easeOut" },
      { t: 1, v: 1 },
    ],
  },
};
const zoomOut = {
  kind: "out",
  duration: s(0.5),
  keys: {
    scale: [
      { t: 0, v: 1 },
      { t: 1, v: 1.5 },
    ],
    position: [
      { t: 0, v: [0, 0] },
      { t: 1, v: [0.25, -0.1] },
    ],
  },
};

const animate = (preset: unknown, clips = [CA]): Command => ({
  type: "animation.apply",
  payload: { clips, name: "Test", preset },
});

/** y of a CSS-style cubic Bézier at x, by bisection (an independent check of the handles). */
function bezierY(x1: number, y1: number, x2: number, y2: number, x: number): number {
  const b = (a: number, c: number, u: number) =>
    3 * (1 - u) * (1 - u) * u * a + 3 * (1 - u) * u * u * c + u * u * u;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (b(x1, x2, mid) < x) lo = mid;
    else hi = mid;
  }
  return b(y1, y2, (lo + hi) / 2);
}

describe("animation.apply", () => {
  it("turns an in preset into ordinary keys over the clip's start, in one undo step", () => {
    const { store, ok, transform } = setup();
    const before = saved(store.project);
    ok(animate(fadeIn));
    const keys = transform(CA)?.keys?.["opacity"] as Key[];
    expect(keys.map((k) => [k.t, k.v])).toEqual([
      [0, 0],
      [s(0.5), 1],
    ]);
    // easeOut: the progress follows the curve [0, 0, 0.58, 1].
    for (const x of [0.25, 0.5, 0.75])
      expect(valueAt(keys, x * s(0.5)) as number).toBeCloseTo(bezierY(0, 0, 0.58, 1, x), 3);
    store.undo();
    expect(saved(store.project)).toBe(before);
  });

  it("is relative to the clip's own values, and an out preset keeps the in preset's keys", () => {
    const { ok, transform } = setup();
    ok({
      type: "component.setMany",
      payload: { clips: [CA], component: "transform", field: "scale", value: [0.5, 0.4] },
    });
    ok({
      type: "component.setMany",
      payload: { clips: [CA], component: "transform", field: "position", value: [0.1, 0] },
    });
    ok(animate(fadeIn));
    ok(animate(zoomOut));
    const keys = transform(CA)?.keys ?? {};
    expect((keys["opacity"] ?? []).map((k) => k.t)).toEqual([0, s(0.5)]);
    expect((keys["scale"] ?? []).map((k) => [k.t, k.v])).toEqual([
      [s(2.5), [0.5, 0.4]],
      [s(3), [0.75, 0.6000000000000001]],
    ]);
    expect((keys["position"] ?? []).map((k) => k.v)).toEqual([
      [0.1, 0],
      [0.35, -0.1],
    ]);
  });

  it("replaces its own span only, puts keys on frames and fits a short clip", () => {
    const { ok, transform } = setup();
    ok(
      animate({
        kind: "combo",
        keys: {
          rotation: [
            { t: 0, v: 0 },
            { t: 0.33, v: 10 },
            { t: 1, v: 0 },
          ],
        },
      }),
    );
    const rotation = transform(CA)?.keys?.["rotation"] as Key[];
    expect(rotation.every((k) => k.t % FRAME === 0)).toBe(true);
    expect(rotation.map((k) => k.t)).toEqual([0, 30 * FRAME, 90 * FRAME]);
    // An in preset longer than the clip runs over the whole clip.
    ok(animate({ ...fadeIn, duration: s(9) }));
    expect((transform(CA)?.keys?.["opacity"] as Key[]).map((k) => k.t)).toEqual([0, s(3)]);
  });

  it("refuses audio clips and presets that animate nothing", () => {
    const { ok, fails } = setup();
    ok({
      type: "clip.add",
      payload: { track: A1, clips: [{ id: AU, media: AV, start: 0, duration: s(1) }] },
    });
    expect(fails(animate(fadeIn, [AU]))?.message).toMatch(/picture clips/);
    expect(fails(animate({ kind: "in", keys: {} }))?.message).toMatch(/animates nothing/);
  });
});

describe("keyframe.ease with a curve preset", () => {
  it("shapes the span after the key by the Bézier, in one undo step", () => {
    const { store, ok, transform } = setup();
    ok({
      type: "keyframe.add",
      payload: { clips: [CA], component: "transform", fields: ["opacity"], time: 0 },
    });
    ok({
      type: "component.setMany",
      payload: { clips: [CA], component: "transform", field: "opacity", value: 0.2, time: s(1) },
    });
    ok({
      type: "keyframe.add",
      payload: { clips: [CA], component: "transform", fields: ["opacity"], time: s(1) },
    });
    ok({
      type: "component.setMany",
      payload: { clips: [CA], component: "transform", field: "opacity", value: 0.2, time: s(1) },
    });
    const before = saved(store.project);
    const curve = [0.34, 1.56, 0.64, 1] as const;
    ok({
      type: "keyframe.ease",
      payload: { clips: [CA], component: "transform", fields: ["opacity"], time: 0, bezier: curve },
    });
    const keys = transform(CA)?.keys?.["opacity"] as Key[];
    const [a, b] = [keys[0]!.v as number, keys[1]!.v as number];
    for (const x of [0.2, 0.5, 0.8])
      expect(valueAt(keys, x * s(1)) as number).toBeCloseTo(a + (b - a) * bezierY(...curve, x), 3);
    store.undo();
    expect(saved(store.project)).toBe(before);
  });

  it("needs a preset or a curve, not both, and refuses the last key", () => {
    const { ok, fails } = setup();
    ok({
      type: "keyframe.add",
      payload: { clips: [CA], component: "transform", fields: ["opacity"], time: 0 },
    });
    const ease = (extra: Record<string, unknown>): Command => ({
      type: "keyframe.ease",
      payload: { clips: [CA], component: "transform", fields: ["opacity"], time: 0, ...extra },
    });
    fails(ease({}));
    fails(ease({ preset: "linear", bezier: [0, 0, 1, 1] }));
    expect(fails(ease({ bezier: [0, 0, 1, 1] }))?.message).toMatch(/last keyframe/);
  });
});

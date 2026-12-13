// S12.1: generator clips (schema version 32): a picture made by a pack's generator item, on a
// video track, with no source. Each command is one undo step.

import { describe, expect, it } from "vitest";
import "./basic-commands";
import "./bake-command";
import "./editing-commands";
import "./effect-commands";
import "./generator-commands";
import "./keyframe-commands";
import "./link-commands";
import "./timeline-commands";
import type { Command } from "./commands";
import { evaluateSequence, frameAt, graphHash } from "./evaluate";
import { evaluateAudio } from "./evaluate-audio";
import { serialiseProject } from "./migrate";
import { newProject } from "./new-project";
import { projectSchema, type Project } from "./schema";
import { ProjectStore } from "./store";
import { checkTimeline, isAdjustment, isGenerator, isSourceless } from "./timeline";

const saved = (p: Project) => serialiseProject({ ...p, revision: 0 });
const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const s = (seconds: number) => Math.round(seconds * SEC);
const V1 = id("tv1");
const V2 = id("tv2");
const A1 = id("ta1");
const FX = id("tfx");
const G = id("g");
const HASH = "sha256-AAAA";
const NOISE = { pack: "builtin.generators", item: "noise", version: "1.0.0" };
const SKY = { pack: "someone.sky", item: "stars", version: "1.2.0", hash: HASH };

type Comp = Record<string, unknown> & { keys?: Record<string, { t: number; v: unknown }[]> };

function setup() {
  const base = JSON.parse(serialiseProject(newProject("Generators"))) as {
    sequences: { id: string; fps: number[]; tracks: unknown[] }[];
  };
  base.sequences[0]!.id = id("sq");
  base.sequences[0]!.fps = [30, 1];
  base.sequences[0]!.tracks = [
    { id: V1, kind: "video", clips: [] },
    { id: V2, kind: "video", clips: [] },
    { id: A1, kind: "audio", clips: [] },
    { id: FX, kind: "effect", clips: [] },
  ];
  const store = new ProjectStore(projectSchema().parse(base) as Project);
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
  const clips = (track = V2) =>
    store.project.sequences[0]!.tracks.find((t) => t.id === track)!.clips;
  const part = (clipId = G) =>
    clips()
      .find((c) => c.id === clipId)
      ?.components.find((c) => (c as Comp)["type"] === "generator") as Comp | undefined;
  const frame = (t: number) => frameAt(evaluateSequence(store.project, id("sq")), t);
  return { store, ok, fails, clips, part, frame };
}

const add = (extra: Record<string, unknown> = {}): Command => ({
  type: "generator.add",
  payload: { track: V2, id: G, start: s(1), duration: s(4), ...NOISE, ...extra },
});
const set = (param: string, value: unknown, extra: object = {}): Command => ({
  type: "effect.set",
  payload: { clips: [G], id: G, param, value, ...extra },
});

describe("generator clips (schema version 32)", () => {
  it("generator.add puts one on a video track, the frame's size, in one undo step", () => {
    const { store, ok, clips, part } = setup();
    const before = saved(store.project);
    ok(add({ params: { scale: 2 } }));
    const clip = clips()[0]!;
    expect(clip).toMatchObject({ start: s(1), duration: s(4), in: 0, speed: 1 });
    expect(clip.media ?? clip.sequence ?? clip.sticker).toBeUndefined();
    expect(part()).toMatchObject({ id: G, ...NOISE, params: { scale: 2 } });
    expect(Number.isInteger(part()?.["seed"])).toBe(true);
    expect([isGenerator(clip), isSourceless(clip), isAdjustment(clip)]).toEqual([
      true,
      false,
      false,
    ]);
    expect(store.project.packs).toEqual([]);
    store.undo();
    expect(saved(store.project)).toBe(before);
  });

  it("gives two clips different seeds, and takes a seed", () => {
    const { ok, part, fails } = setup();
    ok(add());
    ok(add({ id: id("h"), start: s(10) }));
    expect(part()?.["seed"]).not.toBe(part(id("h"))?.["seed"]);
    ok({ type: "generator.seed", payload: { clip: G, seed: 7 } });
    expect(part()?.["seed"]).toBe(7);
    fails({ type: "generator.seed", payload: { clip: G, seed: 1.5 } });
  });

  it("pins another pack with its hash, refuses one without, and drops it with its last clip", () => {
    const { store, ok, fails } = setup();
    expect(fails(add({ ...SKY, hash: undefined }))?.message).toMatch(/content hash/);
    ok(add(SKY));
    expect(store.project.packs).toEqual([{ id: SKY.pack, version: SKY.version, hash: HASH }]);
    // An effect of the same pack that goes does not take the generator's pin with it.
    ok({ type: "effect.add", payload: { clips: [G], id: id("e"), ...SKY, item: "blur" } });
    ok({ type: "effect.remove", payload: { clips: [G], id: id("e") } });
    expect(store.project.packs).toHaveLength(1);
  });

  it("goes on video tracks only, and the schema refuses one anywhere else", () => {
    const { store, fails, ok } = setup();
    expect(fails(add({ track: A1 }))?.message).toMatch(/video track/);
    expect(fails(add({ track: FX }))?.message).toMatch(/video track/);
    ok(add());
    type Doc = { sequences: { tracks: { clips: Record<string, unknown>[] }[] }[] };
    const broken = (change: (doc: Doc) => void) => {
      const doc = JSON.parse(serialiseProject(store.project)) as Doc;
      change(doc);
      return JSON.stringify(projectSchema().safeParse(doc).error?.issues ?? []);
    };
    const tracks = (doc: Doc) => doc.sequences[0]!.tracks;
    expect(broken(() => undefined)).toBe("[]");
    expect(
      broken((d) => {
        tracks(d)[3]!.clips = tracks(d)[1]!.clips;
        tracks(d)[1]!.clips = [];
      }),
    ).toMatch(/goes on a video track/);
    const parts = (d: Doc) => tracks(d)[1]!.clips[0]!["components"] as Comp[];
    expect(broken((d) => void parts(d).push({ ...parts(d).at(-1)!, id: id("x") }))).toMatch(
      /one generator/,
    );
    expect(broken((d) => void (parts(d).at(-1)!["pack"] = "someone.sky"))).toMatch(
      /not in the project's packs/,
    );
    expect(
      broken((d) => void (tracks(d)[1]!.clips[0]!["sticker"] = { ...NOISE, item: "star" })),
    ).toMatch(/no other source/);
  });

  it("keys a parameter, and reads it at clip time", () => {
    const { ok, part, frame, clips } = setup();
    ok(add({ params: { scale: 2 } }));
    ok({
      type: "keyframe.add",
      payload: { clips: [G], component: "generator", effect: G, fields: ["scale"], time: s(1) },
    });
    ok(set("scale", 6, { time: s(3) }));
    ok({
      type: "keyframe.ease",
      payload: {
        clips: [G],
        component: "generator",
        effect: G,
        fields: ["scale"],
        time: s(1),
        preset: "linear",
      },
    });
    expect(part()?.keys?.["scale"]?.map((k) => k.t)).toEqual([0, s(2)]);
    const at = (t: number) => frame(t).layers[0]!.generator!;
    expect(at(s(2)).params["scale"]).toBeCloseTo(4, 6);
    expect(at(s(2)).keys).toBeUndefined();
    expect(frame(s(2)).layers[0]!.sourceTime).toBe(s(1));
    expect(clips()[0]!.duration).toBe(s(4));
  });

  it("records a colour, sets a point's axis, and drives a parameter by an expression", () => {
    const { ok, part, frame } = setup();
    ok(add({ params: { color: "#ff0000", center: [0.5, 0.5], scale: 2 } }));
    ok(set("color", "#00ff00", { time: s(2), record: true }));
    expect(part()?.keys?.["color"]).toHaveLength(1);
    ok(set("center", 0.25, { index: 1 }));
    expect(part()?.["params"]).toMatchObject({ center: [0.5, 0.25] });
    ok({
      type: "expr.set",
      payload: {
        clip: G,
        component: "generator",
        effect: G,
        path: "params.scale",
        source: "value + time",
        links: {},
      },
    });
    expect(frame(s(3)).layers[0]!.generator!.params["scale"]).toBeCloseTo(4, 6);
  });

  it("splits, trims and speeds up with its picture's time and seed going on", () => {
    const { ok, clips, part, frame } = setup();
    ok(add());
    const before = [1.5, 3, 4.5].map((t) => frame(s(t)));
    ok({ type: "clip.split", payload: { clips: [G], t: s(3) } });
    const right = clips()[1]!;
    expect(right.in).toBe(s(2));
    expect(part(right.id)?.["seed"]).toBe(part()?.["seed"]);
    expect([1.5, 3, 4.5].map((t) => frame(s(t)).hash)).toEqual(before.map((f) => f.hash));
    ok({ type: "clip.join", payload: { clips: [G] } });
    expect(clips()).toHaveLength(1);
    ok({ type: "clip.trim", payload: { clips: [G], edge: "end", delta: s(1000) } });
    expect(clips()[0]!.duration).toBe(s(1004));
    ok({ type: "clip.speed", payload: { clips: [G], speed: 2 } });
    expect(frame(s(2)).layers[0]!.sourceTime).toBe(s(2));
  });

  it("is in the graph's hash, makes no sound, and cannot be pasted, set or removed as an effect", () => {
    const { store, ok, fails } = setup();
    ok(add({ params: { scale: 2 } }));
    const hash = () => graphHash(evaluateSequence(store.project, id("sq")));
    const first = hash();
    ok(set("scale", 3));
    const second = hash();
    expect(second).not.toBe(first);
    ok({ type: "generator.seed", payload: { clip: G, seed: 9 } });
    expect(hash()).not.toBe(second);
    expect(evaluateAudio(store.project, id("sq")).voices).toEqual([]);
    const component = { type: "generator", id: G, ...NOISE, seed: 1, params: {} };
    fails({ type: "clip.pasteAttributes", payload: { clips: [G], components: [component] } });
    fails({ type: "effect.remove", payload: { clips: [G], id: G } });
    fails({ type: "effect.move", payload: { clip: G, id: G, to: 0 } });
    fails({ type: "effect.set", payload: { clips: [G], id: G, enabled: false } });
    fails({
      type: "component.setMany",
      payload: { clips: [G], component: "generator", values: { seed: 2 } },
    });
  });

  it("copies and pastes as a clip of its own, and moves to a newer version of its pack", () => {
    const { store, ok, clips, part } = setup();
    ok(add({ ...SKY, params: { size: 3 } }));
    const copy = JSON.parse(JSON.stringify(clips()[0])) as Record<string, unknown>;
    ok({
      type: "clip.paste",
      payload: {
        mode: "overwrite",
        tracks: [{ track: V2, clips: [{ ...copy, id: id("k"), start: s(20) }] }],
      },
    });
    expect(part(id("k"))?.["params"]).toEqual({ size: 3 });
    ok({
      type: "effect.update",
      payload: { clip: G, id: G, version: "1.3.0", hash: "sha256-BBBB", params: { size: 4 } },
    });
    expect(part()).toMatchObject({ version: "1.3.0", params: { size: 4 } });
    expect(store.project.packs.map((p) => p.version)).toEqual(["1.2.0", "1.3.0"]);
  });
});

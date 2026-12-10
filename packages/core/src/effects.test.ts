import { describe, expect, it } from "vitest";
import "./basic-commands";
import "./editing-commands";
import "./effect-commands";
import "./keyframe-commands";
import "./timeline-commands";
import type { Command } from "./commands";
import { evaluateSequence, frameAt, transformAt } from "./evaluate";
import { migrate } from "./migrate";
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
const CA = id("ca");
const CB = id("cb");
const ADJ = id("cj");
const E1 = id("e1");
const E2 = id("e2");
const HASH = "sha256-AAAA";
const VHS = { pack: "example.retro-vhs", item: "retro-vhs", version: "1.0.0", hash: HASH };

function project(): Project {
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Effects",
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
            clips: [
              { id: CA, media: AV, start: 0, duration: s(4), in: 0 },
              { id: CB, media: AV, start: s(4), duration: s(4), in: s(4) },
            ],
          },
          { id: FX, kind: "effect", clips: [{ id: ADJ, start: 0, duration: s(2), in: 0 }] },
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
  const effects = (clipId: string) =>
    (clip(clipId)?.components ?? []).filter((c) => (c as { type: string }).type === "effect") as {
      id: string;
      enabled: boolean;
      params: Record<string, unknown>;
      keys?: Record<string, { t: number; v: unknown }[]>;
    }[];
  return { store, ok, fails, clip, effects };
}

const add = (clips: string[], effect = E1, extra: Record<string, unknown> = {}): Command => ({
  type: "effect.add",
  payload: { clips, id: effect, ...VHS, ...extra },
});

describe("effect component and commands", () => {
  it("adds an effect and pins its pack with the content hash", () => {
    const { store, ok, effects } = setup();
    ok(add([CA, ADJ], E1, { params: { intensity: 0.4 } }));
    expect(effects(CA)).toEqual([
      {
        type: "effect",
        id: E1,
        pack: VHS.pack,
        item: VHS.item,
        version: VHS.version,
        enabled: true,
        params: { intensity: 0.4 },
      },
    ]);
    expect(effects(ADJ)).toHaveLength(1);
    expect(store.project.packs).toContainEqual({ id: VHS.pack, version: "1.0.0", hash: HASH });
    // The same pack again does not list it twice; another copy of the same version is refused.
    ok(add([CA], E2));
    expect(store.project.packs.filter((p) => p.id === VHS.pack)).toHaveLength(1);
  });

  it("refuses a second copy of a pinned pack version, a missing hash and a repeated id", () => {
    const { ok, fails } = setup();
    ok(add([CA]));
    expect(fails(add([CB], E2, { hash: "sha256-BBBB" }))?.message).toMatch(/never changes/);
    const noHash = { ...VHS } as Record<string, unknown>;
    delete noHash["hash"];
    expect(
      fails({ type: "effect.add", payload: { clips: [CB], id: E2, ...noHash } })?.message,
    ).toMatch(/content hash/);
    expect(fails(add([CA]))?.message).toMatch(/already has an effect/);
  });

  it("the app's own packs need no hash and are never listed", () => {
    const { store, ok, effects } = setup();
    ok({
      type: "effect.add",
      payload: { clips: [CA], id: E1, pack: "builtin.test", item: "x", version: "1.0.0" },
    });
    expect(effects(CA)).toHaveLength(1);
    expect(store.project.packs.some((p) => p.id === "builtin.test")).toBe(false);
  });

  it("removes an effect, and the pack once nothing uses it", () => {
    const { store, ok, effects } = setup();
    ok(add([CA, CB]));
    ok({ type: "effect.remove", payload: { clips: [CA], id: E1 } });
    expect(effects(CA)).toHaveLength(0);
    expect(store.project.packs.some((p) => p.id === VHS.pack)).toBe(true);
    ok({ type: "effect.remove", payload: { clips: [CB], id: E1 } });
    expect(store.project.packs.some((p) => p.id === VHS.pack)).toBe(false);
    store.undo();
    expect(store.project.packs.some((p) => p.id === VHS.pack)).toBe(true);
  });

  it("sets parameters, points by element, and turns an effect off", () => {
    const { ok, fails, effects } = setup();
    ok(add([CA], E1, { params: { center: [0.5, 0.5] } }));
    ok({ type: "effect.set", payload: { clips: [CA], id: E1, param: "intensity", value: 0.9 } });
    ok({
      type: "effect.set",
      payload: { clips: [CA], id: E1, param: "center", index: 1, value: 0.25 },
    });
    ok({ type: "effect.set", payload: { clips: [CA], id: E1, enabled: false } });
    expect(effects(CA)[0]).toMatchObject({
      enabled: false,
      params: { intensity: 0.9, center: [0.5, 0.25] },
    });
    expect(
      fails({ type: "effect.set", payload: { clips: [CA], id: E2, param: "x", value: 1 } })?.code,
    ).toBe("not-found");
    // The generic component commands leave effects alone: they cannot tell several apart.
    expect(
      fails({
        type: "component.setMany",
        payload: { clips: [CA], component: "effect", field: "enabled", value: false },
      })?.message,
    ).toMatch(/effect commands/);
  });

  it("reorders effects, keeping the other components where they are", () => {
    const { ok, clip } = setup();
    ok({
      type: "component.setMany",
      payload: { clips: [CA], component: "transform", field: "opacity", value: 0.5 },
    });
    ok(add([CA], E1));
    ok(add([CA], E2));
    ok({ type: "effect.move", payload: { clip: CA, id: E2, to: 0 } });
    const order = clip(CA)?.components.map(
      (c) => (c as { type: string; id?: string }).id ?? (c as { type: string }).type,
    );
    expect(order).toEqual(["transform", E2, E1]);
  });

  it("keyframes a parameter through the keyframe commands, and evaluates it over time", () => {
    const { store, ok, fails, effects } = setup();
    ok(add([CA], E1, { params: { intensity: 0.2 } }));
    const key = (time: number): Command => ({
      type: "keyframe.add",
      payload: { clips: [CA], component: "effect", effect: E1, fields: ["intensity"], time },
    });
    ok(key(0));
    ok(key(s(2)));
    ok({
      type: "effect.set",
      payload: { clips: [CA], id: E1, param: "intensity", value: 1, time: s(2) },
    });
    expect(effects(CA)[0]?.keys?.["intensity"]?.map((k) => k.v)).toEqual([0.2, 1]);
    // Without the effect's id, effects cannot be keyed.
    expect(
      fails({
        type: "keyframe.add",
        payload: { clips: [CA], component: "effect", fields: ["intensity"], time: 0 },
      })?.message,
    ).toMatch(/by its id/);
    const graph = evaluateSequence(store.project, SEQ);
    const clip = graph.layers[0]?.clips[0];
    if (!clip) throw new Error("no clip");
    const use = clip.transform.effects[0];
    expect(use?.keys).toBeDefined();
    const at = (t: number) => transformAt(clip.transform, clip.keys, t).effects[0];
    expect(at(0)?.params["intensity"]).toBeCloseTo(0.2, 6);
    expect(at(s(2))?.params["intensity"]).toBeCloseTo(1, 6);
    const mid = at(s(1))?.params["intensity"] as number;
    expect(mid > 0.2 && mid < 1).toBe(true);
    expect(at(s(1))?.keys).toBeUndefined();
    // Removing the last keys leaves the value there.
    ok({
      type: "keyframe.remove",
      payload: { clips: [CA], component: "effect", effect: E1, fields: ["intensity"], time: 0 },
    });
    ok({
      type: "keyframe.remove",
      payload: {
        clips: [CA],
        component: "effect",
        effect: E1,
        fields: ["intensity"],
        time: s(2),
      },
    });
    expect(effects(CA)[0]?.params["intensity"]).toBe(1);
    expect(effects(CA)[0]?.keys).toBeUndefined();
  });

  it("keyframes a colour as its components and evaluates it back to a colour", () => {
    const { store, ok, effects } = setup();
    ok(add([CA], E1, { params: { tint: "#000000" } }));
    const fields = { clips: [CA], component: "effect", effect: E1, fields: ["tint"] };
    ok({ type: "keyframe.add", payload: { ...fields, time: 0 } });
    ok({ type: "keyframe.add", payload: { ...fields, time: s(2) } });
    // Typed at the second key: stored as the key's components.
    ok({
      type: "effect.set",
      payload: { clips: [CA], id: E1, param: "tint", value: "#ff8000", time: s(2) },
    });
    expect(effects(CA)[0]?.keys?.["tint"]?.map((k) => k.v)).toEqual([
      [0, 0, 0],
      [1, 128 / 255, 0],
    ]);
    ok({ type: "keyframe.ease", payload: { ...fields, time: 0, preset: "linear" } });
    const clip = evaluateSequence(store.project, SEQ).layers[0]?.clips[0];
    if (!clip) throw new Error("no clip");
    const at = (t: number) => transformAt(clip.transform, clip.keys, t).effects[0]?.params["tint"];
    expect(at(0)).toBe("#000000");
    expect(at(s(1))).toBe("#804000");
    expect(at(s(2))).toBe("#ff8000");
    // The last key going leaves the colour as "#rrggbb".
    ok({ type: "keyframe.remove", payload: { ...fields, time: 0 } });
    ok({ type: "keyframe.remove", payload: { ...fields, time: s(2) } });
    expect(effects(CA)[0]?.params["tint"]).toBe("#ff8000");
    expect(() => projectSchema().parse(store.project)).not.toThrow();
  });

  it("splitting a clip keeps the effect, its keys and its motion on both halves", () => {
    const { store, ok, effects } = setup();
    ok(add([CA], E1, { params: { intensity: 0 } }));
    for (const time of [0, s(4)])
      ok({
        type: "keyframe.add",
        payload: { clips: [CA], component: "effect", effect: E1, fields: ["intensity"], time },
      });
    ok({
      type: "effect.set",
      payload: { clips: [CA], id: E1, param: "intensity", value: 1, time: s(4) },
    });
    const before = evaluateSequence(store.project, SEQ);
    const valueBefore = (t: number) => {
      const layer = frameAt(before, t).layers.find((l) => l.layer === 0);
      return layer?.transform.effects[0]?.params["intensity"] as number;
    };
    ok({ type: "clip.split", payload: { clips: [CA], t: s(1.5) } });
    const after = evaluateSequence(store.project, SEQ);
    const valueAfter = (t: number) => {
      const layer = frameAt(after, t).layers.find((l) => l.layer === 0);
      return layer?.transform.effects[0]?.params["intensity"] as number;
    };
    for (const t of [s(0.5), s(1.4), s(1.6), s(3)])
      expect(valueAfter(t)).toBeCloseTo(valueBefore(t), 6);
    const halves = store.project.sequences[0]?.tracks[0]?.clips ?? [];
    expect(halves.filter((c) => effects(c.id).length === 1).length).toBeGreaterThanOrEqual(2);
  });

  it("evaluates enabled effects in order, with a seed from the ids and the sequence rate", () => {
    const { store, ok } = setup();
    ok(add([CA], E1));
    ok(add([CA], E2));
    ok({ type: "effect.set", payload: { clips: [CA], id: E1, enabled: false } });
    const graph = evaluateSequence(store.project, SEQ);
    const effects = graph.layers[0]?.clips[0]?.transform.effects ?? [];
    expect(effects.map((e) => e.id)).toEqual([E2]);
    expect(effects[0]).toMatchObject({ ...VHS, rate: [30, 1] });
    expect(Number.isInteger(effects[0]?.seed)).toBe(true);
    expect(effects[0]?.seed).toBe(
      evaluateSequence(store.project, SEQ).layers[0]?.clips[0]?.transform.effects[0]?.seed,
    );
    // Effects animate with the clip's time: the frame hash changes with it.
    expect(frameAt(graph, s(1)).hash).not.toBe(frameAt(graph, s(2)).hash);
    // Adjustment layers carry effects too.
    ok(add([ADJ], id("e3")));
    expect(
      evaluateSequence(store.project, SEQ).layers[1]?.clips[0]?.transform.effects,
    ).toHaveLength(1);
  });

  it("pastes effects as a whole, replacing the clip's own", () => {
    const { ok, effects, clip } = setup();
    ok(add([CA], E1));
    ok(add([CA], E2));
    ok(add([CB], id("e9")));
    const copied = (clip(CA)?.components ?? []).filter(
      (c) => (c as { type: string }).type === "effect",
    );
    ok({ type: "clip.pasteAttributes", payload: { clips: [CB], components: copied } });
    expect(effects(CB).map((e) => e.id)).toEqual([E1, E2]);
  });

  it("refuses a project whose effect names a pack it does not list, or repeats an effect id", () => {
    const document = JSON.parse(JSON.stringify(project())) as Project;
    const clip = document.sequences[0]?.tracks[0]?.clips[0];
    if (!clip) throw new Error("no clip");
    const effect = { pack: VHS.pack, item: VHS.item, version: VHS.version };
    clip.components.push({ type: "effect", id: E1, ...effect, enabled: true, params: {} } as never);
    const missing = migrate(document);
    expect(missing.ok).toBe(false);
    if (!missing.ok && missing.reason === "invalid")
      expect(missing.problems[0]?.message).toMatch(/not in the project's packs/);
    document.packs.push({ id: VHS.pack, version: VHS.version, hash: HASH });
    expect(migrate(document).ok).toBe(true);
    clip.components.push({ ...(clip.components[0] as object) } as never);
    const repeated = migrate(document);
    expect(repeated.ok).toBe(false);
  });
});

describe("effect.update (S3.5): update this clip", () => {
  const HASH2 = "sha256-BBBB";
  const update = (extra: Record<string, unknown> = {}): Command => ({
    type: "effect.update",
    payload: { clip: CA, id: E1, version: "1.1.0", hash: HASH2, ...extra },
  });

  it("moves one clip to the new version, pins it, and is one undo step", () => {
    const { store, ok, effects } = setup();
    ok(add([CA, CB], E1, { params: { intensity: 0.4, tracking: 0.1 } }));
    ok({
      type: "keyframe.add",
      payload: { clips: [CA], component: "effect", effect: E1, fields: ["intensity"], time: 0 },
    });
    const snapshot = () => JSON.stringify({ ...store.project, revision: 0 });
    const before = snapshot();
    const steps = store.undoLabels.length;
    const keys = { intensity: [{ t: 0, v: 0.4, ease: "auto" }] };
    ok(update({ params: { intensity: 0.4 }, keys }));
    expect(store.undoLabels.length).toBe(steps + 1);
    expect(effects(CA)[0]).toMatchObject({ version: "1.1.0", params: { intensity: 0.4 }, keys });
    // The other clip keeps the old version: nothing changes unless asked.
    expect(effects(CB)[0]).toMatchObject({ version: "1.0.0", params: { intensity: 0.4 } });
    expect(store.project.packs.filter((p) => p.id === VHS.pack)).toEqual([
      { id: VHS.pack, version: "1.0.0", hash: HASH },
      { id: VHS.pack, version: "1.1.0", hash: HASH2 },
    ]);
    store.undo();
    expect(snapshot()).toBe(before);
  });

  it("drops the old pin once no clip uses it, and no keys leaves none", () => {
    const { store, ok, effects } = setup();
    ok(add([CA], E1, { params: { intensity: 0.5 } }));
    ok({
      type: "keyframe.add",
      payload: { clips: [CA], component: "effect", effect: E1, fields: ["intensity"], time: 0 },
    });
    ok(update());
    expect(store.project.packs.filter((p) => p.id === VHS.pack)).toEqual([
      { id: VHS.pack, version: "1.1.0", hash: HASH2 },
    ]);
    expect(effects(CA)[0]?.keys).toBeUndefined();
    expect(effects(CA)[0]?.params).toEqual({});
  });

  it("refuses the same version, another copy of a pinned version and the app's own packs", () => {
    const { ok, fails } = setup();
    ok(add([CA], E1));
    expect(fails(update({ version: "1.0.0", hash: HASH }))?.message).toMatch(/already uses/);
    ok(add([CB], E2, { version: "1.1.0", hash: HASH2 }));
    expect(fails(update({ hash: "sha256-CCCC" }))?.message).toMatch(/never changes/);
    ok({
      type: "effect.add",
      payload: { clips: [CB], id: id("e3"), pack: "builtin.x", item: "x", version: "1.0.0" },
    });
    expect(
      fails({
        type: "effect.update",
        payload: { clip: CB, id: id("e3"), version: "1.1.0", hash: HASH2 },
      })?.message,
    ).toMatch(/app's own/);
    expect(fails(update({ id: id("e9") }))?.code).toBe("not-found");
  });
});

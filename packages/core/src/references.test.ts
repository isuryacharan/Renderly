import fc from "fast-check";
import { describe, expect, it } from "vitest";
import "./timeline-commands";
import "./editing-commands";
import "./basic-commands";
import "./reference-commands";
import type { Command } from "./commands";
import { evaluateSequence, frameAt, type FrameGraph } from "./evaluate";
import { evaluateAudio } from "./evaluate-audio";
import { applyMatrix, layerMatrix } from "./matrix";
import { serialiseProject } from "./migrate";
import { remapReferences } from "./references";
import { upgradedMaskId } from "./migrate";
import { CURRENT_VERSION, projectSchema, type Clip, type Project, type Track } from "./schema";
import { ProjectStore } from "./store";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const FRAME = SEC / 30;
const SEQ = id("sq");
const AV = id("mav");
const W = 1920;
const H = 1080;

type Transform = Record<string, unknown>;

const clip = (name: string, start: number, duration: number, transform?: Transform): Clip =>
  ({
    id: id(`c${name}`),
    media: AV,
    start: start * FRAME,
    duration: duration * FRAME,
    in: 0,
    speed: 1,
    enabled: true,
    components: transform ? [{ type: "transform", ...transform }] : [],
  }) as Clip;

const nullClip = (name: string, start: number, duration: number, transform: Transform = {}) =>
  ({
    id: id(`c${name}`),
    start: start * FRAME,
    duration: duration * FRAME,
    in: 0,
    speed: 1,
    enabled: true,
    components: [{ type: "transform", ...transform }, { type: "null" }],
  }) as Clip;

const track = (name: string, kind: Track["kind"], clips: Clip[]) => ({
  id: id(`t${name}`),
  kind,
  name: "",
  locked: false,
  hidden: false,
  muted: false,
  magnetic: false,
  clips,
});

function project(tracks: ReturnType<typeof track>[]): unknown {
  return {
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "References",
    revision: 0,
    media: [
      {
        id: AV,
        name: "a.mp4",
        link: "handle",
        path: "a.mp4",
        fingerprint: { size: 1, modified: 1, head: "x" },
        duration: 600 * SEC,
        video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" },
      },
    ],
    sequences: [{ id: SEQ, name: "Main", width: W, height: H, fps: [30, 1], tracks }],
  };
}

const parse = (tracks: ReturnType<typeof track>[]) => projectSchema().safeParse(project(tracks));
const valid = (tracks: ReturnType<typeof track>[]) =>
  projectSchema().parse(project(tracks)) as Project;
const issues = (tracks: ReturnType<typeof track>[]) => {
  const result = parse(tracks);
  return result.success ? [] : result.error.issues.map((i) => i.message);
};

const store = (p: Project) => new ProjectStore(p);
const ok = (s: ProjectStore, command: Command) => {
  const result = s.dispatch(command);
  if (!result.ok) throw new Error(JSON.stringify(result.error));
};
const fails = (s: ProjectStore, command: Command) => {
  const before = s.project;
  const result = s.dispatch(command);
  expect(result.ok).toBe(false);
  expect(s.project).toBe(before);
  return result.ok ? "" : result.error.message;
};

const clipIn = (p: Project, name: string) =>
  p.sequences[0]?.tracks.flatMap((t) => t.clips).find((c) => c.id === id(`c${name}`));
const transformOf = (c: Clip | undefined) =>
  c?.components.find((k) => (k as { type: string }).type === "transform") as Transform | undefined;

interface LayerPicture {
  matte: { channel: string; invert: boolean; picture: LayerPicture | string } | null;
  matteSource: boolean;
  layer: number;
  media: string;
  sourceTime: number;
  opacity: number;
  corners: number[][];
}

/** One layer's picture at the frame: its corners, its source, and its matte's own picture. */
function layerPicture(frame: FrameGraph, l: FrameGraph["layers"][number]): LayerPicture {
  const m = layerMatrix(l.transform, W, H);
  // A matte is its source's picture at the time, found by the source's clip (S7.5).
  const source = l.matte && frame.layers.find((s) => s.clip === l.matte?.source);
  return {
    matte: l.matte
      ? {
          channel: l.matte.channel,
          invert: l.matte.invert,
          picture: l.matte.empty ? "empty" : source ? layerPicture(frame, source) : "missing",
        }
      : null,
    matteSource: l.matteSource ?? false,
    layer: l.layer,
    media: l.media,
    sourceTime: l.sourceTime,
    opacity: l.transform.opacity,
    corners: [
      [0, 0],
      [W, 0],
      [0, H],
    ].map(([x, y]) =>
      applyMatrix(m, x as number, y as number).map((v) => Math.round(v * 1e4) / 1e4),
    ),
  };
}

/**
 * Where every drawn layer's corners land at `t`, with its picture (a frame, compared exactly).
 * Matte sources are not drawn themselves, nor is a clip whose matte is empty and not inverted.
 */
const picture = (frame: FrameGraph) =>
  frame.layers
    .filter((l) => !l.matteSource && !(l.matte?.empty && !l.matte.invert))
    .map((l) => layerPicture(frame, l));
const pictures = (p: Project, frames: number) => {
  const graph = evaluateSequence(p, SEQ);
  return Array.from({ length: frames }, (_, f) => picture(frameAt(graph, f * FRAME)));
};

describe("parents in the whole-project check", () => {
  it("refuses references that do not resolve, cycles and roles that cannot take part", () => {
    expect(issues([track("v1", "video", [clip("a", 0, 30, { parent: id("cz") })])])).toEqual([
      "refers to no clip of this sequence",
    ]);
    expect(issues([track("v1", "video", [clip("a", 0, 30, { parent: id("ca") })])])).toEqual([
      "names the clip itself",
    ]);
    const cycle = issues([
      track("v1", "video", [clip("a", 0, 30, { parent: id("cb") })]),
      track("v2", "video", [clip("b", 0, 30, { parent: id("ca") })]),
    ]);
    expect(cycle).toHaveLength(2);
    expect(cycle[0]).toMatch(/cycle of parents/);
    // An adjustment layer neither has nor is a parent; a null is both.
    expect(
      issues([
        track("v1", "video", [clip("a", 0, 30, { parent: id("cj") })]),
        track("e1", "effect", [{ ...nullClip("j", 0, 30), components: [] }]),
      ]),
    ).toEqual(["names a clip that cannot be a parent"]);
    expect(
      issues([
        track("v1", "video", [clip("a", 0, 30, { parent: id("cn") })]),
        track("e1", "effect", [nullClip("n", 0, 30)]),
      ]),
    ).toEqual([]);
  });

  it("refuses a chain deeper than 16 and a null that holds anything that draws", () => {
    const chain = (n: number) =>
      track(
        "v1",
        "video",
        Array.from({ length: n }, (_, i) =>
          clip(`k${i}z`, i * 2, 1, i > 0 ? { parent: id(`ck${i - 1}z`) } : {}),
        ),
      );
    expect(issues([chain(17)])).toEqual([]);
    expect(issues([chain(18)])).toEqual(["has a chain of 17 parents (at most 16)"]);
    const busy = nullClip("n", 0, 30);
    busy.components.push({ type: "blend", mode: "multiply" } as never);
    expect(issues([track("e1", "effect", [busy])])[0]).toMatch(/cannot also hold a blend/);
    expect(issues([track("v1", "video", [{ ...nullClip("n", 0, 30) }])])).toContain(
      "is a null: it goes on an effect track",
    );
  });
});

describe("evaluating parents", () => {
  const rig = () =>
    valid([
      track("v1", "video", [
        clip("p", 10, 20, {
          position: [0.1, -0.05],
          rotation: 30,
          scale: [1.5, 0.75],
          flipX: true,
          keys: {
            rotation: [
              { t: 0, v: 30, ease: "linear" },
              { t: 19 * FRAME, v: 90, ease: "linear" },
            ],
          },
        }),
      ]),
      track("v2", "video", [
        clip("q", 0, 60, { parent: id("cp"), position: [0.2, 0], scale: [0.5, 0.5], flipY: true }),
      ]),
      track("v3", "video", [
        clip("r", 0, 60, { parent: id("cq"), rotation: -45, anchor: [0.1, 0] }),
      ]),
    ]);

  it("composes the chain: parent frame, then the child's own placement", () => {
    const graph = evaluateSequence(rig(), SEQ);
    const at = 15 * FRAME;
    const r = frameAt(graph, at).layers.find((l) => l.clip === id("cr"));
    expect(r?.transform.parents).toHaveLength(2);
    const q = frameAt(graph, at).layers.find((l) => l.clip === id("cq"));
    const p = frameAt(graph, at).layers.find((l) => l.clip === id("cp"));
    // r's frame centre sits where q places the frame's centre; q's where p places it.
    const centre = applyMatrix(layerMatrix(r!.transform, W, H), W / 2 + 0.1 * W, H / 2);
    const own = applyMatrix(
      layerMatrix({ ...r!.transform, parents: [] }, W, H),
      W / 2 + 0.1 * W,
      H / 2,
    );
    // q places r's frame: r's own point, taken from the frame's centre, through q's matrix.
    const viaQ = applyMatrix(layerMatrix(q!.transform, W, H), own[0] - W / 2, own[1] - H / 2);
    expect(centre[0]).toBeCloseTo(viaQ[0], 6);
    expect(centre[1]).toBeCloseTo(viaQ[1], 6);
    // A parent at rest changes nothing: p's placement alone moves q.
    expect(q!.transform.parents?.[0]?.rotation).toBeCloseTo(30 + (60 * 5) / 19, 9);
    expect(p).toBeDefined();
  });

  it("reads the parent at its nearest covered time before and after it", () => {
    const graph = evaluateSequence(rig(), SEQ);
    const before = frameAt(graph, 2 * FRAME).layers.find((l) => l.clip === id("cq"));
    const after = frameAt(graph, 50 * FRAME).layers.find((l) => l.clip === id("cq"));
    expect(before?.transform.parents?.[0]?.rotation).toBe(30);
    expect(after?.transform.parents?.[0]?.rotation).toBeCloseTo(90, 9);
  });

  it("draws no null and still places its children", () => {
    const p = valid([
      track("v1", "video", [clip("a", 0, 30, { parent: id("cn") })]),
      track("e1", "effect", [nullClip("n", 0, 30, { position: [0.25, 0] })]),
    ]);
    const frame = frameAt(evaluateSequence(p, SEQ), 0);
    expect(frame.layers.map((l) => l.clip)).toEqual([id("ca")]);
    expect(frame.layers[0]?.transform.parents?.[0]?.x).toBe(0.25);
  });
});

describe("transform.parent", () => {
  const base = () =>
    valid([
      track("v1", "video", [clip("a", 0, 60, { position: [0.1, 0.2], rotation: 10 })]),
      track("v2", "video", [
        clip("b", 0, 60, { position: [-0.2, 0.1], scale: [2, 0.5], rotation: 35, flipX: true }),
      ]),
      track("e1", "effect", [nullClip("n", 0, 60, { position: [0.3, -0.1], rotation: -20 })]),
    ]);

  it("keeps the child's place within 1e-6 px, and frees it again the same way", () => {
    const s = store(base());
    const at = (p: Project, name: string) =>
      frameAt(evaluateSequence(p, SEQ), 12 * FRAME).layers.find((l) => l.clip === id(`c${name}`))!
        .transform;
    const corners = (p: Project) => {
      const m = layerMatrix(at(p, "b"), W, H);
      return [applyMatrix(m, 0, 0), applyMatrix(m, W, H)].flat();
    };
    const start = corners(s.project);
    ok(s, {
      type: "transform.parent",
      payload: { clips: [id("cb")], parent: id("ca"), keepPlace: true, time: 12 * FRAME },
    });
    expect(transformOf(clipIn(s.project, "b"))?.["parent"]).toBe(id("ca"));
    corners(s.project).forEach((v, i) =>
      expect(Math.abs(v - (start[i] as number))).toBeLessThan(1e-6),
    );
    ok(s, {
      type: "transform.parent",
      payload: { clips: [id("cb")], parent: null, keepPlace: true, time: 12 * FRAME },
    });
    corners(s.project).forEach((v, i) =>
      expect(Math.abs(v - (start[i] as number))).toBeLessThan(1e-6),
    );
    // Without keepPlace the child keeps its own values and moves with its parent.
    ok(s, { type: "transform.parent", payload: { clips: [id("cb")], parent: id("cn") } });
    const position = transformOf(clipIn(s.project, "b"))?.["position"] as number[];
    expect(position[0]).toBeCloseTo(-0.2, 12);
    expect(position[1]).toBeCloseTo(0.1, 12);
  });

  it("refuses cycles with the chain named, and keepPlace for a moving child", () => {
    const s = store(base());
    ok(s, { type: "transform.parent", payload: { clips: [id("ca")], parent: id("cb") } });
    ok(s, { type: "transform.parent", payload: { clips: [id("cb")], parent: id("cn") } });
    expect(
      fails(s, { type: "transform.parent", payload: { clips: [id("cn")], parent: id("ca") } }),
    ).toMatch(/cycle of parents: cn0+ → ca0+ → cb0+ → cn0+/);
    const moving = clip("m", 0, 60, {
      keys: {
        position: [
          { t: 0, v: [0, 0], ease: "linear" },
          { t: FRAME * 30, v: [0.5, 0], ease: "linear" },
        ],
      },
    });
    const t = store(
      valid([track("v1", "video", [moving]), track("v2", "video", [clip("b", 0, 60)])]),
    );
    expect(
      fails(t, {
        type: "transform.parent",
        payload: { clips: [id("cm")], parent: id("cb"), keepPlace: true },
      }),
    ).toMatch(/keys that move it/);
  });

  it("refuses a parent chain past 16", () => {
    const clips = Array.from({ length: 17 }, (_, i) =>
      clip(`k${i}z`, i * 2, 1, i > 0 ? { parent: id(`ck${i - 1}z`) } : {}),
    );
    const s = store(valid([track("v1", "video", clips), track("v2", "video", [clip("z", 0, 60)])]));
    expect(
      fails(s, { type: "transform.parent", payload: { clips: [id("ck0z")], parent: id("cz") } }),
    ).toMatch(/chain of 17 parents/);
  });
});

describe("null.add", () => {
  it("adds a null on the top free effect track, else on a new one, in one undo step", () => {
    const s = store(valid([track("v1", "video", [clip("a", 0, 60)]), track("e1", "effect", [])]));
    ok(s, {
      type: "null.add",
      payload: {
        sequence: SEQ,
        id: id("cn1"),
        track: id("tnew"),
        start: 10 * FRAME,
        duration: 30 * FRAME,
      },
    });
    expect(s.project.sequences[0]?.tracks.map((t) => t.clips.map((c) => c.id))).toEqual([
      [id("ca")],
      [id("cn1")],
    ]);
    ok(s, {
      type: "null.add",
      payload: {
        sequence: SEQ,
        id: id("cn2"),
        track: id("tnew"),
        start: 20 * FRAME,
        duration: 30 * FRAME,
      },
    });
    expect(s.project.sequences[0]?.tracks.at(-1)?.id).toBe(id("tnew"));
    s.undo();
    expect(s.project.sequences[0]?.tracks).toHaveLength(2);
  });
});

describe("edits keep references", () => {
  const rig = () =>
    valid([
      track("v1", "video", [
        clip("p", 0, 40, {
          position: [0.1, 0],
          rotation: 20,
          keys: {
            rotation: [
              { t: 0, v: 0, ease: "linear" },
              { t: 39 * FRAME, v: 90, ease: "linear" },
            ],
          },
        }),
      ]),
      track("v2", "video", [
        clip("a", 0, 10, { parent: id("cp"), scale: [0.5, 0.5] }),
        clip("b", 15, 30, { parent: id("cp"), position: [0.2, 0] }),
      ]),
      track("v3", "video", [clip("c", 0, 60, { parent: id("cb"), rotation: 15 })]),
    ]);

  it("splits straddling children so no frame changes, and rejoins them", () => {
    const s = store(rig());
    const before = pictures(s.project, 61);
    ok(s, { type: "clip.split", payload: { clips: [id("cp")], t: 20 * FRAME } });
    // b straddles 20 and was cut; c straddles and follows b's halves.
    const all = s.project.sequences[0]!.tracks.flatMap((t) => t.clips);
    expect(all).toHaveLength(7);
    expect(pictures(s.project, 61)).toEqual(before);
    ok(s, { type: "clip.join", payload: { clips: [id("cp")] } });
    expect(pictures(s.project, 61)).toEqual(before);
  });

  it("disables the half of a matte source no clip reads any more, in the same step", () => {
    const user = clip("k", 0, 20);
    user.components.push({ type: "matte", source: id("cm"), channel: "luma" });
    const s = store(
      valid([track("v1", "video", [clip("m", 0, 60)]), track("v2", "video", [user])]),
    );
    const before = pictures(s.project, 61);
    const bytes = serialiseProject(s.project);
    ok(s, { type: "clip.split", payload: { clips: [id("cm")], t: 30 * FRAME } });
    const halves = s.project.sequences[0]!.tracks[0]!.clips;
    expect(halves.map((c) => c.enabled)).toEqual([true, false]);
    expect(pictures(s.project, 61)).toEqual(before);
    s.undo();
    expect(serialiseProject({ ...s.project, revision: 0 })).toBe(bytes);
    // A clip that is no matte source keeps both halves on.
    const plain = store(valid([track("v1", "video", [clip("m", 0, 60)])]));
    ok(plain, { type: "clip.split", payload: { clips: [id("cm")], t: 30 * FRAME } });
    expect(plain.project.sequences[0]!.tracks[0]!.clips.every((c) => c.enabled)).toBe(true);
  });

  it("reparents to the grandparent on delete, keeping place when exact", () => {
    const p = valid([
      track("v1", "video", [clip("g", 0, 60, { position: [0.1, 0.1], rotation: 30 })]),
      track("v2", "video", [
        clip("p", 0, 60, { parent: id("cg"), scale: [1.5, 1.5], rotation: 10 }),
      ]),
      track("v3", "video", [clip("c", 0, 60, { parent: id("cp"), position: [0.2, 0] })]),
    ]);
    const s = store(p);
    const before = pictures(s.project, 1)[0]!.find((l) => l.layer === 2);
    const bytes = serialiseProject(s.project);
    ok(s, { type: "clip.delete", payload: { clips: [id("cp")] } });
    expect(transformOf(clipIn(s.project, "c"))?.["parent"]).toBe(id("cg"));
    const after = pictures(s.project, 1)[0]!.find((l) => l.layer === 2);
    after!.corners.forEach((pt, i) =>
      pt.forEach((v, j) =>
        expect(Math.abs(v - (before!.corners[i]![j] as number))).toBeLessThan(1e-3),
      ),
    );
    s.undo();
    expect(serialiseProject({ ...s.project, revision: 0 })).toBe(bytes);
  });

  it("frees children of a deleted top parent", () => {
    const s = store(rig());
    ok(s, { type: "clip.delete", payload: { clips: [id("cp")] } });
    expect(transformOf(clipIn(s.project, "a"))?.["parent"]).toBeUndefined();
    expect(transformOf(clipIn(s.project, "c"))?.["parent"]).toBe(id("cb"));
  });

  it("splitting any clip of a random rig (parents, mattes) at any frame leaves every frame the same", () => {
    let orphaned = 0;
    const names = ["a", "b", "c", "d", "e", "f"];
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            start: fc.integer({ min: 0, max: 30 }),
            length: fc.integer({ min: 2, max: 30 }),
            parent: fc.integer({ min: -1, max: 5 }),
            rotation: fc.integer({ min: -90, max: 90 }),
            x: fc.integer({ min: -3, max: 3 }),
            animated: fc.boolean(),
            matte: fc.integer({ min: -1, max: 5 }),
          }),
          { minLength: 2, maxLength: 6 },
        ),
        fc.integer({ min: 0, max: 5 }),
        fc.integer({ min: 1, max: 59 }),
        (specs, which, cut) => {
          const tracks = specs.map((spec, i) => {
            const name = names[i] as string;
            const parent = spec.parent >= 0 && spec.parent < i ? names[spec.parent] : undefined;
            const matte = spec.matte >= 0 && spec.matte < i ? names[spec.matte] : undefined;
            const made = clip(name, spec.start, spec.length, {
              position: [spec.x / 10, 0],
              rotation: spec.rotation,
              ...(parent ? { parent: id(`c${parent}`) } : {}),
              ...(spec.animated
                ? {
                    keys: {
                      position: [
                        { t: 0, v: [0, 0], ease: "linear" },
                        { t: (spec.length - 1) * FRAME, v: [spec.x / 10, 0.1], ease: "linear" },
                      ],
                    },
                  }
                : {}),
            });
            if (matte)
              made.components.push({ type: "matte", source: id(`c${matte}`), channel: "luma" });
            return track(`v${i}`, "video", [made]);
          });
          const s = store(valid(tracks));
          const before = pictures(s.project, 62);
          const target = id(`c${names[Math.min(which, specs.length - 1)]}`);
          const result = s.dispatch({
            type: "clip.split",
            payload: { clips: [target], t: cut * FRAME },
          });
          if (!result.ok) return;
          // A half of a matte source no clip reads any more is disabled (owner, 2026-12-11).
          if (s.project.sequences[0]!.tracks.some((t) => t.clips.some((c) => !c.enabled)))
            orphaned++;
          expect(pictures(s.project, 62)).toEqual(before);
        },
      ),
      {
        numRuns: 1000,
        // A cascade: c's parent b is cut with a, and c's new right half must read a's right half.
        examples: [
          [
            [
              { start: 0, length: 2, parent: 0, rotation: 0, x: 0, animated: false, matte: 0 },
              { start: 0, length: 2, parent: 0, rotation: 0, x: 0, animated: false, matte: 0 },
              { start: 0, length: 2, parent: 1, rotation: 0, x: 0, animated: false, matte: 0 },
              { start: 0, length: 2, parent: 0, rotation: 0, x: 0, animated: false, matte: 0 },
            ],
            0,
            1,
          ],
        ],
      },
    );
    // The disabled-half case came up (so it is covered, not skipped).
    expect(orphaned).toBeGreaterThan(0);
  }, 30_000);
});

describe("remapReferences", () => {
  it("keeps references inside the copied set, keeps outside ones that exist, drops the rest", () => {
    const p = valid([
      track("v1", "video", [clip("a", 0, 30), clip("b", 30, 30, { parent: id("ca") })]),
      track("v2", "video", [clip("c", 0, 30, { parent: id("cz0") })]),
      track("v3", "video", [clip("z0", 0, 1)]),
    ]);
    const copied = p.sequences[0]!.tracks.flatMap((t) => t.clips).filter((c) => c.id !== id("cz0"));
    const ids = new Map([
      [id("ca"), id("na")],
      [id("cb"), id("nb")],
      [id("cc"), id("nc")],
    ]);
    const same = remapReferences(copied, ids, p.sequences[0]!);
    expect(same.map((c) => transformOf(c)?.["parent"])).toEqual([undefined, id("na"), id("cz0")]);
    const elsewhere = remapReferences(copied, ids, null);
    expect(elsewhere.map((c) => transformOf(c)?.["parent"])).toEqual([
      undefined,
      id("na"),
      undefined,
    ]);
    // Pure: the input keeps its references.
    expect(transformOf(copied[1])?.["parent"]).toBe(id("ca"));
  });
});

describe("a fuzz run of edits on a rig", () => {
  it("never stores a dangling, cyclic or too-deep reference, and undo restores the bytes", () => {
    const edit = fc.record({
      kind: fc.constantFrom(
        "parent",
        "parentKeep",
        "unparent",
        "split",
        "delete",
        "ripple",
        "move",
        "trim",
        "join",
        "null",
        "matte",
        "unmatte",
        "undo",
      ),
      a: fc.nat(),
      b: fc.nat(),
      t: fc.integer({ min: 0, max: 90 }),
    });
    const counts = new Map<string, number>();
    fc.assert(
      fc.property(fc.array(edit, { minLength: 1, maxLength: 30 }), (edits) => {
        const s = store(
          valid([
            track("v1", "video", [clip("a", 0, 30), clip("b", 30, 30, { parent: id("ca") })]),
            track("v2", "video", [clip("c", 10, 40, { parent: id("cb"), rotation: 20 })]),
            track("v3", "video", [clip("d", 0, 60, { scale: [0.5, 0.5] })]),
            track("e1", "effect", [nullClip("n", 0, 90, { position: [0.1, 0] })]),
          ]),
        );
        const start = serialiseProject(s.project);
        edits.forEach((e, serial) => {
          if (e.kind === "undo") {
            s.undo();
            return;
          }
          const all = s.project.sequences[0]!.tracks.flatMap((t) => t.clips.map((c) => c.id));
          const pick = (n: number) => all[n % all.length] as string;
          const command: Command | null = (() => {
            switch (e.kind) {
              case "parent":
              case "parentKeep":
                return {
                  type: "transform.parent",
                  payload: {
                    clips: [pick(e.a)],
                    parent: pick(e.b),
                    keepPlace: e.kind === "parentKeep",
                    time: e.t * FRAME,
                  },
                };
              case "unparent":
                return { type: "transform.parent", payload: { clips: [pick(e.a)], parent: null } };
              case "split":
                return { type: "clip.split", payload: { clips: [pick(e.a)], t: e.t * FRAME } };
              case "delete":
                return { type: "clip.delete", payload: { clips: [pick(e.a)] } };
              case "ripple":
                return { type: "clip.rippleDelete", payload: { clips: [pick(e.a)] } };
              case "move":
                return {
                  type: "clip.move",
                  payload: { clips: [pick(e.a)], delta: (e.t - 45) * FRAME, tracks: (e.b % 3) - 1 },
                };
              case "trim":
                return {
                  type: "clip.trim",
                  payload: {
                    clips: [pick(e.a)],
                    edge: e.b % 2 ? "end" : "start",
                    delta: (e.t - 45) * FRAME,
                  },
                };
              case "join":
                return { type: "clip.join", payload: { clips: [pick(e.a)] } };
              case "matte":
                return {
                  type: "matte.set",
                  payload: {
                    clip: pick(e.a),
                    source: pick(e.b),
                    channel: e.t % 2 ? "luma" : "alpha",
                  },
                };
              case "unmatte":
                return { type: "matte.set", payload: { clip: pick(e.a), source: null } };
              case "null":
                return {
                  type: "null.add",
                  payload: {
                    sequence: SEQ,
                    id: id(`nn${serial}z`),
                    track: id(`tn${serial}z`),
                    start: e.t * FRAME,
                    duration: 20 * FRAME,
                  },
                };
            }
            return null;
          })();
          if (!command || all.length === 0) return;
          const result = s.dispatch(command);
          const key = `${command.type} ${result.ok ? "ok" : result.error.code}`;
          counts.set(key, (counts.get(key) ?? 0) + 1);
          // The store validates every result; a command that left a bad reference fails here.
          if (!result.ok && result.error.code === "invalid-result")
            throw new Error(`${JSON.stringify(command)}: ${result.error.message}`);
        });
        while (s.undo().ok);
        expect(serialiseProject({ ...s.project, revision: 0 })).toBe(start);
      }),
      { numRuns: 400 },
    );
    for (const kind of [
      "transform.parent ok",
      "clip.split ok",
      "clip.delete ok",
      "null.add ok",
      "matte.set ok",
    ])
      expect(counts.get(kind) ?? 0).toBeGreaterThan(20);
  });
});

const matted = (name: string, start: number, duration: number, source: string, extra = {}) => {
  const c = clip(name, start, duration);
  c.components.push({ type: "matte", source: id(`c${source}`), ...extra });
  return c;
};

describe("mattes (S7.5)", () => {
  it("are refused when the source does not resolve, is the clip, cycles or goes past 4", () => {
    expect(issues([track("v1", "video", [matted("a", 0, 30, "z")])])).toEqual([
      "refers to no clip of this sequence",
    ]);
    expect(issues([track("v1", "video", [matted("a", 0, 30, "a")])])).toEqual([
      "names the clip itself",
    ]);
    const cycle = issues([
      track("v1", "video", [matted("a", 0, 30, "b")]),
      track("v2", "video", [matted("b", 0, 30, "a")]),
    ]);
    expect(cycle[0]).toMatch(/cycle of mattes/);
    // A chain of 4 mattes is fine; 5 is not.
    const chain = (n: number) =>
      Array.from({ length: n + 1 }, (_, i) =>
        track(`v${i}`, "video", [
          i < n ? matted(`m${i}`, 0, 30, `m${i + 1}`) : clip(`m${i}`, 0, 30),
        ]),
      );
    expect(issues(chain(4))).toEqual([]);
    expect(issues(chain(5)).some((m) => /chain of 5 mattes/.test(m))).toBe(true);
    // A clip may be the matte of its own parent: the two graphs are separate.
    expect(
      issues([
        track("v1", "video", [matted("a", 0, 30, "b")]),
        track("v2", "video", [clip("b", 0, 30, { parent: id("ca") })]),
      ]),
    ).toEqual([]);
  });

  it("matte.set sets, replaces and removes a matte in one undo step each", () => {
    const s = store(
      valid([
        track("v1", "video", [clip("a", 0, 30)]),
        track("v2", "video", [clip("b", 0, 30), clip("c", 30, 30)]),
      ]),
    );
    ok(s, { type: "matte.set", payload: { clip: id("ca"), source: id("cb"), channel: "luma" } });
    const matteOf = () =>
      clipIn(s.project, "a")?.components.find((c) => (c as { type: string }).type === "matte");
    expect(matteOf()).toEqual({ type: "matte", source: id("cb"), channel: "luma", invert: false });
    ok(s, { type: "matte.set", payload: { clip: id("ca"), source: id("cc"), invert: true } });
    expect(matteOf()).toEqual({ type: "matte", source: id("cc"), channel: "alpha", invert: true });
    ok(s, { type: "matte.set", payload: { clip: id("ca"), source: null } });
    expect(matteOf()).toBeUndefined();
    expect(s.undoLabels.slice(0, 3)).toEqual(["Remove matte", "Set matte", "Set matte"]);
    expect(fails(s, { type: "matte.set", payload: { clip: id("ca"), source: id("ca") } })).toMatch(
      /own matte/,
    );
    ok(s, { type: "matte.set", payload: { clip: id("cb"), source: id("ca") } });
    expect(fails(s, { type: "matte.set", payload: { clip: id("ca"), source: id("cb") } })).toMatch(
      /cycle of mattes: ca0+ → cb0+ → ca0+/,
    );
  });

  it("evaluate: the source is flagged, the user's matte is empty outside the source's span", () => {
    const p = valid([
      track("v1", "video", [matted("a", 0, 60, "b", { channel: "luma", invert: true })]),
      track("v2", "video", [clip("b", 10, 20)]),
    ]);
    const graph = evaluateSequence(p, SEQ);
    const at = (f: number) => frameAt(graph, f * FRAME).layers;
    expect(at(15).find((l) => l.clip === id("cb"))?.matteSource).toBe(true);
    expect(at(15).find((l) => l.clip === id("ca"))?.matte).toEqual({
      source: id("cb"),
      channel: "luma",
      invert: true,
      empty: false,
    });
    expect(at(40).find((l) => l.clip === id("ca"))?.matte?.empty).toBe(true);
    expect(at(5).find((l) => l.clip === id("ca"))?.matte?.empty).toBe(true);
    // The matte's look is in the frame's hash.
    const q = valid([
      track("v1", "video", [matted("a", 0, 60, "b", { channel: "alpha", invert: true })]),
      track("v2", "video", [clip("b", 10, 20)]),
    ]);
    expect(frameAt(evaluateSequence(q, SEQ), 15 * FRAME).hash).not.toBe(
      frameAt(graph, 15 * FRAME).hash,
    );
  });

  it("deleting the source removes the matte in the same undo step", () => {
    const s = store(
      valid([
        track("v1", "video", [matted("a", 0, 30, "b")]),
        track("v2", "video", [clip("b", 0, 30)]),
      ]),
    );
    const start = serialiseProject(s.project);
    ok(s, { type: "clip.delete", payload: { clips: [id("cb")] } });
    expect(
      clipIn(s.project, "a")?.components.some((c) => (c as { type: string }).type === "matte"),
    ).toBe(false);
    s.undo();
    expect(serialiseProject({ ...s.project, revision: 0 })).toBe(start);
  });
});

const masked = (name: string, masks: Record<string, unknown>[]) => {
  const c = clip(name, 0, 30);
  for (const m of masks) c.components.push({ type: "mask", ...m });
  return c;
};

describe("several masks (S7.5)", () => {
  it("need ids, unique on the clip, once a clip has more than one", () => {
    expect(issues([track("v1", "video", [masked("a", [{ shape: "ellipse" }])])])).toEqual([]);
    expect(
      issues([track("v1", "video", [masked("a", [{ shape: "ellipse" }, { shape: "linear" }])])]),
    ).toEqual([
      "needs an id: the clip has more than one mask",
      "needs an id: the clip has more than one mask",
    ]);
    expect(
      issues([
        track("v1", "video", [
          masked("a", [
            { id: id("k1"), shape: "ellipse" },
            { id: id("k1"), shape: "linear" },
          ]),
        ]),
      ]),
    ).toEqual(["names another mask of the clip"]);
  });

  it("one mask stays on the clip's mask path; several become a list with their own keys", () => {
    const one = valid([track("v1", "video", [masked("a", [{ shape: "ellipse" }])])]);
    const single = frameAt(evaluateSequence(one, SEQ), 0).layers[0]?.transform;
    expect(single?.mask?.shape).toBe("ellipse");
    expect(single?.masks).toBeUndefined();
    const two = valid([
      track("v1", "video", [
        masked("a", [
          { id: id("k1"), shape: "ellipse", mode: "intersect" },
          {
            id: id("k2"),
            shape: "rectangle",
            mode: "subtract",
            keys: {
              position: [
                { t: 0, v: [0, 0], ease: "linear" },
                { t: 30 * FRAME, v: [0.3, 0], ease: "linear" },
              ],
            },
          },
          { id: id("k3"), shape: "none" },
        ]),
      ]),
    ]);
    const graph = evaluateSequence(two, SEQ);
    const at = (f: number) => frameAt(graph, f * FRAME).layers[0]?.transform;
    expect(at(0)?.mask).toBeNull();
    expect(at(0)?.masks?.map((m) => [m.id, m.mode, m.values.shape])).toEqual([
      [id("k1"), "intersect", "ellipse"],
      [id("k2"), "subtract", "rectangle"],
    ]);
    expect(at(15)?.masks?.[1]?.values.x).toBeCloseTo(0.15, 9);
    expect(frameAt(graph, 0).hash).not.toBe(frameAt(graph, 15 * FRAME).hash);
  });

  it("mask.add names a lone mask first; setMany and keys reach a mask by its id", () => {
    const s = store(valid([track("v1", "video", [masked("a", [{ shape: "ellipse" }])])]));
    ok(s, { type: "mask.add", payload: { clip: id("ca"), id: id("k2"), mode: "subtract" } });
    const masks = () =>
      clipIn(s.project, "a")?.components.filter((c) => (c as { type: string }).type === "mask") as
        Record<string, unknown>[] | undefined;
    expect(masks()?.map((m) => [m["id"], m["shape"], m["mode"]])).toEqual([
      [upgradedMaskId(id("ca"), 0), "ellipse", "add"],
      [id("k2"), "rectangle", "subtract"],
    ]);
    ok(s, {
      type: "component.setMany",
      payload: {
        clips: [id("ca")],
        component: "mask",
        mask: id("k2"),
        field: "feather",
        value: 0.3,
      },
    });
    expect(masks()?.[1]?.["feather"]).toBe(0.3);
    // Without an id: the first mask.
    ok(s, {
      type: "component.setMany",
      payload: { clips: [id("ca")], component: "mask", field: "feather", value: 0.1 },
    });
    expect(masks()?.[0]?.["feather"]).toBe(0.1);
    ok(s, {
      type: "keyframe.add",
      payload: {
        clips: [id("ca")],
        component: "mask",
        effect: id("k2"),
        fields: ["size"],
        time: 0,
      },
    });
    expect((masks()?.[1]?.["keys"] as Record<string, unknown>)?.["size"]).toHaveLength(1);
    ok(s, { type: "mask.move", payload: { clip: id("ca"), mask: id("k2"), to: 0 } });
    expect(masks()?.map((m) => m["id"])).toEqual([id("k2"), upgradedMaskId(id("ca"), 0)]);
    ok(s, { type: "mask.remove", payload: { clip: id("ca"), mask: id("k2") } });
    expect(masks()).toHaveLength(1);
    expect(fails(s, { type: "mask.remove", payload: { clip: id("ca"), mask: id("k2") } })).toMatch(
      /no mask/,
    );
    expect(
      fails(s, {
        type: "component.setMany",
        payload: {
          clips: [id("ca")],
          component: "transform",
          mask: id("k2"),
          field: "opacity",
          value: 1,
        },
      }),
    ).toMatch(/Only masks/);
    expect(
      fails(s, {
        type: "component.setMany",
        payload: { clips: [id("ca")], component: "matte", field: "invert", value: true },
      }),
    ).toMatch(/matte.set/);
  });

  it("a mask made by a command on a clip with none gets an id", () => {
    const s = store(valid([track("v1", "video", [clip("a", 0, 30)])]));
    ok(s, {
      type: "component.setMany",
      payload: { clips: [id("ca")], component: "mask", field: "shape", value: "ellipse" },
    });
    const mask = clipIn(s.project, "a")?.components.find(
      (c) => (c as { type: string }).type === "mask",
    ) as Record<string, unknown>;
    expect(mask["id"]).toBe(upgradedMaskId(id("ca"), 0));
  });
});

describe("references with track order and sound", () => {
  // V1 a (matted by m on V2, parented to the null n on E1).
  const rig = () =>
    valid([
      track("v1", "video", [clip("a", 0, 60, { parent: id("cn"), scale: [0.5, 0.5] })]),
      track("v2", "video", [clip("m", 0, 60)]),
      track("e1", "effect", [nullClip("n", 0, 60, { position: [0.2, 0], rotation: 30 })]),
    ]);
  const withMatte = () => {
    const p = rig();
    const s = store(p);
    ok(s, {
      type: "matte.set",
      payload: { clip: id("ca"), source: id("cm"), channel: "luma", invert: false },
    });
    return s;
  };

  it("track.move keeps parents and mattes, and every layer's placement and matte", () => {
    const s = withMatte();
    const layers = (p: Project) =>
      frameAt(evaluateSequence(p, SEQ), 10 * FRAME)
        .layers.map((l) => ({
          clip: l.clip,
          matrix: layerMatrix(l.transform, W, H).map((v) => Math.round(v * 1e6)),
          matte: l.matte ?? null,
          matteSource: l.matteSource ?? false,
        }))
        .sort((x, y) => x.clip.localeCompare(y.clip));
    const before = layers(s.project);
    ok(s, { type: "track.move", payload: { sequence: SEQ, tracks: [id("tv1")], to: 2 } });
    expect(s.project.sequences[0]?.tracks.map((t) => t.id)).not.toEqual(
      rig().sequences[0]?.tracks.map((t) => t.id),
    );
    expect(transformOf(clipIn(s.project, "a"))?.["parent"]).toBe(id("cn"));
    expect(layers(s.project)).toEqual(before);
  });

  it("a null makes no sound; a matte source still does (open question for the owner)", () => {
    const s = withMatte();
    const p = JSON.parse(JSON.stringify(s.project)) as Project;
    (p.media[0] as { audio?: unknown }).audio = {
      sampleRate: 48_000,
      channels: 2,
      codec: "aac",
      streams: 1,
    };
    const voices = evaluateAudio(projectSchema().parse(p) as Project, SEQ).voices;
    const clips = voices.map((v) => v.clip).sort();
    expect(clips).toEqual([id("ca"), id("cm")].sort());
  });
});

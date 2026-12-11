import fc from "fast-check";
import { describe, expect, it } from "vitest";
import "./timeline-commands";
import "./editing-commands";
import "./basic-commands";
import "./reference-commands";
import type { Command } from "./commands";
import { evaluateSequence, frameAt, type FrameGraph } from "./evaluate";
import { applyMatrix, layerMatrix } from "./matrix";
import { serialiseProject } from "./migrate";
import { remapReferences } from "./references";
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

/** Where every drawn layer's corners land at `t`, with its picture (a frame, compared exactly). */
function picture(frame: FrameGraph) {
  return frame.layers.map((l) => {
    const m = layerMatrix(l.transform, W, H);
    return {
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
  });
}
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

  it("splitting any clip of a random rig at any frame leaves every frame the same", () => {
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
          }),
          { minLength: 2, maxLength: 6 },
        ),
        fc.integer({ min: 0, max: 5 }),
        fc.integer({ min: 1, max: 59 }),
        (specs, which, cut) => {
          const tracks = specs.map((spec, i) => {
            const name = names[i] as string;
            const parent = spec.parent >= 0 && spec.parent < i ? names[spec.parent] : undefined;
            return track(`v${i}`, "video", [
              clip(name, spec.start, spec.length, {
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
              }),
            ]);
          });
          const s = store(valid(tracks));
          const before = pictures(s.project, 62);
          const target = id(`c${names[Math.min(which, specs.length - 1)]}`);
          const result = s.dispatch({
            type: "clip.split",
            payload: { clips: [target], t: cut * FRAME },
          });
          if (!result.ok) return;
          expect(pictures(s.project, 62)).toEqual(before);
        },
      ),
      { numRuns: 300 },
    );
  });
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
    for (const kind of ["transform.parent ok", "clip.split ok", "clip.delete ok", "null.add ok"])
      expect(counts.get(kind) ?? 0).toBeGreaterThan(20);
  });
});

// Property links (S7.6, decision 0044).

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import "./timeline-commands";
import "./editing-commands";
import "./basic-commands";
import "./compound-commands";
import "./effect-commands";
import "./keyframe-commands";
import "./link-commands";
import "./reference-commands";
import "./text-commands";
import type { Command } from "./commands";
import { drivableRange, type Expression } from "./components";
import { noise1 } from "./drive";
import { evaluateSequence, frameAt, frameTextAt, graphHash, type SequenceGraph } from "./evaluate";
import { evaluateAudio } from "./evaluate-audio";
import { valueAt, type Key } from "./keyframes";
import { drivablePaths, linkProblems, tryExpression } from "./links";
import { placedMatrix } from "./compound";
import { layerMatrix } from "./matrix";
import { serialiseProject } from "./migrate";
import { remapReferences } from "./references";
import { CURRENT_VERSION, projectSchema, type Clip, type Project, type Track } from "./schema";
import { ProjectStore } from "./store";
import { counterText } from "./text";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const FRAME = SEC / 30;
const SEQ = id("sq");
const AV = id("mav");

type Fields = Record<string, unknown>;
interface Link {
  clip: string;
  component?: string;
  path?: string;
  delay?: number;
}
const link = ({ clip, component = "transform", path = "opacity", delay = 0 }: Link) => ({
  clip: id(`c${clip}`),
  component,
  path,
  delay,
});
const expr = (source: string, links: Record<string, Link> = {}): Expression => ({
  source,
  links: Object.fromEntries(Object.entries(links).map(([n, l]) => [n, link(l)])),
});

const clip = (
  name: string,
  start: number,
  duration: number,
  transform?: Fields,
  more: Fields[] = [],
) =>
  ({
    id: id(`c${name}`),
    media: AV,
    start: start * FRAME,
    duration: duration * FRAME,
    in: 0,
    speed: 1,
    enabled: true,
    components: [...(transform ? [{ type: "transform", ...transform }] : []), ...more],
  }) as unknown as Clip;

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

/** Each clip on a video track of its own, the first lowest. */
const stacked = (...clips: Clip[]) => clips.map((c, i) => track(`v${i}x`, "video", [c]));

const document = (tracks: ReturnType<typeof track>[]) => ({
  format: "renderly",
  version: CURRENT_VERSION,
  id: id("pj"),
  name: "Links",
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
      audio: { sampleRate: 48_000, channels: 2, codec: "aac" },
    },
  ],
  sequences: [{ id: SEQ, name: "Main", width: 1920, height: 1080, fps: [30, 1], tracks }],
});
const issues = (tracks: ReturnType<typeof track>[]) => {
  const result = projectSchema().safeParse(document(tracks));
  return result.success ? [] : result.error.issues.map((i) => i.message);
};
const store = (...tracks: ReturnType<typeof track>[]) =>
  new ProjectStore(projectSchema().parse(document(tracks)) as Project);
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
const set = (
  clipName: string,
  path: string,
  source: string,
  links: Record<string, Link> = {},
  component = "transform",
): Command => ({
  type: "expr.set",
  payload: { clip: id(`c${clipName}`), component, path, ...expr(source, links) },
});

const clips = (p: Project) => p.sequences[0]!.tracks.flatMap((t) => t.clips);
const exprsOf = (p: Project, name: string) =>
  (
    clips(p)
      .find((c) => c.id === id(`c${name}`))
      ?.components.find((k) => (k as Fields)["type"] === "transform") as
      { exprs?: Record<string, Expression> } | undefined
  )?.exprs;

/** Track, source time, opacity, rotation and position of every drawn layer, frame by frame. */
const frames = (p: Project | SequenceGraph, count: number) => {
  const graph = "sequences" in p ? evaluateSequence(p, SEQ) : p;
  return Array.from({ length: count }, (_, f) =>
    frameAt(graph, f * FRAME).layers.map((l) => [
      l.layer,
      l.sourceTime,
      l.transform.opacity,
      l.transform.rotation,
      l.transform.x,
      l.transform.y,
      // Where it lands, its parents included.
      ...layerMatrix(l.transform, 1, 1),
    ]),
  );
};
const sameFrames = (a: number[][][], b: number[][][], digits = 9) => {
  expect(a.length).toBe(b.length);
  a.forEach((f, i) => {
    expect(f.length).toBe(b[i]!.length);
    f.forEach((l, k) => l.forEach((v, n) => expect(v).toBeCloseTo(b[i]![k]![n] as number, digits)));
  });
};
const opacity = (p: Project, layer: number, f: number) =>
  frameAt(evaluateSequence(p, SEQ), f * FRAME).layers.find((l) => l.layer === layer)?.transform
    .opacity;

const ramp = (from: number, to: number, length: number): Key[] => [
  { t: 0, v: from, ease: "linear" },
  { t: length * FRAME, v: to, ease: "linear" },
];

describe("evaluating expressions", () => {
  it("sees the property's own value, time and whole frames", () => {
    const s = store(
      ...stacked(clip("a", 10, 60, { rotation: 5, keys: { opacity: ramp(0, 1, 50) } })),
    );
    ok(s, set("a", "rotation", "value + 10 * time"));
    ok(s, set("a", "opacity", "value / 2"));
    const at = frameAt(evaluateSequence(s.project, SEQ), (10 + 30) * FRAME).layers[0]!.transform;
    expect(at.rotation).toBeCloseTo(15, 9);
    expect(at.opacity).toBeCloseTo(0.3, 9);
    ok(s, set("a", "rotation", "frame + seconds(15) + frames(2)"));
    const b = frameAt(evaluateSequence(s.project, SEQ), (10 + 7) * FRAME).layers[0]!.transform;
    expect(b.rotation).toBeCloseTo(7 + 0.5 + 60, 9);
  });

  it("takes a number's range from its schema, and no whole numbers", () => {
    expect(drivableRange("transform", "opacity")).toEqual({ min: 0, max: 1 });
    expect(drivableRange("transform", "scale.x")).toEqual({ min: 1e-6 });
    expect(drivableRange("transform", "rotation")).toEqual({});
    expect(drivableRange("audio", "stream")).toBeNull();
    expect(drivableRange("counter", "decimals")).toBeNull();
  });

  it("follows its source's final value, with and without a delay, clamped to its span", () => {
    const s = store(
      ...stacked(
        clip("a", 10, 30, { keys: { opacity: ramp(0, 1, 30) } }),
        clip("b", 0, 90, {}),
        clip("c", 0, 90, {}),
      ),
    );
    ok(s, set("b", "opacity", "src", { src: { clip: "a" } }));
    ok(s, set("c", "opacity", "src", { src: { clip: "a", delay: 6 * FRAME } }));
    for (const f of [0, 10, 17, 25, 39, 45, 80]) {
      const at = (t: number) => Math.min(1, Math.max(0, (t - 10) / 30));
      expect(opacity(s.project, 1, f)).toBeCloseTo(at(f), 9);
      expect(opacity(s.project, 2, f)).toBeCloseTo(at(f - 6), 9);
    }
  });

  it("drives one axis of a pair and follows a chain of links", () => {
    const s = store(
      ...stacked(
        clip("a", 0, 30, { position: [0.1, 0.2] }),
        clip("b", 0, 30, { position: [0, 0.5] }),
        clip("c", 0, 30),
      ),
    );
    ok(s, set("b", "position.x", "src * 2", { src: { clip: "a", path: "position.y" } }));
    ok(s, set("c", "position.x", "src + 1", { src: { clip: "b", path: "position.x" } }));
    const layers = frameAt(evaluateSequence(s.project, SEQ), 0).layers;
    expect([layers[1]?.transform.x, layers[1]?.transform.y]).toEqual([0.4, 0.5]);
    expect(layers[2]?.transform.x).toBeCloseTo(1.4, 12);
  });

  it("keeps a result inside the property's range", () => {
    const s = store(...stacked(clip("a", 0, 30, { opacity: 0.5 })));
    ok(s, set("a", "opacity", "value * 100"));
    expect(opacity(s.project, 0, 0)).toBe(1);
    ok(s, set("a", "opacity", "0 - 4"));
    expect(opacity(s.project, 0, 0)).toBe(0);
  });

  it("reads a property the source does not hold as its default", () => {
    const s = store(...stacked(clip("a", 0, 30), clip("b", 0, 30)));
    ok(s, set("b", "opacity", "src / 2", { src: { clip: "a" } }));
    expect(opacity(s.project, 1, 0)).toBe(0.5);
  });

  it("moves a child under a driven parent", () => {
    const s = store(
      ...stacked(clip("a", 0, 60, {}), clip("b", 0, 60, { parent: id("ca") })),
      track("v9", "video", [clip("p", 0, 60, {})]),
    );
    ok(s, set("a", "position.x", "time", {}));
    ok(s, set("p", "position.x", "time", {}));
    const graph = evaluateSequence(s.project, SEQ);
    const layers = frameAt(graph, 15 * FRAME).layers;
    const child = layers.find((l) => l.layer === 1)!.transform;
    expect(JSON.stringify(child)).not.toBe(
      JSON.stringify(frameAt(graph, 0).layers.find((l) => l.layer === 1)!.transform),
    );
  });

  it("drives a camera, and reads one (S7.4 with S7.6)", () => {
    const camera: Partial<Clip> = clip("k", 0, 60, undefined, [{ type: "camera" }]);
    delete camera.media;
    const s = store(
      ...stacked(clip("a", 0, 60, { rotation: 0 })),
      track("v9", "effect", [camera as Clip]),
    );
    const placed = (f: number) => {
      const layer = frameAt(evaluateSequence(s.project, SEQ), f * FRAME).layers.find(
        (l) => l.layer === 0,
      )!;
      return placedMatrix(layer.transform, 1920, 1080);
    };
    const still = placed(0);
    expect(placed(30)).toEqual(still);
    ok(s, set("k", "position.x", "time / 10", {}, "camera"));
    // A viewfinder a tenth of the frame to the right moves what it films a tenth to the left.
    expect(placed(30)[2]! - still[2]!).toBeCloseTo(-192, 6);
    expect(placed(0)).toEqual(still);
    ok(
      s,
      set("a", "opacity", "1 - x * 5", {
        x: { clip: "k", component: "camera", path: "position.x" },
      }),
    );
    expect(opacity(s.project, 0, 30)).toBeCloseTo(0.5, 9);
  });

  it("drives volume in the mix", () => {
    const s = store(
      ...stacked(clip("a", 0, 60, { keys: { rotation: ramp(0, 60, 60) } }), clip("b", 0, 60)),
    );
    ok(s, set("b", "gain", "0 - src / 10", { src: { clip: "a", path: "rotation" } }, "audio"));
    const lists: Key[][] = [];
    const walk = (x: unknown) => {
      if (Array.isArray(x) && (x[0] as Key | undefined)?.drive) lists.push(x as Key[]);
      else if (x && typeof x === "object") Object.values(x).forEach(walk);
    };
    walk(evaluateAudio(s.project, SEQ));
    expect(lists).toHaveLength(1);
    expect(valueAt(lists[0]!, 30 * FRAME)).toBeCloseTo(-3, 9);
  });

  it("tells a changed source through the graph's hash, and a plain project is as before", () => {
    const s = store(...stacked(clip("a", 0, 30, { opacity: 0.5 }), clip("b", 0, 30)));
    const hash = () => graphHash(evaluateSequence(s.project, SEQ));
    expect(JSON.stringify(evaluateSequence(s.project, SEQ))).not.toContain("drive");
    const seen = new Set([hash()]);
    for (const command of [
      set("b", "opacity", "src", { src: { clip: "a" } }),
      set("b", "opacity", "src", { src: { clip: "a", delay: FRAME } }),
      set("b", "opacity", "src * 1", { src: { clip: "a", delay: FRAME } }),
    ]) {
      ok(s, command);
      seen.add(hash());
    }
    expect(seen.size).toBe(4);
  });
});

describe("wiggle", () => {
  it("gives the same frame cold as after every frame before it, whatever else is edited", () => {
    const s = store(...stacked(clip("a", 0, 90, {}), clip("b", 0, 90, {})));
    ok(s, set("a", "rotation", "value + wiggle(3, 20)"));
    ok(s, set("b", "rotation", "value + wiggle(3, 20)"));
    const played = frames(evaluateSequence(s.project, SEQ), 90);
    const reopened = JSON.parse(JSON.stringify(s.project)) as Project;
    const cold = frameAt(evaluateSequence(reopened, SEQ), 57 * FRAME);
    expect(cold.layers.map((l) => l.transform.rotation)).toEqual(played[57]!.map((l) => l[3]));
    const turns = played.map((f) => f[0]![3] as number);
    // It moves, stays inside its amount, and two clips do not move alike.
    expect(Math.max(...turns) - Math.min(...turns)).toBeGreaterThan(10);
    expect(Math.max(...turns.map(Math.abs))).toBeLessThanOrEqual(20);
    expect(turns).not.toEqual(played.map((f) => f[1]![3]));
    ok(s, { type: "clip.move", payload: { clips: [id("cb")], delta: 4 * FRAME } });
    expect(frames(s.project, 90).map((f) => f[0])).toEqual(played.map((f) => f[0]));
  });

  it("is smooth: its noise never jumps", () => {
    for (let i = 0; i < 2000; i++) {
      const x = i / 100;
      expect(Math.abs(noise1(x + 0.01, 7) - noise1(x, 7))).toBeLessThan(0.04);
    }
  });
});

describe("what is refused", () => {
  const two = () => stacked(clip("a", 0, 30, {}), clip("b", 0, 30, {}));

  it("a cycle, by the command and by the whole-project check", () => {
    const s = store(...two());
    ok(s, set("b", "opacity", "src", { src: { clip: "a" } }));
    expect(fails(s, set("a", "opacity", "src", { src: { clip: "b" } }))).toMatch(/cycle/);
    expect(fails(s, set("a", "rotation", "src", { src: { clip: "a", path: "rotation" } }))).toMatch(
      /cycle/,
    );
    // Through another property of the same clips it is not a cycle.
    ok(s, set("a", "rotation", "src", { src: { clip: "b", path: "rotation" } }));
    const stored = stacked(
      clip("a", 0, 30, { exprs: { opacity: expr("x", { x: { clip: "b" } }) } }),
      clip("b", 0, 30, { exprs: { opacity: expr("x", { x: { clip: "a" } }) } }),
    );
    expect(issues(stored).join()).toMatch(/cycle/);
  });

  it("a delayed link round a loop of clips, or to its own clip", () => {
    const s = store(...two());
    ok(s, set("b", "opacity", "src", { src: { clip: "a", delay: FRAME } }));
    expect(fails(s, set("a", "rotation", "src", { src: { clip: "b", path: "rotation" } }))).toMatch(
      /circle/,
    );
    expect(
      fails(s, set("a", "rotation", "x", { x: { clip: "a", path: "opacity", delay: FRAME } })),
    ).toMatch(/own clip/);
  });

  it("a chain past 32, and one that doubles past 256 reads", () => {
    const many = Array.from({ length: 35 }, (_, i) => clip(`${i + 10}`, 0, 30, {}));
    const s = store(...stacked(...many));
    const follow = (i: number) => set(`${i + 10}`, "opacity", "p", { p: { clip: `${i + 9}` } });
    for (let i = 1; i <= 32; i++) ok(s, follow(i));
    expect(fails(s, follow(33))).toMatch(/chain of 33/);
    const d = store(...stacked(...many));
    const double = (i: number) =>
      set(`${i + 10}`, "opacity", "p + q", {
        p: { clip: `${i + 9}` },
        q: { clip: `${i + 9}` },
      });
    for (let i = 1; i <= 7; i++) ok(d, double(i));
    expect(fails(d, double(8))).toMatch(/reads 511 properties/);
  });

  it("text that does not parse, bad names, missing clips and what is no number", () => {
    const s = store(...two());
    expect(fails(s, set("a", "opacity", "value +"))).toMatch(/character/);
    expect(fails(s, set("a", "opacity", "src"))).toMatch(/src/);
    const b = { clip: "b" };
    expect(fails(s, set("a", "opacity", "time", { time: b }))).toMatch(/already means/);
    fails(s, set("a", "opacity", "wiggle", { wiggle: b }));
    expect(fails(s, set("a", "opacity", "x", { x: { clip: "zz" } }))).toMatch(/not in this/);
    expect(fails(s, set("a", "opacity", "x", { x: { ...b, path: "fit" } }))).toMatch(
      /not a number/,
    );
    expect(fails(s, set("a", "flipX", "1"))).toMatch(/not a number/);
    expect(fails(s, set("a", "position", "1"))).toMatch(/not a number/);
    fails(s, set("a", "__proto__.x", "1"));
    const dangling = { exprs: { opacity: expr("x", { x: { clip: "zz" } }) } };
    expect(issues(stacked(clip("a", 0, 30, dangling))).join()).toMatch(/no clip/);
    const broken = { exprs: { opacity: expr("1 +") } };
    expect(issues(stacked(clip("a", 0, 30, broken)))).toHaveLength(1);
  });

  it("setting `exprs` around the command, and editing on a locked track", () => {
    const s = store(...two());
    fails(s, {
      type: "component.setMany",
      payload: { clips: [id("ca")], component: "transform", field: "exprs", value: {} },
    });
    ok(s, { type: "track.set", payload: { tracks: [id("tv0x")], locked: true } });
    expect(fails(s, set("a", "opacity", "1"))).toMatch(/locked/);
  });
});

describe("commands", () => {
  it("expr.set and expr.remove are one undo step each and undo restores the bytes", () => {
    const s = store(...stacked(clip("a", 0, 30), clip("b", 0, 30)));
    const start = serialiseProject(s.project);
    const remove: Command = {
      type: "expr.remove",
      payload: { clip: id("ca"), component: "transform", path: "opacity" },
    };
    ok(s, set("a", "opacity", "src", { src: { clip: "b" } }));
    expect(exprsOf(s.project, "a")?.["opacity"]?.source).toBe("src");
    ok(s, remove);
    expect(exprsOf(s.project, "a")).toBeUndefined();
    expect(fails(s, remove)).toMatch(/no expression/);
    s.undo();
    s.undo();
    expect(serialiseProject({ ...s.project, revision: 0 })).toBe(start);
    expect(s.undo().ok).toBe(false);
  });
});

describe("deleting a source", () => {
  it("bakes a plain link exactly, in the same undo step", () => {
    const eased: Key[] = [
      { t: 0, v: 0, ease: "bezier", out: [4 * FRAME, 0.8] },
      { t: 30 * FRAME, v: 1, ease: "linear" },
    ];
    const s = store(...stacked(clip("a", 5, 30, { keys: { opacity: eased } }), clip("b", 0, 60)));
    ok(s, set("b", "opacity", "src * 0.5", { src: { clip: "a", delay: 3 * FRAME } }));
    const reader = () => frames(s.project, 60).map((f) => f.filter((l) => l[0] === 1));
    const before = reader();
    ok(s, { type: "clip.delete", payload: { clips: [id("ca")] } });
    expect(exprsOf(s.project, "b")?.["opacity"]?.links["src"]).toHaveProperty("baked");
    expect(reader()).toEqual(before);
    s.undo();
    expect(exprsOf(s.project, "b")?.["opacity"]?.links["src"]).toHaveProperty("clip", id("ca"));
    expect(clips(s.project)).toHaveLength(2);
  });

  it("bakes a driven link at every frame, on ripple deletes too", () => {
    const s = store(
      ...stacked(
        clip("z", 0, 60, { keys: { opacity: ramp(0, 1, 60) } }),
        clip("a", 5, 30),
        clip("b", 0, 60),
      ),
    );
    ok(s, set("a", "opacity", "src * src + wiggle(4, 0.1)", { src: { clip: "z" } }));
    ok(s, set("b", "opacity", "src", { src: { clip: "a" } }));
    const reader = () => frames(s.project, 60).map((f) => f.filter((l) => l[0] === 2));
    const before = reader();
    ok(s, { type: "clip.rippleDelete", payload: { clips: [id("ca")] } });
    sameFrames(reader(), before);
  });

  it("bakes a link to an effect or mask that is removed", () => {
    const mask = { type: "mask", id: id("mk"), mode: "add", shape: "ellipse", feather: 0.25 };
    const s = store(...stacked(clip("a", 0, 30, {}, [mask]), clip("b", 0, 30)));
    ok(s, {
      type: "expr.set",
      payload: {
        clip: id("cb"),
        component: "transform",
        path: "opacity",
        source: "src",
        links: {
          src: { clip: id("ca"), component: "mask", effect: id("mk"), path: "feather", delay: 0 },
        },
      },
    });
    expect(opacity(s.project, 1, 0)).toBe(0.25);
    ok(s, { type: "mask.remove", payload: { clip: id("ca"), mask: id("mk") } });
    expect(opacity(s.project, 1, 0)).toBe(0.25);
  });
});

describe("edits keep the motion", () => {
  it("splits a delayed reader where its source's cut reaches it, and rejoins both", () => {
    const s = store(
      ...stacked(clip("a", 0, 60, { keys: { opacity: ramp(0, 1, 60) } }), clip("b", 0, 80)),
    );
    const source = "src * 0.8 + 0.1 + wiggle(2, 0.05)";
    ok(s, set("b", "opacity", source, { src: { clip: "a", delay: 5 * FRAME } }));
    const before = frames(s.project, 80);
    ok(s, { type: "clip.split", payload: { clips: [id("ca")], t: 20 * FRAME } });
    const starts = s.project.sequences[0]!.tracks[1]!.clips.map((c) => c.start / FRAME);
    expect(starts).toEqual([0, 25]);
    sameFrames(frames(s.project, 80), before);
    ok(s, { type: "clip.join", payload: { clips: [id("ca")] } });
    ok(s, { type: "clip.join", payload: { clips: [id("cb")] } });
    expect(clips(s.project)).toHaveLength(2);
    sameFrames(frames(s.project, 80), before);
  });

  it("keeps time and wiggle through a trimmed start, and a freeze holds what is shown", () => {
    const s = store(...stacked(clip("a", 0, 60)));
    ok(s, set("a", "rotation", "time * 30 + wiggle(5, 10)"));
    const before = frames(s.project, 60);
    ok(s, { type: "clip.trim", payload: { clips: [id("ca")], edge: "start", delta: 12 * FRAME } });
    sameFrames(frames(s.project, 60).slice(12), before.slice(12));
    ok(s, {
      type: "clip.freeze",
      payload: { clip: id("ca"), t: 30 * FRAME, duration: 10 * FRAME, id: id("cst") },
    });
    for (const f of frames(s.project, 70).slice(30, 40))
      expect(f[0]![3]).toBeCloseTo(before[30]![0]![3] as number, 9);
    expect(exprsOf(s.project, "st")).toBeUndefined();
  });

  it("splitting any clip of a random rig at any frame leaves every frame the same", () => {
    const names = ["a", "b", "c", "d", "e"];
    const spec = fc.record({
      start: fc.integer({ min: 0, max: 20 }),
      length: fc.integer({ min: 4, max: 40 }),
      keyed: fc.boolean(),
      parent: fc.integer({ min: -3, max: 4 }),
      reads: fc.array(
        fc.record({
          of: fc.integer({ min: 0, max: 4 }),
          path: fc.constantFrom("opacity", "rotation"),
          to: fc.constantFrom("opacity", "rotation", "position.x"),
          delay: fc.integer({ min: 0, max: 7 }),
        }),
        { maxLength: 3 },
      ),
    });
    let split = 0;
    fc.assert(
      fc.property(
        fc.array(spec, { minLength: 2, maxLength: 5 }),
        fc.nat(),
        fc.integer({ min: 1, max: 55 }),
        (specs, which, cut) => {
          const made = specs.map((x, i) => {
            const exprs: Record<string, Expression> = {};
            for (const r of x.reads)
              if (r.of < i)
                exprs[r.to] = expr("value * 0.5 + src / 8 + time / 10 + wiggle(3, 0.1)", {
                  // Whole frames: off the grid, a reader's very end may read under a frame past
                  // its source's cut (decision 0044, "As built").
                  src: {
                    clip: names[r.of] as string,
                    path: r.path,
                    delay: r.delay * FRAME,
                  },
                });
            return clip(names[i] as string, x.start, x.length, {
              opacity: 0.5,
              ...(x.parent >= 0 && x.parent < i ? { parent: id(`c${names[x.parent]}`) } : {}),
              ...(x.keyed ? { keys: { opacity: ramp(0.1, 0.9, x.length - 1) } } : {}),
              ...(Object.keys(exprs).length > 0 ? { exprs } : {}),
            });
          });
          const s = store(...stacked(...made));
          const before = frames(s.project, 62);
          const payload = { clips: [id(`c${names[which % specs.length]}`)], t: cut * FRAME };
          if (!s.dispatch({ type: "clip.split", payload }).ok) return;
          split++;
          sameFrames(frames(s.project, 62), before, 6);
        },
      ),
      { numRuns: 300 },
    );
    expect(split).toBeGreaterThan(40);
  }, 60_000);

  it("a compound keeps the links inside it and settles those across its edge", () => {
    const s = store(
      ...stacked(
        clip("a", 0, 30, { keys: { opacity: ramp(0, 1, 30) } }),
        clip("b", 0, 30),
        clip("c", 0, 30),
      ),
    );
    ok(s, set("b", "opacity", "src", { src: { clip: "a" } }));
    ok(s, set("c", "opacity", "src", { src: { clip: "a" } }));
    const start = serialiseProject({ ...s.project, revision: 0 });
    ok(s, {
      type: "compound.make",
      payload: { clips: [id("ca"), id("cb")], sequence: id("w1"), clip: id("y1") },
    });
    for (const q of s.project.sequences) expect(linkProblems(q)).toEqual([]);
    const inner = s.project.sequences.find((q) => q.id === id("w1"))!;
    const b = inner.tracks.flatMap((t) => t.clips).find((c) => c.id === id("cb"))!;
    expect(JSON.stringify(b.components)).toContain(`"clip":"${id("ca")}"`);
    expect(exprsOf(s.project, "c")?.["opacity"]?.links["src"]).toHaveProperty("baked");
    const reader = frameAt(evaluateSequence(s.project, SEQ), 12 * FRAME).layers.at(-1)!;
    expect(reader.transform.opacity).toBeCloseTo(0.4, 9);
    ok(s, { type: "compound.expand", payload: { clip: id("y1") } });
    for (const q of s.project.sequences) expect(linkProblems(q)).toEqual([]);
    expect(exprsOf(s.project, "b")?.["opacity"]?.links["src"]).toHaveProperty("clip", id("ca"));
    s.undo();
    s.undo();
    expect(serialiseProject({ ...s.project, revision: 0 })).toBe(start);
  });

  it("copies: inside the set a link follows the copy, outside it stays, elsewhere it is baked", () => {
    const s = store(...stacked(clip("a", 0, 30, { opacity: 0.25 }), clip("b", 0, 30)));
    ok(s, set("b", "opacity", "src", { src: { clip: "a" } }));
    const here = s.project.sequences[0]!;
    const [a, b] = clips(s.project) as [Clip, Clip];
    const bound = (copies: Clip[]) =>
      (copies.at(-1)!.components as { exprs?: Record<string, Expression> }[])[0]?.exprs?.["opacity"]
        ?.links["src"];
    const both = new Map([
      [a.id, id("na")],
      [b.id, id("nb")],
    ]);
    expect(bound(remapReferences([a, b], both, here, here))).toHaveProperty("clip", id("na"));
    const one = new Map([[b.id, id("nb")]]);
    expect(bound(remapReferences([b], one, here, here))).toHaveProperty("clip", a.id);
    expect(bound(remapReferences([b], one, null, here))).toEqual({ baked: { value: 0.25 } });
    expect(bound(remapReferences([b], one, null))).toBeUndefined();
  });

  it("a copy pasted over its own source is settled, and the original is left alone (found by the fuzz test)", () => {
    for (const [start, duration] of [
      [10, 10],
      [0, 30],
    ] as const) {
      const s = store(...stacked(clip("a", 0, 30, { opacity: 0.25 }), clip("b", 0, 30)));
      ok(s, set("b", "opacity", "src", { src: { clip: "a" } }));
      const before = serialiseProject({ ...s.project, revision: 0 });
      const b = clips(s.project)[1]!;
      // The copy shares the project's own (frozen) components.
      const pasted = { ...b, id: id("nb"), start: start * FRAME, duration: duration * FRAME };
      ok(s, {
        type: "clip.paste",
        payload: { tracks: [{ track: s.project.sequences[0]!.tracks[0]!.id, clips: [pasted] }] },
      });
      const source = exprsOf(s.project, "b")?.["opacity"]?.links["src"];
      if (start > 0) expect(source).toHaveProperty("clip", id("ca"));
      else expect(source).toEqual({ baked: { value: 0.25 } });
      s.undo();
      expect(serialiseProject({ ...s.project, revision: 0 })).toBe(before);
    }
  });

  it("pasting attributes that would close a circle is refused", () => {
    const s = store(...stacked(clip("a", 0, 30, {}), clip("b", 0, 30, {})));
    ok(s, set("b", "opacity", "src", { src: { clip: "a" } }));
    const components = clips(s.project)[1]!.components;
    const command = { type: "clip.pasteAttributes", payload: { clips: [id("ca")], components } };
    expect(fails(s, command)).toMatch(/cycle/);
  });
});

describe("for the editor", () => {
  it("lists the numbers of a component and tries an expression without changing anything", () => {
    const s = store(...stacked(clip("a", 0, 30, {}), clip("b", 0, 30, { rotation: 10 })));
    const here = s.project.sequences[0]!;
    const paths = drivablePaths(clips(s.project)[0]!.components[0] as never);
    expect(paths).toEqual(
      expect.arrayContaining(["position.x", "position.y", "scale.x", "rotation", "opacity"]),
    );
    expect(paths.some((p) => /flip|fit|keys|uniform/.test(p))).toBe(false);
    const target = { clip: id("ca"), component: "transform", path: "rotation" };
    const tried = (source: string, links: Record<string, Link> = {}) =>
      tryExpression(here, target, expr(source, links), 0);
    const b = { clip: "b", path: "rotation" };
    expect(tried("src * 2 + 1", { src: b })).toEqual({ ok: true, value: 21, links: { src: 10 } });
    expect(tried("src *", { src: b })).toMatchObject({ ok: false, offset: 5 });
    expect(tried("src", { src: { clip: "a", path: "rotation" } })).toMatchObject({ ok: false });
    expect(exprsOf(s.project, "a")).toBeUndefined();
  });
});

describe("clip.stagger", () => {
  it("starts each clip a step after the one before, in either order, in one undo step", () => {
    const s = store(...stacked(clip("a", 10, 20), clip("b", 3, 20), clip("c", 40, 20)));
    const starts = () => clips(s.project).map((c) => c.start / FRAME);
    const stagger = (order: string): Command => ({
      type: "clip.stagger",
      payload: { clips: ["a", "b", "c"].map((n) => id(`c${n}`)), step: 4 * FRAME, order },
    });
    ok(s, stagger("selection"));
    expect(starts()).toEqual([10, 14, 18]);
    s.undo();
    expect(starts()).toEqual([10, 3, 40]);
    // The top track first.
    ok(s, stagger("track"));
    expect(starts()).toEqual([48, 44, 40]);
  });

  it("refuses an overlap on one track, and a magnetic track", () => {
    const one = track("v1", "video", [clip("a", 0, 20), clip("b", 30, 20)]);
    const command = {
      type: "clip.stagger",
      payload: { clips: [id("ca"), id("cb")], step: 5 * FRAME },
    };
    expect(fails(store(one), command)).toMatch(/overlap/);
    const packed = { ...one, magnetic: true, clips: [clip("a", 0, 20), clip("b", 20, 20)] };
    expect(fails(store(packed), command)).toMatch(/magnetic/);
  });
});

describe("the counter", () => {
  it("writes its number, rounded and grouped", () => {
    const f = { decimals: 0, prefix: "", suffix: "", grouping: "comma" as const };
    expect(counterText(1234567.5, f)).toBe("1,234,568");
    expect(counterText(-0.2, f)).toBe("0");
    expect(counterText(-1234.5, { ...f, decimals: 2, prefix: "$" })).toBe("$-1,234.50");
    expect(counterText(1234.5, { ...f, decimals: 1, grouping: "period" })).toBe("1.234,5");
    expect(counterText(999, { ...f, suffix: "%" })).toBe("999%");
    expect(counterText(1000, { ...f, grouping: "none" })).toBe("1000");
    expect(counterText(1000, { ...f, grouping: "space" })).toBe("1 000");
  });

  it("replaces a text's words, and can be keyed and driven", () => {
    const s = store(
      track("x1", "text", []),
      ...stacked(clip("a", 0, 60, { keys: { rotation: ramp(0, 60, 60) } })),
    );
    ok(s, {
      type: "text.add",
      payload: {
        track: id("tx1"),
        id: id("ct"),
        start: 0,
        duration: 60 * FRAME,
        content: "words",
        runs: [{ start: 0, end: 2, style: { size: 40 } }],
      },
    });
    const shown = (f: number) =>
      frameTextAt(
        evaluateSequence(s.project, SEQ).layers.find((l) => l.clips.some((c) => c.text))!.clips[0]!
          .text!,
        f * FRAME,
        1920,
        1080,
      );
    const counter = (fields: Fields | null): Command => ({
      type: "text.setCounter",
      payload: { clips: [id("ct")], counter: fields },
    });
    expect(shown(0).content).toBe("words");
    ok(s, counter({ suffix: "!" }));
    expect(shown(0).content).toBe("0!");
    expect(shown(0).spans).toHaveLength(1);
    const target = { clips: [id("ct")], component: "counter" };
    ok(s, { type: "keyframe.add", payload: { ...target, fields: ["value"], time: 0 } });
    ok(s, {
      type: "component.setMany",
      payload: { ...target, field: "value", value: 3000, time: 30 * FRAME },
    });
    expect(shown(15).content).toBe("1,500!");
    ok(s, set("t", "value", "value + src", { src: { clip: "a", path: "rotation" } }, "counter"));
    expect(shown(15).content).toBe("1,515!");
    ok(s, counter(null));
    expect(shown(15).content).toBe("words");
    fails(s, { type: "text.setCounter", payload: { clips: [id("ca")], counter: {} } });
  });
});

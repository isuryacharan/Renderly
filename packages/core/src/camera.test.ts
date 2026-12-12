// The camera layer (S7.4, decision 0043): the view folded into the layers below, how cameras
// compose with each other, with parents and with compounds, and the commands that make and move one.

import { describe, expect, it } from "vitest";
import "./basic-commands";
import "./compound-commands";
import "./editing-commands";
import "./item-commands";
import "./keyframe-commands";
import "./layout";
import "./reference-commands";
import "./timeline-commands";
import { outerAt, viewMatrix } from "./camera";
import type { Command } from "./commands";
import { outerScale, placedMatrix } from "./compound";
import { evaluateSequence, frameAt, nullsAt } from "./evaluate";
import { clipBox } from "./layout";
import {
  applyMatrix,
  composeMatrices,
  IDENTITY_MATRIX,
  invertMatrix,
  layerMatrix,
  multiplyMatrices,
  translationMatrix,
  type Mat3,
} from "./matrix";
import { serialiseProject } from "./migrate";
import { motionOffsets, motionPlacements } from "./motion";
import { storedPlacement } from "./references";
import { CURRENT_VERSION, projectSchema, type Clip, type Project, type Track } from "./schema";
import { ProjectStore } from "./store";
import { isAdjustment, isCamera } from "./timeline";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const FRAME = SEC / 30;
const SEQ = id("sq");
const AV = id("mav");
const W = 1920;
const H = 1080;
type Fields = Record<string, unknown>;

const base = (name: string, start: number, duration: number) => ({
  id: id(`c${name}`),
  start: start * FRAME,
  duration: duration * FRAME,
  in: 0,
  speed: 1,
  enabled: true,
});
const clip = (name: string, start: number, duration: number, transform: Fields = {}): Clip =>
  ({
    ...base(name, start, duration),
    media: AV,
    components: [{ type: "transform", ...transform }],
  }) as Clip;
const camera = (name: string, start: number, duration: number, fields: Fields = {}): Clip =>
  ({
    ...base(name, start, duration),
    components: [{ type: "camera", ...fields }],
  }) as unknown as Clip;
const track = (name: string, kind: Track["kind"], clips: Clip[], more: Fields = {}) => ({
  id: id(`t${name}`),
  kind,
  name: "",
  locked: false,
  hidden: false,
  muted: false,
  magnetic: false,
  clips,
  ...more,
});
type Tracks = ReturnType<typeof track>[];

function project(tracks: Tracks, nested?: Tracks): Project {
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Camera",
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
    sequences: [
      { id: SEQ, name: "Main", width: W, height: H, fps: [30, 1], tracks },
      ...(nested
        ? [
            {
              id: id("nest"),
              name: "Nested",
              width: W,
              height: H,
              fps: [30, 1],
              tracks: nested,
            },
          ]
        : []),
    ],
  });
}

const graphOf = (p: Project) => evaluateSequence(p, SEQ);
function placed(p: Project, name: string, frame: number): Mat3 {
  const layer = frameAt(graphOf(p), frame * FRAME).layers.find((l) => l.clip === id(`c${name}`));
  if (!layer) throw new Error(`no layer ${name} at ${frame}`);
  return placedMatrix(layer.transform, W, H);
}
function close(a: Mat3, b: Mat3) {
  a.forEach((v, i) => expect(Math.abs(v - (b[i] as number))).toBeLessThan(1e-7));
}
/** A layer matrix from stored fields. */
const own = (fields: Fields) =>
  layerMatrix(storedPlacement({ components: [{ type: "transform", ...fields }] }), W, H);
const view = (fields: Fields) =>
  viewMatrix(storedPlacement({ components: [{ type: "camera", ...fields }] }), W, H);

const PIC = { position: [0.1, -0.05], scale: [0.5, 0.6], rotation: 12 };
const LOW = { position: [0.2, 0.1], scale: [0.5, 0.5], rotation: -20 };
const HIGH = { position: [-0.1, 0.05], scale: [0.8, 0.7], rotation: 33, anchor: [0.1, 0.2] };

describe("what a camera shows", () => {
  it("changes nothing at rest, to the last bit", () => {
    const p = project([track("v", "video", [clip("a", 0, 30, PIC)]), track("e", "effect", [])]);
    const q = project([
      track("v", "video", [clip("a", 0, 30, PIC)]),
      track("e", "effect", [camera("k", 0, 30)]),
    ]);
    close(view({}), IDENTITY_MATRIX);
    close(placed(q, "a", 5), placed(p, "a", 5));
  });

  it("fills the frame with its viewfinder: half the size is 200%, and its corners land on the frame's", () => {
    const v = view(LOW);
    const k = own(LOW);
    for (const [x, y] of [
      [0, 0],
      [W, 0],
      [W, H],
      [0, H],
    ] as const) {
      // A viewfinder corner, in frame pixels: the frame-sized rectangle placed by K.
      const corner = applyMatrix(k, x - W / 2, y - H / 2);
      const seen = applyMatrix(v, ...corner);
      expect(seen[0]).toBeCloseTo(x, 6);
      expect(seen[1]).toBeCloseTo(y, 6);
    }
    close(v, multiplyMatrices(translationMatrix(W / 2, H / 2), invertMatrix(k) as Mat3));
  });

  it("moves the tracks below its own while it covers the time, and nothing on or above it", () => {
    const p = project([
      track("v", "video", [clip("a", 0, 60, PIC)]),
      track("e", "effect", [camera("k", 10, 20, LOW)]),
      track("w", "video", [clip("b", 0, 60, PIC)]),
    ]);
    close(placed(p, "a", 15), multiplyMatrices(view(LOW), own(PIC)));
    close(placed(p, "b", 15), own(PIC));
    close(placed(p, "a", 9), own(PIC));
    close(placed(p, "a", 30), own(PIC));
  });

  it("stacks: the higher camera films what the lower one shows; two on a track cut", () => {
    const p = project([
      track("v", "video", [clip("a", 0, 60, PIC)]),
      track("e", "effect", [camera("k", 0, 30, LOW), camera("q", 30, 30, HIGH)]),
      track("f", "effect", [camera("m", 0, 30, HIGH)]),
    ]);
    close(placed(p, "a", 5), composeMatrices(view(HIGH), view(LOW), own(PIC)));
    close(placed(p, "a", 30), multiplyMatrices(view(HIGH), own(PIC)));
    // A blur's samples on either side of the cut keep the camera of the frame's own time.
    const layer = graphOf(p).layers[0]?.clips[0];
    expect(layer?.cameras?.map((c) => c.clip)).toEqual([id("ck"), id("cq"), id("cm")]);
  });

  it("leaves out disabled cameras and those on hidden tracks", () => {
    const off = { ...camera("k", 0, 30, LOW), enabled: false };
    const p = project([
      track("v", "video", [clip("a", 0, 60, PIC)]),
      track("e", "effect", [off]),
      track("f", "effect", [camera("m", 0, 30, HIGH)], { hidden: true }),
    ]);
    close(placed(p, "a", 5), own(PIC));
    expect(graphOf(p).layers[0]?.clips[0]?.cameras).toBeUndefined();
  });

  it("composes inside a compound and with a camera outside it", () => {
    const COMP = { position: [0.05, 0], scale: [0.7, 0.7], rotation: 8 };
    const compound = {
      ...base("n", 0, 60),
      sequence: id("nest"),
      components: [{ type: "transform", ...COMP }],
    } as unknown as Clip;
    const p = project(
      [track("v", "video", [compound]), track("e", "effect", [camera("k", 0, 60, HIGH)])],
      [
        track("nv", "video", [clip("a", 0, 60, PIC)]),
        track("ne", "effect", [camera("j", 0, 60, LOW)]),
      ],
    );
    // V_outer · O · F · V_inner · L, the nested frame being the outer one's size (F is the centring).
    const centring = translationMatrix(-W / 2, -H / 2);
    close(placed(p, "a", 5), composeMatrices(view(HIGH), own(COMP), centring, view(LOW), own(PIC)));
  });

  it("is placed by its parent, and can be one", () => {
    const PARENT = { position: [0.1, 0.1], rotation: 15, scale: [0.9, 0.9] };
    const centring = translationMatrix(-W / 2, -H / 2);
    const nul = {
      ...base("p", 0, 60),
      components: [{ type: "transform", ...PARENT }, { type: "null" }],
    } as unknown as Clip;
    const p = project([
      track("v", "video", [clip("a", 0, 60, PIC)]),
      track("e", "effect", [camera("k", 0, 60, { ...LOW, parent: id("cp") })]),
      track("f", "effect", [nul]),
    ]);
    const k = composeMatrices(own(PARENT), centring, own(LOW));
    const v = multiplyMatrices(translationMatrix(W / 2, H / 2), invertMatrix(k) as Mat3);
    close(placed(p, "a", 5), multiplyMatrices(v, own(PIC)));
    // A picture parented to the camera that films it stays where it is on screen.
    const pinned = project([
      track("v", "video", [clip("a", 0, 60, { ...PIC, parent: id("ck") })]),
      track("e", "effect", [camera("k", 0, 60, LOW)]),
    ]);
    close(placed(pinned, "a", 5), own(PIC));
    // Nulls show their handle where the camera puts them.
    const handle = project([
      track("n", "effect", [nul]),
      track("e", "effect", [camera("k", 0, 60, LOW)]),
    ]);
    const at = nullsAt(handle.sequences[0] as Project["sequences"][number], 5 * FRAME)[0];
    close(placedMatrix(at?.transform as never, W, H), multiplyMatrices(view(LOW), own(PARENT)));
  });

  it("never draws, and leaves adjustment layers in screen space", () => {
    const adjustment = {
      ...base("d", 0, 60),
      components: [{ type: "transform" }, { type: "adjust", saturation: -1 }],
    } as unknown as Clip;
    const p = project([
      track("v", "video", [clip("a", 0, 60)]),
      track("d", "effect", [adjustment]),
      track("e", "effect", [camera("k", 0, 60, LOW)]),
    ]);
    const layers = frameAt(graphOf(p), FRAME).layers;
    expect(layers.map((l) => l.clip)).toEqual([id("ca"), id("cd")]);
    expect(layers[1]?.transform.nest).toBeUndefined();
    expect(isCamera(camera("k", 0, 1))).toBe(true);
    expect(isAdjustment(camera("k", 0, 1))).toBe(false);
  });

  it("gives effects the scale above the clip's own: the zoom, and exactly 1 without one", () => {
    const p = project([
      track("v", "video", [clip("a", 0, 60, PIC)]),
      track("e", "effect", [camera("k", 10, 20, { ...LOW, scale: [0.25, 0.25] })]),
    ]);
    const scaleAt = (frame: number) =>
      outerScale(frameAt(graphOf(p), frame * FRAME).layers[0]?.transform as never, W, H);
    expect(scaleAt(5)).toBe(1);
    expect(scaleAt(15)).toBeCloseTo(4, 9);
  });

  it("changes the frame hash with a camera's keys, and not for a camera above nothing", () => {
    const keyed = (v: number) =>
      camera("k", 0, 60, {
        keys: {
          scale: [
            { t: 0, v: [1, 1], ease: "linear" },
            { t: 30 * FRAME, v: [v, v], ease: "linear" },
          ],
        },
      });
    const hash = (k: Clip[], at: "over" | "under") => {
      const films = track("e", "effect", k);
      const pictures = track("v", "video", [clip("a", 0, 60, PIC)]);
      const p = project(at === "over" ? [pictures, films] : [films, pictures]);
      return frameAt(graphOf(p), 10 * FRAME).hash;
    };
    expect(hash([keyed(0.5)], "over")).not.toBe(hash([keyed(0.6)], "over"));
    expect(hash([keyed(0.5)], "under")).toBe(hash([], "under"));
    expect(hash([keyed(0.5)], "over")).not.toBe(hash([], "over"));
  });
});

describe("a camera's motion blur", () => {
  it("is each sample's own view, with the clip itself held where the frame has it", () => {
    const p = project([
      track("v", "video", [clip("a", 0, 60, PIC)]),
      track("e", "effect", [
        camera("k", 0, 60, {
          motionBlur: true,
          keys: {
            position: [
              { t: 0, v: [0, 0], ease: "linear" },
              { t: 60 * FRAME, v: [0.6, 0], ease: "linear" },
            ],
          },
        }),
      ]),
    ]);
    const graph = graphOf(p);
    const c = graph.layers[0]?.clips[0];
    expect(c?.motionBlur).toBeUndefined();
    const offsets = motionOffsets(FRAME, 360, 4);
    const samples = motionPlacements(c?.transform as never, c?.keys, 0, offsets, undefined, {
      at: (offset) => ({
        outer: view({ position: [(0.6 * (30 * FRAME + offset)) / (60 * FRAME), 0] }),
        size: [W, H],
        frame: [W, H],
        planes: [],
      }),
      fixed: true,
    });
    expect(samples).toHaveLength(4);
    expect(new Set(samples?.map((s) => s.x))).toEqual(new Set([PIC.position[0]]));
    expect(samples?.[0]?.nest?.outer).not.toEqual(samples?.[3]?.nest?.outer);
  });
});

describe("a camera's commands", () => {
  const store = (p: Project) => new ProjectStore(p);
  const run = (s: ProjectStore, command: Command) => {
    const result = s.dispatch(command);
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result;
  };
  const component = (s: ProjectStore, name: string) =>
    s.project.sequences
      .flatMap((q) => q.tracks.flatMap((t) => t.clips))
      .find((c) => c.id === id(`c${name}`))?.components[0] as Fields;

  it("camera.add puts one on the top free effect track, else on a new one above everything", () => {
    const s = store(project([track("e", "effect", []), track("v", "video", [clip("a", 0, 60)])]));
    const add = (name: string) => ({
      type: "camera.add",
      payload: {
        sequence: SEQ,
        id: id(`c${name}`),
        track: id(`t${name}`),
        start: 0,
        duration: 60 * FRAME,
      },
    });
    const before = serialiseProject({ ...s.project, revision: 0 });
    run(s, add("k"));
    run(s, add("q"));
    expect(s.project.sequences[0]?.tracks.map((t) => t.kind)).toEqual([
      "effect",
      "video",
      "effect",
    ]);
    expect(component(s, "q")).toEqual({
      type: "camera",
      position: [0, 0],
      scale: [1, 1],
      rotation: 0,
      anchor: [0, 0],
      motionBlur: false,
    });
    s.undo();
    s.undo();
    expect(serialiseProject({ ...s.project, revision: 0 })).toBe(before);
  });

  it("refuses a camera off an effect track, with a picture's components, or flipped by its parent", () => {
    expect(() => project([track("v", "video", [camera("k", 0, 30)])])).toThrow(/camera/);
    for (const extra of [{ type: "transform" }, { type: "null" }, { type: "adjust" }]) {
      const k = camera("k", 0, 30);
      (k.components as unknown[]).push(extra);
      expect(() => project([track("e", "effect", [k])])).toThrow(/cannot also hold/);
    }
    const s = store(
      project([
        track("v", "video", [clip("a", 0, 60, { flipX: true })]),
        track("e", "effect", [camera("k", 0, 60, LOW)]),
      ]),
    );
    const result = s.dispatch({
      type: "transform.parent",
      payload: { clips: [id("ck")], parent: id("ca"), keepPlace: true, time: 0 },
    });
    expect(result.ok).toBe(false);
    // Without keeping its place it may.
    run(s, {
      type: "transform.parent",
      payload: { clips: [id("ck")], parent: id("ca"), time: 0 },
    });
    expect(component(s, "k")["parent"]).toBe(id("ca"));
    run(s, { type: "component.reset", payload: { clips: [id("ck")], component: "camera" } });
    expect(component(s, "k")).toMatchObject({ scale: [1, 1], parent: id("ca") });
  });

  it("splits and keys like any clip, with no frame changed", () => {
    const keys = {
      position: [
        { t: 0, v: [0, 0], ease: "bezier" },
        { t: 50 * FRAME, v: [0.4, 0.2], ease: "linear" },
      ],
    };
    const s = store(
      project([
        track("v", "video", [clip("a", 0, 60, PIC)]),
        track("e", "effect", [camera("k", 0, 60, { ...LOW, keys })]),
      ]),
    );
    const before = [3, 20, 21, 45].map((f) => placed(s.project, "a", f));
    run(s, {
      type: "clip.split",
      payload: { clips: [id("ck")], t: 21 * FRAME },
    });
    expect(s.project.sequences[0]?.tracks[1]?.clips).toHaveLength(2);
    [3, 20, 21, 45].forEach((f, i) => close(placed(s.project, "a", f), before[i] as Mat3));
    run(s, {
      type: "keyframe.add",
      payload: {
        clips: [id("ck")],
        component: "camera",
        fields: ["rotation"],
        time: 5 * FRAME,
      },
    });
    expect((component(s, "k")["keys"] as Fields)["rotation"]).toHaveLength(1);
  });

  const preset = {
    kind: "in" as const,
    duration: 30 * FRAME,
    keys: {
      scale: [
        { t: 0, v: 1 },
        { t: 1, v: 2 },
      ],
      position: [
        { t: 0, v: [0, 0] as [number, number] },
        { t: 1, v: [0.2, -0.1] as [number, number] },
      ],
      rotation: [
        { t: 0, v: 0 },
        { t: 1, v: 10 },
      ],
      opacity: [
        { t: 0, v: 0 },
        { t: 1, v: 1 },
      ],
    },
  };

  it("a preset moves what a camera films as it moves a clip, in one step", () => {
    const apply = (p: Project, name: string, stretch = false) => {
      const s = store(p);
      const before = serialiseProject({ ...s.project, revision: 0 });
      run(s, {
        type: "animation.apply",
        payload: { clips: [id(`c${name}`)], name: "Push in", preset, ...(stretch && { stretch }) },
      });
      const after = s.project;
      s.undo();
      expect(serialiseProject({ ...s.project, revision: 0 })).toBe(before);
      return after;
    };
    const tracks = (): Tracks => [
      track("v", "video", [clip("a", 0, 60)]),
      track("e", "effect", [camera("k", 0, 60)]),
    ];
    const byClip = apply(project(tracks()), "a");
    const byCamera = apply(project(tracks()), "k");
    for (const frame of [0, 30, 59])
      close(placed(byCamera, "a", frame), placed(byClip, "a", frame));
    expect((component(store(byCamera), "k")["keys"] as Fields)["opacity"]).toBeUndefined();
    // Stretched, its end is the clip's.
    const long = component(store(apply(project(tracks()), "k", true)), "k")["keys"] as {
      scale: { t: number }[];
    };
    expect(long.scale.map((k) => k.t)).toEqual([0, 60 * FRAME]);
  });

  it("a preset on a camera already zoomed and turned moves the picture the same on screen", () => {
    const start = { position: [0.1, 0.05], scale: [0.5, 0.5], rotation: 25 };
    const s = store(
      project([
        track("v", "video", [clip("a", 0, 60, PIC)]),
        track("e", "effect", [camera("k", 0, 60, start)]),
      ]),
    );
    const before = placed(s.project, "a", 0);
    run(s, {
      type: "animation.apply",
      payload: { clips: [id("ck")], preset: { ...preset, kind: "out", duration: 60 * FRAME } },
    });
    // The whole preset as one movement of the screen about the frame's centre.
    const moved = composeMatrices(
      own({ position: [0.2, -0.1], scale: [2, 2], rotation: 10 }),
      translationMatrix(-W / 2, -H / 2),
      before,
    );
    const end = store(s.project).project;
    const cameras = evaluateSequence(end, SEQ).layers[0]?.clips[0]?.cameras;
    const keys = cameras?.[0]?.keys;
    const last = (field: "position" | "scale" | "rotation") => keys?.[field]?.at(-1)?.v;
    close(
      multiplyMatrices(
        view({ position: last("position"), scale: last("scale"), rotation: last("rotation") }),
        own(PIC),
      ),
      moved,
    );
  });

  it("refuses a preset of opacity alone on a camera", () => {
    const s = store(project([track("e", "effect", [camera("k", 0, 60)])]));
    const result = s.dispatch({
      type: "animation.apply",
      payload: {
        clips: [id("ck")],
        preset: { kind: "in", keys: { opacity: preset.keys.opacity } },
      },
    });
    expect(result).toMatchObject({ ok: false });
  });

  it("aligns what people see: a clip under a camera lands on the frame's edge on screen", () => {
    const s = store(
      project([
        track("v", "video", [clip("a", 0, 60, { scale: [0.2, 0.2], position: [0.1, 0.1] })]),
        track("e", "effect", [camera("k", 0, 60, LOW)]),
      ]),
    );
    run(s, {
      type: "layout.align",
      payload: { sequence: SEQ, clips: [id("ca")], edge: "left", to: "frame", time: 0 },
    });
    const sequence = s.project.sequences[0] as Project["sequences"][number];
    const aligned = sequence.tracks[0]?.clips[0] as Clip;
    expect(clipBox(s.project, sequence, aligned, 0).left).toBeCloseTo(0, 9);
    close(outerAt(sequence, aligned, 0) as Mat3, view(LOW));
  });

  it("leaves captions where they are", () => {
    const words = {
      type: "captions",
      words: [{ text: "Hi", start: 0, end: SEC }],
    };
    const caption = (name: string) =>
      ({ ...base(name, 0, 60), components: [words] }) as unknown as Clip;
    const text = {
      ...base("txt", 0, 60),
      components: [{ type: "transform" }, { type: "text", content: "Hi" }],
    } as unknown as Clip;
    const p = project([
      track("v", "video", [clip("pa", 0, 60)]),
      track("x", "text", [text]),
      track("s", "text", [caption("cap")], { captions: true }),
      track("e", "effect", [camera("cam", 0, 60, LOW)]),
    ]);
    const at = frameAt(graphOf(p), 0).layers;
    const nest = (name: string) => at.find((l) => l.clip === id(`c${name}`))?.transform.nest;
    expect(at).toHaveLength(3);
    expect(nest("pa")).toBeDefined();
    expect(nest("txt")).toBeDefined();
    expect(nest("cap")).toBeUndefined();
  });
});

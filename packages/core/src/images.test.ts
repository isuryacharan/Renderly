import { describe, expect, it } from "vitest";
import "./basic-commands";
import "./editing-commands";
import "./media-commands";
import "./remap-command";
import "./reverse-command";
import "./timeline-commands";
import { evaluateAudio } from "./evaluate-audio";
import { evaluateSequence } from "./evaluate";
import { CURRENT_VERSION, projectSchema, type Clip, type Project } from "./schema";
import { ProjectStore } from "./store";
import {
  checkTimeline,
  hasPicture,
  IMAGE_DURATION,
  isStill,
  sourceDuration,
  STICKER_SPAN,
} from "./timeline";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const SEQ = id("sq");
const V = id("tv");
const STILL = id("mst");
const GIF = id("mgf");
/** One loop of the animation: 0.7 s. */
const LOOP = 493_920_000;

const media = (name: string, animation?: { frames: number; loop: number }) => ({
  id: name,
  name: `${name}.png`,
  link: "copy",
  path: `${name}.png`,
  fingerprint: { size: 1, modified: 1, head: name },
  duration: IMAGE_DURATION,
  image: { width: 400, height: 300, format: "png", ...(animation ? { animation } : {}) },
});
const clip = (name: string, item: string, start: number, duration: number, extra = {}) => ({
  id: id(name),
  media: item,
  start: start * SEC,
  duration: duration * SEC,
  in: 0,
  speed: 1,
  enabled: true,
  components: [],
  ...extra,
});

function raw(clips: unknown[] = []) {
  const track = (name: string, kind: string, own: unknown[]) => ({
    id: name,
    kind,
    name: "",
    locked: false,
    hidden: false,
    muted: false,
    magnetic: false,
    clips: own,
  });
  return {
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pr"),
    name: "Pictures",
    revision: 0,
    packs: [],
    media: [media(STILL), media(GIF, { frames: 7, loop: LOOP })],
    luts: [],
    fonts: [],
    sequences: [
      {
        id: SEQ,
        name: "Main",
        width: 1920,
        height: 1080,
        fps: [30, 1],
        sampleRate: 48_000,
        tracks: [track(V, "video", clips), track(id("ta"), "audio", [])],
        markers: [],
      },
    ],
  };
}
const open = (clips: unknown[] = []) => new ProjectStore(projectSchema().parse(raw(clips)));
const clips = (p: Project): readonly Clip[] => p.sequences[0]!.tracks[0]!.clips;
const run = (store: ProjectStore, type: string, payload: object) => {
  const result = store.dispatch({ type, payload } as Parameters<ProjectStore["dispatch"]>[0]);
  if (result.ok) expect(checkTimeline(store.project)).toEqual([]);
  return result;
};

describe("images as media (decision 0064)", () => {
  it("is a picture with no sound and no end of its own", () => {
    const p = open().project;
    expect(p.media.map(hasPicture)).toEqual([true, true]);
    expect(sourceDuration(p, { media: STILL } as Clip)).toBe(STICKER_SPAN);
    expect([isStill(p, { media: STILL }), isStill(p, { media: GIF })]).toEqual([true, false]);
  });

  it("refuses an item that is both an image and a video", () => {
    const project = raw();
    Object.assign(project.media[0] as object, {
      video: { width: 1, height: 1, fps: [30, 1], codec: "avc" },
    });
    expect(projectSchema().safeParse(project).success).toBe(false);
  });

  it("goes on a video track at any length, and not on an audio track", () => {
    const store = open();
    const add = (track: string, duration: number) =>
      run(store, "clip.add", {
        track,
        clips: [{ id: id("cnew"), media: STILL, start: 0, duration, in: 0 }],
      });
    expect(add(id("ta"), SEC)).toMatchObject({ ok: false, error: { code: "rejected" } });
    expect(add(V, 60 * SEC)).toMatchObject({ ok: true });
    expect(clips(store.project)[0]?.duration).toBe(60 * SEC);
  });

  it("trims without a source limit at both ends, a still and an animation alike", () => {
    for (const item of [STILL, GIF]) {
      const store = open([clip("a", item, 10, 5, { markers: [{ id: id("mk"), t: SEC }] })]);
      const trim = (edge: string, seconds: number) =>
        run(store, "clip.trim", {
          clips: [id("a")],
          edge,
          delta: seconds * SEC,
        });
      expect(trim("end", 100)).toMatchObject({ ok: true });
      expect(clips(store.project)[0]).toMatchObject({
        start: 10 * SEC,
        duration: 105 * SEC,
        in: 0,
      });
      expect(trim("start", -4)).toMatchObject({ ok: true });
      const [a] = clips(store.project);
      expect(a).toMatchObject({ start: 6 * SEC, duration: 109 * SEC });
      // What showed at 10 s still does: the source moved on by whole loops, the marker with it.
      const at10 = (a?.in ?? 0) + 4 * SEC;
      expect(a?.in).toBeGreaterThanOrEqual(0);
      if (item === GIF) expect(at10 % LOOP).toBe(0);
      expect((a?.markers?.[0]?.t ?? 0) - at10).toBe(SEC);
    }
  });

  it("gives a still no speed, reverse or freeze; an animation plays at another speed", () => {
    const store = open([clip("a", STILL, 0, 5), clip("b", GIF, 5, 5)]);
    const speed = (name: string) => run(store, "clip.speed", { clips: [id(name)], speed: 2 });
    expect(speed("a")).toMatchObject({ ok: false, error: { code: "rejected" } });
    expect(speed("b")).toMatchObject({ ok: true });
    expect(clips(store.project)[1]).toMatchObject({ speed: 2, duration: 2.5 * SEC });
    for (const name of ["a", "b"])
      expect(run(store, "clip.reverse", { clips: [id(name)], reversed: true })).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining("cannot play backwards") },
      });
    expect(
      run(store, "clip.freeze", {
        clip: id("a"),
        t: SEC,
        id: id("f"),
        duration: SEC,
      }),
    ).toMatchObject({ ok: false });
  });

  it("takes a time remap when it is animated, and none when it is a still", () => {
    const store = open([clip("a", GIF, 0, 5), clip("b", STILL, 5, 5)]);
    expect(run(store, "clip.remap", { clips: [id("b")], on: true })).toMatchObject({ ok: false });
    expect(run(store, "clip.remap", { clips: [id("a")], on: true })).toMatchObject({ ok: true });
    // Its frames are read at the remapped time, not at the clip's.
    const graph = evaluateSequence(store.project, SEQ);
    const piece = graph.layers.flatMap((l) => l.clips).find((c) => c.media === GIF);
    expect(piece).toMatchObject({ image: true });
    expect(piece?.source).toBeDefined();
  });

  it("splits into halves that read on, and cannot be removed while a clip shows it", () => {
    const store = open([clip("a", GIF, 0, 5)]);
    expect(run(store, "clip.split", { clips: [id("a")], t: 2 * SEC })).toMatchObject({ ok: true });
    expect(clips(store.project).map((c) => [c.start, c.in])).toEqual([
      [0, 0],
      [2 * SEC, 2 * SEC],
    ]);
    expect(run(store, "media.remove", { ids: [GIF] })).toMatchObject({ ok: false });
    expect(run(store, "media.remove", { ids: [GIF], withClips: true })).toMatchObject({
      ok: true,
    });
    expect(clips(store.project)).toHaveLength(0);
  });

  it("reaches the frame graph as an image, and makes no sound", () => {
    const { project } = open([clip("a", STILL, 0, 5)]);
    const graph = evaluateSequence(project, SEQ);
    expect(graph.layers[0]?.clips[0]).toMatchObject({ media: STILL, image: true });
    expect(evaluateAudio(project, SEQ).voices).toEqual([]);
  });
});

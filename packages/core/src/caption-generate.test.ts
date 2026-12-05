import { describe, expect, it } from "vitest";
import "./timeline-commands";
import "./caption-commands";
import "./audio-commands";
import { captionSources, captionWordsFrom } from "./caption-generate";
import { captionTimeOf, captionsOf, isCaptionTrack } from "./captions";
import type { Command } from "./commands";
import { serialiseProject } from "./migrate";
import { CURRENT_VERSION, projectSchema, type Clip, type Project, type Track } from "./schema";
import { ProjectStore } from "./store";
import { checkTimeline, clipTiming, sourceSpan } from "./timeline";
import { presetCurve, sourceOffset } from "./timemap";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const s = (seconds: number) => Math.round(seconds * SEC);

const SEQ = id("sq");
const V1 = id("tv1");
const V2 = id("tv2");
const A1 = id("ta1");
const AV = id("mav");
const MUTE = id("msx");

const clip = (
  clipId: string,
  start: number,
  duration: number,
  at: number,
  more: Partial<Clip> = {},
): Clip => ({
  id: id(clipId),
  media: AV,
  start: s(start),
  duration: s(duration),
  in: s(at),
  speed: 1,
  enabled: true,
  components: [],
  ...more,
});

const track = (
  trackId: string,
  kind: Track["kind"],
  clips: Clip[],
  more: Partial<Track> = {},
): Track => ({
  id: trackId,
  kind,
  name: "",
  locked: false,
  hidden: false,
  muted: false,
  solo: false,
  magnetic: false,
  clips,
  ...more,
});

const media = (mediaId: string, audio: boolean) => ({
  id: mediaId,
  name: `${mediaId}.mp4`,
  link: "handle",
  path: `${mediaId}.mp4`,
  fingerprint: { size: 1, modified: 1, head: "x" },
  duration: s(120),
  video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" },
  ...(audio ? { audio: { sampleRate: 48000, channels: 2, codec: "aac" } } : {}),
});

/**
 * V1: a (0-8 s, media 10-18), b (8-12 s at 1.5×, media 20-26), c disabled (12-14), d with its
 * sound off (14-16), e of media without sound (16-18). V2: f (2-6 s, overlapping a). A1 (muted): g.
 */
function project(): Project {
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Generate",
    revision: 0,
    media: [media(AV, true), media(MUTE, false)],
    sequences: [
      {
        id: SEQ,
        name: "Main",
        width: 1920,
        height: 1080,
        fps: [30, 1],
        tracks: [
          track(V1, "video", [
            clip("ca", 0, 8, 10),
            clip("cb", 8, 4, 20, { speed: 1.5 }),
            clip("cc", 12, 2, 40, { enabled: false }),
            clip("cd", 14, 2, 50, { components: [{ type: "audio", enabled: false }] }),
            clip("ce", 16, 2, 0, { media: MUTE }),
          ]),
          track(V2, "video", [clip("cf", 2, 4, 60)]),
          track(A1, "audio", [clip("cg", 0, 4, 70)], { muted: true }),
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
    const before = serialiseProject(store.project);
    const result = store.dispatch(command);
    expect(result.ok).toBe(false);
    expect(serialiseProject(store.project)).toBe(before);
    return result.ok ? undefined : result.error;
  };
  const sequence = () => store.project.sequences[0]!;
  const find = (clipId: string) =>
    sequence()
      .tracks.flatMap((t) => t.clips)
      .find((c) => c.id === clipId)!;
  const captionTracks = () => sequence().tracks.filter((t) => isCaptionTrack(t));
  return { store, ok, fails, sequence, find, captionTracks };
}

/** One word every half second over [from, to) of media time. */
function heard(from: number, to: number, prefix = "w") {
  const out = [];
  for (let t = from, i = 0; t < to - 0.01; t += 0.5, i++)
    out.push({ start: s(t), end: s(t + 0.4), text: `${prefix}${i}` });
  return out;
}

describe("captionSources: which source each clip plays", () => {
  it("the whole sequence: used ranges, speed included; disabled, muted and silent clips skipped", () => {
    const { store } = setup();
    const { sources, skipped } = captionSources(store.project, SEQ, { kind: "sequence" });
    expect(sources.map((x) => [x.clip, x.range.start, x.range.end])).toEqual([
      [id("ca"), s(10), s(18)],
      [id("cb"), s(20), s(26)],
      [id("cf"), s(60), s(64)],
    ]);
    expect(skipped).toEqual([
      { clip: id("cc"), reason: "disabled" },
      { clip: id("cd"), reason: "silent" },
      { clip: id("ce"), reason: "silent" },
      { clip: id("cg"), reason: "muted" },
    ]);
  });

  it("the in/out range cuts each clip's source to the part inside it", () => {
    const { store } = setup();
    const { sources } = captionSources(store.project, SEQ, {
      kind: "range",
      from: s(4),
      to: s(10),
    });
    expect(sources.map((x) => [x.clip, x.range.start, x.range.end])).toEqual([
      [id("ca"), s(14), s(18)],
      // 2 s of timeline at 1.5× is 3 s of source.
      [id("cb"), s(20), s(23)],
      [id("cf"), s(62), s(64)],
    ]);
  });

  it("the selection: only the selected clips; trims and curves read only the source used", () => {
    const { store, ok } = setup();
    ok({ type: "clip.trim", payload: { clips: [id("ca")], edge: "start", delta: s(2) } });
    ok({ type: "clip.speed", payload: { clips: [id("cf")], curve: presetCurve("hero") ?? [] } });
    const { sources } = captionSources(store.project, SEQ, {
      kind: "selection",
      clips: [id("ca"), id("cf"), id("cc")],
    });
    const f = store.project.sequences[0]!.tracks[1]!.clips[0]!;
    expect(sources.map((x) => [x.clip, x.range.start, x.range.end])).toEqual([
      [id("ca"), s(12), s(18)],
      [id("cf"), s(60), s(60) + sourceSpan(f)],
    ]);
    // A range through a curved clip maps through the curve.
    const ranged = captionSources(store.project, SEQ, {
      kind: "range",
      from: f.start,
      to: f.start + s(1),
    });
    const mapped = s(60) + Math.round(sourceOffset(clipTiming(f), s(1)));
    expect(ranged.sources.find((x) => x.clip === id("cf"))?.range).toEqual({
      start: s(60),
      end: mapped,
    });
  });

  it("skips offline media, locked tracks, freeze frames and clips that already have captions", () => {
    const { store, ok } = setup();
    ok({ type: "track.set", payload: { tracks: [V2], locked: true } });
    const offline = captionSources(
      store.project,
      SEQ,
      { kind: "sequence" },
      { available: () => false },
    );
    expect(offline.sources).toEqual([]);
    expect(offline.skipped.filter((x) => x.reason === "offline").map((x) => x.clip)).toEqual([
      id("ca"),
      id("cb"),
    ]);
    expect(offline.skipped.find((x) => x.clip === id("cf"))?.reason).toBe("locked");
    ok({
      type: "captions.generate",
      payload: {
        sequence: SEQ,
        clips: [{ clip: id("ca"), id: id("cap1"), group: id("grp1"), words: heard(10, 12) }],
        tracks: [id("tcap1")],
      },
    });
    const after = captionSources(store.project, SEQ, { kind: "sequence" });
    expect(after.sources.map((x) => x.clip)).toEqual([id("cb")]);
    expect(after.skipped.find((x) => x.clip === id("ca"))?.reason).toBe("captioned");
  });
});

describe("captions.generate", () => {
  it("one undo step: linked caption clips whose words land at the right timeline times", () => {
    const { store, ok, find, captionTracks } = setup();
    const before = serialiseProject(store.project);
    ok({
      type: "captions.generate",
      payload: {
        sequence: SEQ,
        clips: [
          {
            clip: id("ca"),
            id: id("cap1"),
            group: id("grp1"),
            words: heard(10, 18, "a"),
            language: "en",
          },
          // A word outside b's window (media 30 s) is dropped.
          {
            clip: id("cb"),
            id: id("cap2"),
            group: id("grp2"),
            words: [...heard(20, 26, "b"), { start: s(30), end: s(30.4), text: "far" }],
          },
        ],
        tracks: [id("tcap1"), id("tcap2")],
      },
    });
    expect(store.undoLabels[0]).toBe("Generate captions for 2 clips");
    // a and b share V1 and do not overlap: one caption track.
    expect(captionTracks().map((t) => t.id)).toEqual([id("tcap1")]);
    const capB = find(id("cap2"));
    expect(capB).toMatchObject({ start: s(8), duration: s(4), in: s(20), speed: 1.5 });
    const wordsB = captionsOf(capB)!.words;
    expect(wordsB).toHaveLength(12);
    // Media 23 s in b (1.5×, from media 20 s at timeline 8 s) is timeline 10 s.
    expect(captionTimeOf(capB, wordsB[6]!.start)).toBe(s(10));
    expect(captionsOf(find(id("cap1")))!.language).toBe("en");
    expect(captionsOf(find(id("cap1")))!.words.some((w) => w.br !== undefined)).toBe(true);
    // Linked: moving b moves its captions.
    ok({ type: "clip.move", payload: { clips: [id("cb")], delta: s(1) } });
    expect(find(id("cap2")).start).toBe(s(9));
    store.undo();
    store.undo();
    // Revision counts every change and is outside undo; everything else is back.
    expect(serialiseProject({ ...store.project, revision: 0 })).toBe(before);
    expect(store.canUndo).toBe(false);
  });

  it("speakers at the same time get a caption track each; a free caption track is reused", () => {
    const { ok, captionTracks, find } = setup();
    ok({ type: "captions.addTrack", payload: { sequence: SEQ, id: id("tmy") } });
    ok({
      type: "captions.generate",
      payload: {
        sequence: SEQ,
        clips: [
          { clip: id("cf"), id: id("cap3"), group: id("grp3"), words: heard(60, 64) },
          { clip: id("ca"), id: id("cap1"), group: id("grp1"), words: heard(10, 18) },
        ],
        tracks: [id("tnew1"), id("tnew2")],
      },
    });
    // V1 (first in track order) takes the existing caption track; V2 overlaps it: a new one.
    const tracks = captionTracks();
    expect(tracks.map((t) => t.id)).toEqual([id("tmy"), id("tnew1")]);
    expect(tracks[0]!.clips.map((c) => c.id)).toEqual([id("cap1")]);
    expect(tracks[1]!.clips.map((c) => c.id)).toEqual([id("cap3")]);
    expect(find(id("cap3")).start).toBe(s(2));
  });

  it("a curved clip's captions keep its curve", () => {
    const { ok, find } = setup();
    ok({ type: "clip.speed", payload: { clips: [id("cf")], curve: presetCurve("hero") ?? [] } });
    ok({
      type: "captions.generate",
      payload: {
        sequence: SEQ,
        clips: [{ clip: id("cf"), id: id("cap3"), group: id("grp3"), words: heard(60, 64) }],
        tracks: [id("tnew1")],
      },
    });
    const source = find(id("cf"));
    const caption = find(id("cap3"));
    for (const t of [0.3, 1.7, 2.9]) {
      const at = source.in + Math.round(sourceOffset(clipTiming(source), s(t)));
      expect(Math.abs(captionTimeOf(caption, at) - (source.start + s(t)))).toBeLessThanOrEqual(1);
    }
  });

  it("refuses without changing anything: no words, an unknown clip, a locked track, no track id", () => {
    const { ok, fails } = setup();
    const one = (clipId: string, words = heard(10, 12)) => ({
      sequence: SEQ,
      clips: [{ clip: id(clipId), id: id("cap1"), group: id("grp1"), words }],
      tracks: [id("tnew1")],
    });
    expect(fails({ type: "captions.generate", payload: one("ca", []) })?.message).toBe(
      "No speech was heard",
    );
    expect(fails({ type: "captions.generate", payload: one("cnx") })?.code).toBe("not-found");
    expect(fails({ type: "captions.generate", payload: { ...one("ca"), tracks: [] } })?.code).toBe(
      "rejected",
    );
    ok({ type: "track.set", payload: { tracks: [V1], locked: true } });
    expect(fails({ type: "captions.generate", payload: one("ca") })?.message).toMatch(/locked/);
  });
});

describe("captionWordsFrom", () => {
  it("splits words with spaces, orders them and removes overlaps", () => {
    expect(
      captionWordsFrom([
        { start: 100, end: 200, text: " two words" },
        { start: 50, end: 120, text: "first" },
        { start: 300, end: 300, text: "  " },
      ]),
    ).toEqual([
      { start: 50, end: 120, text: "first" },
      { start: 120, end: 138, text: "two" },
      { start: 138, end: 200, text: "words" },
    ]);
  });

  it("drops words outside the window and keeps words across its edges", () => {
    const words = [
      { start: 0, end: 10, text: "before" },
      { start: 15, end: 25, text: "edge" },
      { start: 40, end: 50, text: "after" },
    ];
    expect(captionWordsFrom(words, { start: 20, end: 30 }).map((w) => w.text)).toEqual(["edge"]);
  });
});

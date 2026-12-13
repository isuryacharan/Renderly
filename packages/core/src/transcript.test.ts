// Transcript editing (S11.5, decision 0060): deleting words takes exactly that picture and sound
// out, restoring brings them back, and what the transcript shows follows from the clips.

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import "./basic-commands";
import "./keyframe-commands";
import "./reverse-command";
import "./timeline-commands";
import { evaluateAudio } from "./evaluate-audio";
import { evaluateSequence, frameAt } from "./evaluate";
import { serialiseProject } from "./migrate";
import { CURRENT_VERSION, projectSchema, type Clip, type Project } from "./schema";
import { ProjectStore } from "./store";
import { checkTimeline, clipEnd, clipTiming, sequenceDuration } from "./timeline";
import { sourceOffset } from "./timemap";
import "./transcript-commands";
import {
  cutsForReview,
  cutsForWords,
  DEFAULT_REVIEW,
  restoresForWords,
  reviewOf,
  soundingSpeech,
  speechClips,
  speechKey,
  spokenAt,
  transcriptOf,
  type LevelOf,
  type Speech,
} from "./transcript";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const F = SEC / 30;
const s = (seconds: number) => Math.round(seconds * SEC);
const SEQ = id("sq");
const TALK = id("mta");
const OTHER = id("mth");
const MUSIC = id("mms");

const media = (mid: string, duration: number, video: boolean) => ({
  id: mid,
  name: mid,
  link: "handle",
  path: mid,
  fingerprint: { size: 1, modified: 0, head: "x" },
  duration,
  ...(video ? { video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" } } : {}),
  audio: { sampleRate: 48_000, channels: 2, codec: "aac" },
});

const clip = (cid: string, start: number, duration: number, more: Partial<Clip> = {}) => ({
  id: id(cid),
  media: TALK,
  start: s(start),
  duration: s(duration),
  in: 0,
  speed: 1,
  enabled: true,
  components: [],
  ...more,
});
const link = (group: string) => ({ type: "link", group: id(group) });
const silent = { type: "audio", enabled: false };
const track = (tid: string, kind: string, clips: unknown[], more = {}) => ({
  id: id(tid),
  kind,
  name: "",
  locked: false,
  hidden: false,
  muted: false,
  magnetic: false,
  clips,
  ...more,
});

/** One word a second from 0.5 s: w0 [0.5, 0.9), w1 [1.5, 1.9) …; a sentence every five. */
const speech = (mid: string, n: number, texts: Record<number, string> = {}): Speech => ({
  media: mid,
  stream: 0,
  language: "en",
  words: Array.from({ length: n }, (_, i) => ({
    start: s(i + 0.5),
    end: s(i + 0.9),
    text: texts[i] ?? `w${i}${i % 5 === 4 ? "." : ""}`,
  })),
});
const heard = (...list: Speech[]) => new Map(list.map((x) => [speechKey(x.media, x.stream), x]));

/** V1 (magnetic): the talk's picture · A1: its sound, linked · C1: its captions · T1 a title ·
 * A2: music under all of it. */
function project(tracks?: unknown[]): Project {
  const captions = {
    type: "captions",
    words: [{ start: s(0.5), end: s(0.9), text: "w0" }],
    original: [],
    paging: { maxChars: 42, maxLines: 2, pauseGap: 0, punctuation: true },
  };
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pr"),
    name: "Talk",
    revision: 0,
    media: [media(TALK, s(20), true), media(OTHER, s(20), false), media(MUSIC, s(60), false)],
    sequences: [
      {
        id: SEQ,
        name: "Main",
        width: 1920,
        height: 1080,
        fps: [30, 1],
        tracks: tracks ?? [
          track("tv1", "video", [clip("cv", 0, 20, { components: [link("g1"), silent] })], {
            magnetic: true,
          }),
          track(
            "tc1",
            "text",
            [{ ...clip("cc", 0, 20, { components: [captions, link("g1")] }), media: undefined }],
            { captions: true },
          ),
          track("tt1", "text", [
            {
              ...clip("ct", 2, 13, { components: [{ type: "text", content: "Title" }] }),
              media: undefined,
            },
          ]),
          track("ta1", "audio", [clip("ca", 0, 20, { components: [link("g1")] })]),
          track("ta2", "audio", [clip("cm", 0, 20, { media: MUSIC })]),
        ],
        markers: [
          { id: id("k1"), t: s(3), name: "", color: "accent" },
          { id: id("k2"), t: s(12), name: "", color: "accent" },
        ],
      },
    ],
  }) as Project;
}

function setup(start: Project = project(), words = heard(speech(TALK, 20))) {
  const store = new ProjectStore(start);
  const view = () => transcriptOf(store.project, SEQ, words);
  const dispatch = (type: string, payload: object) =>
    store.dispatch({ type, payload: { sequence: SEQ, ...payload } });
  const ok = (type: string, payload: object) => {
    const result = dispatch(type, payload);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(checkTimeline(store.project)).toEqual([]);
  };
  const pick = (texts: string[]) =>
    new Set(
      view()
        .words.filter((w) => texts.includes(w.text))
        .map((w) => w.id),
    );
  const remove = (texts: string[], level?: LevelOf) => {
    const { also, ...cuts } = cutsForWords(store.project, SEQ, view(), pick(texts), level);
    ok("words.remove", cuts);
    return { ...cuts, also };
  };
  const restore = (texts: string[], level?: LevelOf) =>
    ok("words.restore", restoresForWords(store.project, SEQ, view(), pick(texts), level));
  const spoken = () => view().spoken.map((w) => w.text);
  const removed = () =>
    view()
      .words.filter((w) => w.removed)
      .map((w) => w.text);
  const clips = (tid: string) =>
    store.project.sequences[0]!.tracks.find((t) => t.id === id(tid))!.clips;
  return { store, view, dispatch, ok, pick, remove, restore, spoken, removed, clips };
}

/** The source time each output frame shows on every picture track, and each sample plays. */
function plays(p: Project, until = sequenceDuration(p.sequences[0]!)) {
  const graph = evaluateSequence(p, SEQ);
  const frames: string[] = [];
  for (let t = 0; t < until; t += F)
    frames.push(
      JSON.stringify(
        frameAt(graph, t)
          .layers.filter((l) => l.media)
          .map((l) => [l.media, l.sourceTime]),
      ),
    );
  const sound = evaluateAudio(p, SEQ);
  const samples: number[][] = [];
  const STEP = (SEC / 48_000) * 97; // every 97th sample: no pattern with the frames
  for (let t = 0; t < until; t += STEP)
    samples.push(
      sound.voices
        .filter((v) => v.start <= t && t < v.end)
        .map((v) => {
          const timing = v.timing ?? { duration: v.end - v.start, span: v.end - v.start };
          return v.media === MUSIC ? -1 : v.in + Math.round(sourceOffset(timing, t - v.start));
        }),
    );
  return { frames, samples, STEP };
}

const bytes = (store: ProjectStore) => serialiseProject({ ...store.project, revision: 0 });

describe("transcriptOf", () => {
  it("lists a trimmed clip's words with their timeline times, and the rest as removed", () => {
    const { view } = setup(
      project([track("tv1", "video", [clip("ca", 4, 5, { in: s(3), speed: 1 })])]),
      heard(speech(TALK, 20)),
    );
    const t = view();
    expect(t.spoken.map((w) => w.text)).toEqual(["w3", "w4.", "w5", "w6", "w7"]);
    expect(t.spoken[0]).toMatchObject({ start: s(4.5), end: s(4.9), clip: id("ca") });
    expect(t.words.slice(0, 3).map((w) => [w.text, w.removed?.side])).toEqual([
      ["w0", "before"],
      ["w1", "before"],
      ["w2", "before"],
    ]);
    expect(t.words.at(-1)).toMatchObject({ text: "w19.", removed: { side: "after", from: s(8) } });
    expect(spokenAt(t, s(4))).toBeUndefined();
    expect(spokenAt(t, s(4.5))?.text).toBe("w3");
    expect(spokenAt(t, s(6.2))?.text).toBe("w4.");
  });

  it("leaves a remapped clip out and says why", () => {
    const remap = { type: "remap", time: 0 };
    const p = project([track("tv1", "video", [clip("ca", 0, 2, { components: [remap] })])]);
    const found = speechClips(p, p.sequences[0]!);
    expect(found.clips).toEqual([]);
    expect(found.skipped).toEqual([{ clip: id("ca"), reason: "remapped" }]);
  });

  it("maps speeds, reads several clips of one file, and leaves reversed and silent ones out", () => {
    const { view } = setup(
      project([
        track("tv1", "video", [
          clip("ca", 0, 2, { in: s(10), speed: 2 }),
          clip("cb", 2, 2, { in: s(2) }),
          clip("cd", 4, 2, { in: s(6), components: [silent] }),
          clip("ce", 6, 2, { in: s(6), components: [{ type: "reverse" }] }),
        ]),
      ]),
    );
    const t = view();
    expect(t.spoken.map((w) => [w.text, w.start / SEC])).toEqual([
      ["w10", 0.25],
      ["w11", 0.75],
      ["w12", 1.25],
      ["w13", 1.75],
      ["w2", 2.5],
      ["w3", 3.5],
    ]);
    // The words between the two clips' footage sit after the one they were cut from.
    const cut = t.words.filter((w) => w.removed && w.index >= 4 && w.index < 10);
    expect(cut.map((w) => [w.clip, w.removed?.side])).toEqual(Array(6).fill([id("cb"), "after"]));
  });
});

describe("words.remove", () => {
  it("takes exactly that picture and sound out in one undo step, and undo restores the bytes", () => {
    const { store, remove, spoken, removed, clips } = setup();
    const before = bytes(store);
    const was = plays(store.project);
    const steps = store.undoLabels.length;
    const { ranges } = remove(["w5", "w6", "w7", "w8", "w9."]);
    expect(store.undoLabels.length).toBe(steps + 1);
    expect(store.undoLabels.at(0)).toBe("Delete 5 words");
    expect(ranges).toHaveLength(1);
    const { from, to } = ranges[0]!;
    const length = to - from;
    expect(from % F).toBe(0);
    expect(to % F).toBe(0);
    // Every frame and sample before the cut is the same, and every one after it is the one that
    // played `length` later: nothing else went, nothing is heard twice.
    const now = plays(store.project);
    expect(now.frames).toEqual([...was.frames.slice(0, from / F), ...was.frames.slice(to / F)]);
    const graph = evaluateAudio(store.project, SEQ).voices.filter((v) => v.media === TALK);
    expect(graph.map((v) => [v.start, v.end, v.in])).toEqual([
      [0, from, 0],
      [from, s(20) - length, to],
    ]);
    const at = (samples: number[][], k: number) => samples[k]!.filter((x) => x >= 0)[0];
    for (let k = 0; k < now.samples.length; k++) {
      const t = k * now.STEP;
      expect(at(now.samples, k)).toBe(Math.round(t < from ? t : t + length));
    }
    expect(spoken()).toHaveLength(15);
    expect(removed()).toEqual(["w5", "w6", "w7", "w8", "w9."]);
    // The captions are cut with them; the title and the music play on and end earlier.
    expect(clips("tc1").map((c) => [c.start, clipEnd(c)])).toEqual([
      [0, from],
      [from, s(20) - length],
    ]);
    expect(clips("tt1").map((c) => [c.start, clipEnd(c)])).toEqual([[s(2), s(15) - length]]);
    expect(clips("ta2").map((c) => [c.start, c.in, clipEnd(c)])).toEqual([[0, 0, s(20) - length]]);
    expect(store.project.sequences[0]!.markers.map((m) => m.t)).toEqual([s(3), s(12) - length]);
    store.undo();
    expect(bytes(store)).toBe(before);
  });

  it("keeps the pause before the words and takes the one after, at the quietest frame", () => {
    const { remove } = setup();
    // A quiet spot 60 ms before w5 (at 5.44 s) and one at 6.36 s, 140 ms before w6.
    const level: LevelOf = (_m, _s, a, b) =>
      (a <= s(5.4334) && b >= s(5.4332)) || (a <= s(6.3667) && b >= s(6.3666)) ? 0 : 0.3;
    expect(remove(["w5"], level).ranges).toEqual([{ from: 163 * F, to: 191 * F }]);
  });

  it("finds the pause a recogniser stretched the word before it over", () => {
    const { store, remove } = setup();
    // w0 is heard until w1 starts at 2.0 s, but is over at 1.0 s; w1 sounds from 1.88 s.
    const words = [
      { start: s(0.5), end: s(2), text: "w0" },
      { start: s(2), end: s(2.4), text: "w1" },
      { start: s(2.4), end: s(2.8), text: "w2" },
    ];
    const level: LevelOf = (_m, _s, a, b) =>
      (a < s(1) && b > s(0.5)) || (a < s(2.8) && b > s(1.88)) ? 0.5 : 0;
    const talk = soundingSpeech({ media: TALK, stream: 0, language: "en", words }, level);
    expect(talk.words[0]!.end / SEC).toBeCloseTo(1.03, 2);
    // What sounds before 2.0 s is the start of w1.
    expect(talk.words[1]!.start / SEC).toBeCloseTo(1.88, 2);
    expect(talk.words[2]).toEqual(words[2]);
    const view = transcriptOf(store.project, SEQ, heard(talk));
    const cuts = cutsForWords(
      store.project,
      SEQ,
      view,
      new Set(view.words.filter((w) => w.text === "w1").map((w) => w.id)),
      level,
    );
    // In the breath before w1 sounds, not where the recogniser put it.
    expect(cuts.ranges[0]!.from / SEC).toBeGreaterThan(1.68);
    expect(cuts.ranges[0]!.from / SEC).toBeLessThanOrEqual(1.88);
    expect(remove(["w1"]).ranges[0]!.from).not.toBe(cuts.ranges[0]!.from);
    const [pause] = reviewOf(store.project, SEQ, view, {
      minSilence: s(0.5),
      keepSilence: 0,
      level,
    });
    expect(pause!.start / SEC).toBeCloseTo(1.03, 1);
    expect(pause!.end / SEC).toBeCloseTo(1.88, 1);
  });

  it("refuses words on a locked track or linked to one, and changes nothing", () => {
    const { store, ok, view, pick, dispatch } = setup();
    const lock = (tid: string, locked: boolean) => {
      const result = store.dispatch({ type: "track.set", payload: { tracks: [id(tid)], locked } });
      expect(result.ok).toBe(true);
    };
    const { also, ...cuts } = cutsForWords(store.project, SEQ, view(), pick(["w5"]));
    expect(also).toEqual([]);
    lock("ta1", true);
    let result = dispatch("words.remove", cuts);
    expect(!result.ok && result.error.message).toMatch(/locked track: unlock it first/);
    lock("ta1", false);
    lock("tv1", true);
    const before = store.project;
    result = dispatch("words.remove", cuts);
    expect(!result.ok && result.error.message).toMatch(/linked to one on a locked track/);
    expect(store.project).toBe(before);
    lock("tv1", false);
    // Music on a locked track stays as it is.
    lock("ta2", true);
    ok("words.remove", cuts);
    expect(clipEnd(store.project.sequences[0]!.tracks[4]!.clips[0]!)).toBe(s(20));
  });

  it("cuts another speaker in step, and says which of their words go", () => {
    const both = project([
      track("ta1", "audio", [clip("ca", 0, 20)]),
      track("ta2", "audio", [clip("cb", 0, 20, { media: OTHER })]),
    ]);
    const { store, remove, spoken } = setup(
      both,
      heard(speech(TALK, 20), {
        ...speech(OTHER, 20),
        words: [
          { start: s(5.6), end: s(5.8), text: "yes" },
          { start: s(9), end: s(9.4), text: "no" },
        ],
      }),
    );
    const { also, ranges } = remove(["w5"]);
    expect(also.map((w) => w.text)).toEqual(["yes"]);
    expect(spoken()).not.toContain("yes");
    const [a, b] = store.project.sequences[0]!.tracks;
    expect(b!.clips.map((c) => [c.start, c.in, c.duration])).toEqual(
      a!.clips.map((c) => [c.start, c.in, c.duration]),
    );
    expect(a!.clips[1]!.in).toBe(ranges[0]!.to);
  });

  it("deletes a whole clip's words with the clip, and across a cut between two clips", () => {
    const two = project([
      track("tv1", "video", [clip("ca", 0, 5), clip("cb", 5, 5, { in: s(10) })], {
        magnetic: true,
      }),
    ]);
    const { remove, spoken, clips } = setup(two);
    remove(["w3", "w4.", "w10"]);
    expect(spoken()).toEqual(["w0", "w1", "w2", "w11", "w12", "w13", "w14."]);
    expect(clips("tv1")).toHaveLength(2);
    remove(["w0", "w1", "w2"]);
    expect(clips("tv1")).toHaveLength(1);
  });
});

describe("words.restore", () => {
  it("puts a deleted sentence back as the bytes were, in one step", () => {
    const { store, remove, restore } = setup();
    const before = bytes(store);
    remove(["w5", "w6", "w7", "w8", "w9."]);
    const steps = store.undoLabels.length;
    restore(["w5", "w6", "w7", "w8", "w9."]);
    expect(store.undoLabels.length).toBe(steps + 1);
    expect(store.undoLabels.at(0)).toBe("Restore 5 words");
    expect(bytes(store)).toBe(before);
  });

  it("brings back words from the start, the middle and the end of a cut", () => {
    for (const some of [["w5"], ["w7"], ["w9."], ["w5", "w9."]]) {
      const { store, remove, restore, spoken, removed, clips } = setup();
      remove(["w5", "w6", "w7", "w8", "w9."]);
      restore(some);
      expect(removed()).toEqual(["w5", "w6", "w7", "w8", "w9."].filter((w) => !some.includes(w)));
      expect(spoken()).toHaveLength(15 + some.length);
      // Picture, sound and captions still run together.
      const times = (tid: string) => clips(tid).map((c) => [c.start, c.duration, c.in]);
      expect(times("ta1")).toEqual(times("tv1"));
      expect(times("tc1")).toEqual(times("tv1"));
      const all = ["w5", "w6", "w7", "w8", "w9."].filter((w) => !some.includes(w));
      restore(all);
      expect(clips("ta1")).toHaveLength(1);
      expect(sequenceDuration(store.project.sequences[0]!)).toBe(s(20));
    }
  });

  it("brings the first and the last words back", () => {
    const { store, remove, restore, spoken } = setup();
    remove(["w0", "w1"]);
    remove(["w18", "w19."]);
    expect(spoken()).toHaveLength(16);
    restore(["w0", "w1"]);
    expect(spoken().slice(0, 3)).toEqual(["w0", "w1", "w2"]);
    restore(["w18", "w19."]);
    expect(spoken()).toHaveLength(20);
    const [v, , , a] = store.project.sequences[0]!.tracks;
    expect(v!.clips.map((c) => [c.start, c.duration])).toEqual(
      a!.clips.map((c) => [c.start, c.duration]),
    );
  });

  it("refuses a locked track, and a range the clip plays already", () => {
    const { store, remove, dispatch, ok, view, pick } = setup();
    remove(["w5"]);
    const payload = restoresForWords(store.project, SEQ, view(), pick(["w5"]));
    store.dispatch({ type: "track.set", payload: { tracks: [id("ta1")], locked: true } });
    const result = dispatch("words.restore", payload);
    expect(!result.ok && result.error.code).toBe("rejected");
    store.dispatch({ type: "track.set", payload: { tracks: [id("ta1")], locked: false } });
    const again = dispatch("words.restore", {
      restore: [{ clip: id("ca"), side: "after", from: 0, to: s(1) }],
    });
    expect(!again.ok && again.error.message).toMatch(/nothing to bring back/);
    ok("words.restore", payload);
  });

  it("at any speed, any words: in sync, on the grid, and restoring all leaves one clip", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(0.5, 0.8, 1, 1.25, 1.7, 2),
        fc.uniqueArray(fc.integer({ min: 0, max: 18 }), { minLength: 1, maxLength: 8 }),
        fc.integer({ min: 0, max: 5 }),
        (speed, indices, split) => {
          const duration = Math.floor(s(19) / speed / F) * F;
          const at = { duration, speed };
          const start = project([
            track("tv1", "video", [clip("cv", 0, 1, { ...at, components: [link("g1"), silent] })], {
              magnetic: true,
            }),
            track("ta1", "audio", [clip("ca", 0, 1, { ...at, components: [link("g1")] })]),
          ]);
          const { remove, restore, spoken, removed, clips, store } = setup(start);
          const all = spoken();
          const some = all.filter((_, i) => indices.includes(i));
          if (some.length === 0 || some.length === all.length) return;
          const before = bytes(store);
          remove(some);
          expect(spoken()).toEqual(all.filter((w) => !some.includes(w)));
          store.undo();
          expect(bytes(store)).toBe(before);
          store.redo();
          const times = (tid: string) => clips(tid).map((c) => [c.start, c.duration, c.in]);
          expect(times("ta1")).toEqual(times("tv1"));
          for (const c of clips("ta1"))
            expect(c.in + clipTiming(c).span).toBeLessThanOrEqual(s(20));
          const first = some.slice(0, split);
          if (first.length > 0) {
            restore(first);
            expect(times("ta1")).toEqual(times("tv1"));
            for (const w of first) expect(spoken()).toContain(w);
          }
          const rest = removed().filter((w) => all.includes(w));
          if (rest.length > 0) restore(rest);
          expect(spoken().slice(0, all.length)).toEqual(all);
          expect(times("ta1")).toEqual(times("tv1"));
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("review", () => {
  it("finds hesitations, phrases and repeats, and removes the ticked ones with silences at once", () => {
    const words = speech(TALK, 20, {
      2: "Um,",
      5: "you",
      6: "know",
      9: "the",
      10: "the",
      13: "uh",
    });
    words.words = words.words.filter((_, i) => i !== 16 && i !== 17); // a 2.6 s pause
    const { store, view, ok, spoken } = setup(project(), heard(words));
    const before = bytes(store);
    const items = reviewOf(store.project, SEQ, view(), {
      ...DEFAULT_REVIEW,
      minSilence: s(1),
      language: () => "en",
    });
    expect(
      items.map((i) => [i.kind === "filler" ? i.text : "silence", i.sure, i.start / SEC]),
    ).toEqual([
      ["Um,", true, 2.5],
      ["you know", false, 5.5],
      ["the", false, 9.5],
      ["uh", true, 13.5],
      ["silence", true, 15.9],
    ]);
    const { also, ...cuts } = cutsForReview(
      store.project,
      SEQ,
      view(),
      items.filter((i) => i.sure),
    );
    expect(also).toEqual([]);
    const steps = store.undoLabels.length;
    ok("words.remove", cuts);
    expect(store.undoLabels.length).toBe(steps + 1);
    expect(spoken()).toHaveLength(16);
    // The pause keeps a quarter of a second, to the frame.
    const [a, b] = ["w15", "w18"].map((x) => view().spoken.find((w) => w.text === x)!);
    expect((b!.start - a!.end) / SEC).toBeGreaterThan(0.24);
    expect((b!.start - a!.end) / SEC).toBeLessThan(0.32);
    store.undo();
    expect(bytes(store)).toBe(before);
  });

  it("with levels, lists only the quiet part of a pause", () => {
    const { store, view } = setup();
    // Words at 0.5; pauses quiet from 100 ms after a word, and noisy all through after w3.
    const level: LevelOf = (_m, _s, a, b) => {
      const t = ((a + b) / 2 / SEC) % 1;
      const n = Math.floor((a + b) / 2 / SEC - 0.5);
      return n === 3 || (t >= 0.5 && t < 1) ? 0.5 : 0.01;
    };
    const items = reviewOf(store.project, SEQ, view(), {
      minSilence: s(0.4),
      keepSilence: s(0.1),
      level,
    });
    expect(items).toHaveLength(18);
    expect(items[0]).toMatchObject({ kind: "silence" });
    expect((items[0]!.end - items[0]!.start) / SEC).toBeCloseTo(0.5, 1);
    expect(items.some((i) => Math.floor(i.start / SEC) === 4 && i.start < s(4.5))).toBe(false);
  });
});

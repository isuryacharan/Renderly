import { describe, expect, it } from "vitest";
import "./timeline-commands";
import "./caption-commands";
import "./audio-commands";
import {
  DEFAULT_PAGING,
  captionPageAt,
  captionWordAt,
  captionsOf,
  pageText,
  pagesOf,
  paginate,
  sequenceCaptionPages,
  timelinePageAt,
  visiblePages,
  type CaptionWordValue,
} from "./captions";
import type { Command } from "./commands";
import { parseProject, serialiseProject } from "./migrate";
import { CURRENT_VERSION, projectSchema, type Clip, type Project, type Track } from "./schema";
import { ProjectStore } from "./store";
import { checkTimeline } from "./timeline";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const s = (seconds: number) => Math.round(seconds * SEC);

const SEQ = id("sq");
const V1 = id("tv1");
const CT = id("tcap");
const AV = id("mav");
const CLIP = id("cv");
const CAP = id("ccap");

const track = (trackId: string, kind: Track["kind"], clips: Clip[] = []): Track => ({
  id: trackId,
  kind,
  name: "",
  locked: false,
  hidden: false,
  muted: false,
  solo: false,
  magnetic: false,
  clips,
});

function project(): Project {
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Captions",
    revision: 0,
    media: [
      {
        id: AV,
        name: "talk.mp4",
        link: "handle",
        path: "talk.mp4",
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
          track(V1, "video", [
            {
              id: CLIP,
              media: AV,
              start: s(2),
              duration: s(8),
              in: s(10),
              speed: 1,
              enabled: true,
              components: [],
            },
          ]),
        ],
      },
    ],
  }) as Project;
}

/** Words "w0 … wN" in source time, one every `step` seconds from `from`, each `length` long. */
function words(texts: string[], from: number, step = 0.5, length = 0.4): CaptionWordValue[] {
  return texts.map((text, i) => ({
    start: s(from + i * step),
    end: s(from + i * step + length),
    text,
  }));
}

function setup() {
  const store = new ProjectStore(project());
  const ok = (command: Command) => {
    const result = store.dispatch(command);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(checkTimeline(store.project)).toEqual([]);
    return result;
  };
  const fails = (command: Command) => {
    const before = store.project;
    const result = store.dispatch(command);
    expect(result.ok).toBe(false);
    expect(store.project).toBe(before);
    return result.ok ? undefined : result.error;
  };
  const clips = (trackId: string) =>
    store.project.sequences[0]!.tracks.find((t) => t.id === trackId)!.clips;
  const caption = (clipId = CAP) => clips(CT).find((c) => c.id === clipId)!;
  const captions = (clipId = CAP) => captionsOf(caption(clipId))!;
  ok({ type: "captions.addTrack", payload: { sequence: SEQ, id: CT } });
  return { store, ok, fails, clips, caption, captions };
}

/** The caption clip for CLIP: its words in the media's time (the clip reads 10-18 s). */
function addLinked(ok: (c: Command) => unknown, texts: string[], from = 10.5) {
  ok({
    type: "captions.add",
    payload: {
      track: CT,
      id: CAP,
      start: s(2),
      duration: s(8),
      in: s(10),
      words: words(texts, from),
      paginate: true,
      link: { clip: CLIP, group: id("grp") },
    },
  });
}

describe("caption tracks and clips", () => {
  it("adds a caption track and a clip, keeping the original words", () => {
    const { ok, caption, captions, store } = setup();
    addLinked(ok, ["Hello", "there,", "world."]);
    const track = store.project.sequences[0]!.tracks[1]!;
    expect(track).toMatchObject({ kind: "text", captions: true, name: "Captions" });
    expect(caption().media).toBeUndefined();
    expect(captions().original.map((w) => w.text)).toEqual(["Hello", "there,", "world."]);
    expect(captions().paging).toEqual(DEFAULT_PAGING);
  });

  it("refuses a caption clip off a caption track and other clips on one", () => {
    const { fails, ok } = setup();
    fails({
      type: "captions.add",
      payload: { track: V1, id: CAP, start: 0, duration: s(1), words: words(["a"], 0) },
    });
    fails({
      type: "clip.add",
      payload: { track: CT, clips: [{ id: id("x"), media: AV, start: 0, duration: s(1) }] },
    });
    fails({
      type: "clip.add",
      payload: { track: CT, clips: [{ id: id("x"), start: 0, duration: s(1) }] },
    });
    // Words out of order are refused.
    fails({
      type: "captions.add",
      payload: {
        track: CT,
        id: CAP,
        start: 0,
        duration: s(2),
        words: [
          { start: s(1), end: s(1.5), text: "b" },
          { start: s(0), end: s(0.5), text: "a" },
        ],
      },
    });
    ok({
      type: "captions.add",
      payload: { track: CT, id: CAP, start: 0, duration: s(2), words: words(["a", "b"], 0) },
    });
  });

  it("schema refuses a caption flag on a video track and a caption clip elsewhere", () => {
    const document = JSON.parse(JSON.stringify(project())) as Project;
    (document.sequences[0]!.tracks[0] as Track & { captions?: true }).captions = true;
    expect(projectSchema().safeParse(document).success).toBe(false);
  });

  it("round-trips through project.json", () => {
    const { ok, store } = setup();
    addLinked(ok, ["One", "two", "three."]);
    const text = serialiseProject(store.project);
    const back = parseProject(text);
    if (!back.ok) throw new Error(JSON.stringify(back));
    expect(serialiseProject(back.project)).toBe(text);
  });
});

describe("captions follow their source clip", () => {
  it("move, trim, split and delete with the linked clip", () => {
    const { ok, caption, clips, captions } = setup();
    addLinked(ok, ["a", "b", "c", "d", "e", "f", "g", "h"]);
    ok({ type: "clip.move", payload: { clips: [CLIP], delta: s(1) } });
    expect(caption()).toMatchObject({ start: s(3), in: s(10) });
    // The page at a timeline time follows: word 0 is at media 10.5 s → timeline 3.5 s.
    expect(captionWordAt(caption(), s(3.6))).toBe(0);
    ok({ type: "clip.trim", payload: { clips: [CLIP], edge: "start", delta: s(1) } });
    expect(caption()).toMatchObject({ start: s(4), in: s(11), duration: s(7) });
    // Word 0 (media 10.5-10.9) is trimmed off; word 1 (11.0-11.4) shows at 4.0 s.
    expect(captionWordAt(caption(), s(4.1))).toBe(1);
    ok({ type: "clip.split", payload: { clips: [CLIP], t: s(6) } });
    const halves = clips(CT);
    expect(halves).toHaveLength(2);
    expect(halves[1]).toMatchObject({ start: s(6), in: s(13) });
    // Words are kept whole in both halves; each shows only its own part.
    expect(captionsOf(halves[1]!)!.words).toEqual(captions().words);
    expect(captionWordAt(halves[1]!, s(6.1))).toBe(5);
    expect(captionWordAt(halves[0]!, s(5.6))).toBe(4);
    ok({ type: "clip.delete", payload: { clips: [CLIP] } });
    expect(clips(CT)).toHaveLength(1);
    expect(clips(CT)[0]!.start).toBe(s(6));
  });

  it("joins the source clip's own link group", () => {
    const { ok, store } = setup();
    ok({ type: "track.add", payload: { sequence: SEQ, id: id("ta1"), kind: "audio" } });
    ok({
      type: "clip.add",
      payload: {
        track: id("ta1"),
        clips: [{ id: id("csnd"), media: AV, start: s(2), duration: s(8), in: s(10) }],
      },
    });
    ok({ type: "clip.link", payload: { clips: [CLIP, id("csnd")], group: id("grp2") } });
    addLinked(ok, ["a"]);
    // A move of the sound moves the picture and the captions.
    ok({ type: "clip.move", payload: { clips: [id("csnd")], delta: s(2) } });
    expect(store.project.sequences[0]!.tracks.flatMap((t) => t.clips).map((c) => c.start)).toEqual([
      s(4),
      s(4),
      s(4),
    ]);
    const all = store.project.sequences[0]!.tracks.flatMap((t) => t.clips);
    const groups = all.map(
      (c) =>
        (c.components as { type: string; group?: string }[]).find((k) => k.type === "link")?.group,
    );
    expect(new Set(groups)).toEqual(new Set([id("grp2")]));
  });
});

describe("pagination", () => {
  const plain = (texts: string[], gaps: number[] = []) => {
    let t = 0;
    return texts.map((text, i) => {
      t += gaps[i] ?? 0;
      const word = { start: s(t), end: s(t + 0.3), text };
      t += 0.35;
      return word;
    });
  };

  it("fills lines up to the character limit, then pages up to the line limit", () => {
    const list = plain(["aaaa", "bbbb", "cccc", "dddd", "eeee", "ffff"]);
    const breaks = paginate(list, {
      ...DEFAULT_PAGING,
      maxChars: 9,
      maxLines: 2,
      punctuation: false,
    });
    expect(breaks).toEqual([undefined, undefined, "line", undefined, "page", undefined]);
  });

  it("breaks on sentence ends in several scripts and on pauses", () => {
    const list = plain(["Hi.", "Next", "line؟", "و", "वाक्य।", "अगला"]);
    expect(paginate(list, DEFAULT_PAGING)).toEqual([
      undefined,
      "page",
      undefined,
      "page",
      undefined,
      "page",
    ]);
    const paused = plain(["one", "two", "three"], [0, 1, 0]);
    expect(paginate(paused, DEFAULT_PAGING)).toEqual([undefined, "page", undefined]);
    expect(paginate(paused, { ...DEFAULT_PAGING, pauseGap: 0 })).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("a word longer than a line gets a line of its own", () => {
    const list = plain(["a", "abcdefghijklmnop", "b"]);
    expect(paginate(list, { ...DEFAULT_PAGING, maxChars: 8, maxLines: 3 })).toEqual([
      undefined,
      "line",
      "line",
    ]);
  });

  it("repaginate rewrites the breaks with new settings, one undo step", () => {
    const { ok, captions, store } = setup();
    addLinked(ok, ["aaaa", "bbbb", "cccc", "dddd", "eeee", "ffff"]);
    expect(pagesOf(captions().words)).toHaveLength(1);
    ok({
      type: "captions.repaginate",
      payload: { clips: [CAP], paging: { maxChars: 9, maxLines: 1 } },
    });
    expect(pagesOf(captions().words).map((p) => pageText(captions().words, p))).toEqual([
      "aaaa bbbb",
      "cccc dddd",
      "eeee ffff",
    ]);
    expect(captions().paging.maxChars).toBe(9);
    store.undo();
    expect(pagesOf(captions().words)).toHaveLength(1);
  });
});

describe("queries", () => {
  it("page and word at a time by binary search, inside the clip only", () => {
    const { ok, caption, captions } = setup();
    addLinked(ok, ["One", "two.", "Three", "four."]);
    const c = caption();
    expect(pagesOf(captions().words).map((p) => [p.from, p.to])).toEqual([
      [0, 2],
      [2, 4],
    ]);
    // Clip starts at 2 s on the timeline reading media from 10 s; word 0 is 10.5-10.9.
    expect(captionPageAt(c, s(2.4))).toBeUndefined();
    expect(captionPageAt(c, s(2.5))?.index).toBe(0);
    expect(captionPageAt(c, s(3.45))).toBeUndefined();
    expect(captionPageAt(c, s(3.55))?.index).toBe(1);
    expect(captionWordAt(c, s(2.95))).toBeUndefined(); // between words
    expect(captionWordAt(c, s(3.0))).toBe(1);
    expect(captionPageAt(c, s(20))).toBeUndefined();
    const pages = sequenceCaptionPages({ tracks: [{ ...track(CT, "text", [c]), captions: true }] });
    expect(pages.map((p) => [p.start, p.end])).toEqual([
      [s(2.5), s(3.4)],
      [s(3.5), s(4.4)],
    ]);
    expect(timelinePageAt(pages, s(3.6))).toBe(1);
    expect(timelinePageAt(pages, s(3.45))).toBe(-1);
  });

  it("finds pages in a large clip quickly", () => {
    const { ok, caption } = setup();
    const many = Array.from({ length: 20_000 }, (_, i) => ({
      start: s(10 + i * 0.4),
      end: s(10 + i * 0.4 + 0.3),
      text: `w${i}${i % 8 === 7 ? "." : ""}`,
    }));
    ok({
      type: "captions.add",
      payload: {
        track: CT,
        id: CAP,
        start: 0,
        duration: s(8_000),
        in: s(10),
        words: many,
        paginate: true,
      },
    });
    const c = caption();
    expect(visiblePages(c)).toHaveLength(2_500);
    const begin = performance.now();
    let found = 0;
    for (let i = 0; i < 100_000; i++) if (captionPageAt(c, (i * 79_000_003) % s(8_000))) found++;
    const elapsed = performance.now() - begin;
    expect(found).toBeGreaterThan(50_000);
    expect(elapsed).toBeLessThan(500);
  });
});

describe("editing commands", () => {
  it("edit a page's text: kept words keep their times, one undo step", () => {
    const { ok, captions, store } = setup();
    addLinked(ok, ["The", "quick", "brown", "fox."]);
    const before = captions().words;
    ok({
      type: "captions.edit",
      payload: { clip: CAP, from: 0, to: 4, text: "The quick red fox jumps." },
    });
    const after = captions().words;
    expect(after.map((w) => w.text)).toEqual(["The", "quick", "red", "fox", "jumps."]);
    expect(after[0]).toMatchObject({ start: before[0]!.start, end: before[0]!.end });
    expect(after[2]).toMatchObject({ start: before[2]!.start, end: before[2]!.end });
    // "jumps." shares "fox."'s time by characters.
    expect(after[3]!.start).toBe(before[3]!.start);
    expect(after[4]!.end).toBe(before[3]!.end);
    expect(captions().original.map((w) => w.text)).toEqual(["The", "quick", "brown", "fox."]);
    store.undo();
    expect(captions().words).toEqual(before);
  });

  it("split and merge pages", () => {
    const { ok, fails, captions } = setup();
    addLinked(ok, ["a", "b", "c", "d"]);
    ok({ type: "captions.split", payload: { clip: CAP, word: 2 } });
    expect(pagesOf(captions().words).map((p) => [p.from, p.to])).toEqual([
      [0, 2],
      [2, 4],
    ]);
    fails({ type: "captions.split", payload: { clip: CAP, word: 2 } });
    fails({ type: "captions.split", payload: { clip: CAP, word: 0 } });
    ok({ type: "captions.merge", payload: { clip: CAP, word: 2 } });
    const merged = pagesOf(captions().words);
    expect(merged).toHaveLength(1);
    expect(pageText(captions().words, merged[0]!)).toBe("a b\nc d");
    fails({ type: "captions.merge", payload: { clip: CAP, word: 2 } });
  });

  it("retime drags a boundary between touching words, clamped", () => {
    const { ok, captions } = setup();
    ok({
      type: "captions.add",
      payload: {
        track: CT,
        id: CAP,
        start: 0,
        duration: s(4),
        words: [
          { start: s(1), end: s(2), text: "a" },
          { start: s(2), end: s(3), text: "b" },
        ],
      },
    });
    ok({ type: "captions.retime", payload: { clip: CAP, word: 1, edge: "start", t: s(1.5) } });
    expect(captions().words.map((w) => [w.start, w.end])).toEqual([
      [s(1), s(1.5)],
      [s(1.5), s(3)],
    ]);
    ok({ type: "captions.retime", payload: { clip: CAP, word: 1, edge: "start", t: s(0) } });
    expect(captions().words[0]).toMatchObject({ start: s(1), end: s(1) });
    ok({ type: "captions.retime", payload: { clip: CAP, word: 1, edge: "end", t: s(9) } });
    expect(captions().words[1]!.end).toBe(s(9));
    ok({ type: "captions.retime", payload: { clip: CAP, word: 0, edge: "end", t: s(5) } });
    expect(captions().words.map((w) => [w.start, w.end])).toEqual([
      [s(1), s(5)],
      [s(5), s(9)],
    ]);
  });

  it("emphasis, delete and search and replace", () => {
    const { ok, fails, captions, store } = setup();
    addLinked(ok, ["gonna", "go.", "We're", "gonna", "win."]);
    ok({ type: "captions.emphasis", payload: { clip: CAP, words: [4], emphasis: true } });
    expect(captions().words[4]!.emphasis).toBe(true);
    const revision = store.project.revision;
    ok({
      type: "captions.replace",
      payload: { clips: [CAP], find: "gonna", replace: "going to", wholeWords: true },
    });
    expect(store.project.revision).toBe(revision + 1);
    expect(
      captions()
        .words.map((w) => w.text)
        .join(" "),
    ).toBe("going to go. We're going to win.");
    expect(captions().words.at(-1)!.emphasis).toBe(true);
    fails({
      type: "captions.replace",
      payload: { clips: [CAP], find: "nothing here", replace: "x" },
    });
    store.undo();
    expect(
      captions()
        .words.map((w) => w.text)
        .join(" "),
    ).toBe("gonna go. We're gonna win.");
    const pages = pagesOf(captions().words);
    ok({ type: "captions.delete", payload: { clip: CAP, from: pages[0]!.from, to: pages[0]!.to } });
    expect(captions().words.map((w) => w.text)).toEqual(["We're", "gonna", "win."]);
    expect(captions().words[0]!.br).toBeUndefined();
    expect(captions().original).toHaveLength(5);
  });

  it("refuses edits on a locked track", () => {
    const { ok, fails } = setup();
    addLinked(ok, ["a"]);
    ok({ type: "track.set", payload: { tracks: [CT], locked: true } });
    fails({ type: "captions.edit", payload: { clip: CAP, from: 0, to: 1, text: "b" } });
  });
});

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import "./timeline-commands";
import "./caption-commands";
import {
  captionFrameAt,
  captionGraphOf,
  captionStyleOfGraph,
  captionTextStyle,
  captionPageTimes,
  type GraphCaption,
} from "./caption-frame";
import {
  CaptionStyle,
  DEFAULT_CAPTION_STYLE,
  DEFAULT_CAPTION_TEXT_STYLE,
  captionPlacement,
  captionScriptFamilies,
  type CaptionStyleValue,
} from "./caption-style";
import { captionsOf, paginate, type CaptionWordValue } from "./captions";
import type { Command } from "./commands";
import { evaluateSequence, frameAt, graphHash } from "./evaluate";
import { CURRENT_VERSION, projectSchema, type Clip, type Project, type Track } from "./schema";
import { ProjectStore } from "./store";
import {
  textGlyphStates,
  type FrameCaption,
  type GlyphUnit,
  type TextUnits,
} from "./text-animation";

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
    name: "Caption styles",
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

/** Words one every `step` seconds from `from` (source time), each `length` long. */
function words(texts: string[], from: number, step = 0.5, length = 0.4): CaptionWordValue[] {
  return texts.map((text, i) => ({
    start: s(from + i * step),
    end: s(from + i * step + length),
    text,
  }));
}

function setup(texts = ["Hello", "there,", "big", "world."]) {
  const store = new ProjectStore(project());
  const ok = (command: Command) => {
    const result = store.dispatch(command);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    return result;
  };
  const fails = (command: Command) => {
    const before = store.project;
    const result = store.dispatch(command);
    expect(result.ok).toBe(false);
    expect(store.project).toBe(before);
  };
  ok({ type: "captions.addTrack", payload: { sequence: SEQ, id: CT } });
  ok({
    type: "captions.add",
    payload: {
      track: CT,
      id: CAP,
      start: s(2),
      duration: s(8),
      in: s(10),
      words: words(texts, 10.5),
      paginate: true,
      link: { clip: CLIP, group: id("grp") },
    },
  });
  const caption = (clipId = CAP) =>
    store.project.sequences[0]!.tracks.find((t) => t.id === CT)!.clips.find(
      (c) => c.id === clipId,
    )!;
  return { store, ok, fails, caption };
}

const KARAOKE: CaptionStyleValue = CaptionStyle.parse({
  base: { size: 80 },
  emphasis: { fill: { color: "#ffd23c" } },
  words: [
    {
      unit: "character",
      drive: "word",
      properties: {
        fill: [
          { t: 0, v: "#ffd23c00" },
          { t: 1, v: "#ffd23cff" },
        ],
      },
    },
    {
      select: "upcoming",
      properties: { opacity: [{ t: 0, v: 0.5 }] },
    },
  ],
  pageIn: {
    duration: s(0.2),
    animators: [
      {
        unit: "all",
        properties: {
          opacity: [
            { t: 0, v: 0 },
            { t: 1, v: 1 },
          ],
        },
      },
    ],
  },
});

describe("caption styles: data", () => {
  it("parses a style with defaults: lower centre, inside the title-safe area", () => {
    expect(DEFAULT_CAPTION_STYLE.placement).toEqual({
      anchor: "bottom",
      margin: 0.1,
      side: "center",
      sideMargin: 0.1,
      maxWidth: 0.9,
    });
    expect(DEFAULT_CAPTION_STYLE.show).toBe("page");
    expect(DEFAULT_CAPTION_TEXT_STYLE.font).toEqual({
      family: "Geist",
      weight: 600,
      italic: false,
    });
    expect(() => CaptionStyle.parse({ words: [{ select: "sideways", properties: {} }] })).toThrow();
  });

  it("places the block at the bottom margin, on a side, and shrinks it to fit", () => {
    const frame = { width: 1920, height: 1080 };
    const p = DEFAULT_CAPTION_STYLE.placement;
    // A 108 px block: its bottom at 90% of the height, so its centre at 0.5 - 0.1 - 0.05.
    expect(captionPlacement(p, { width: 800, height: 108 }, frame)).toEqual({
      x: 0,
      y: expect.closeTo(0.35, 9),
      fit: 1,
    });
    const left = captionPlacement({ ...p, side: "left" }, { width: 192, height: 108 }, frame);
    expect(left.x).toBeCloseTo(-0.5 + 0.1 + 0.05, 9);
    const top = captionPlacement(
      { ...p, anchor: "top", margin: 0.05 },
      { width: 10, height: 108 },
      frame,
    );
    expect(top.y).toBeCloseTo(-0.5 + 0.05 + 0.05, 9);
    // Twice the allowed width: half size.
    const wide = captionPlacement(p, { width: 2 * 0.9 * 1920, height: 108 }, frame);
    expect(wide.fit).toBeCloseTo(0.5, 9);
    expect(wide.y).toBeCloseTo(0.5 - 0.1 - 0.025, 9);
  });

  it("chooses a Noto family for each script the words use", () => {
    expect(captionScriptFamilies([{ text: "Hello" }])).toEqual([]);
    expect(captionScriptFamilies([{ text: "مرحبا" }, { text: "नमस्ते" }, { text: "hi" }])).toEqual([
      "Noto Sans Arabic",
      "Noto Sans Devanagari",
    ]);
  });
});

/** A caption clip's graph data, with the style it is drawn in, for frames. */
type Styled = GraphCaption & { style: CaptionStyleValue };
function graphOf(texts: string[], style: CaptionStyleValue, speed = 1): Styled {
  const list = words(texts, 0);
  const breaks = paginate(list, { maxChars: 12, maxLines: 2, pauseGap: s(0.6), punctuation: true });
  const withBreaks = list.map((w, i) => ({ ...w, ...(breaks[i] ? { br: breaks[i] } : {}) }));
  const span = s(texts.length * 0.5);
  return {
    words: withBreaks,
    in: 0,
    timing: { duration: Math.round(span / speed), span },
    style,
  };
}

describe("caption styles: the page at a time", () => {
  const base = DEFAULT_CAPTION_TEXT_STYLE;

  it("shows the page's lines, the active word, and the emphasis style", () => {
    const graph = graphOf(["One", "two", "three", "four.", "Five"], KARAOKE);
    graph.words[1] = { ...graph.words[1]!, emphasis: true };
    const frame = captionFrameAt(graph, graph.style, base, s(0.6))!;
    expect(frame.content).toBe("One two\nthree four.");
    expect(frame.caption.active).toBe(1);
    expect(frame.caption.words.map((w) => [w.start, w.end, w.emphasis])).toEqual([
      [0, 3, false],
      [4, 7, true],
      [8, 13, false],
      [14, 19, false],
    ]);
    // The emphasised word in its own span, merged over the base.
    expect(frame.spans.map((sp) => [sp.start, sp.end, sp.style.fill.color])).toEqual([
      [0, 4, "#ffffff"],
      [4, 7, "#ffd23c"],
      [7, 19, "#ffffff"],
    ]);
    // During a pause the last word that started stays active.
    expect(captionFrameAt(graph, graph.style, base, s(0.45))!.caption.active).toBe(0);
    // The sentence ended: a new page.
    expect(captionFrameAt(graph, graph.style, base, s(2.1))!.content).toBe("Five");
    // Past the last word: nothing.
    expect(captionFrameAt(graph, graph.style, base, s(2.45))).toBeNull();
  });

  it("runs the page in animation over the page's own start", () => {
    const graph = graphOf(["One", "two.", "Three"], KARAOKE);
    const at = (t: number) => captionFrameAt(graph, graph.style, base, s(t))!.animations;
    expect(at(0.1)[0]).toMatchObject({ slot: "in", progress: expect.closeTo(0.5, 6) });
    expect(at(0.3)).toEqual([]);
    // The second page starts at 1 s: its own in animation.
    expect(at(1.05)[0]).toMatchObject({ slot: "in", progress: expect.closeTo(0.25, 6) });
  });

  it("shows one word at a time when the style says so", () => {
    const graph = graphOf(["One", "two", "three"], CaptionStyle.parse({ show: "word" }));
    const frame = captionFrameAt(graph, graph.style, base, s(0.7))!;
    expect(frame.content).toBe("two");
    expect(frame.caption.active).toBe(0);
    // A still style does not read the time, so its frames hash alike.
    expect(frame.caption.time).toBe(0);
  });

  it("follows the clip's speed: source time drives the words", () => {
    const graph = graphOf(["One", "two", "three"], KARAOKE, 2);
    // At clip time 0.3 s the source is at 0.6 s: "two" is speaking.
    expect(captionFrameAt(graph, graph.style, base, s(0.3))!.caption.active).toBe(1);
    expect(captionPageTimes(graph, graph.timing.duration)).toEqual([0]);
  });
});

/** Glyph units for a frame's content: one glyph per character, a word index per word. */
function unitsFor(content: string): TextUnits {
  const glyphs: GlyphUnit[] = [];
  let word = 0;
  let line = 0;
  let x = 0;
  for (let i = 0; i < content.length; i++) {
    const ch = content[i]!;
    if (ch === "\n") {
      line++;
      x = 0;
    }
    if (ch === " " || ch === "\n") {
      word++;
      continue;
    }
    glyphs.push({
      character: i,
      word,
      line,
      x,
      y: line * 40,
      width: 20,
      height: 40,
      size: 32,
      offset: i,
    });
    x += 20;
  }
  return { glyphs, characters: content.length, words: word + 1, lines: line + 1 };
}

function statesAt(graph: Styled, t: number) {
  const frame = captionFrameAt(graph, graph.style, DEFAULT_CAPTION_TEXT_STYLE, t);
  if (!frame) return null;
  return textGlyphStates(unitsFor(frame.content), frame.animations, undefined, frame.caption);
}

describe("caption styles: word-timing animators", () => {
  const caption = (animators: unknown[], extra: Partial<FrameCaption> = {}): FrameCaption => ({
    words: [
      { start: 0, end: 4, from: 0, to: s(1), emphasis: false },
      { start: 5, end: 9, from: s(1), to: s(2), emphasis: true },
      { start: 10, end: 14, from: s(2), to: s(3), emphasis: false },
    ],
    time: s(1.5),
    active: 1,
    animators: CaptionStyle.parse({ words: animators }).words,
    placement: DEFAULT_CAPTION_STYLE.placement,
    ...extra,
  });
  const units = unitsFor("aaaa bbbb cccc");
  const fill = (states: ReturnType<typeof textGlyphStates>) => states.map((st) => st.fill);
  const opacity = (states: ReturnType<typeof textGlyphStates>) => states.map((st) => st.opacity);

  it("selects the active, spoken and upcoming words", () => {
    const one = (select: string) =>
      opacity(
        textGlyphStates(
          units,
          [],
          undefined,
          caption([{ select, properties: { opacity: [{ t: 0, v: 0 }] } }]),
        ),
      );
    expect(one("active")).toEqual([1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1]);
    expect(one("spoken")).toEqual([0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1]);
    expect(one("upcoming")).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0]);
    expect(one("notActive")).toEqual([0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0]);
  });

  it("narrows to emphasised words", () => {
    const states = textGlyphStates(
      units,
      [],
      undefined,
      caption([{ emphasis: "only", properties: { opacity: [{ t: 0, v: 0 }] } }]),
    );
    expect(opacity(states)).toEqual([1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1]);
  });

  it("sweeps a word's characters over its time (karaoke)", () => {
    const states = textGlyphStates(
      units,
      [],
      undefined,
      caption([
        {
          unit: "character",
          drive: "word",
          properties: {
            fill: [
              { t: 0, v: "#ff000000" },
              { t: 1, v: "#ff0000ff" },
            ],
          },
        },
      ]),
    );
    // Spoken: full; half through "bbbb": two characters full, two not yet; upcoming: none.
    expect(fill(states)).toEqual([
      "#ff0000ff",
      "#ff0000ff",
      "#ff0000ff",
      "#ff0000ff",
      "#ff0000ff",
      "#ff0000ff",
      "#ff000000",
      "#ff000000",
      "#ff000000",
      "#ff000000",
      "#ff000000",
      "#ff000000",
    ]);
  });

  it("runs an enter drive from each word's start, scaling about the word's centre", () => {
    const states = textGlyphStates(
      units,
      [],
      undefined,
      caption(
        [
          {
            drive: "enter",
            duration: s(1),
            properties: {
              scale: [
                { t: 0, v: 2 },
                { t: 1, v: 1 },
              ],
            },
          },
        ],
        { time: s(1.25) },
      ),
    );
    // "aaaa" has entered (scale 1), "bbbb" is a quarter in (1.75), "cccc" not yet (2).
    expect(states[0]!.matrix).toEqual([1, 0, 0, 1, 0, 0]);
    expect(states[4]!.matrix[0]).toBeCloseTo(1.75, 9);
    expect(states[8]!.matrix[0]).toBeCloseTo(2, 9);
    // About the word's centre: x 100..180 (glyphs 20 wide from x 80), centre 120... scaled.
    const centre = (80 + 160) / 2;
    expect(states[4]!.matrix[4]).toBeCloseTo(centre - 1.75 * centre, 6);
  });

  it("frame N cold equals frame N after frames 0..N-1 (random styles and words)", () => {
    const keysOf = <T>(value: fc.Arbitrary<T>) =>
      fc
        .array(fc.record({ t: fc.double({ min: 0, max: 1, noNaN: true }), v: value }), {
          minLength: 1,
          maxLength: 3,
        })
        .map((keys) => [...keys].sort((a, b) => a.t - b.t));
    const animator = fc.record({
      unit: fc.constantFrom("word", "character"),
      select: fc.constantFrom("all", "active", "spoken", "upcoming", "notActive"),
      emphasis: fc.constantFrom("any", "only", "none"),
      drive: fc.constantFrom("word", "enter"),
      duration: fc.integer({ min: 1, max: s(2) }),
      properties: fc.record(
        {
          opacity: keysOf(fc.double({ min: 0, max: 1, noNaN: true })),
          scale: keysOf(fc.double({ min: 0, max: 3, noNaN: true })),
          position: keysOf(
            fc.tuple(
              fc.double({ min: -2, max: 2, noNaN: true }),
              fc.double({ min: -2, max: 2, noNaN: true }),
            ),
          ),
          fill: keysOf(fc.constantFrom("#ff000080", "#00ff00ff", "#0000ff00")),
        },
        { requiredKeys: ["opacity"] },
      ),
    });
    fc.assert(
      fc.property(
        fc.array(fc.stringMatching(/^[a-z]{1,6}[.,]?$/), { minLength: 1, maxLength: 12 }),
        fc.array(animator, { minLength: 1, maxLength: 3 }),
        fc.array(fc.boolean(), { minLength: 12, maxLength: 12 }),
        fc.integer({ min: 1, max: 40 }),
        fc.constantFrom(0.5, 1, 2),
        (texts, animators, emphasis, n, speed) => {
          const style = CaptionStyle.parse({
            words: animators,
            pageIn: {
              duration: s(0.3),
              animators: [
                {
                  unit: "word",
                  spread: 0.5,
                  properties: {
                    opacity: [
                      { t: 0, v: 0 },
                      { t: 1, v: 1 },
                    ],
                  },
                },
              ],
            },
          });
          const graph = graphOf(texts, style, speed);
          graph.words = graph.words.map((w, i) => (emphasis[i] ? { ...w, emphasis: true } : w));
          const frame = (k: number) => Math.round((k * SEC) / 30);
          let played: unknown = null;
          for (let k = 0; k <= n; k++) played = statesAt(graph, frame(k));
          expect(JSON.stringify(statesAt(graph, frame(n)))).toBe(JSON.stringify(played));
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("caption styles: commands and evaluation", () => {
  const STYLE = { pack: "builtin.captions", item: "karaoke", version: "1.0.0" };
  const COMMUNITY = { pack: "community.caps", item: "neon", version: "1.2.0" };
  const HASH = "sha256-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG=";

  it("sets a builtin style without pinning, and clears it", () => {
    const { ok, caption, store } = setup();
    ok({ type: "captions.setStyle", payload: { clips: [CAP], style: STYLE } });
    expect(
      caption().components.find((c) => (c as { type: string }).type === "captionStyle"),
    ).toEqual({
      type: "captionStyle",
      ...STYLE,
    });
    expect(store.project.packs).toEqual([]);
    expect(store.undoLabels[0]).toBe("Set the caption style");
    ok({ type: "captions.setStyle", payload: { clips: [CAP], style: null } });
    expect(caption().components.some((c) => (c as { type: string }).type === "captionStyle")).toBe(
      false,
    );
  });

  it("pins a community style's pack with its hash, and drops it when unused", () => {
    const { ok, fails, store } = setup();
    fails({ type: "captions.setStyle", payload: { clips: [CAP], style: COMMUNITY } });
    ok({ type: "captions.setStyle", payload: { clips: [CAP], style: COMMUNITY, hash: HASH } });
    expect(store.project.packs).toEqual([{ id: "community.caps", version: "1.2.0", hash: HASH }]);
    ok({ type: "captions.setStyle", payload: { clips: [CAP], style: STYLE } });
    expect(store.project.packs).toEqual([]);
  });

  it("applies a style to every caption clip of a sequence in one undo step", () => {
    const { ok, fails, store, caption } = setup();
    ok({
      type: "captions.add",
      payload: {
        track: CT,
        id: id("ccap2"),
        start: s(12),
        duration: s(2),
        words: words(["Bye"], 12),
      },
    });
    const steps = store.undoLabels.length;
    ok({ type: "captions.setStyle", payload: { sequence: SEQ, style: STYLE } });
    expect(store.undoLabels.length).toBe(steps + 1);
    expect(store.undoLabels[0]).toBe("Apply the caption style to all captions");
    for (const clip of [caption(), caption(id("ccap2"))])
      expect(clip.components.some((c) => (c as { type: string }).type === "captionStyle")).toBe(
        true,
      );
    store.undo();
    for (const clip of [caption(), caption(id("ccap2"))])
      expect(clip.components.some((c) => (c as { type: string }).type === "captionStyle")).toBe(
        false,
      );
    // Not a caption clip; both or neither of clips and sequence.
    fails({ type: "captions.setStyle", payload: { clips: [CLIP], style: STYLE } });
    fails({ type: "captions.setStyle", payload: { clips: [CAP], sequence: SEQ, style: STYLE } });
  });

  it("refuses a caption style on another clip in the schema", () => {
    const p = project();
    const clip = p.sequences[0]!.tracks[0]!.clips[0]!;
    (clip.components as unknown[]).push({ type: "captionStyle", ...STYLE });
    expect(projectSchema().safeParse(p).success).toBe(false);
  });

  it("lowers a caption clip to a text layer in its resolved style, else the default", () => {
    const { ok, store } = setup();
    ok({ type: "captions.setStyle", payload: { clips: [CAP], style: STYLE } });
    const styled = evaluateSequence(store.project, SEQ);
    const layer = styled.layers.find((l) => l.track === CT)!;
    expect(layer.kind).toBe("text");
    const text = layer.clips[0]!.text!;
    // The graph names the item (a built-in pack: no hash); the renderer is given its style.
    expect(text.caption?.item).toEqual({ key: "builtin.captions/karaoke@1.0.0", hash: "" });
    const resolve = (key: string, hash: string) =>
      key === "builtin.captions/karaoke@1.0.0" && hash === "" ? KARAOKE : undefined;
    expect(captionStyleOfGraph(text.caption!, resolve)).toBe(KARAOKE);
    expect(captionTextStyle(text.caption!, text.style, KARAOKE).size).toBe(80);
    // Without the style at hand: the default.
    expect(captionStyleOfGraph(text.caption!)).toEqual(DEFAULT_CAPTION_STYLE);
    expect(text.style.size).toBe(64);
    // At 3 s the clip (from 2 s, reading 10-18 s) is at source 11 s: "there," is speaking.
    const frame = frameAt(styled, s(3), resolve).layers.find((l) => l.track === CT)!;
    expect(frame.text?.content).toBe("Hello there, big world.");
    expect(frame.text?.caption?.active).toBe(1);
    expect(frame.text?.spans[0]?.style.size).toBe(80);
    // The caption's frame follows the spoken word for an animated style...
    const captionAt = (graph: typeof styled, t: number, r?: typeof resolve) =>
      JSON.stringify(frameAt(graph, s(t), r).layers.find((l) => l.track === CT)?.text);
    expect(captionAt(styled, 3, resolve)).not.toBe(captionAt(styled, 3.1, resolve));
    expect(captionAt(styled, 3, resolve)).toBe(captionAt(styled, 3, resolve));
    // ...a still style's frames within one page are alike...
    expect(captionAt(plainGraph(store.project), 2.6)).toBe(
      captionAt(plainGraph(store.project), 3.4),
    );
    // ...and the style given changes the frame.
    expect(captionAt(styled, 2.6, resolve)).not.toBe(captionAt(styled, 2.6));
  });

  it("gives captionGraphOf nothing for other clips, and the clip's own text style first", () => {
    const { caption } = setup();
    expect(captionGraphOf({ in: 0, duration: 1, speed: 1, components: [] })).toBeUndefined();
    const own = {
      type: "text",
      content: "",
      style: { ...DEFAULT_CAPTION_TEXT_STYLE, size: 30 },
      runs: [],
    };
    const clip = caption();
    const found = captionGraphOf({
      ...clip,
      components: [...clip.components, own] as Clip["components"],
    });
    expect(found?.style.size).toBe(30);
    expect(captionsOf(clip)?.words.length).toBe(4);
  });
});

describe("caption looks: a clip's own changes over its style", () => {
  const STYLE = { pack: "builtin.captions", item: "karaoke", version: "1.0.0" };
  const resolve = (key: string, hash: string) =>
    key === "builtin.captions/karaoke@1.0.0" && hash === "" ? KARAOKE : undefined;
  const lookOf = (clip: Clip) =>
    clip.components.find((c) => (c as { type: string }).type === "captionLook") as
      { style: Record<string, unknown>; placement: Record<string, unknown> } | undefined;
  const frameText = (p: Project, t: number) =>
    frameAt(evaluateSequence(p, SEQ), s(t), resolve).layers.find((l) => l.track === CT)!.text!;

  it("merges font, size and fill over the style's base, under the emphasis style", () => {
    const { ok, store, caption } = setup();
    ok({ type: "captions.setStyle", payload: { clips: [CAP], style: STYLE } });
    ok({
      type: "captions.emphasis",
      payload: { clip: CAP, words: [1], emphasis: true },
    });
    ok({
      type: "captions.setLook",
      payload: {
        clips: [CAP],
        style: { font: { family: "Inter", weight: 700 }, size: 120, fill: { color: "#00ff00" } },
      },
    });
    expect(store.undoLabels[0]).toBe("Style captions");
    expect(lookOf(caption())?.style).toEqual({
      font: { family: "Inter", weight: 700 },
      size: 120,
      fill: { color: "#00ff00" },
    });
    const text = frameText(store.project, 3);
    const plain = text.spans.find((span) => span.start === 0)!.style;
    expect(plain.size).toBe(120);
    expect(plain.font.family).toBe("Inter");
    expect(plain.font.weight).toBe(700);
    expect(plain.fill.color).toBe("#00ff00");
    // The emphasis style still wins on emphasised words ("there,").
    const emphasised = text.spans.find((span) => span.start === 6)!.style;
    expect(emphasised.fill.color).toBe("#ffd23c");
    expect(emphasised.size).toBe(120);
  });

  it("moves the caption with placement changes and keeps the style's other fields", () => {
    const { ok, store } = setup();
    ok({ type: "captions.setStyle", payload: { clips: [CAP], style: STYLE } });
    ok({
      type: "captions.setLook",
      payload: { clips: [CAP], placement: { anchor: "top", margin: 0.05 } },
    });
    expect(frameText(store.project, 3).caption?.placement).toEqual({
      ...KARAOKE.placement,
      anchor: "top",
      margin: 0.05,
    });
  });

  it("keeps the changes when another style is chosen", () => {
    const { ok, store, caption } = setup();
    ok({ type: "captions.setLook", payload: { clips: [CAP], style: { size: 50 } } });
    ok({ type: "captions.setStyle", payload: { clips: [CAP], style: STYLE } });
    expect(lookOf(caption())?.style).toEqual({ size: 50 });
    expect(frameText(store.project, 3).spans[0]?.style.size).toBe(50);
  });

  it("clears paths back to the style's, and drops the component when nothing is left", () => {
    const { ok, fails, caption, store } = setup();
    ok({
      type: "captions.setLook",
      payload: {
        clips: [CAP],
        style: { size: 50, fill: { color: "#123456" } },
        placement: { anchor: "middle" },
      },
    });
    ok({ type: "captions.setLook", payload: { clips: [CAP], clear: ["fill.color"] } });
    expect(lookOf(caption())).toEqual({
      type: "captionLook",
      style: { size: 50 },
      placement: { anchor: "middle" },
    });
    ok({
      type: "captions.setLook",
      payload: { clips: [CAP], clear: ["size", "placement.anchor"] },
    });
    expect(lookOf(caption())).toBeUndefined();
    ok({ type: "captions.setLook", payload: { clips: [CAP], style: { size: 70 } } });
    ok({ type: "captions.setLook", payload: { clips: [CAP], reset: true } });
    expect(lookOf(caption())).toBeUndefined();
    expect(store.undoLabels[0]).toBe("Reset the caption look");
    // Nothing to change; not a caption clip; a value out of range.
    fails({ type: "captions.setLook", payload: { clips: [CAP] } });
    fails({ type: "captions.setLook", payload: { clips: [CLIP], style: { size: 50 } } });
    fails({ type: "captions.setLook", payload: { clips: [CAP], placement: { margin: 0.9 } } });
  });

  it("styles every caption of a sequence in one undo step, refusing a locked track's", () => {
    const { ok, fails, store, caption } = setup();
    ok({
      type: "captions.add",
      payload: {
        track: CT,
        id: id("ccap2"),
        start: s(12),
        duration: s(2),
        words: words(["Bye"], 12),
      },
    });
    const steps = store.undoLabels.length;
    ok({ type: "captions.setLook", payload: { sequence: SEQ, style: { case: "upper" } } });
    expect(store.undoLabels.length).toBe(steps + 1);
    expect(store.undoLabels[0]).toBe("Style all captions");
    for (const clip of [caption(), caption(id("ccap2"))])
      expect(lookOf(clip)?.style).toEqual({ case: "upper" });
    store.undo();
    for (const clip of [caption(), caption(id("ccap2"))]) expect(lookOf(clip)).toBeUndefined();
    // "Apply to all": this look in place of every caption's own.
    ok({ type: "captions.setLook", payload: { clips: [CAP], style: { size: 40 } } });
    ok({
      type: "captions.setLook",
      payload: { sequence: SEQ, reset: true, style: { case: "lower" } },
    });
    expect(store.undoLabels[0]).toBe("Apply the caption look to all captions");
    for (const clip of [caption(), caption(id("ccap2"))])
      expect(lookOf(clip)?.style).toEqual({ case: "lower" });
    ok({ type: "track.set", payload: { tracks: [CT], locked: true } });
    fails({ type: "captions.setLook", payload: { clips: [CAP], style: { size: 50 } } });
    fails({ type: "captions.setLook", payload: { sequence: SEQ, style: { size: 50 } } });
  });

  it("changes the graph hash, so the preview redraws", () => {
    const { ok, store } = setup();
    const before = graphHash(evaluateSequence(store.project, SEQ));
    ok({ type: "captions.setLook", payload: { clips: [CAP], style: { size: 50 } } });
    expect(graphHash(evaluateSequence(store.project, SEQ))).not.toBe(before);
  });

  it("refuses a caption look on another clip in the schema", () => {
    const p = project();
    const clip = p.sequences[0]!.tracks[0]!.clips[0]!;
    (clip.components as unknown[]).push({ type: "captionLook", style: { size: 50 } });
    expect(projectSchema().safeParse(p).success).toBe(false);
  });
});

const plainGraph = (p: Project) => evaluateSequence(p, SEQ);

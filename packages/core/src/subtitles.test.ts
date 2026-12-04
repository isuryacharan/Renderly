import fc from "fast-check";
import { describe, expect, it } from "vitest";
import "./timeline-commands";
import "./caption-commands";
import { captionsOf } from "./captions";
import { CURRENT_VERSION, projectSchema, type Project } from "./schema";
import { ProjectStore } from "./store";
import {
  FLICKS_PER_MS,
  captionClipSpan,
  cuesToWords,
  detectFormat,
  parseAss,
  parseSrt,
  parseSubtitles,
  parseVtt,
  sequenceCues,
  writeAss,
  writeSrt,
  writeVtt,
  type Cue,
} from "./subtitles";

const ms = (n: number) => n * FLICKS_PER_MS;
const words = (line: string) => line.split(" ").map((text) => ({ text }));

/** Cues with no word times (as SRT gives them). */
const SAMPLE: Cue[] = [
  { start: ms(1_001), end: ms(3_250), lines: [words("Hello there,"), words("general Kenobi.")] },
  {
    start: ms(3_999),
    end: ms(5_000),
    lines: [
      [{ text: "This" }, { text: "matters", emphasis: true }, { text: "a" }, { text: "lot" }],
    ],
  },
  { start: ms(5_500), end: ms(7_123), lines: [words("مرحبا بالعالم، كيف حالك؟")] },
  { start: ms(7_200), end: ms(9_999), lines: [words("नमस्ते दुनिया।"), words("क्षत्रिय ज्ञान")] },
  {
    start: ms(3_600_000 + 61_042),
    end: ms(3_600_000 + 62_000),
    lines: [words("An hour in & more")],
  },
];

/** Removes word times (formats without them return none). */
const plain = (cues: readonly Cue[]): Cue[] =>
  cues.map((c) => ({
    start: c.start,
    end: c.end,
    lines: c.lines.map((l) =>
      l.map((w) => ({ text: w.text, ...(w.emphasis ? { emphasis: true } : {}) })),
    ),
  }));

describe("SRT", () => {
  it("round-trips cues: multi-line, emphasis, right-to-left and Indic text, milliseconds", () => {
    const text = writeSrt(SAMPLE);
    expect(text).toContain("00:00:01,001 --> 00:00:03,250\nHello there,\ngeneral Kenobi.\n");
    expect(text).toContain("This <b>matters</b> a lot");
    expect(text).toContain("01:01:01,042 --> 01:01:02,000");
    expect(parseSrt(text)).toEqual(plain(SAMPLE));
    expect(writeSrt(parseSrt(text))).toBe(text);
  });

  it("reads a byte order mark, CRLF, extra blank lines and drops other styling", () => {
    const file =
      '﻿1\r\n00:00:00,500 --> 00:00:01,000\r\n<i>Hi</i> <font color="red">you</font>\r\n\r\n\r\n' +
      "2\r\n00:00:02,000 --> 00:00:03,000\r\n{\\an8}<b>Top</b> line\r\n";
    expect(parseSrt(file)).toEqual([
      { start: ms(500), end: ms(1000), lines: [[{ text: "Hi" }, { text: "you" }]] },
      {
        start: ms(2000),
        end: ms(3000),
        lines: [[{ text: "Top", emphasis: true }, { text: "line" }]],
      },
    ]);
    expect(detectFormat(file)).toBe("srt");
  });
});

describe("WebVTT", () => {
  it("round-trips cues, escaping & < >", () => {
    const text = writeVtt(SAMPLE);
    expect(text.startsWith("WEBVTT\n\n00:00:01.001 --> 00:00:03.250\n")).toBe(true);
    expect(text).toContain("An hour in &amp; more");
    const odd: Cue[] = [{ start: 0, end: ms(1), lines: [words("1 < 2 > 0 <b>")] }];
    expect(writeVtt(odd)).toContain("1 &lt; 2 &gt; 0 &lt;b&gt;");
    expect(parseVtt(writeVtt(odd))).toEqual(odd);
    expect(parseVtt(text)).toEqual(plain(SAMPLE));
    expect(writeVtt(parseVtt(text))).toBe(text);
  });

  it("round-trips word times as timestamp tags", () => {
    const timed: Cue[] = [
      {
        start: ms(1000),
        end: ms(2500),
        lines: [
          [
            { text: "one", start: ms(1000) },
            { text: "two", start: ms(1400) },
          ],
          [{ text: "three", start: ms(2001), emphasis: true }],
        ],
      },
    ];
    const text = writeVtt(timed, { wordTimes: true });
    expect(text).toContain("one <00:00:01.400>two\n<00:00:02.001><b>three</b>");
    expect(parseVtt(text)).toEqual([
      {
        start: ms(1000),
        end: ms(2500),
        lines: [
          [{ text: "one" }, { text: "two", start: ms(1400) }],
          [{ text: "three", start: ms(2001), emphasis: true }],
        ],
      },
    ]);
  });

  it("skips notes, styles and cue settings; reads short times and voices", () => {
    const file = [
      "WEBVTT - a title",
      "",
      "NOTE a comment",
      "",
      "STYLE",
      "::cue { color: red }",
      "",
      "intro",
      "00:01.000 --> 00:02.500 line:0 align:start",
      "<v Ana>Hi <c.loud>there</c></v>",
      "",
    ].join("\n");
    expect(parseVtt(file)).toEqual([
      { start: ms(1000), end: ms(2500), lines: [[{ text: "Hi" }, { text: "there" }]] },
    ]);
    expect(() => parseVtt("1\n00:00:01,000 --> 00:00:02,000\nx")).toThrow(/WEBVTT/);
  });
});

describe("ASS", () => {
  const cs = (cues: readonly Cue[]) =>
    plain(cues).map((c) => ({
      ...c,
      start: Math.round(c.start / ms(10)) * ms(10),
      end: Math.round(c.end / ms(10)) * ms(10),
    }));

  it("round-trips cues to the centisecond, with \\N lines and bold emphasis", () => {
    const text = writeAss(SAMPLE);
    expect(text).toContain("[Events]");
    expect(text).toContain(
      "Dialogue: 0,0:00:01.00,0:00:03.25,Default,,0,0,0,,Hello there,\\Ngeneral Kenobi.",
    );
    expect(text).toContain("This {\\b1}matters{\\b0} a lot");
    expect(parseAss(text)).toEqual(cs(SAMPLE));
    expect(writeAss(parseAss(text))).toBe(text);
  });

  it("reads karaoke timing, joining syllables into words, and drops other tags", () => {
    const file = [
      "[Script Info]",
      "ScriptType: v4.00+",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      "Comment: 0,0:00:00.00,0:00:05.00,Default,,0,0,0,,ignored",
      "Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\k20}{\\k30}ka{\\k25}ra{\\k50\\i1}oke,{\\pos(10,20)} yes\\hno",
    ].join("\n");
    expect(parseAss(file)).toEqual([
      {
        start: ms(1000),
        end: ms(3000),
        lines: [[{ text: "karaoke,", start: ms(1200) }, { text: "yes" }, { text: "no" }]],
      },
    ]);
  });

  it("writes and reads word times as karaoke", () => {
    const timed: Cue[] = [
      {
        start: ms(1000),
        end: ms(3000),
        lines: [
          [
            { text: "one", start: ms(1200) },
            { text: "two", start: ms(1700) },
          ],
          [{ text: "three", start: ms(2500) }],
        ],
      },
    ];
    const text = writeAss(timed, { karaoke: true });
    expect(text).toContain(",,{\\k20}{\\k50}one {\\k80}two\\N{\\k50}three");
    expect(parseAss(text)).toEqual(timed);
  });
});

describe("detecting and reading any format", () => {
  it("uses the file name, then the content", () => {
    expect(detectFormat("", "a.SRT")).toBe("srt");
    expect(detectFormat("", "a.ssa")).toBe("ass");
    expect(detectFormat("WEBVTT\n\n")).toBe("vtt");
    expect(detectFormat("[Script Info]\n")).toBe("ass");
    expect(detectFormat("hello")).toBeNull();
    expect(parseSubtitles(writeVtt(SAMPLE))?.cues).toEqual(plain(SAMPLE));
  });
});

describe("cues and caption clips", () => {
  const SEC = 705_600_000;
  const id = (prefix: string) => prefix.padEnd(16, "0");
  const SEQ = id("sq");
  const CT = id("tcap");

  function importInto(cues: Cue[]) {
    const store = new ProjectStore(
      projectSchema().parse({
        format: "renderly",
        version: CURRENT_VERSION,
        id: id("pj"),
        name: "Import",
        revision: 0,
        sequences: [{ id: SEQ, name: "Main", width: 1920, height: 1080, fps: [30, 1] }],
      }) as Project,
    );
    const run = (type: string, payload: unknown) => {
      const result = store.dispatch({ type, payload });
      if (!result.ok) throw new Error(JSON.stringify(result.error));
    };
    run("captions.addTrack", { sequence: SEQ, id: CT });
    const list = cuesToWords(cues);
    const span = captionClipSpan(list, SEC / 30)!;
    run("captions.add", { track: CT, id: id("ccap"), ...span, words: list });
    return store;
  }

  it("each cue is a page, each line a line; untimed words share the cue by characters", () => {
    const list = cuesToWords([{ start: 0, end: 900, lines: [words("ab abcd")] }]);
    expect(list).toEqual([
      { start: 0, end: 300, text: "ab" },
      { start: 300, end: 900, text: "abcd" },
    ]);
    const two = cuesToWords(SAMPLE.slice(0, 2));
    expect(two.map((w) => w.br ?? "")).toEqual(["", "", "line", "", "page", "", "", ""]);
  });

  it("overlapping cues are made consecutive", () => {
    const list = cuesToWords([
      { start: ms(0), end: ms(2000), lines: [words("a")] },
      { start: ms(1000), end: ms(3000), lines: [words("b")] },
    ]);
    expect(list.map((w) => [w.start, w.end])).toEqual([
      [0, ms(2000)],
      [ms(2000), ms(3000)],
    ]);
  });

  it("SRT → caption clip → SRT gives back the same file; so do VTT and ASS", () => {
    const srt = writeSrt(SAMPLE);
    const store = importInto(parseSrt(srt));
    const sequence = store.project.sequences[0]!;
    expect(writeSrt(sequenceCues(sequence))).toBe(srt);
    expect(writeVtt(sequenceCues(sequence))).toBe(writeVtt(SAMPLE));
    expect(writeAss(sequenceCues(sequence))).toBe(writeAss(SAMPLE));
    const clip = sequence.tracks[0]!.clips[0]!;
    expect(captionsOf(clip)!.original).toHaveLength(captionsOf(clip)!.words.length);
  });

  it("random cue lists round-trip through a caption clip in all three formats", () => {
    const word = fc.constantFrom("a", "Hello", "عالم", "दुनिया", "x.", "Ünï");
    const cue = fc.record({
      gap: fc.integer({ min: 0, max: 5_000 }),
      length: fc.integer({ min: 100, max: 8_000 }),
      lines: fc.array(
        fc.array(fc.record({ text: word, emphasis: fc.boolean() }), { minLength: 1, maxLength: 6 }),
        {
          minLength: 1,
          maxLength: 3,
        },
      ),
    });
    fc.assert(
      fc.property(fc.array(cue, { minLength: 1, maxLength: 12 }), (list) => {
        let t = 0;
        const cues: Cue[] = list.map(({ gap, length, lines }) => {
          t += gap;
          const c: Cue = {
            start: ms(t),
            end: ms(t + length),
            lines: lines.map((l) =>
              l.map((w) => ({ text: w.text, ...(w.emphasis ? { emphasis: true } : {}) })),
            ),
          };
          t += length;
          return c;
        });
        const sequence = importInto(cues).project.sequences[0]!;
        const back = sequenceCues(sequence);
        expect(writeSrt(back)).toBe(writeSrt(cues));
        expect(parseVtt(writeVtt(back))).toEqual(parseVtt(writeVtt(cues)));
        expect(parseAss(writeAss(back))).toEqual(parseAss(writeAss(cues)));
      }),
      { numRuns: 200 },
    );
  });
});

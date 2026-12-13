// Subtitle files (S4.6): SRT, WebVTT and ASS read into cues and written from them, and cues turned
// into caption words and back. Pure functions over strings: no DOM, no files.
//
// What is kept and what is dropped:
// - Text, line breaks and cue times are kept. SRT and VTT times are milliseconds and round-trip
//   exactly; ASS times are centiseconds (the format's own precision).
// - Bold is emphasis: `<b>` in SRT and VTT, `{\b1}` in ASS, read as emphasised words and written
//   back the same way. Every other styling (italic, underline, colour, fonts, positions, VTT cue
//   settings and voices, ASS styles and override tags) is dropped on import.
// - Word timing: VTT timestamp tags (`<00:00:01.500>`) and ASS karaoke tags (`{\k50}`) give each
//   word its start; without them a cue's words share its time in proportion to their characters.
//   Writing word timing is an option for VTT (timestamp tags) and ASS (`\k`); a word then ends
//   where the next begins.
// - Text is UTF-8 (a byte order mark is ignored); right-to-left and Indic text pass through as is.

import {
  captionPageSpans,
  captionTimeOf,
  isCaptionTrack,
  pageLines,
  visiblePages,
  type CaptionWordValue,
} from "./captions";
import type { Clip, Sequence } from "./schema";
import { isRemapped } from "./remap";
import { clipEnd } from "./timeline";

export type SubtitleFormat = "srt" | "vtt" | "ass";

/** A word of a cue: emphasised or not, with a start (and end) when the file timed it. */
export interface CueWord {
  text: string;
  emphasis?: boolean;
  start?: number;
  end?: number;
}

/** One subtitle: shown from `start` to `end` (flicks), as lines of words. */
export interface Cue {
  start: number;
  end: number;
  lines: CueWord[][];
}

export const FLICKS_PER_MS = 705_600;
const FLICKS_PER_CS = FLICKS_PER_MS * 10;

const toMs = (t: number) => Math.round(t / FLICKS_PER_MS);
const pad = (n: number, width: number) => String(n).padStart(width, "0");

function clock(ms: number, separator: string): string {
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor(ms / 60_000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)}${separator}${pad(ms % 1000, 3)}`;
}

/** `[hh:]mm:ss[.,]fff` → flicks; null when it is not a time. */
function parseClock(text: string): number | null {
  const match = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/.exec(text.trim());
  if (!match) return null;
  const [, h = "0", m = "0", s = "0", f = "0"] = match;
  const ms =
    Number(h) * 3_600_000 + Number(m) * 60_000 + Number(s) * 1000 + Number(f.padEnd(3, "0"));
  return ms * FLICKS_PER_MS;
}

const BOM = new RegExp(`^${String.fromCharCode(0xfeff)}`);

/** Text with the byte order mark removed and line ends made "\n". */
function clean(text: string): string {
  return text.replace(BOM, "").replace(/\r\n?/g, "\n");
}

/** Which format a file is, from its name and then its content. */
export function detectFormat(text: string, name = ""): SubtitleFormat | null {
  const extension = /\.([a-z]+)$/i.exec(name)?.[1]?.toLowerCase();
  if (extension === "srt" || extension === "vtt") return extension;
  if (extension === "ass" || extension === "ssa") return "ass";
  const body = clean(text).trimStart();
  if (body.startsWith("WEBVTT")) return "vtt";
  if (/^\[Script Info\]/im.test(body) || /^Dialogue:/m.test(body)) return "ass";
  if (/\d+:\d{2}:\d{2},\d{3}\s*-->/.test(body)) return "srt";
  return null;
}

// --- inline text ---

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  nbsp: " ",
  lrm: String.fromCharCode(0x200e),
  rlm: String.fromCharCode(0x200f),
  quot: '"',
  apos: "'",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#")
      return String.fromCodePoint(
        name[1] === "x" || name[1] === "X"
          ? parseInt(name.slice(2), 16)
          : parseInt(name.slice(1), 10),
      );
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** Builds a cue's lines word by word while reading markup. */
class LineBuilder {
  readonly lines: CueWord[][] = [[]];
  private open: CueWord | null = null;
  emphasis = false;
  /** The time the next word starts at (from a timestamp tag). */
  time: number | undefined;

  text(chunk: string): void {
    const parts = chunk.split(/(\s+)/u);
    for (const part of parts) {
      if (!part) continue;
      if (/^\s+$/u.test(part)) {
        this.open = null;
        continue;
      }
      if (this.open) {
        // A karaoke syllable or a styled run inside a word: the word keeps its own start.
        this.open.text += part;
        if (this.emphasis) this.open.emphasis = true;
        this.time = undefined;
      } else {
        const word: CueWord = { text: part };
        if (this.emphasis) word.emphasis = true;
        if (this.time !== undefined) {
          word.start = this.time;
          this.time = undefined;
        }
        this.lines[this.lines.length - 1]?.push(word);
        this.open = word;
      }
    }
  }

  /** A timestamp: the next word starts here (text joined to an open word does not). */
  at(t: number): void {
    this.time = t;
  }

  breakLine(): void {
    this.lines.push([]);
    this.open = null;
  }

  done(): CueWord[][] {
    return this.lines.filter((line) => line.length > 0);
  }
}

/** SRT or VTT cue text (`<b>`, `<i>`, timestamps, entities) → lines of words. */
function readMarkup(lines: readonly string[], vtt: boolean): CueWord[][] {
  const builder = new LineBuilder();
  lines.forEach((line, i) => {
    if (i > 0) builder.breakLine();
    // ASS-style position tags some SRT files carry ({\an8}).
    const body = line.replace(/\{\\[^}]*\}/g, "");
    for (const part of body.split(/(<[^>]*>)/)) {
      if (!part) continue;
      const tag = /^<\s*(\/)?\s*([^\s>./]+)?[^>]*>$/.exec(part);
      if (tag) {
        const name = (tag[2] ?? "").toLowerCase();
        if (name === "b") builder.emphasis = !tag[1];
        else if (vtt && !tag[1]) {
          const t = parseClock(part.slice(1, -1));
          if (t !== null) builder.at(t);
        }
        continue;
      }
      builder.text(vtt ? decodeEntities(part) : part);
    }
  });
  return builder.done();
}

// --- SRT ---

const ARROW = /^\s*(\S+)\s+-->\s+(\S+)(.*)$/;

export function parseSrt(text: string): Cue[] {
  const cues: Cue[] = [];
  for (const block of clean(text).split(/\n[ \t]*\n/)) {
    const lines = block.split("\n").filter((line, i, all) => i < all.length || line);
    while (lines.length > 0 && !lines[0]?.trim()) lines.shift();
    const at = lines.findIndex((line) => ARROW.test(line));
    if (at < 0) continue;
    const match = ARROW.exec(lines[at] ?? "");
    if (!match) continue;
    const start = parseClock(match[1] ?? "");
    const end = parseClock(match[2] ?? "");
    if (start === null || end === null) continue;
    const words = readMarkup(
      lines.slice(at + 1).filter((l) => l.trim()),
      false,
    );
    if (words.length > 0) cues.push({ start, end, lines: words });
  }
  return cues;
}

/** Words written with `<b>` around runs of emphasised words. */
function markupLine(
  line: readonly CueWord[],
  escape: (s: string) => string,
  stamp?: (word: CueWord, index: number) => string,
): string {
  let out = "";
  line.forEach((word, i) => {
    const bold = word.emphasis === true;
    const before = line[i - 1]?.emphasis === true;
    const after = line[i + 1]?.emphasis === true;
    if (i > 0) out += " ";
    out += stamp?.(word, i) ?? "";
    if (bold && !(i > 0 && before)) out += "<b>";
    out += escape(word.text);
    if (bold && !after) out += "</b>";
  });
  return out;
}

export function writeSrt(cues: readonly Cue[]): string {
  return cues
    .map(
      (cue, i) =>
        `${i + 1}\n${clock(toMs(cue.start), ",")} --> ${clock(toMs(cue.end), ",")}\n${cue.lines
          .map((line) => markupLine(line, (s) => s))
          .join("\n")}\n`,
    )
    .join("\n");
}

// --- WebVTT ---

export function parseVtt(text: string): Cue[] {
  const body = clean(text);
  if (!/^WEBVTT(?:[ \t\n]|$)/.test(body)) throw new Error("A WebVTT file starts with WEBVTT");
  const cues: Cue[] = [];
  const blocks = body.split(/\n[ \t]*\n/).slice(1);
  for (const block of blocks) {
    const lines = block.split("\n");
    while (lines.length > 0 && !lines[0]?.trim()) lines.shift();
    if (lines.length === 0 || /^(NOTE|STYLE|REGION)(\s|$)/.test(lines[0] ?? "")) continue;
    const at = lines.findIndex((line) => line.includes("-->"));
    if (at < 0 || at > 1) continue;
    const match = ARROW.exec(lines[at] ?? "");
    if (!match) continue;
    const start = parseClock(match[1] ?? "");
    const end = parseClock(match[2] ?? "");
    if (start === null || end === null) continue;
    const words = readMarkup(lines.slice(at + 1), true);
    if (words.length > 0) cues.push({ start, end, lines: words });
  }
  return cues;
}

const escapeVtt = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function writeVtt(cues: readonly Cue[], options: { wordTimes?: boolean } = {}): string {
  const out = ["WEBVTT", ""];
  for (const cue of cues) {
    out.push(`${clock(toMs(cue.start), ".")} --> ${clock(toMs(cue.end), ".")}`);
    let first = true;
    for (const line of cue.lines) {
      out.push(
        markupLine(line, escapeVtt, (word) => {
          // The first word starts with the cue; each later timed word gets its timestamp.
          const stamp =
            options.wordTimes && !first && word.start !== undefined
              ? `<${clock(toMs(word.start), ".")}>`
              : "";
          first = false;
          return stamp;
        }),
      );
    }
    out.push("");
  }
  return out.join("\n");
}

// --- ASS ---

function assClock(t: number): string {
  const cs = Math.round(t / FLICKS_PER_CS);
  const h = Math.floor(cs / 360_000);
  const m = Math.floor(cs / 6000) % 60;
  const s = Math.floor(cs / 100) % 60;
  return `${h}:${pad(m, 2)}:${pad(s, 2)}.${pad(cs % 100, 2)}`;
}

function parseAssClock(text: string): number | null {
  const match = /^(\d+):(\d{1,2}):(\d{1,2})\.(\d{1,2})$/.exec(text.trim());
  if (!match) return null;
  const [, h, m, s, cs] = match;
  return (
    (Number(h) * 360_000 +
      Number(m) * 6000 +
      Number(s) * 100 +
      Number((cs ?? "0").padEnd(2, "0"))) *
    FLICKS_PER_CS
  );
}

/** One ASS Dialogue text (override blocks, \N, \h, karaoke) → lines of words. */
function readAssText(text: string, start: number): CueWord[][] {
  const builder = new LineBuilder();
  let karaoke = start;
  for (const part of text.split(/(\{[^}]*\})/)) {
    if (!part) continue;
    if (part.startsWith("{")) {
      for (const tag of part.slice(1, -1).split("\\").slice(1)) {
        const bold = /^b(\d*)$/.exec(tag);
        if (bold) builder.emphasis = bold[1] !== "0" && bold[1] !== "";
        const k = /^(?:k|K|kf|ko)(\d+)$/.exec(tag);
        if (k) {
          builder.at(karaoke);
          karaoke += Number(k[1]) * FLICKS_PER_CS;
        }
      }
      continue;
    }
    const pieces = part.replace(/\\h/g, " ").replace(/\\n/g, " ").split("\\N");
    pieces.forEach((piece, i) => {
      if (i > 0) builder.breakLine();
      builder.text(piece);
    });
  }
  return builder.done();
}

export function parseAss(text: string): Cue[] {
  const cues: Cue[] = [];
  let section = "";
  let format: string[] = [];
  for (const raw of clean(text).split("\n")) {
    const line = raw.trim();
    const header = /^\[(.+)\]$/.exec(line);
    if (header) {
      section = (header[1] ?? "").toLowerCase();
      continue;
    }
    if (section !== "events") continue;
    if (line.startsWith("Format:")) {
      format = line
        .slice(7)
        .split(",")
        .map((f) => f.trim().toLowerCase());
      continue;
    }
    if (!line.startsWith("Dialogue:")) continue;
    const fields = format.length > 0 ? format : ASS_FORMAT.map((f) => f.toLowerCase());
    const values = line.slice(9).split(",");
    const textAt = fields.indexOf("text");
    const head = values.slice(0, textAt).map((v) => v.trim());
    const body = values.slice(textAt).join(",");
    const start = parseAssClock(head[fields.indexOf("start")] ?? "");
    const end = parseAssClock(head[fields.indexOf("end")] ?? "");
    if (start === null || end === null) continue;
    const lines = readAssText(body, start);
    if (lines.length > 0) cues.push({ start, end, lines });
  }
  return cues.sort((a, b) => a.start - b.start);
}

const ASS_FORMAT = [
  "Layer",
  "Start",
  "End",
  "Style",
  "Name",
  "MarginL",
  "MarginR",
  "MarginV",
  "Effect",
  "Text",
];

export function writeAss(
  cues: readonly Cue[],
  options: { width?: number; height?: number; karaoke?: boolean } = {},
): string {
  const width = options.width ?? 1920;
  const height = options.height ?? 1080;
  const size = Math.round(height / 18);
  const out = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    "WrapStyle: 0",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,Arial,${size},&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,1,2,40,40,${Math.round(height / 20)},1`,
    "",
    "[Events]",
    `Format: ${ASS_FORMAT.join(", ")}`,
  ];
  for (const cue of cues) {
    const startCs = Math.round(cue.start / FLICKS_PER_CS);
    const endCs = Math.round(cue.end / FLICKS_PER_CS);
    const words = cue.lines.flat();
    // Karaoke: each word lasts until the next one starts, measured from the cue's start.
    const starts = words.map((w, i) =>
      i === 0 ? startCs : Math.round((w.start ?? cue.start) / FLICKS_PER_CS),
    );
    let index = 0;
    let lead = "";
    if (options.karaoke && words[0]?.start !== undefined) {
      const gap = Math.round(words[0].start / FLICKS_PER_CS) - startCs;
      if (gap > 0) {
        lead = `{\\k${gap}}`;
        starts[0] = startCs + gap;
      }
    }
    const text = cue.lines
      .map((line) => {
        let s = "";
        line.forEach((word, i) => {
          const k = index++;
          if (i > 0) s += " ";
          const bold = word.emphasis === true;
          const before = line[i - 1]?.emphasis === true;
          const after = line[i + 1]?.emphasis === true;
          if (options.karaoke) {
            const next = starts[k + 1] ?? endCs;
            s += `{\\k${Math.max(0, next - (starts[k] ?? next))}}`;
          }
          if (bold && !(i > 0 && before)) s += "{\\b1}";
          s += word.text.replace(/[{}]/g, (c) => (c === "{" ? "(" : ")"));
          if (bold && !after) s += "{\\b0}";
        });
        return s;
      })
      .join("\\N");
    out.push(
      `Dialogue: 0,${assClock(cue.start)},${assClock(cue.end)},Default,,0,0,0,,${lead}${text}`,
    );
  }
  return `${out.join("\n")}\n`;
}

/** Reads a subtitle file of any of the three formats; null when the format is not known. */
export function parseSubtitles(
  text: string,
  name = "",
): { format: SubtitleFormat; cues: Cue[] } | null {
  const format = detectFormat(text, name);
  if (!format) return null;
  const cues =
    format === "srt" ? parseSrt(text) : format === "vtt" ? parseVtt(text) : parseAss(text);
  return { format, cues };
}

export function writeSubtitles(
  format: SubtitleFormat,
  cues: readonly Cue[],
  options: { wordTimes?: boolean; width?: number; height?: number } = {},
): string {
  if (format === "srt") return writeSrt(cues);
  if (format === "vtt") return writeVtt(cues, { wordTimes: options.wordTimes ?? false });
  return writeAss(cues, {
    karaoke: options.wordTimes ?? false,
    ...(options.width ? { width: options.width } : {}),
    ...(options.height ? { height: options.height } : {}),
  });
}

// --- cues and caption words ---

/** Splits [from, to] among words in proportion to their characters (whole flicks, in order). */
function spread(words: readonly CueWord[], from: number, to: number): [number, number][] {
  const weights = words.map((w) => Math.max(1, [...w.text].length));
  const total = weights.reduce((a, b) => a + b, 0);
  const out: [number, number][] = [];
  let sum = 0;
  let start = from;
  for (const weight of weights) {
    sum += weight;
    const end = from + Math.round(((to - from) * sum) / total);
    out.push([start, end]);
    start = end;
  }
  return out;
}

/**
 * Caption words (source time = the times in the cues) from cues: each cue a page, each of its
 * lines a line. Words without a time share the stretch between the timed ones by characters.
 * Overlapping cues are made consecutive (a cue starts no earlier than the one before ends).
 */
export function cuesToWords(cues: readonly Cue[]): CaptionWordValue[] {
  const out: CaptionWordValue[] = [];
  let floor = 0;
  for (const cue of [...cues].sort((a, b) => a.start - b.start)) {
    const start = Math.max(cue.start, floor);
    const end = Math.max(cue.end, start);
    const flat = cue.lines.flatMap((line, l) =>
      line.map((word, w) => ({ word, line: l > 0 && w === 0 })),
    );
    if (flat.length === 0) continue;
    // Anchors: the cue's start, each timed word's start, the cue's end.
    const times: [number, number][] = new Array(flat.length);
    let i = 0;
    while (i < flat.length) {
      const from = i === 0 ? start : Math.min(Math.max(flat[i]?.word.start ?? start, start), end);
      let j = i + 1;
      while (j < flat.length && flat[j]?.word.start === undefined) j++;
      const to = j < flat.length ? Math.min(Math.max(flat[j]?.word.start ?? from, from), end) : end;
      const parts = spread(
        flat.slice(i, j).map((f) => f.word),
        Math.max(from, i > 0 ? (times[i - 1]?.[1] ?? from) : from),
        to,
      );
      parts.forEach((part, k) => (times[i + k] = part));
      i = j;
    }
    flat.forEach(({ word, line }, k) => {
      const [s, e] = times[k] ?? [start, end];
      // A word the file timed and ended keeps its end (VTT and ASS give only starts).
      const own = word.end !== undefined && word.end >= s && word.end <= e ? word.end : e;
      out.push({
        start: s,
        end: own,
        text: word.text,
        ...(word.emphasis ? { emphasis: true as const } : {}),
        ...(k === 0
          ? out.length > 0
            ? { br: "page" as const }
            : {}
          : line
            ? { br: "line" as const }
            : {}),
      });
    });
    floor = end;
  }
  return out;
}

/**
 * A caption clip's pages as cues, in timeline time and clamped to the clip, with word times
 * (for VTT timestamps and ASS karaoke).
 */
export function clipCues(clip: Clip): Cue[] {
  const cues: Cue[] = [];
  const components = clip.components as { type: string; words?: CaptionWordValue[] }[];
  const words = components.find((c) => c.type === "captions")?.words;
  if (!words) return cues;
  const from = clip.start;
  const to = clipEnd(clip);
  const remapped = isRemapped(clip);
  const at = (s: number) => Math.min(Math.max(captionTimeOf(clip, s), from), to);
  for (const page of visiblePages(clip)) {
    if (remapped) {
      // Once for each time the clip passes the page (S9.6). Its words keep no times of their own:
      // they may be spoken backwards, or not at all.
      for (const { start, end } of captionPageSpans(clip, page)) {
        let index = page.from;
        const lines = pageLines(words, page).map((line) =>
          line.map((): CueWord => {
            const word = words[index++];
            return {
              text: word?.text ?? "",
              ...(word?.emphasis ? { emphasis: true } : {}),
            };
          }),
        );
        if (end > start) cues.push({ start, end, lines });
      }
      continue;
    }
    let index = page.from;
    const lines = pageLines(words, page).map((line) =>
      line.map((): CueWord => {
        const word = words[index++] ?? { start: 0, end: 0, text: "" };
        return {
          text: word.text,
          start: at(word.start),
          end: at(word.end),
          ...(word.emphasis ? { emphasis: true } : {}),
        };
      }),
    );
    const start = at(page.start);
    const end = at(page.end);
    if (end > start) cues.push({ start, end, lines });
  }
  return cues;
}

/** Every caption of a sequence (its caption tracks, or the ones named) as cues in time order. */
export function sequenceCues(sequence: Sequence, trackIds?: readonly string[]): Cue[] {
  const cues: Cue[] = [];
  for (const track of sequence.tracks) {
    if (!isCaptionTrack(track) || (trackIds && !trackIds.includes(track.id))) continue;
    for (const clip of track.clips) cues.push(...clipCues(clip));
  }
  return cues.sort((a, b) => a.start - b.start);
}

/**
 * Where a caption clip made from cues goes: on the frame grid around them, with `in = start` so
 * the cues' times are source times. Null when there are no cues.
 */
export function captionClipSpan(
  words: readonly { start: number; end: number }[],
  frame: number,
): { start: number; duration: number; in: number } | null {
  const first = words[0];
  if (!first) return null;
  const last = Math.max(...words.map((w) => w.end));
  const start = Math.floor(first.start / frame) * frame;
  const end = Math.max(start + frame, Math.ceil(last / frame) * frame);
  return { start, duration: end - start, in: start };
}

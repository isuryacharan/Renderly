// Paragraph layout: text with style runs in, lines → runs → glyphs out.
//
// 1. Hard line breaks split the text into paragraphs; each gets its bidi levels (UAX #9).
// 2. Every grapheme cluster gets a font: the first font of its fallback chain that maps all its
//    characters (emoji clusters try the emoji fonts first). Runs of clusters with the same style,
//    font, script and level are items.
// 3. Items are shaped with HarfBuzz (with context, cached).
// 4. Lines are broken greedily at UAX #14 opportunities (plus dictionary breaks), measured from
//    the shaped advances; a word wider than the box breaks between grapheme clusters.
// 5. Each line's pieces are reordered (L1, L2) and positioned; ranges cut where HarfBuzz says it
//    is unsafe to break are shaped again.
//
// Everything is in layout pixels, y down, with the first line's top at 0.

import type { FontLibrary, LoadedFont } from "./font";
import { fallbackFor, NOTO_FALLBACK, type FallbackChain, type FontKey } from "./fonts";
import { UNSAFE_TO_BREAK, type ShapedGlyphs, type Shaper } from "./shape";
import { bidiParagraph, isBidiWhitespace, visualOrder, type Direction } from "./unicode/bidi";
import { isEmojiCluster, isIgnorable, resolveScripts } from "./unicode/script";
import { graphemes, lineBreaks, words } from "./unicode/segments";

export interface TextStyle {
  font: FontKey;
  /** Pixels per em. */
  size: number;
  /** Pixels added after every grapheme cluster (not in cursive scripts such as Arabic). */
  letterSpacing?: number;
  /** A multiple of the line's natural height (ascent + descent + line gap). Default 1. */
  lineSpacing?: number;
  /** BCP 47 language, for shaping (e.g. Serbian forms) and dictionary line breaks. */
  language?: string;
  /** OpenType features, e.g. { liga: 0 }. */
  features?: Readonly<Record<string, number>>;
}

export interface StyleRun {
  /** UTF-16 range [start, end) of the text. */
  start: number;
  end: number;
  style: TextStyle;
}

export type Align = "start" | "end" | "left" | "right" | "center";
export type Box = { mode: "auto" } | { mode: "fixed"; width: number };

export interface TextInput {
  text: string;
  /** The style of text no run covers. */
  style: TextStyle;
  /** Style runs over ranges of the text (rich text); later runs win where they overlap. */
  runs?: readonly StyleRun[];
  align?: Align;
  direction?: Direction;
  box?: Box;
  fallback?: FallbackChain;
  /**
   * Line height as a multiple of the largest font size on the line (the text model's
   * `lineSpacing`). When set, it replaces the styles' `lineSpacing` (a multiple of the fonts'
   * natural height); the line's ascent and descent are centred in it either way.
   */
  lineHeight?: number;
}

export interface LayoutGlyph {
  /** Glyph id in its font. */
  glyph: number;
  /** Index into `TextLayout.fonts`. */
  font: number;
  /** Pixels per em. */
  size: number;
  /** The glyph's origin on the baseline (offsets applied), layout pixels, y down. */
  x: number;
  y: number;
  /** Horizontal advance in pixels (letter spacing included). */
  advance: number;
  /** Bidi embedding level (odd: right to left). */
  level: number;
  /** Source text range [start, end) of the glyph's cluster, UTF-16 offsets into the input. */
  start: number;
  end: number;
  /** Index of the grapheme cluster at `start` (into `TextLayout.graphemes`). */
  grapheme: number;
  /** Index of the word at `start` (into `TextLayout.words`), -1 for spaces and punctuation. */
  word: number;
  line: number;
  run: number;
  /** Drawn from a colour font (emoji). */
  colour: boolean;
}

export interface LayoutRun {
  start: number;
  end: number;
  level: number;
  script: string;
  font: number;
  size: number;
  /** Index of the style run (-1: the input's default style). */
  style: number;
  x: number;
  width: number;
  /** Glyphs [glyphStart, glyphEnd) in `TextLayout.glyphs`, left to right. */
  glyphStart: number;
  glyphEnd: number;
}

export interface LayoutLine {
  start: number;
  end: number;
  /** Left edge of the line's content and its width (trailing spaces excluded). */
  x: number;
  width: number;
  top: number;
  baseline: number;
  ascent: number;
  descent: number;
  height: number;
  /** The paragraph's base level (0 left to right, 1 right to left). */
  level: number;
  /** Runs [runStart, runEnd) in `TextLayout.runs`, left to right. */
  runStart: number;
  runEnd: number;
}

export interface TextLayout {
  text: string;
  width: number;
  height: number;
  fonts: LoadedFont[];
  lines: LayoutLine[];
  runs: LayoutRun[];
  glyphs: LayoutGlyph[];
  /** UTF-16 start of every grapheme cluster. */
  graphemes: number[];
  /** UTF-16 start of every word. */
  words: number[];
  /** Characters no loaded font maps (drawn as the font's missing glyph). */
  missing: number;
}

interface Item {
  start: number;
  end: number;
  font: LoadedFont;
  fontIndex: number;
  style: TextStyle;
  styleIndex: number;
  script: string;
  level: number;
  glyphs: ShapedGlyphs;
}

const CURSIVE = new Set(["Arab", "Syrc", "Nkoo", "Mong", "Adlm"]);
/** Scripts set solid: no kerning unless the style asks for it (as browsers do). */
const SOLID = new Set(["Hani", "Hira", "Kana", "Bopo", "Hang"]);

/** Lays out text. Every font it may need must be loaded (`FontLibrary.prepare`). */
export function layoutText(input: TextInput, library: FontLibrary, shaper: Shaper): TextLayout {
  const text = input.text;
  const chain = input.fallback ?? NOTO_FALLBACK;
  const fonts: LoadedFont[] = [];
  const fontIndex = new Map<LoadedFont, number>();
  const indexOf = (f: LoadedFont) => {
    let i = fontIndex.get(f);
    if (i === undefined) {
      i = fonts.length;
      fonts.push(f);
      fontIndex.set(f, i);
    }
    return i;
  };

  // Style index per unit.
  const runs = input.runs ?? [];
  const styleAt = new Int32Array(text.length).fill(-1);
  runs.forEach((r, i) => styleAt.fill(i, Math.max(0, r.start), Math.min(text.length, r.end)));
  const styleOf = (i: number) => (i < 0 ? input.style : (runs[i] as StyleRun).style);

  const g = graphemes(text);
  const w = words(text, input.style.language);
  const scripts = resolveScripts(text);
  const box = input.box ?? { mode: "auto" };
  const maxWidth = box.mode === "fixed" ? box.width : Infinity;

  const out: TextLayout = {
    text,
    width: 0,
    height: 0,
    fonts,
    lines: [],
    runs: [],
    glyphs: [],
    graphemes: g.starts,
    words: w.starts,
    missing: 0,
  };

  const candidates = new Map<string, LoadedFont[]>();
  const fontsFor = (styleIndex: number, script: string, emoji: boolean) => {
    const key = `${styleIndex}|${script}|${emoji ? 1 : 0}`;
    let list = candidates.get(key);
    if (!list) {
      list = fallbackFor(styleOf(styleIndex).font, script, chain, emoji)
        .map((k) => library.get(k))
        .filter((f): f is LoadedFont => !!f);
      candidates.set(key, list);
    }
    return list;
  };

  let y = 0;
  let paragraphStart = 0;
  while (paragraphStart <= text.length) {
    let paragraphEnd = paragraphStart;
    while (paragraphEnd < text.length && !isHardBreak(text.charCodeAt(paragraphEnd)))
      paragraphEnd++;
    const breakLength =
      paragraphEnd < text.length
        ? text.charCodeAt(paragraphEnd) === 13 && text.charCodeAt(paragraphEnd + 1) === 10
          ? 2
          : 1
        : 0;
    y = layoutParagraph(paragraphStart, paragraphEnd, y);
    if (paragraphEnd >= text.length) break;
    paragraphStart = paragraphEnd + breakLength;
  }

  out.height = y;
  out.width =
    box.mode === "fixed" ? box.width : out.lines.reduce((m, l) => Math.max(m, l.width), 0);
  align(out, input.align ?? "start", box.mode === "fixed" ? box.width : out.width);
  return out;

  function layoutParagraph(pStart: number, pEnd: number, top: number): number {
    const ptext = text.slice(pStart, pEnd);
    const bidi = bidiParagraph(ptext, input.direction ?? "auto");

    // Items.
    const items: Item[] = [];
    let gi = pStart < text.length ? (g.index[pStart] as number) : g.starts.length;
    for (let i = pStart; i < pEnd;) {
      const gEnd = Math.min(pEnd, g.starts[gi + 1] ?? text.length);
      const styleIndex = styleAt[i] as number;
      const script = scripts[i] as string;
      const c0 = text.charCodeAt(i);
      let font: LoadedFont | undefined;
      let list: LoadedFont[];
      if (gEnd === i + 1 && c0 < 0x2100) {
        // One plain character: no emoji, one cmap lookup per candidate.
        list = fontsFor(styleIndex, script, false);
        font = list.find((f) => f.has(c0) || isIgnorable(c0));
      } else {
        const cluster = text.slice(i, gEnd);
        list = fontsFor(styleIndex, script, isEmojiCluster(cluster));
        font = list.find((f) => covers(f, cluster));
      }
      if (!font) {
        font = list[0];
        out.missing++;
      }
      if (!font) throw new Error(`No font loaded for ${JSON.stringify(styleOf(styleIndex).font)}`);
      const level = bidi.levels[i - pStart] as number;
      const last = items[items.length - 1];
      if (
        last &&
        last.font === font &&
        last.styleIndex === styleIndex &&
        last.script === script &&
        last.level === level
      )
        last.end = gEnd;
      else
        items.push({
          start: i,
          end: gEnd,
          font,
          fontIndex: indexOf(font),
          style: styleOf(styleIndex),
          styleIndex,
          script,
          level,
          glyphs: undefined as unknown as ShapedGlyphs,
        });
      i = gEnd;
      gi++;
    }
    for (const item of items) item.glyphs = shapeRange(item, item.start, item.end);

    // Advance of every unit (glyph advances counted at their cluster), for measuring.
    const n = pEnd - pStart;
    const prefix = new Float64Array(n + 1);
    {
      const unit = new Float64Array(n);
      for (const item of items) addAdvances(item, unit, pStart);
      for (let i = 0; i < n; i++) prefix[i + 1] = (prefix[i] as number) + (unit[i] as number);
    }
    const widthOf = (a: number, b: number) => {
      let e = b;
      while (e > a && isSpace(text.charCodeAt(e - 1))) e--;
      return (prefix[e - pStart] as number) - (prefix[a - pStart] as number);
    };

    // Lines.
    const ranges: [number, number][] = [];
    if (n === 0) ranges.push([pStart, pEnd]);
    else {
      const breaks = lineBreaks(ptext, input.style.language).map((b) => b.position + pStart);
      let s = pStart;
      let candidate = -1;
      for (let k = 0; k < breaks.length; k++) {
        const b = breaks[k] as number;
        if (b <= s) continue;
        if (widthOf(s, b) <= maxWidth + 1e-6) {
          candidate = b;
          continue;
        }
        if (candidate > s) {
          ranges.push([s, candidate]);
          s = candidate;
          candidate = -1;
          k--; // measure b again from the new start
          continue;
        }
        // One word wider than the box: break between grapheme clusters.
        let e = s;
        let gIdx = g.index[s] as number;
        while (true) {
          const next = Math.min(b, g.starts[gIdx + 1] ?? text.length);
          if (e > s && widthOf(s, next) > maxWidth) break;
          e = next;
          gIdx++;
          if (e >= b) break;
        }
        ranges.push([s, e]);
        s = e;
        candidate = -1;
        k--;
      }
      if (s < pEnd) ranges.push([s, pEnd]);
    }

    let y = top;
    for (const [s, e] of ranges) y = placeLine(items, s, e, bidi.level, y);
    return y;
  }

  function shapeRange(item: Item, start: number, end: number): ShapedGlyphs {
    return shaper.shape({
      font: item.font,
      text,
      start,
      end,
      rtl: (item.level & 1) === 1,
      script: item.script,
      language: item.style.language,
      features: SOLID.has(item.script) ? { kern: 0, ...item.style.features } : item.style.features,
    });
  }

  function addAdvances(item: Item, unit: Float64Array, pStart: number) {
    const glyphs = item.glyphs;
    const scale = item.style.size / item.font.upem;
    for (let i = 0; i < glyphs.count; i++)
      unit[(glyphs.cluster[i] as number) - pStart] =
        (unit[(glyphs.cluster[i] as number) - pStart] as number) +
        (glyphs.advance[i] as number) * scale;
    const spacing = spacingOf(item);
    if (spacing)
      for (let i = item.start; i < item.end; i++)
        if (g.starts[g.index[i] as number] === i)
          unit[i - pStart] = (unit[i - pStart] as number) + spacing;
  }

  function spacingOf(item: Item): number {
    return CURSIVE.has(item.script) ? 0 : (item.style.letterSpacing ?? 0);
  }

  function placeLine(items: Item[], s: number, e: number, paragraphLevel: number, top: number) {
    // Trailing whitespace takes the paragraph level (rule L1).
    let contentEnd = e;
    while (contentEnd > s && isBidiWhitespace(text[contentEnd - 1] as string)) contentEnd--;

    interface Piece {
      item: Item;
      start: number;
      end: number;
      level: number;
    }
    const pieces: Piece[] = [];
    for (const item of items) {
      if (item.end <= s || item.start >= e) continue;
      const a = Math.max(s, item.start);
      const b = Math.min(e, item.end);
      if (a < contentEnd && b > contentEnd) {
        pieces.push({ item, start: a, end: contentEnd, level: item.level });
        pieces.push({ item, start: contentEnd, end: b, level: paragraphLevel });
      } else
        pieces.push({
          item,
          start: a,
          end: b,
          level: a >= contentEnd ? paragraphLevel : item.level,
        });
    }

    const lineIndex = out.lines.length;
    const line: LayoutLine = {
      start: s,
      end: e,
      x: 0,
      width: 0,
      top,
      baseline: 0,
      ascent: 0,
      descent: 0,
      height: 0,
      level: paragraphLevel,
      runStart: out.runs.length,
      runEnd: out.runs.length,
    };
    let lineGap = 0;
    let spacing = 1;
    let largest = 0;
    const measure = (font: LoadedFont, style: TextStyle) => {
      const scale = style.size / font.upem;
      line.ascent = Math.max(line.ascent, font.ascender * scale);
      line.descent = Math.max(line.descent, font.descender * scale);
      lineGap = Math.max(lineGap, font.lineGap * scale);
      spacing = Math.max(spacing, style.lineSpacing ?? 1);
      largest = Math.max(largest, style.size);
    };
    if (pieces.length === 0) {
      // An empty line still has the height of its style's font.
      const styleIndex = s < text.length ? (styleAt[s] as number) : -1;
      const style = styleOf(styleIndex);
      const font = fontsFor(styleIndex, "Latn", false)[0];
      if (font) measure(font, style);
    }
    for (const p of pieces) measure(p.item.font, p.item.style);
    const natural = line.ascent + line.descent + lineGap;
    line.height = input.lineHeight !== undefined ? largest * input.lineHeight : natural * spacing;
    line.baseline = top + (line.height - line.ascent - line.descent) / 2 + line.ascent;

    const order = visualOrder(pieces.map((p) => p.level));
    let x = 0;
    let trailingLeft = 0;
    let trailingWidth = 0;
    order.forEach((pi, visualIndex) => {
      const p = pieces[pi] as Piece;
      const item = p.item;
      const glyphs = glyphsFor(item, p.start, p.end);
      const scale = item.style.size / item.font.upem;
      const letter = spacingOf(item);
      const run: LayoutRun = {
        start: p.start,
        end: p.end,
        level: p.level,
        script: item.script,
        font: item.fontIndex,
        size: item.style.size,
        style: item.styleIndex,
        x,
        width: 0,
        glyphStart: out.glyphs.length,
        glyphEnd: out.glyphs.length,
      };
      const rtl = (item.level & 1) === 1;
      const ends = clusterEnds(glyphs, rtl, p.end);
      for (let i = 0; i < glyphs.count; i++) {
        const cluster = glyphs.cluster[i] as number;
        let advance = (glyphs.advance[i] as number) * scale;
        // Letter spacing once per grapheme, after its last glyph in reading order.
        if (letter) {
          const next = rtl ? glyphs.cluster[i - 1] : glyphs.cluster[i + 1];
          const nextGrapheme = next === undefined ? -1 : (g.index[next] as number);
          if (nextGrapheme !== (g.index[cluster] as number)) advance += letter;
        }
        out.glyphs.push({
          glyph: glyphs.glyph[i] as number,
          font: item.fontIndex,
          size: item.style.size,
          x: x + (glyphs.offsetX[i] as number) * scale,
          y: line.baseline - (glyphs.offsetY[i] as number) * scale,
          advance,
          level: p.level,
          start: cluster,
          end: ends[i] as number,
          grapheme: g.index[cluster] as number,
          word: w.index[cluster] as number,
          line: lineIndex,
          run: out.runs.length,
          colour: item.font.colour,
        });
        x += advance;
      }
      run.width = x - run.x;
      run.glyphEnd = out.glyphs.length;
      out.runs.push(run);
      if (p.start >= contentEnd && p.end > p.start) {
        trailingWidth += run.width;
        if (visualIndex === 0) trailingLeft = run.width;
      }
    });
    line.runEnd = out.runs.length;
    line.width = x - trailingWidth;
    line.x = -trailingLeft;
    out.lines.push(line);
    return top + line.height;
  }

  function glyphsFor(item: Item, start: number, end: number): ShapedGlyphs {
    const all = item.glyphs;
    if (start === item.start && end === item.end) return all;
    // HarfBuzz keeps clusters monotone (rising left to right, falling right to left), so a
    // cluster range is a contiguous range of glyphs.
    const rtl = (item.level & 1) === 1;
    const a = firstGlyphOf(all, start, rtl);
    const b = firstGlyphOf(all, end, rtl);
    const safe = (pos: number, i: number) =>
      pos === item.start ||
      pos === item.end ||
      (i >= 0 &&
        i < all.count &&
        all.cluster[i] === pos &&
        ((all.flags[i] as number) & UNSAFE_TO_BREAK) === 0);
    if (!safe(start, a) || !safe(end, b)) return shapeRange(item, start, end);
    // Glyphs with clusters in [start, end): [a, b) left to right, or (b, a] right to left.
    const from = rtl ? b + 1 : a;
    const to = rtl ? a + 1 : b;
    return {
      count: to - from,
      glyph: all.glyph.subarray(from, to),
      cluster: all.cluster.subarray(from, to),
      flags: all.flags.subarray(from, to),
      advance: all.advance.subarray(from, to),
      offsetX: all.offsetX.subarray(from, to),
      offsetY: all.offsetY.subarray(from, to),
    };
  }
}

/**
 * Left to right: the first glyph whose cluster is ≥ pos (count if none). Right to left: the last
 * glyph whose cluster is ≥ pos (-1 if none). Clusters are monotone in HarfBuzz output.
 */
function firstGlyphOf(g: ShapedGlyphs, pos: number, rtl: boolean): number {
  let lo = 0;
  let hi = g.count;
  if (!rtl) {
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((g.cluster[mid] as number) < pos) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  // Descending: find the first index whose cluster < pos, then step back one.
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((g.cluster[mid] as number) >= pos) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** The end of every glyph's cluster: the next cluster start in logical order, else `end`. */
function clusterEnds(g: ShapedGlyphs, rtl: boolean, end: number): Uint32Array {
  const ends = new Uint32Array(g.count);
  let next = end;
  if (!rtl)
    for (let i = g.count - 1; i >= 0; i--) {
      if (i + 1 < g.count && g.cluster[i + 1] !== g.cluster[i]) next = g.cluster[i + 1] as number;
      ends[i] = next;
    }
  else
    for (let i = 0; i < g.count; i++) {
      if (i > 0 && g.cluster[i - 1] !== g.cluster[i]) next = g.cluster[i - 1] as number;
      ends[i] = next;
    }
  return ends;
}

/** Moves every line to its alignment inside a box `width` wide. */
function align(layout: TextLayout, mode: Align, width: number) {
  for (const line of layout.lines) {
    const rtl = line.level === 1;
    const side =
      mode === "center"
        ? 0.5
        : mode === "left"
          ? 0
          : mode === "right"
            ? 1
            : (mode === "start") === rtl
              ? 1
              : 0;
    const dx = (width - line.width) * side + line.x;
    line.x = (width - line.width) * side;
    if (dx === 0) continue;
    for (let r = line.runStart; r < line.runEnd; r++) {
      const run = layout.runs[r] as LayoutRun;
      run.x += dx;
      for (let k = run.glyphStart; k < run.glyphEnd; k++) (layout.glyphs[k] as LayoutGlyph).x += dx;
    }
  }
}

function covers(font: LoadedFont, cluster: string): boolean {
  for (const ch of cluster) {
    const cp = ch.codePointAt(0) as number;
    if (!font.has(cp) && !isIgnorable(cp)) return false;
  }
  return true;
}

const isHardBreak = (c: number) => c === 10 || c === 13 || c === 0x2029 || c === 0x2028;
const isSpace = (c: number) => c === 32 || c === 9 || c === 0x3000 || c === 0xa0;

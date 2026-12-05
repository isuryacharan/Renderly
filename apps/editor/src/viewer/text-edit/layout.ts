// A text clip's layout on the main thread, for the text tool's caret, selection and hit-testing
// (S4.4). The text is laid out by the same engine the renderer uses (`@renderly/text`), with the
// project's fonts, in style units (1/1080 of the frame's shorter side), so it is the same at
// any preview size; `unit` turns it into frame pixels.
//
// Where the text sits (the renderer must agree): the laid-out block (its width, or the fixed box
// width, by its height) is centred on the clip's layer, so the transform's position is the
// block's centre, and the layer's scale, rotation and anchor apply about it as for a picture.

import type { FrameText, TextStyleValue } from "@renderly/core";
import {
  TextEngine,
  type Align,
  type FontKey,
  type FontProvider,
  type TextInput,
  type TextLayout,
  type TextStyle,
} from "@renderly/text";

const fontKey = (style: TextStyleValue): FontKey => ({
  family: style.font.family,
  weight: style.font.weight,
  italic: style.font.italic,
  ...(style.font.axes ? { axes: style.font.axes } : {}),
});

const ALIGN: Record<FrameText["align"], Align> = {
  left: "left",
  center: "center",
  right: "right",
  // Justified lines are not stretched yet: they read from the paragraph's start.
  justify: "start",
};

/**
 * A text case applied without changing the text's length, so offsets in the layout are offsets
 * in the content: a character whose upper or lower case is longer (ß) keeps its own form.
 */
export function applyCase(text: string, mode: TextStyleValue["case"], wordStart: boolean): string {
  if (mode === "none") return text;
  let out = "";
  let start = wordStart;
  for (const ch of text) {
    const upper = mode === "upper" || (mode === "title" && start);
    const next = upper ? ch.toUpperCase() : mode === "lower" ? ch.toLowerCase() : ch;
    out += next.length === ch.length ? next : ch;
    start = /\s/.test(ch);
  }
  return out;
}

/** The engine's input for a text at one time, in style units. */
export function layoutInput(
  text: FrameText,
  base: TextStyleValue,
  lineFactor: (style: TextStyleValue) => number = (s) => s.lineSpacing,
): TextInput {
  const style = (s: TextStyleValue): TextStyle => ({
    font: fontKey(s),
    size: s.size,
    letterSpacing: s.letterSpacing * s.size,
    lineSpacing: lineFactor({ ...s, lineSpacing: text.lineSpacing }),
  });
  let content = "";
  for (const span of text.spans) {
    const piece = text.content.slice(span.start, span.end);
    const before = text.content[span.start - 1];
    content += applyCase(piece, span.style.case, before === undefined || /\s/.test(before));
  }
  content += text.content.slice(content.length);
  return {
    text: content,
    style: style(text.spans[0]?.style ?? base),
    runs: text.spans.map((span) => ({
      start: span.start,
      end: span.end,
      style: style(span.style),
    })),
    align: ALIGN[text.align],
    box: text.boxMode === "fixed" ? { mode: "fixed", width: text.width } : { mode: "auto" },
  };
}

/** The laid-out block's size in style units. */
export const blockSize = (layout: TextLayout): [number, number] => [layout.width, layout.height];

/**
 * Lays text clips out with the project's fonts. `layout` answers at once when the fonts are
 * loaded, and otherwise loads them and calls `onReady`, so the caller draws again.
 */
export class TextLayouts {
  private engine: Promise<TextEngine> | null = null;
  private provider: FontProvider | null = null;
  private fontsVersion: unknown = null;
  private readonly cache = new Map<string, TextLayout>();
  private readonly pending = new Set<string>();

  constructor(
    private readonly providerOf: () => FontProvider | null,
    private readonly onReady: () => void,
  ) {}

  /** Forgets loaded fonts when the project's fonts change (one was added or removed). */
  fontsChanged(version: unknown): void {
    if (version === this.fontsVersion) return;
    this.fontsVersion = version;
    this.engine = null;
    this.cache.clear();
  }

  private engineNow(): Promise<TextEngine> | null {
    const provider = this.providerOf();
    if (!provider) return null;
    if (!this.engine || provider !== this.provider) {
      this.provider = provider;
      this.engine = TextEngine.create(provider);
    }
    return this.engine;
  }

  /** The layout of a text at one time, or null until its fonts are loaded. */
  layout(text: FrameText, base: TextStyleValue): TextLayout | null {
    const key = JSON.stringify([
      text.content,
      text.spans,
      text.align,
      text.lineSpacing,
      text.boxMode,
      text.width,
    ]);
    const known = this.cache.get(key);
    if (known) return known;
    const engine = this.engineNow();
    if (!engine) return null;
    if (!this.pending.has(key)) {
      this.pending.add(key);
      void engine
        .then(async (e) => {
          const first = layoutInput(text, base);
          await e.prepare(first);
          // The style's line spacing is a multiple of the font size; the engine's of the font's
          // natural line height.
          const input = layoutInput(text, base, (s) => {
            const font = e.fonts.get(fontKey(s));
            if (!font) return s.lineSpacing;
            const natural = (font.ascender + font.descender + font.lineGap) / font.upem;
            return natural > 0 ? s.lineSpacing / natural : s.lineSpacing;
          });
          const result = e.layout(input);
          if (this.engine !== engine) return;
          this.cache.set(key, result);
          // Keep a few: the text being edited changes with every key.
          while (this.cache.size > 16) this.cache.delete(this.cache.keys().next().value as string);
          this.onReady();
        })
        .catch(() => undefined)
        .finally(() => this.pending.delete(key));
    }
    // Meanwhile the newest layout of the same clip's text is better than nothing.
    return null;
  }
}

// A text clip's layout on the main thread, for the text tool's caret, selection and hit-testing
// (S4.4). The text is laid out by the same engine the renderer uses (`@renderly/text`), with the
// project's fonts, in style units (1/1080 of the frame's shorter side), so it is the same at
// any preview size; `unit` turns it into frame pixels.
//
// Where the text sits (the renderer must agree): the laid-out block (its width, or the fixed box
// width, by its height) is centred on the clip's layer, so the transform's position is the
// block's centre, and the layer's scale, rotation and anchor apply about it as for a picture.

import type { FrameText, TextStyleValue } from "@renderly/core";
import { textInput } from "@renderly/engine";
import { TextEngine, type FontProvider, type TextInput, type TextLayout } from "@renderly/text";

/**
 * The engine's input for a text at one time, in style units: the renderer's own helper
 * (`textInput` in `@renderly/engine`, at one layout pixel per style unit), so carets sit on the
 * glyphs it draws (case, line height, alignment and box all as drawn).
 */
export function layoutInput(text: FrameText, base: TextStyleValue): TextInput | null {
  const input = textInput(text, 1);
  if (input) return input;
  // An empty text still has a line, for the caret: the base style's, with no characters.
  const one = textInput({ ...text, content: " ", spans: [{ start: 0, end: 1, style: base }] }, 1);
  return one && { ...one, text: "", runs: [] };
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
          const input = layoutInput(text, base);
          if (!input) return;
          await e.prepare(input);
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

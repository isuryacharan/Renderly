// The text engine's front door: a font library and a shaper, and layout of inputs whose fonts
// are loaded first.

import { FontLibrary } from "./font";
import { NOTO_FALLBACK, type FontProvider } from "./fonts";
import { layoutText, type TextInput, type TextLayout } from "./layout";
import { Shaper } from "./shape";

export class TextEngine {
  private constructor(
    readonly fonts: FontLibrary,
    readonly shaper: Shaper,
  ) {}

  static async create(provider: FontProvider): Promise<TextEngine> {
    const fonts = await FontLibrary.create(provider);
    return new TextEngine(fonts, new Shaper(fonts.hb));
  }

  /** Loads every font `input` may need. */
  prepare(input: TextInput): Promise<void> {
    const keys = [input.style.font, ...(input.runs ?? []).map((r) => r.style.font)];
    return this.fonts.prepare(input.text, keys, input.fallback ?? NOTO_FALLBACK);
  }

  /** Lays out `input` (its fonts must be loaded: see `prepare`). */
  layout(input: TextInput): TextLayout {
    return layoutText(input, this.fonts, this.shaper);
  }
}

// Test helper: a FontProvider over the Noto fonts fetched into .cache/fonts by
// scripts/fetch-fonts.mjs. Tests that need fonts skip when the folder is missing.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { FontKey, FontProvider } from "./fonts";

export const FONT_DIR = join(import.meta.dirname, "..", "..", "..", ".cache", "fonts");

export const FONT_FILES: Record<string, string> = {
  "Noto Sans": "NotoSans.ttf",
  "Noto Sans Arabic": "NotoSansArabic.ttf",
  "Noto Sans Hebrew": "NotoSansHebrew.ttf",
  "Noto Sans Devanagari": "NotoSansDevanagari.ttf",
  "Noto Sans Tamil": "NotoSansTamil.ttf",
  "Noto Sans Thai": "NotoSansThai.ttf",
  "Noto Sans JP": "NotoSansJP.ttf",
  "Noto Color Emoji": "NotoColorEmoji.ttf",
};

export const haveFonts = existsSync(join(FONT_DIR, "NotoSans.ttf"));

export const testFonts: FontProvider = {
  async load(key: FontKey) {
    const file = FONT_FILES[key.family];
    if (!file || !existsSync(join(FONT_DIR, file))) return null;
    return new Uint8Array(readFileSync(join(FONT_DIR, file)));
  },
};

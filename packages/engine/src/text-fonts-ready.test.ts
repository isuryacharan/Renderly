// An export never writes frames without a text's words: `TextLayouts.ready` names the fonts a text
// still lacks (never given, or given but not loaded), and the exporter refuses to start while that
// list is not empty (`fontsMissingMessage`). With the real Noto fonts in .cache/fonts, the list is
// empty once they are given.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { FLICKS_PER_SECOND, TextStyle, type GraphText } from "@renderly/core";
import { fontsMissingMessage } from "./exporter";
import { TextLayouts, type TextFontData } from "./text-layouts";
import { frameTextFor, textInput } from "./text-scene";

const REPO = join(import.meta.dirname, "..", "..", "..");
const FONT_DIR = join(REPO, ".cache", "fonts");
const haveFonts = existsSync(join(FONT_DIR, "NotoSansArabic.ttf"));
const SIZE = { width: 640, height: 360 };

const text = (content: string, font: { family: string; weight?: number }): GraphText => ({
  content,
  style: TextStyle.parse({ font, size: 80 }),
  runs: [],
  boxMode: "auto",
  width: 1200,
  duration: 2 * FLICKS_PER_SECOND,
});

describe("texts whose fonts are not there yet", () => {
  test("are named, so an export refuses to start", async () => {
    const layouts = new TextLayouts();
    const missing = await layouts.ready(
      [
        { text: text("مرحبا", { family: "Noto Sans Arabic", weight: 700 }), time: 0 },
        { text: text("Hello", { family: "Noto Sans" }), time: 0 },
        { text: text("Again", { family: "Noto Sans" }), time: 0 },
      ],
      SIZE,
    );
    expect(missing.sort()).toEqual(["Noto Sans", "Noto Sans Arabic 700"]);
    expect(fontsMissingMessage(missing)).toMatch(
      /^The fonts of some texts are not loaded \(Noto Sans, Noto Sans Arabic 700\), so they would be left out of the export\./,
    );
  });

  test("an empty text needs no font", async () => {
    expect(
      await new TextLayouts().ready([{ text: text("", { family: "Nope" }), time: 0 }], SIZE),
    ).toEqual([]);
  });

  test.skipIf(!haveFonts)("once given, nothing is missing", async () => {
    const layouts = new TextLayouts();
    const given: TextFontData = {
      key: { family: "Noto Sans Arabic", weight: 700, italic: false },
      files: [
        { subset: "", bytes: new Uint8Array(readFileSync(join(FONT_DIR, "NotoSansArabic.ttf"))) },
      ],
    };
    const arabic = text("مرحبا", { family: "Noto Sans Arabic", weight: 700 });
    const latin = text("Hello", { family: "Noto Sans" });
    layouts.setFonts([given]);
    // One given, one not: only the one not given is named.
    expect(
      await layouts.ready(
        [
          { text: arabic, time: 0 },
          { text: latin, time: 0 },
        ],
        SIZE,
      ),
    ).toEqual(["Noto Sans"]);
    layouts.setFonts([
      given,
      {
        key: { family: "Noto Sans", weight: 400, italic: false },
        files: [
          { subset: "", bytes: new Uint8Array(readFileSync(join(FONT_DIR, "NotoSans.ttf"))) },
        ],
      },
    ]);
    expect(
      await layouts.ready(
        [
          { text: arabic, time: 0 },
          { text: latin, time: 0 },
        ],
        SIZE,
      ),
    ).toEqual([]);
  });

  test.skipIf(!haveFonts)("the same fonts given again keep what is laid out", async () => {
    const layouts = new TextLayouts();
    const bytes = new Uint8Array(readFileSync(join(FONT_DIR, "NotoSans.ttf")));
    const key = { family: "Noto Sans", weight: 400, italic: false };
    const input = textInput(frameTextFor(text("Hello", key), 0, SIZE));
    if (!input) throw new Error("no input");
    layouts.setFonts([{ key, files: [{ subset: "", bytes }] }]);
    expect(await layouts.ready([{ text: text("Hello", key), time: 0 }], SIZE)).toEqual([]);
    // A worker receives a copy of the list each time the editor sends it (the bytes are cloned).
    layouts.setFonts([{ key, files: [{ subset: "", bytes: bytes.slice() }] }]);
    expect(layouts.layout(input)).not.toBe("waiting");
    // Other bytes for the face are a change: it is laid out again once they load.
    const other = bytes.slice();
    other[other.length - 1] = (other[other.length - 1] ?? 0) ^ 1;
    layouts.setFonts([{ key, files: [{ subset: "", bytes: other }] }]);
    expect(layouts.layout(input)).toBe("waiting");
  });
});

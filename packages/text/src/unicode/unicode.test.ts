import { describe, expect, test } from "vitest";
import { bidiParagraph, visualOrder } from "./bidi";
import { isEmojiCluster, resolveScripts, scriptOf } from "./script";
import { graphemes, lineBreaks, words } from "./segments";

describe("bidi", () => {
  test("left-to-right text has level 0 everywhere", () => {
    const p = bidiParagraph("Hello, world", "auto");
    expect(p.level).toBe(0);
    expect([...p.levels].every((l) => l === 0)).toBe(true);
  });

  test("a Hebrew paragraph is right to left; its numbers are at level 2", () => {
    const text = "שלום 123";
    const p = bidiParagraph(text, "auto");
    expect(p.level).toBe(1);
    expect(p.levels[0]).toBe(1);
    expect(p.levels[text.indexOf("1")]).toBe(2);
  });

  test("an explicit direction overrides the first strong character", () => {
    expect(bidiParagraph("abc", "rtl").level).toBe(1);
    expect(bidiParagraph("שלום", "ltr").level).toBe(0);
  });

  test("L2 reverses runs from the highest level down", () => {
    expect(visualOrder([0, 0])).toEqual([0, 1]);
    expect(visualOrder([1, 1, 1])).toEqual([2, 1, 0]);
    // English, then Hebrew with a number inside, in a left-to-right paragraph.
    expect(visualOrder([0, 1, 2, 1])).toEqual([0, 3, 2, 1]);
    // Right-to-left paragraph: Hebrew, English, Hebrew.
    expect(visualOrder([1, 2, 1])).toEqual([2, 1, 0]);
  });
});

describe("scripts", () => {
  test("code points get their Script property", () => {
    expect(scriptOf("a".codePointAt(0)!)).toBe("Latn");
    expect(scriptOf("ש".codePointAt(0)!)).toBe("Hebr");
    expect(scriptOf("م".codePointAt(0)!)).toBe("Arab");
    expect(scriptOf("क".codePointAt(0)!)).toBe("Deva");
    expect(scriptOf("漢".codePointAt(0)!)).toBe("Hani");
    expect(scriptOf(" ".codePointAt(0)!)).toBe("Zyyy");
  });

  test("common characters take the script around them; brackets pair", () => {
    const text = "(abc) שלום (דף)";
    const s = resolveScripts(text);
    expect(s[0]).toBe("Latn"); // leading bracket takes the following script
    expect(s[4]).toBe("Latn"); // closing bracket matches its opening one
    expect(s[5]).toBe("Latn"); // space after Latin
    expect(s[text.indexOf("(", 1)]).toBe("Hebr");
    expect(s[text.length - 1]).toBe("Hebr");
  });

  test("combining marks take their base's script", () => {
    const s = resolveScripts("नमस्ते");
    expect(new Set(s)).toEqual(new Set(["Deva"]));
  });

  test("emoji clusters", () => {
    expect(isEmojiCluster("😀")).toBe(true);
    expect(isEmojiCluster("👩‍👩‍👧")).toBe(true);
    expect(isEmojiCluster("👍🏽")).toBe(true);
    expect(isEmojiCluster("🇯🇵")).toBe(true);
    expect(isEmojiCluster("❤️")).toBe(true);
    expect(isEmojiCluster("❤︎")).toBe(false);
    expect(isEmojiCluster("1")).toBe(false);
    expect(isEmojiCluster("a")).toBe(false);
  });
});

describe("segments", () => {
  test("grapheme clusters keep conjuncts, ZWJ sequences, flags and CRLF together", () => {
    const text = "क्षa👩‍👩‍👧🇯🇵\r\n";
    const g = graphemes(text);
    expect(g.starts.map((s, i) => text.slice(s, g.starts[i + 1] ?? text.length))).toEqual([
      "क्ष",
      "a",
      "👩‍👩‍👧",
      "🇯🇵",
      "\r\n",
    ]);
    expect(g.index[1]).toBe(0);
    expect(g.index[3]).toBe(1);
  });

  test("words mark spaces and punctuation as -1", () => {
    const w = words("Hi, you!");
    expect(w.starts).toEqual([0, 4]);
    expect(Array.from(w.index)).toEqual([0, 0, -1, -1, 1, 1, 1, -1]);
  });

  test("line breaks follow UAX #14", () => {
    const at = (t: string) => lineBreaks(t).map((b) => b.position);
    expect(at("one two-three")).toEqual([4, 8, 13]);
    expect(at("a\nb")).toEqual([2, 3]);
    expect(lineBreaks("a\nb")[0]!.required).toBe(true);
    // No break before closing punctuation or after an opening bracket.
    expect(at("(a) b.")).toEqual([4, 6]);
    // Ideographs break between each other.
    expect(at("漢字かな")).toEqual([1, 2, 3, 4]);
  });

  test("Thai gets dictionary word breaks", () => {
    const text = "สวัสดีครับภาษาไทย";
    const b = lineBreaks(text, "th").map((x) => x.position);
    expect(b.length).toBeGreaterThan(2);
    expect(b[b.length - 1]).toBe(text.length);
    // Every break is at a grapheme boundary.
    const g = new Set(graphemes(text).starts);
    for (const p of b.slice(0, -1)) expect(g.has(p)).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { TextEditSession, allHave } from "./session";

const bold = { font: { weight: 700 } };

describe("a text editing session", () => {
  it("types at the caret, a burst of typing being one local undo step", () => {
    const s = new TextEditSession("c", { content: "Hello", runs: [] });
    expect(s.focus.offset).toBe(5);
    for (const ch of " world") s.insert(ch);
    expect(s.content).toBe("Hello world");
    s.setCaret({ offset: 5, affinity: "backward" });
    s.insert(",");
    expect(s.content).toBe("Hello, world");
    expect(s.undo()).toBe(true);
    expect(s.content).toBe("Hello world");
    expect(s.undo()).toBe(true);
    expect(s.content).toBe("Hello");
    expect(s.undo()).toBe(false);
    expect(s.redo()).toBe(true);
    expect(s.content).toBe("Hello world");
    expect(s.changed).toBe(true);
  });

  it("deletes whole graphemes and words, and the selection first", () => {
    const s = new TextEditSession("c", { content: "a👍🏽 नमस्ते big word", runs: [] });
    s.setCaret({ offset: 5, affinity: "backward" }); // after the emoji with its skin tone
    expect(s.delete(-1)).toBe(true);
    expect(s.content).toBe("a नमस्ते big word");
    // Backspace after "नमस्ते" takes its last grapheme cluster away whole.
    const word = "नमस्ते";
    const clusters = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(word)];
    const last = clusters[clusters.length - 1]!.segment;
    s.setCaret({ offset: s.content.indexOf(" big"), affinity: "backward" });
    s.delete(-1);
    expect(s.content).toBe(`a ${word.slice(0, word.length - last.length)} big word`);
    s.setCaret({ offset: s.content.length, affinity: "backward" });
    s.delete(-1, "word");
    expect(s.content.endsWith("big ")).toBe(true);
    s.select(0, 2);
    s.delete(1);
    expect(s.content.startsWith("नम")).toBe(true);
    expect(s.focus.offset).toBe(0);
    expect(s.delete(-1)).toBe(false);
  });

  it("styles the selection: one run over exactly that range, toggled off again", () => {
    const s = new TextEditSession("c", { content: "Hello brave world", runs: [] });
    expect(s.applyStyle(bold)).toBe(false); // a bare caret
    s.select(6, 11);
    expect(s.applyStyle(bold)).toBe(true);
    expect(s.runs).toEqual([{ start: 6, end: 11, style: bold }]);
    expect(allHave(s.overridesInSelection(), false, (st) => (st.font?.weight ?? 0) >= 600)).toBe(
      true,
    );
    s.select(4, 8);
    expect(allHave(s.overridesInSelection(), false, (st) => (st.font?.weight ?? 0) >= 600)).toBe(
      false,
    );
    // Typing inside the bold word continues it.
    s.setCaret({ offset: 8, affinity: "backward" });
    s.insert("X");
    expect(s.runs).toEqual([{ start: 6, end: 12, style: bold }]);
    s.undo();
    s.undo();
    expect(s.runs).toEqual([]);
    expect(s.changed).toBe(false);
  });

  it("shows a composition in place and commits it once, as one undo step", () => {
    const s = new TextEditSession("c", { content: "abc", runs: [] });
    s.select(1, 2);
    s.compose("に");
    expect(s.content).toBe("aにc");
    expect(s.composition).toEqual({ start: 1, end: 2 });
    s.compose("にほ");
    s.compose("日本");
    expect(s.content).toBe("a日本c");
    expect(s.composition).toEqual({ start: 1, end: 3 });
    expect(s.composing).toBe(true);
    s.endComposition("日本");
    expect(s.composing).toBe(false);
    expect(s.composition).toBe(null);
    expect(s.content).toBe("a日本c");
    expect(s.focus.offset).toBe(3);
    s.undo();
    expect(s.content).toBe("abc");
    // A dropped composition puts the text back as it was (less the selection it replaced).
    s.setCaret({ offset: 3, affinity: "backward" });
    s.compose("x");
    s.endComposition("");
    expect(s.content).toBe("abc");
  });

  it("knows when nothing changed", () => {
    const runs = [{ start: 0, end: 2, style: bold }];
    const s = new TextEditSession("c", { content: "ab", runs });
    s.insert("c");
    s.delete(-1);
    expect(s.content).toBe("ab");
    expect(s.changed).toBe(false);
  });
});

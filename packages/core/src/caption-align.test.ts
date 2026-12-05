import fc from "fast-check";
import { describe, expect, it } from "vitest";
import "./timeline-commands";
import "./caption-commands";
import { realign, tokenize } from "./caption-align";
import { pagesOf, pageText, wordOrderProblem, type CaptionWordValue } from "./captions";
import { CURRENT_VERSION, projectSchema, type Project } from "./schema";
import { ProjectStore } from "./store";

const SEC = 705_600_000;
const id = (prefix: string) => prefix.padEnd(16, "0");

const VOCABULARY = [
  "the",
  "quick",
  "brown",
  "fox",
  "jumps,",
  "over.",
  "مرحبا",
  "بالعالم؟",
  "नमस्ते",
  "दुनिया।",
  "😀",
  "a",
  "Ünïcödé",
];

/** Old words: in order, with random lengths and gaps (some touching, some zero long). */
const oldWords = fc
  .tuple(
    fc.integer({ min: 0, max: 100 * SEC }),
    fc.array(
      fc.record({
        text: fc.constantFrom(...VOCABULARY),
        gap: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: SEC })),
        length: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 2 * SEC })),
        emphasis: fc.boolean(),
      }),
      { minLength: 1, maxLength: 24 },
    ),
  )
  .map(([base, list]) => {
    let t = base;
    return list.map(({ text, gap, length, emphasis }, i): CaptionWordValue => {
      t += gap;
      const word: CaptionWordValue = {
        start: t,
        end: t + length,
        text,
        ...(emphasis ? { emphasis: true as const } : {}),
        ...(i > 0 && gap > SEC / 2 ? { br: "line" as const } : {}),
      };
      t += length;
      return word;
    });
  });

/** An edit of a word list's text: words replaced, inserted, deleted, lines broken. */
const edit = (words: readonly CaptionWordValue[]) =>
  fc
    .array(
      fc.oneof(
        fc.record({ op: fc.constant("keep" as const) }),
        fc.record({ op: fc.constant("delete" as const) }),
        fc.record({ op: fc.constant("replace" as const), text: fc.constantFrom(...VOCABULARY) }),
        fc.record({
          op: fc.constant("insert" as const),
          text: fc.array(fc.constantFrom(...VOCABULARY), { minLength: 1, maxLength: 4 }),
        }),
        fc.record({ op: fc.constant("newline" as const) }),
      ),
      { minLength: words.length, maxLength: words.length },
    )
    .map((ops) => {
      const out: string[] = [];
      words.forEach((word, i) => {
        const op = ops[i]!;
        if (op.op === "keep") out.push(word.text);
        else if (op.op === "replace") out.push(op.text);
        else if (op.op === "insert") out.push(word.text, ...op.text);
        else if (op.op === "newline") out.push("\n", word.text);
      });
      return out.join(" ");
    });

function check(old: readonly CaptionWordValue[], text: string) {
  const made = realign(old, text);
  const tokens = tokenize(text);
  // Every new word is there, in order.
  expect(made.map((w) => w.text)).toEqual(tokens.map((t) => t.text));
  // Times stay ordered and inside the old span.
  expect(wordOrderProblem(made)).toBeNull();
  const from = old[0]!.start;
  const to = Math.max(...old.map((w) => w.end));
  for (const word of made) {
    expect(word.start).toBeGreaterThanOrEqual(from);
    expect(word.end).toBeLessThanOrEqual(to);
    expect(Number.isInteger(word.start) && Number.isInteger(word.end)).toBe(true);
  }
  return made;
}

describe("re-aligning word timings", () => {
  it("random edits keep timings ordered and inside the span (2,000 cases)", () => {
    fc.assert(
      fc.property(
        oldWords.chain((old) => fc.tuple(fc.constant(old), edit(old))),
        ([old, text]) => {
          if (tokenize(text).length === 0) {
            expect(realign(old, text)).toEqual([]);
            return;
          }
          check(old, text);
        },
      ),
      { numRuns: 2_000 },
    );
  });

  it("unchanged text keeps every time and flag exactly", () => {
    fc.assert(
      fc.property(oldWords, (old) => {
        const text = old
          .map((w, i) => (i > 0 && w.br === "line" ? `\n${w.text}` : w.text))
          .join(" ");
        expect(realign(old, text, old[0]!.br)).toEqual(old);
      }),
      { numRuns: 500 },
    );
  });

  it("words kept in place keep their own times", () => {
    const old: CaptionWordValue[] = [
      { start: 0, end: 10, text: "one" },
      { start: 20, end: 30, text: "two" },
      { start: 40, end: 50, text: "three" },
    ];
    const made = check(old, "one 2 three");
    expect(made[0]).toEqual(old[0]);
    expect(made[1]).toMatchObject({ start: 20, end: 30, text: "2" });
    expect(made[2]).toEqual(old[2]);
  });

  it("inserted words share their neighbour's time by characters", () => {
    const old: CaptionWordValue[] = [{ start: 0, end: 900, text: "ab" }];
    const made = check(old, "ab abcd");
    expect(made.map((w) => [w.start, w.end])).toEqual([
      [0, 300],
      [300, 900],
    ]);
    // At the start, they share the word after them.
    expect(check(old, "x ab").map((w) => [w.start, w.end])).toEqual([
      [0, 300],
      [300, 900],
    ]);
  });

  it("deleted words give their time to both neighbours", () => {
    const old: CaptionWordValue[] = [
      { start: 0, end: 10, text: "a" },
      { start: 10, end: 30, text: "b" },
      { start: 30, end: 40, text: "c" },
    ];
    expect(check(old, "a c").map((w) => [w.start, w.end])).toEqual([
      [0, 20],
      [20, 40],
    ]);
    expect(check(old, "a b").map((w) => [w.start, w.end])).toEqual([
      [0, 10],
      [10, 40],
    ]);
  });

  it("case and punctuation do not break alignment", () => {
    const old: CaptionWordValue[] = [
      { start: 0, end: 10, text: "hello", emphasis: true },
      { start: 20, end: 30, text: "world" },
    ];
    const made = check(old, "Hello, World!");
    expect(made).toEqual([
      { start: 0, end: 10, text: "Hello,", emphasis: true },
      { start: 20, end: 30, text: "World!" },
    ]);
  });
});

describe("text edits through commands never touch the original words", () => {
  const CT = id("tcap");
  const CAP = id("ccap");
  const SEQ = id("sq");

  function store(words: CaptionWordValue[]) {
    const project = projectSchema().parse({
      format: "renderly",
      version: CURRENT_VERSION,
      id: id("pj"),
      name: "Edits",
      revision: 0,
      sequences: [{ id: SEQ, name: "Main", width: 1920, height: 1080, fps: [30, 1] }],
    }) as Project;
    const store = new ProjectStore(project);
    const run = (type: string, payload: unknown) => {
      const result = store.dispatch({ type, payload });
      if (!result.ok) throw new Error(JSON.stringify(result.error));
    };
    run("captions.addTrack", { sequence: SEQ, id: CT });
    const end = Math.max(...words.map((w) => w.end));
    run("captions.add", {
      track: CT,
      id: CAP,
      start: 0,
      duration: Math.ceil((end + 1) / (SEC / 30)) * (SEC / 30),
      in: 0,
      words,
      paginate: true,
    });
    const captions = () =>
      store.project.sequences[0]!.tracks[0]!.clips[0]!.components[0] as unknown as {
        words: CaptionWordValue[];
        original: { start: number; end: number; text: string }[];
      };
    return { store, captions };
  }

  it("random page edits (1,000 cases)", () => {
    fc.assert(
      fc.property(
        oldWords,
        fc.array(fc.tuple(fc.nat(), fc.constantFrom(...VOCABULARY), fc.boolean()), {
          minLength: 1,
          maxLength: 6,
        }),
        (initial, edits) => {
          const { store, captions } = store_(initial);
          const original = JSON.stringify(captions().original);
          const first = captions().words;
          for (const [pick, word, insert] of edits) {
            const words = captions().words;
            const pages = pagesOf(words);
            if (pages.length === 0) break;
            const page = pages[pick % pages.length]!;
            const text = pageText(words, page);
            const next = insert ? `${text} ${word}` : text.replace(/\S+/u, word);
            const span = [page.start, page.end];
            const result = store.dispatch({
              type: "captions.edit",
              payload: { clip: CAP, from: page.from, to: page.to, text: next },
            });
            expect(result.ok).toBe(true);
            const after = captions().words;
            expect(wordOrderProblem(after)).toBeNull();
            // The page's new words stay inside its old span.
            const changed = after.slice(page.from, page.from + tokenize(next).length);
            for (const w of changed) {
              expect(w.start).toBeGreaterThanOrEqual(span[0]!);
              expect(w.end).toBeLessThanOrEqual(span[1]!);
            }
            expect(JSON.stringify(captions().original)).toBe(original);
          }
          // Each edit is one undo step: undoing them all gives back the first words.
          for (let i = 0; i < edits.length; i++) store.undo();
          expect(captions().words).toEqual(first);
        },
      ),
      { numRuns: 1_000 },
    );

    function store_(words: CaptionWordValue[]) {
      return store(words);
    }
  });
});

// The viewer's text tool (S4.4) in a real browser, for `pnpm test:timeline --only "text editing"`.
//
// Three texts are typed, moved through, selected and restyled on the viewer: English (left to
// right), Arabic (right to left) and Japanese (composed through an input method, synthesised with
// the DevTools protocol's Input.imeSetComposition). Caret positions are checked against the
// layout's own glyph advances; the editor's shortcuts must not fire while typing; Escape cancels
// with the project's bytes and undo list unchanged; committing makes exactly one undo step, and
// undo restores the text and its runs. The engine does not draw text on this branch, so the
// checks read the layout, the overlay's state and the store, not glyph pixels.
//
// Fonts come from .cache/fonts (`node scripts/fetch-fonts.mjs`), added to the project as local
// files; every request leaving localhost is refused.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const FONT_DIR = join(import.meta.dirname, "..", ".cache", "fonts");
const FONTS = ["NotoSans.ttf", "NotoSansArabic.ttf", "NotoSansJP.ttf"];

/** The text tool's state (see TextEditor.debug). */
const debug = (page) => page.evaluate(() => window.renderlyTextEdit?.debug() ?? { active: false });

export async function textEditingScenario({
  context,
  playbackProject,
  until,
  check,
  log,
  bothThemes,
}) {
  for (const name of FONTS)
    check(existsSync(join(FONT_DIR, name)), `missing ${name}: run node scripts/fetch-fonts.mjs`);
  // No font may come from the network: everything is in the project.
  let outside = 0;
  await context.route(/^https?:\/\/(?!localhost[:/])/, (route) => {
    outside++;
    return route.abort();
  });
  const page = await playbackProject(context, "Text editing");
  const cdp = await context.newCDPSession(page);
  await until(page, () => window.renderlyFonts !== undefined);
  await page.evaluate(() => window.renderlyFonts.ready());
  for (const name of FONTS) {
    const data = readFileSync(join(FONT_DIR, name)).toString("base64");
    const problem = await page.evaluate(
      async ([name, data]) => {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const result = await window.renderlyFonts.addLocalFile(new File([bytes], name));
        return result.ok ? null : result.reason;
      },
      [name, data],
    );
    check(problem === null, `adding ${name}: ${problem}`);
  }
  const SEC = 705_600_000;
  const ids = await page.evaluate((SEC) => {
    const t = window.renderlyTimeline;
    const store = t["options"].store;
    const id = (p) => p.padEnd(16, "0");
    const run = (command) => {
      const r = store.dispatch(command);
      if (!r.ok) throw new Error(JSON.stringify(r.error));
    };
    run({
      type: "track.add",
      payload: { sequence: t.sequence.id, id: id("ttext"), kind: "text" },
    });
    const font = (family) => ({ font: { family, weight: 400, italic: false }, size: 96 });
    run({
      type: "text.add",
      payload: {
        track: id("ttext"),
        id: id("txen"),
        start: 0,
        duration: 2 * SEC,
        content: "Hello world",
        style: font("Noto Sans"),
      },
    });
    run({
      type: "text.add",
      payload: {
        track: id("ttext"),
        id: id("txar"),
        start: 2 * SEC,
        duration: 2 * SEC,
        content: "مرحبا بالعالم",
        style: font("Noto Sans Arabic"),
      },
    });
    run({
      type: "text.add",
      payload: {
        track: id("ttext"),
        id: id("txjp"),
        start: 4 * SEC,
        duration: 2 * SEC,
        content: "テキスト",
        style: font("Noto Sans JP"),
      },
    });
    return { en: id("txen"), ar: id("txar"), jp: id("txjp") };
  }, SEC);

  const store = (fn, arg) => page.evaluate(fn, arg);
  const textOf = (clip) =>
    store((clip) => {
      const c = window.renderlyTimeline.sequence.tracks
        .flatMap((t) => t.clips)
        .find((x) => x.id === clip);
      const text = c.components.find((x) => x.type === "text");
      return { content: text.content, runs: text.runs };
    }, clip);
  const undoLabels = () => store(() => window.renderlyTimeline["options"].store.undoLabels);
  const saved = () =>
    store(() => JSON.stringify({ ...window.renderlyTimeline["options"].store.project }));
  const revision = () => store(() => window.renderlyTimeline["options"].store.revision);
  const focusedField = () =>
    store(() => document.activeElement?.hasAttribute("data-text-editor") ?? false);
  const press = async (key, times = 1) => {
    for (let i = 0; i < times; i++) await page.keyboard.press(key);
  };

  /** Starts editing `clip` with Enter (the clip selected, the playhead on it). */
  const startEditing = async (clip, at) => {
    await page.evaluate(
      ([clip, at]) => {
        const view = window.renderlyTimeline["options"].view;
        view.set({ playhead: at, selection: [clip] });
        document.activeElement?.blur?.();
      },
      [clip, at],
    );
    await until(page, () => window.renderlyActions.isEnabled("text.edit"));
    await page.keyboard.press("Enter");
    await until(page, (clip) => window.renderlyTextEdit.debug().clip === clip, clip);
    // The layout needs the fonts (loaded once).
    await until(page, () => window.renderlyTextEdit.debug().caret !== null, null, {
      timeout: 20_000,
    });
    check(await focusedField(), "the text field has focus");
  };

  /** Pen positions between glyphs, from the layout's own advances (not the caret code). */
  const glyphEdges = (d) => {
    const edges = [];
    for (const run of d.runs_) {
      let pen = run.x;
      edges.push(pen);
      for (let i = run.glyphStart; i < run.glyphEnd; i++) {
        pen += d.glyphs[i].advance;
        edges.push(pen);
      }
    }
    return edges;
  };
  const onEdge = (d, x) => glyphEdges(d).some((e) => Math.abs(e - x) < 1e-6);
  /** Waits until the caret is at `offset` and the layout is of the current text. */
  const caretAt = async (offset) => {
    await until(
      page,
      (offset) => {
        const d = window.renderlyTextEdit.debug();
        return (
          d.focus.offset === offset &&
          d.layoutText !== null &&
          d.layoutText.length === d.content.length
        );
      },
      offset,
    );
    return debug(page);
  };

  // --- English: type, move by grapheme, word and line, select, bold, copy and paste ---
  const before = { undo: await undoLabels(), revision: await revision() };
  await startEditing(ids.en, Math.round(0.5 * SEC));
  let d = await debug(page);
  check(
    d.anchor === 0 && d.focus.offset === 11,
    `Enter selects all: ${d.anchor}-${d.focus.offset}`,
  );
  await press("ArrowRight"); // collapses to the end
  await page.keyboard.type(" again");
  d = await caretAt(17);
  check(d.content === "Hello world again", `typed: ${d.content}`);
  // The editor's shortcuts stay quiet: S would split, Space would play.
  const clipsBefore = await store(
    () => window.renderlyTimeline.sequence.tracks.flatMap((t) => t.clips).length,
  );
  await page.keyboard.type(" S");
  d = await caretAt(19);
  check(d.content === "Hello world again S", `S and Space typed: ${JSON.stringify(d.content)}`);
  check(
    (await store(() => window.renderlyTimeline.sequence.tracks.flatMap((t) => t.clips).length)) ===
      clipsBefore,
    "S did not split a clip",
  );
  check(
    !(await store(() => window.renderlyTimeline["options"].view.get().playing)),
    "Space did not play",
  );
  await press("Backspace", 2);
  await caretAt(17);
  // The preview reaches the store; nothing is committed yet.
  check((await textOf(ids.en)).content === "Hello world again", "the store previews the text");
  check(
    JSON.stringify(await undoLabels()) === JSON.stringify(before.undo),
    "no undo step while typing",
  );

  // Grapheme by grapheme from the start: each caret on a glyph edge, further right each time.
  await press("Home");
  d = await caretAt(0);
  let lastX = d.caret.x;
  for (let i = 1; i <= 17; i++) {
    await press("ArrowRight");
    d = await caretAt(i);
    check(onEdge(d, d.caret.x), `caret ${i} at x ${d.caret.x} is on a glyph edge`);
    check(d.caret.x > lastX, `caret ${i} moved right`);
    lastX = d.caret.x;
  }
  // Words: Ctrl+Left to the start of "again", then "world"; Ctrl+Right back.
  await press("Control+ArrowLeft");
  await caretAt(12);
  await press("Control+ArrowLeft");
  await caretAt(6);
  await press("Control+ArrowRight");
  await caretAt(12);
  await press("Control+ArrowLeft");
  await caretAt(6);
  // Select "world" with Shift and make it bold: one run over exactly that range.
  await press("Shift+ArrowRight", 5);
  await until(page, () => {
    const d = window.renderlyTextEdit.debug();
    return d.anchor === 6 && d.focus.offset === 11;
  });
  d = await debug(page);
  check(d.selectionRects.length === 1, `one selection rectangle: ${d.selectionRects.length}`);
  await press("Control+B");
  await until(page, () => window.renderlyTextEdit.debug().runs.length === 1);
  d = await debug(page);
  check(
    JSON.stringify(d.runs) ===
      JSON.stringify([{ start: 6, end: 11, style: { font: { weight: 700 } } }]),
    `bold over exactly "world": ${JSON.stringify(d.runs)}`,
  );
  // Copy "world", paste it at the end after a space.
  await press("Control+C");
  await press("Control+End");
  await page.keyboard.type(" ");
  await press("Control+V");
  d = await caretAt(23);
  check(d.content === "Hello world again world", `pasted: ${JSON.stringify(d.content)}`);
  // A second line; Up and Down move between lines, Home and End along one.
  await press("Enter");
  await page.keyboard.type("two");
  d = await caretAt(27);
  check(d.lines.length === 2, `two lines: ${d.lines.length}`);
  check(d.caret.line === 1, "the caret is on line 2");
  await press("ArrowUp");
  d = await debug(page);
  check(d.caret.line === 0 && d.focus.offset < 23, `Up: line ${d.caret.line} at ${d.focus.offset}`);
  await press("End");
  await caretAt(23);
  await press("ArrowDown");
  d = await debug(page);
  check(d.caret.line === 1, "Down: back on line 2");
  await press("Home");
  await caretAt(24);
  // The mouse: drag over "Hello", double-click "again".
  const screen = async (x, y) => {
    const local = await page.evaluate(([x, y]) => window.renderlyTextEdit.screenOf(x, y), [x, y]);
    const rect = await page.evaluate(() =>
      document.querySelector(".viewer__overlay").getBoundingClientRect().toJSON(),
    );
    return { x: rect.x + local.x, y: rect.y + local.y };
  };
  d = await debug(page);
  /** Left and right of the glyph drawn for the character at `offset`, from the layout. */
  const glyphBox = (d, offset) => {
    for (const run of d.runs_) {
      let pen = run.x;
      for (let i = run.glyphStart; i < run.glyphEnd; i++) {
        if (d.glyphs[i].start === offset) return [pen, pen + d.glyphs[i].advance];
        pen += d.glyphs[i].advance;
      }
    }
    throw new Error(`no glyph at ${offset}`);
  };
  const line0 = d.lines[0];
  const mid = line0.top + line0.height / 2;
  const from = await screen(glyphBox(d, 0)[0] + 2, mid);
  const to = await screen(glyphBox(d, 4)[1] - 1, mid);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, to.y, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
  await until(page, () => {
    const d = window.renderlyTextEdit.debug();
    return Math.min(d.anchor, d.focus.offset) === 0 && Math.max(d.anchor, d.focus.offset) === 5;
  });
  check(await focusedField(), "the field keeps focus after a mouse selection");
  const g = glyphBox(d, 13);
  const again = await screen((g[0] + g[1]) / 2, mid);
  await page.mouse.dblclick(again.x, again.y);
  await until(page, () => {
    const d = window.renderlyTextEdit.debug();
    return Math.min(d.anchor, d.focus.offset) === 12 && Math.max(d.anchor, d.focus.offset) === 17;
  });
  // Local undo: the typed "two", then the line break, then redo.
  await press("Control+End");
  await press("Control+Z");
  await until(page, () => window.renderlyTextEdit.debug().content === "Hello world again world\n");
  await press("Control+Z");
  await until(page, () => window.renderlyTextEdit.debug().content === "Hello world again world");
  await press("Control+Shift+Z");
  await press("Control+Shift+Z");
  await until(
    page,
    () => window.renderlyTextEdit.debug().content === "Hello world again world\ntwo",
  );
  check(
    JSON.stringify(await undoLabels()) === JSON.stringify(before.undo),
    "local undo stays local",
  );
  // The screenshots: a selection and the caret, in both themes.
  await press("Shift+Home");
  await bothThemes(page, "text-editing-en");
  // Commit: exactly one undo step; undo restores the text and its runs.
  await press("Control+Enter");
  await until(page, () => !window.renderlyTextEdit.active);
  const committed = await textOf(ids.en);
  check(
    committed.content === "Hello world again world\ntwo",
    `committed: ${JSON.stringify(committed.content)}`,
  );
  check(
    JSON.stringify(committed.runs) ===
      JSON.stringify([{ start: 6, end: 11, style: { font: { weight: 700 } } }]),
    `committed runs: ${JSON.stringify(committed.runs)}`,
  );
  const after = await undoLabels();
  check(
    after.length === before.undo.length + 1 && after[0] === "Edit text",
    `one undo step: ${after.slice(0, 3)}`,
  );
  await store(() => window.renderlyTimeline["options"].store.undo());
  const undone = await textOf(ids.en);
  check(
    undone.content === "Hello world" && undone.runs.length === 0,
    `undo: ${JSON.stringify(undone)}`,
  );
  await store(() => window.renderlyTimeline["options"].store.redo());

  // --- Escape cancels: no undo step, the same bytes and revision; a double-click starts it ---
  const bytes = await saved();
  const undoNow = await undoLabels();
  const revisionNow = await revision();
  await startEditing(ids.en, Math.round(0.5 * SEC));
  d = await debug(page);
  const e = glyphBox(d, 1);
  const centre = await screen(e[0] + (e[1] - e[0]) * 0.25, d.lines[0].top + d.lines[0].height / 2);
  await page.keyboard.type("xyz");
  await until(page, () => window.renderlyTextEdit.debug().content.endsWith("xyz"));
  await press("Escape");
  await until(page, () => !window.renderlyTextEdit.active);
  check((await saved()) === bytes, "Escape leaves the project's bytes as they were");
  check(JSON.stringify(await undoLabels()) === JSON.stringify(undoNow), "Escape adds no undo step");
  check((await revision()) === revisionNow, "Escape leaves the revision as it was");
  await page.mouse.dblclick(centre.x, centre.y);
  await until(page, () => window.renderlyTextEdit.active);
  d = await caretAt(1);
  check(d.anchor === 1, "a double-click puts the caret where it was clicked (after the H)");
  // A click outside the text commits (nothing changed: no undo step).
  const corner = await page.evaluate(() =>
    document.querySelector(".viewer__overlay").getBoundingClientRect().toJSON(),
  );
  await page.mouse.click(corner.x + 4, corner.y + 4);
  await until(page, () => !window.renderlyTextEdit.active);
  check(JSON.stringify(await undoLabels()) === JSON.stringify(undoNow), "nothing changed: no step");
  log("  English: typed, moved, selected, bold, pasted, two lines, committed and cancelled");

  // --- Arabic: right to left ---
  await startEditing(ids.ar, Math.round(2.5 * SEC));
  await press("Control+Home");
  d = await caretAt(0);
  check(d.lines[0].level === 1, "the Arabic line is right to left");
  // Left moves forward through the text (and to the left); Right comes back.
  let x = d.caret.x;
  const arabic = "مرحبا بالعالم";
  for (let i = 1; i <= arabic.length; i++) {
    await press("ArrowLeft");
    d = await caretAt(i);
    check(d.caret.x < x, `Left ${i} moved the caret left`);
    check(onEdge(d, d.caret.x), `Arabic caret ${i} is on a glyph edge`);
    x = d.caret.x;
  }
  await press("ArrowRight", 3);
  d = await caretAt(arabic.length - 3);
  check(d.caret.x > x, "Right moved the caret right (logically back)");
  // Words: Ctrl+Right in a right-to-left paragraph goes back to the word's start.
  await press("Control+ArrowRight");
  await caretAt(6);
  // Type at the start, then bold the first word with Shift+Left.
  await press("Control+Home");
  await page.keyboard.type("و");
  d = await caretAt(1);
  check(d.content === `و${arabic}`, `typed Arabic: ${d.content}`);
  await press("Shift+ArrowLeft", 5);
  await until(page, () => {
    const d = window.renderlyTextEdit.debug();
    return d.anchor === 1 && d.focus.offset === 6;
  });
  await press("Control+B");
  await until(page, () => window.renderlyTextEdit.debug().runs.length === 1);
  d = await debug(page);
  check(
    JSON.stringify(d.runs) ===
      JSON.stringify([{ start: 1, end: 6, style: { font: { weight: 700 } } }]),
    `Arabic bold run: ${JSON.stringify(d.runs)}`,
  );
  check(d.selectionRects.length === 1, `one rectangle for one word: ${d.selectionRects.length}`);
  await bothThemes(page, "text-editing-ar");
  await press("Control+Enter");
  await until(page, () => !window.renderlyTextEdit.active);
  const ar = await textOf(ids.ar);
  check(
    ar.content === `و${arabic}` && ar.runs.length === 1,
    `Arabic committed: ${JSON.stringify(ar)}`,
  );
  log("  Arabic: carets on glyph edges, Left forward and Right back, typed and bold");

  // --- Japanese through an input method ---
  await startEditing(ids.jp, Math.round(4.5 * SEC));
  await press("Control+End");
  await caretAt(4);
  await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
  await until(page, () => window.renderlyTextEdit.debug().composition !== null);
  await cdp.send("Input.imeSetComposition", { text: "にほん", selectionStart: 3, selectionEnd: 3 });
  await until(page, () => window.renderlyTextEdit.debug().content === "テキストにほん");
  d = await debug(page);
  check(
    JSON.stringify(d.composition) === JSON.stringify({ start: 4, end: 7 }),
    `the composition is shown underlined: ${JSON.stringify(d.composition)}`,
  );
  await cdp.send("Input.imeSetComposition", { text: "日本", selectionStart: 2, selectionEnd: 2 });
  await until(page, () => window.renderlyTextEdit.debug().content === "テキスト日本");
  await bothThemes(page, "text-editing-ime");
  await cdp.send("Input.insertText", { text: "日本" });
  await until(page, () => window.renderlyTextEdit.debug().composition === null);
  d = await caretAt(6);
  check(d.content === "テキスト日本", `composed: ${d.content}`);
  // One local step undoes the whole composition.
  await press("Control+Z");
  await until(page, () => window.renderlyTextEdit.debug().content === "テキスト");
  await press("Control+Shift+Z");
  await until(page, () => window.renderlyTextEdit.debug().content === "テキスト日本");
  await press("Control+Home");
  d = await caretAt(0);
  x = d.caret.x;
  for (let i = 1; i <= 6; i++) {
    await press("ArrowRight");
    d = await caretAt(i);
    check(d.caret.x > x && onEdge(d, d.caret.x), `Japanese caret ${i} on a glyph edge`);
    x = d.caret.x;
  }
  await press("Shift+ArrowLeft", 2);
  await press("Control+B");
  await until(page, () => window.renderlyTextEdit.debug().runs.length === 1);
  d = await debug(page);
  check(
    JSON.stringify(d.runs) ===
      JSON.stringify([{ start: 4, end: 6, style: { font: { weight: 700 } } }]),
    `Japanese bold run: ${JSON.stringify(d.runs)}`,
  );
  await press("Control+Enter");
  await until(page, () => !window.renderlyTextEdit.active);
  const jp = await textOf(ids.jp);
  check(
    jp.content === "テキスト日本" && jp.runs.length === 1,
    `Japanese committed: ${JSON.stringify(jp)}`,
  );
  check(outside === 0, `${outside} requests left localhost`);
  return "English, Arabic and composed Japanese typed, moved, selected and made bold";
}

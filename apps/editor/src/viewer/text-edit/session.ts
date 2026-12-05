// One text editing session on the viewer (S4.4): the text, its style runs, the selection and a
// local undo history, without the DOM. The text tool (editor.ts) feeds it keys, pointer events
// and composition, and previews `content` and `runs` through a store gesture after each change;
// committing the gesture makes the whole session one undo step.
//
// Typing a run of characters is one local undo step; any other change (deleting, pasting,
// styling, moving the caret between two bursts of typing) starts a new one.

import {
  editRuns,
  sameStyle,
  styleRange,
  type RunStyleValue,
  type TextEdit,
  type TextRunValue,
} from "@renderly/core";
import {
  graphemeBoundary,
  textSegments,
  wordBoundary,
  type Caret,
  type TextSegments,
} from "@renderly/text";

interface Snapshot {
  content: string;
  runs: TextRunValue[];
  anchor: number;
  focus: Caret;
}

export interface Composition {
  /** Where the composed text is in `content`: [start, end). */
  start: number;
  end: number;
}

const copyRuns = (runs: readonly TextRunValue[]): TextRunValue[] =>
  runs.map((r) => ({ start: r.start, end: r.end, style: JSON.parse(JSON.stringify(r.style)) }));

export class TextEditSession {
  content: string;
  runs: TextRunValue[];
  /** The selection's fixed end (a logical offset); equal to `focus.offset` for a bare caret. */
  anchor: number;
  /** The caret: the selection's moving end. */
  focus: Caret;
  /** Text being composed by an input method: shown underlined, not yet committed. */
  composition: Composition | null = null;
  /** The x a run of Up and Down presses keeps to (layout pixels). */
  goalX: number | null = null;
  private undoStack: Snapshot[] = [];
  private redoStack: Snapshot[] = [];
  private typing = false;
  /** The text and runs before the composition started. */
  private composeBase: {
    content: string;
    runs: TextRunValue[];
    start: number;
    remove: number;
  } | null = null;
  private segmentsCache: TextSegments | null = null;

  constructor(
    readonly clip: string,
    readonly original: { content: string; runs: readonly TextRunValue[] },
  ) {
    this.content = original.content;
    this.runs = copyRuns(original.runs);
    this.anchor = this.content.length;
    this.focus = { offset: this.content.length, affinity: "backward" };
  }

  /** Graphemes and words of the current text. */
  get segments(): TextSegments {
    if (this.segmentsCache?.text !== this.content) this.segmentsCache = textSegments(this.content);
    return this.segmentsCache;
  }

  /** The selection as a logical range [start, end); start === end for a bare caret. */
  range(): { start: number; end: number } {
    const a = this.anchor;
    const b = this.focus.offset;
    return { start: Math.min(a, b), end: Math.max(a, b) };
  }

  /** The selected range, or null when there is only a caret. */
  selection(): { start: number; end: number } | null {
    const r = this.range();
    return r.end > r.start ? r : null;
  }

  selectedText(): string {
    const r = this.range();
    return this.content.slice(r.start, r.end);
  }

  /** True when the text or its runs differ from what the session started with. */
  get changed(): boolean {
    return (
      this.content !== this.original.content ||
      !sameStyle(this.runs, this.original.runs as TextRunValue[])
    );
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  // --- the caret ---

  /** Moves the caret; with `extend` the anchor stays, making or changing a selection. */
  setCaret(caret: Caret, extend = false, keepGoal = false): void {
    this.focus = caret;
    if (!extend) this.anchor = caret.offset;
    if (!keepGoal) this.goalX = null;
    this.typing = false;
  }

  select(start: number, end: number): void {
    this.anchor = start;
    this.focus = { offset: end, affinity: end > start ? "backward" : "forward" };
    this.goalX = null;
    this.typing = false;
  }

  selectAll(): void {
    this.select(0, this.content.length);
  }

  // --- edits ---

  private snapshot(): Snapshot {
    return {
      content: this.content,
      runs: copyRuns(this.runs),
      anchor: this.anchor,
      focus: { ...this.focus },
    };
  }

  private restore(s: Snapshot): void {
    this.content = s.content;
    this.runs = copyRuns(s.runs);
    this.anchor = s.anchor;
    this.focus = { ...s.focus };
  }

  /** Records the state before a change (typing runs share one step). */
  private record(kind: "type" | "other"): void {
    if (!(kind === "type" && this.typing)) {
      this.undoStack.push(this.snapshot());
      if (this.undoStack.length > 500) this.undoStack.shift();
    }
    this.redoStack = [];
    this.typing = kind === "type";
  }

  private edit(edit: TextEdit): void {
    this.runs = editRuns(this.content, this.runs, edit);
    this.content =
      this.content.slice(0, edit.start) +
      edit.insert +
      this.content.slice(edit.start + edit.remove);
  }

  /** Replaces the selection with `text` (typing, a line break, a paste). */
  insert(text: string, kind: "type" | "other" = "type"): void {
    const { start, end } = this.range();
    this.record(kind);
    this.edit({ start, remove: end - start, insert: text });
    const at = start + text.length;
    this.anchor = at;
    this.focus = { offset: at, affinity: "backward" };
    this.goalX = null;
  }

  /**
   * Deletes the selection, or else a grapheme or a word before (-1) or after (+1) the caret.
   * Returns false when there was nothing to delete.
   */
  delete(dir: -1 | 1, unit: "grapheme" | "word" = "grapheme"): boolean {
    let { start, end } = this.range();
    if (start === end) {
      const seg = this.segments;
      const other =
        unit === "word" ? wordBoundary(seg, start, dir) : graphemeBoundary(seg, start, dir);
      if (dir < 0) start = other;
      else end = other;
    }
    if (start === end) return false;
    this.record("other");
    this.edit({ start, remove: end - start, insert: "" });
    this.anchor = start;
    this.focus = { offset: start, affinity: start > 0 ? "backward" : "forward" };
    this.goalX = null;
    return true;
  }

  /** Styles the selection; false when there is none. */
  applyStyle(patch: RunStyleValue, clear: readonly string[] = []): boolean {
    const { start, end } = this.range();
    if (start === end) return false;
    const runs = styleRange(this.content, this.runs, start, end, patch, clear);
    if (sameStyle(runs, this.runs)) return true;
    this.record("other");
    this.runs = runs;
    return true;
  }

  /** The style overrides over every unit of the selection (what bold and italic toggle). */
  overridesInSelection(): RunStyleValue[] {
    const { start, end } = this.range();
    const out: RunStyleValue[] = [];
    let at = start;
    for (const run of this.runs) {
      if (run.end <= start || run.start >= end) continue;
      if (run.start > at) out.push({});
      out.push(run.style);
      at = run.end;
    }
    if (at < end) out.push({});
    return out;
  }

  undo(): boolean {
    const s = this.undoStack.pop();
    if (!s) return false;
    this.redoStack.push(this.snapshot());
    this.restore(s);
    this.typing = false;
    return true;
  }

  redo(): boolean {
    const s = this.redoStack.pop();
    if (!s) return false;
    this.undoStack.push(this.snapshot());
    this.restore(s);
    this.typing = false;
    return true;
  }

  // --- input methods ---

  /** The input method shows `text` in place of the selection (or the text composed so far). */
  compose(text: string): void {
    if (!this.composeBase) {
      const { start, end } = this.range();
      this.record("other");
      this.composeBase = {
        content: this.content,
        runs: copyRuns(this.runs),
        start,
        remove: end - start,
      };
    }
    const base = this.composeBase;
    const edit = { start: base.start, remove: base.remove, insert: text };
    this.runs = editRuns(base.content, base.runs, edit);
    this.content =
      base.content.slice(0, base.start) + text + base.content.slice(base.start + base.remove);
    this.composition = text ? { start: base.start, end: base.start + text.length } : null;
    const at = base.start + text.length;
    this.anchor = at;
    this.focus = { offset: at, affinity: "backward" };
  }

  /** The input method committed `text` (empty when the composition was dropped). */
  endComposition(text: string): void {
    if (!this.composeBase) {
      if (text) this.insert(text, "other");
      return;
    }
    this.compose(text);
    this.composeBase = null;
    this.composition = null;
    this.typing = false;
  }

  get composing(): boolean {
    return this.composeBase !== null;
  }
}

/** Whether every part of the selection has a style (`weight >= 600`, say). */
export function allHave(
  overrides: readonly RunStyleValue[],
  base: boolean,
  test: (style: RunStyleValue) => boolean | undefined,
): boolean {
  return overrides.every((style) => test(style) ?? base);
}

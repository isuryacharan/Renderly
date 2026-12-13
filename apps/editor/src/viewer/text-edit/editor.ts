// The viewer's text tool (S4.4): type straight onto a text clip in the picture.
//
// - Double-click a text clip, press Enter with one selected (`text.edit`), and it is being
//   edited. Escape cancels (no undo step, the project as it was); a click outside the text, or
//   `text.commitEdit`, commits: the whole session is one undo step ("Edit text").
// - Keys reach a hidden, focused <textarea> at the caret (`data-text-editor`): the editor's own
//   shortcuts do not fire from it, except the text tool's own (scoped to it). It also receives
//   input methods' composition (shown underlined until committed) and the clipboard.
// - Caret, selection and composition are drawn on the overlay canvas from the clip's layout
//   (layout.ts), mapped through its transform and the viewer's zoom and pan. Movement and
//   hit-testing are `@renderly/text`'s caret functions (visual Left and Right, see caret.ts).
// - Every change is previewed through a store gesture on `text.replace`, so the renderer shows
//   each key without committing anything.

import {
  evaluateSequence,
  frameAt,
  type FrameLayer,
  type FrameText,
  type Gesture,
  type LayerTransform,
  type ProjectStore,
  type RunStyleValue,
  type Sequence,
  type TextComponent,
  type TextStyleValue,
  type ViewStore,
} from "@renderly/core";
import {
  caretMap,
  caretRect,
  hitTest,
  lineEdge,
  moveLine,
  moveVisual,
  moveWord,
  paragraphRange,
  selectionRects,
  wordRange,
  type Caret,
  type CaretMap,
  type FontProvider,
  type TextLayout,
} from "@renderly/text";
import { t } from "../../i18n";
import { elsewhere } from "../elsewhere";
import { TextEditSession, allHave } from "./session";
import { TextLayouts } from "./layout";

type Point = { x: number; y: number };

/** What the text tool needs from the overlay. */
export interface TextEditHost {
  /** The overlay canvas (pointer events, focus). */
  canvas: HTMLCanvasElement;
  /** A point of a layer (fractions of the frame from its centre, before mirroring) on screen. */
  layerToScreen(t: LayerTransform, lx: number, ly: number): Point | null;
  /** The inverse: a screen point as a layer point. */
  screenToLayer(t: LayerTransform, point: Point): Point | null;
  invalidate(): void;
}

export interface TextEditOptions {
  store: ProjectStore;
  view: ViewStore;
  readOnly: () => boolean;
  onError: (message: string) => void;
  pause: () => void;
  /** The project's fonts, for laying the text out. */
  fonts: () => FontProvider | null;
  /** The edit started, ended or changed its selection (buttons re-read their state). */
  onChange?: (() => void) | undefined;
}

/** Where a text clip is: its layer, its text and layout, and screen mapping of layout points. */
interface Placed {
  layer: FrameLayer;
  text: FrameText;
  layout: TextLayout;
  map: CaretMap;
  toScreen(x: number, y: number): Point | null;
  fromScreen(point: Point): Point | null;
}

/** Screen pixels around a text block that still count as on it. */
const MARGIN = 8;
const CLICK_TIME = 500;

export class TextEditor {
  session: TextEditSession | null = null;
  private gesture: Gesture | null = null;
  private field: HTMLTextAreaElement | null = null;
  private readonly layouts: TextLayouts;
  /** The last layout that matched the text, kept while the next one loads. */
  private last: { map: CaretMap; layout: TextLayout } | null = null;
  private dragging = false;
  private clicks = { time: 0, x: 0, y: 0, count: 0 };
  private readonly cleanup: (() => void)[] = [];

  constructor(
    private readonly host: TextEditHost,
    private readonly options: TextEditOptions,
  ) {
    this.layouts = new TextLayouts(options.fonts, () => host.invalidate());
    // A press anywhere outside the overlay (the timeline, a toolbar) ends the edit, keeping it.
    // The inspector (`data-text-edit-keep`) keeps it open: it styles the selection.
    const outside = (e: PointerEvent) => {
      if (!this.session) return;
      const target = e.target instanceof Element ? e.target : null;
      if (target === host.canvas || target?.closest("[data-text-editor], [data-text-edit-keep]"))
        return;
      this.commit();
    };
    addEventListener("pointerdown", outside, true);
    this.cleanup.push(() => removeEventListener("pointerdown", outside, true));
  }

  destroy(): void {
    // Leaving the project keeps what was typed.
    this.commit();
    for (const fn of this.cleanup) fn();
  }

  get active(): boolean {
    return this.session !== null;
  }

  get clip(): string | null {
    return this.session?.clip ?? null;
  }

  // --- where the text is ---

  private get sequence(): Sequence | undefined {
    const id = this.options.view.get().sequence;
    const project = this.options.store.project;
    return project.sequences.find((s) => s.id === id) ?? project.sequences[0];
  }

  /** Text layers showing at the playhead, bottom first. */
  textLayers(): FrameLayer[] {
    const sequence = this.sequence;
    if (!sequence || elsewhere(this.options.view)) return [];
    const graph = evaluateSequence(this.options.store.project, sequence.id);
    return frameAt(graph, this.options.view.get().playhead).layers.filter((l) => l.text);
  }

  private component(clip: string): TextComponent | undefined {
    for (const track of this.sequence?.tracks ?? []) {
      const found = track.clips.find((c) => c.id === clip);
      if (found)
        return found.components.find((c) => (c as { type: string }).type === "text") as
          TextComponent | undefined;
    }
    return undefined;
  }

  private place(layer: FrameLayer): Placed | null {
    const sequence = this.sequence;
    const text = layer.text;
    const component = this.component(layer.clip);
    if (!sequence || !text || !component) return null;
    this.layouts.fontsChanged(this.options.store.project.fonts);
    let layout = this.layouts.layout(text, component.style as TextStyleValue);
    let map: CaretMap;
    if (layout) {
      map = this.last?.layout === layout ? this.last.map : caretMap(layout);
      if (
        this.session &&
        this.session.clip === layer.clip &&
        layout.text.length === text.content.length
      )
        this.last = { layout, map };
    } else if (this.session?.clip === layer.clip && this.last) {
      // The fonts for the newest text are loading: the previous layout stands in.
      layout = this.last.layout;
      map = this.last.map;
    } else return null;
    const t = layer.transform;
    const unit = text.unit;
    const w = layout.width * unit;
    const h = layout.height * unit;
    const fx = t.flipX ? -1 : 1;
    const fy = t.flipY ? -1 : 1;
    const toScreen = (x: number, y: number) =>
      this.host.layerToScreen(
        t,
        ((x * unit - w / 2) / sequence.width) * fx,
        ((y * unit - h / 2) / sequence.height) * fy,
      );
    const fromScreen = (point: Point): Point | null => {
      const l = this.host.screenToLayer(t, point);
      if (!l) return null;
      return {
        x: (l.x * fx * sequence.width + w / 2) / unit,
        y: (l.y * fy * sequence.height + h / 2) / unit,
      };
    };
    return { layer, text, layout, map, toScreen, fromScreen };
  }

  private placedEdit(): Placed | null {
    const clip = this.session?.clip;
    if (!clip) return null;
    const layer = this.textLayers().find((l) => l.clip === clip);
    return layer ? this.place(layer) : null;
  }

  /** Whether a screen point is on a placed text block (with a small margin). */
  private onBlock(placed: Placed, point: Point): boolean {
    const p = placed.fromScreen(point);
    if (!p) return false;
    const unit = placed.text.unit;
    const scale = Math.max(1e-6, Math.abs(placed.layer.transform.scaleX));
    const margin = MARGIN / unit / scale;
    return (
      p.x >= -margin &&
      p.y >= -margin &&
      p.x <= placed.layout.width + margin &&
      p.y <= placed.layout.height + margin
    );
  }

  /** The topmost text clip whose text is under a screen point, if any. */
  textAt(point: Point): string | null {
    for (const layer of [...this.textLayers()].reverse()) {
      const placed = this.place(layer);
      if (placed && this.onBlock(placed, point)) return layer.clip;
    }
    return null;
  }

  /**
   * The share of the frame (width, height) a text clip's laid-out block covers at the playhead,
   * centred on its layer, or null when it is not showing or not laid out yet (S5.5: aligning and
   * snapping texts by what they show).
   */
  blockShare(clip: string): [number, number] | null {
    const sequence = this.sequence;
    const layer = this.textLayers().find((l) => l.clip === clip);
    const placed = layer ? this.place(layer) : null;
    if (!sequence || !placed) return null;
    const unit = placed.text.unit;
    return [
      (placed.layout.width * unit) / sequence.width,
      (placed.layout.height * unit) / sequence.height,
    ];
  }

  // --- starting and ending ---

  /** Why a clip cannot be edited now, or null. */
  whyNot(clip: string | null): string | null {
    if (this.options.readOnly()) return t("textEdit.readOnly");
    if (this.session) return t("textEdit.busy");
    if (!clip || !this.component(clip)) return t("textEdit.notText");
    const track = this.sequence?.tracks.find((tr) => tr.clips.some((c) => c.id === clip));
    if (track?.locked) return t("textEdit.locked");
    const counts = track?.clips
      .find((c) => c.id === clip)
      ?.components.some((c) => (c as { type: string }).type === "counter");
    if (counts) return t("textEdit.counter");
    if (!this.textLayers().some((l) => l.clip === clip)) return t("textEdit.notAtPlayhead");
    return null;
  }

  /** The one selected text clip, if one is. */
  selectedText(): string | null {
    const selection = this.options.view.get().selection;
    if (selection.length !== 1) return null;
    const clip = selection[0] as string;
    return this.component(clip) ? clip : null;
  }

  /**
   * Starts editing a text clip: at a screen point (a double-click puts the caret there), or with
   * all of its text selected. Returns why not, or null.
   */
  start(clip: string | null = this.selectedText(), at?: Point): string | null {
    const problem = this.whyNot(clip);
    if (problem || !clip) return problem;
    const component = this.component(clip);
    if (!component) return t("textEdit.notText");
    let gesture: Gesture;
    try {
      gesture = this.options.store.beginGesture("text-edit", "text.replace");
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    if (this.options.view.get().playing) this.options.pause();
    this.gesture = gesture;
    this.last = null;
    const session = new TextEditSession(clip, { content: component.content, runs: component.runs });
    this.session = session;
    if (!this.options.view.get().selection.includes(clip))
      this.options.view.set({ selection: [clip] });
    session.selectAll();
    if (at) {
      const placed = this.placedEdit();
      const local = placed?.fromScreen(at);
      if (placed && local) session.setCaret(hitTest(placed.map, local.x, local.y));
    }
    this.openField();
    this.changed();
    return null;
  }

  /** Ends the edit, keeping it: one undo step when anything changed, none otherwise. */
  commit(): void {
    const session = this.session;
    const gesture = this.gesture;
    if (!session || !gesture) return;
    this.end();
    if (!session.changed) gesture.cancel();
    else {
      const result = gesture.commit({
        clip: session.clip,
        content: session.content,
        runs: session.runs,
      });
      if (!result.ok) this.options.onError(result.error.message);
    }
    this.changed();
  }

  /** Ends the edit, dropping it: the project is as it was, with no undo step. */
  cancel(): void {
    const gesture = this.gesture;
    if (!this.session || !gesture) return;
    this.end();
    gesture.cancel();
    this.changed();
  }

  private end(): void {
    this.session = null;
    this.gesture = null;
    this.last = null;
    this.dragging = false;
    const field = this.field;
    this.field = null;
    if (field) {
      const hadFocus = document.activeElement === field;
      field.remove();
      // Focus goes back to the picture's surroundings, not to the page's start.
      if (hadFocus) this.host.canvas.closest<HTMLElement>("[tabindex], section")?.focus?.();
    }
  }

  private changed(): void {
    this.host.invalidate();
    this.options.onChange?.();
  }

  /** Shows the session's text through the gesture, and redraws. */
  private update(): void {
    const session = this.session;
    if (!session || !this.gesture) return;
    const result = this.gesture.preview({
      clip: session.clip,
      content: session.content,
      runs: session.runs,
    });
    if (!result.ok) this.options.onError(result.error.message);
    this.syncField();
    this.changed();
  }

  // --- what actions and the inspector use ---

  /** The selected range of the text being edited, or null (a bare caret, or no edit). */
  selection(): { start: number; end: number } | null {
    return this.session?.selection() ?? null;
  }

  /** Styles the selection, as part of the edit (one step of its own history). */
  setStyle(style: RunStyleValue, clear: readonly string[] = []): string | null {
    const session = this.session;
    if (!session) return t("textEdit.notEditing");
    if (!session.applyStyle(style, clear)) return t("textEdit.selectFirst");
    this.update();
    return null;
  }

  /** Bold or italic on the selection: off when all of it has it, else on. */
  toggle(which: "bold" | "italic"): string | null {
    const session = this.session;
    if (!session) return t("textEdit.notEditing");
    if (!session.selection()) return t("textEdit.selectFirst");
    const base = this.component(session.clip)?.style.font;
    if (!base) return t("textEdit.notText");
    const parts = session.overridesInSelection();
    if (which === "bold") {
      const on = allHave(parts, base.weight >= 600, (s) =>
        s.font?.weight === undefined ? undefined : s.font.weight >= 600,
      );
      const weight = on ? (base.weight >= 600 ? 400 : base.weight) : 700;
      return this.setStyle({ font: { weight } });
    }
    const on = allHave(parts, base.italic, (s) => s.font?.italic);
    return this.setStyle({ font: { italic: !on } });
  }

  undo(): boolean {
    if (!this.session?.undo()) return false;
    this.update();
    return true;
  }

  redo(): boolean {
    if (!this.session?.redo()) return false;
    this.update();
    return true;
  }

  selectAll(): void {
    this.session?.selectAll();
    this.syncField();
    this.changed();
  }

  // --- the field: keys, input methods, clipboard ---

  private openField(): void {
    const field = document.createElement("textarea");
    field.className = "viewer__text-field";
    field.setAttribute("data-text-editor", "");
    field.setAttribute("aria-label", t("textEdit.field"));
    field.setAttribute("autocomplete", "off");
    field.setAttribute("autocapitalize", "off");
    field.spellcheck = false;
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      listener: (event: HTMLElementEventMap[K]) => void,
    ) => field.addEventListener(type, listener);
    on("keydown", (e) => this.onKey(e));
    on("beforeinput", (e) => this.onBeforeInput(e));
    on("input", () => this.onInput());
    on("compositionstart", () => {
      // The composed text replaces the selection; the field holds only the composition.
      if (this.field) this.field.value = "";
    });
    on("compositionupdate", (e) => {
      this.session?.compose(e.data);
      this.update();
    });
    on("compositionend", (e) => {
      this.session?.endComposition(e.data);
      this.update();
    });
    on("copy", (e) => this.onCopy(e, false));
    on("cut", (e) => this.onCopy(e, true));
    on("paste", (e) => {
      e.preventDefault();
      const text = e.clipboardData?.getData("text/plain").replace(/\r\n?/g, "\n") ?? "";
      if (!text || !this.session) return;
      this.session.insert(text, "other");
      this.update();
    });
    this.host.canvas.parentElement?.appendChild(field);
    this.field = field;
    this.syncField();
    field.focus({ preventScroll: true });
  }

  /** The field holds the selected text, selected, so the browser's copy and cut have it. */
  private syncField(): void {
    const field = this.field;
    const session = this.session;
    if (!field || !session || session.composing) return;
    const text = session.selectedText();
    if (field.value !== text) field.value = text;
    // `select()` would also take the focus, so a style set from the inspector's field moved the
    // keyboard back here before its Enter ended (the Enter then replaced the selection).
    field.setSelectionRange(0, text.length);
  }

  private onCopy(e: ClipboardEvent, cut: boolean): void {
    const session = this.session;
    if (!session) return;
    e.preventDefault();
    const text = session.selectedText();
    if (!text) return;
    e.clipboardData?.setData("text/plain", text);
    if (cut) {
      session.delete(-1);
      this.update();
    }
  }

  private onBeforeInput(e: InputEvent): void {
    const session = this.session;
    if (!session) return;
    if (e.inputType === "insertCompositionText") return; // composition events handle it
    if (e.inputType === "insertText" && !e.isComposing) {
      e.preventDefault();
      if (e.data) {
        session.insert(e.data);
        this.update();
      }
      return;
    }
    if (e.inputType === "insertLineBreak" || e.inputType === "insertParagraph") {
      e.preventDefault();
      session.insert("\n", "other");
      this.update();
      return;
    }
    if (e.inputType === "insertFromPaste" || e.inputType === "insertFromDrop") return;
    if (e.inputType.startsWith("delete") || e.inputType.startsWith("history")) e.preventDefault();
  }

  /** Text that reached the field some other way (no beforeinput): typed in, then taken out. */
  private onInput(): void {
    const field = this.field;
    const session = this.session;
    if (!field || !session || session.composing) return;
    const expected = session.selectedText();
    if (field.value !== expected && field.value !== "") {
      session.insert(field.value);
      this.update();
    } else this.syncField();
  }

  private onKey(e: KeyboardEvent): void {
    const session = this.session;
    if (!session) return;
    if (e.isComposing || e.keyCode === 229) return;
    const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? e.metaKey : e.ctrlKey;
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (e.key === "Escape") {
      handled();
      this.cancel();
      return;
    }
    if (e.key === "Tab") {
      // Focus moves on: the edit is kept.
      this.commit();
      return;
    }
    const placed = this.placedEdit();
    const map = placed?.map ?? null;
    const move = (caret: Caret, keepGoal = false) => {
      session.setCaret(caret, e.shiftKey, keepGoal);
      this.syncField();
      this.changed();
    };
    switch (e.key) {
      case "ArrowLeft":
      case "ArrowRight": {
        handled();
        const dir = e.key === "ArrowLeft" ? -1 : 1;
        if (!map) return;
        const sel = session.selection();
        if (sel && !e.shiftKey && !mod) {
          // A selection collapses to its end on that side (across lines: its start is "left").
          const a: Caret = { offset: sel.start, affinity: "forward" };
          const b: Caret = { offset: sel.end, affinity: "backward" };
          const ra = caretRect(map, a);
          const rb = caretRect(map, b);
          const leftIsStart = ra.line === rb.line ? ra.x <= rb.x : true;
          move(dir < 0 === leftIsStart ? a : b);
          return;
        }
        move(mod ? moveWord(map, session.focus, dir) : moveVisual(map, session.focus, dir));
        return;
      }
      case "ArrowUp":
      case "ArrowDown": {
        handled();
        if (!map) return;
        const goal = session.goalX ?? caretRect(map, session.focus).x;
        move(moveLine(map, session.focus, e.key === "ArrowUp" ? -1 : 1, goal), true);
        session.goalX = goal;
        return;
      }
      case "Home":
      case "End": {
        handled();
        const edge = e.key === "Home" ? "start" : "end";
        if (mod || !map)
          move(
            edge === "start"
              ? { offset: 0, affinity: "forward" }
              : { offset: session.content.length, affinity: "backward" },
          );
        else move(lineEdge(map, session.focus, edge));
        return;
      }
      case "Backspace":
      case "Delete": {
        handled();
        if (session.delete(e.key === "Backspace" ? -1 : 1, mod ? "word" : "grapheme"))
          this.update();
        return;
      }
      case "Enter": {
        if (mod) return; // the commit action
        handled();
        session.insert("\n", "other");
        this.update();
        return;
      }
    }
  }

  // --- pointer (the overlay hands these over) ---

  /** A press on the overlay while editing; false when it is not on the text (the edit ends). */
  pointerDown(e: PointerEvent, point: Point): boolean {
    const session = this.session;
    if (!session) return false;
    const placed = this.placedEdit();
    if (!placed || !this.onBlock(placed, point)) {
      this.commit();
      return false;
    }
    e.preventDefault();
    e.stopPropagation();
    const now = performance.now();
    const near = Math.hypot(point.x - this.clicks.x, point.y - this.clicks.y) < 5;
    this.clicks = {
      time: now,
      x: point.x,
      y: point.y,
      count: near && now - this.clicks.time < CLICK_TIME ? this.clicks.count + 1 : 1,
    };
    const local = placed.fromScreen(point);
    if (!local) return true;
    const caret = hitTest(placed.map, local.x, local.y);
    const count = ((this.clicks.count - 1) % 3) + 1;
    if (count === 2) {
      const [s, en] = wordRange(placed.map, caret.offset);
      session.select(s, en);
    } else if (count === 3) {
      const [s, en] = paragraphRange(placed.map, caret.offset);
      session.select(s, en);
    } else {
      session.setCaret(caret, e.shiftKey);
      this.dragging = true;
      this.host.canvas.setPointerCapture(e.pointerId);
    }
    this.field?.focus({ preventScroll: true });
    this.syncField();
    this.changed();
    return true;
  }

  pointerMove(point: Point): boolean {
    if (!this.session) return false;
    if (!this.dragging) {
      const placed = this.placedEdit();
      this.host.canvas.style.cursor = placed && this.onBlock(placed, point) ? "text" : "";
      return true;
    }
    const placed = this.placedEdit();
    const local = placed?.fromScreen(point);
    if (!placed || !local) return true;
    this.session.setCaret(hitTest(placed.map, local.x, local.y), true);
    this.changed();
    return true;
  }

  pointerUp(): boolean {
    if (!this.session) return false;
    if (this.dragging) {
      this.dragging = false;
      this.syncField();
    }
    return true;
  }

  // --- drawing ---

  /** Draws the block's outline, the selection, the composition and the caret. */
  draw(ctx: CanvasRenderingContext2D, c: { selection: string; selectionEdge: string }): void {
    const session = this.session;
    if (!session) return;
    const placed = this.placedEdit();
    if (!placed) return;
    const { map, layout, toScreen } = placed;
    const quad = (x0: number, y0: number, x1: number, y1: number) => {
      const pts = [toScreen(x0, y0), toScreen(x1, y0), toScreen(x1, y1), toScreen(x0, y1)];
      if (pts.some((p) => !p)) return false;
      ctx.beginPath();
      (pts as Point[]).forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.closePath();
      return true;
    };
    // The block: a dashed outline, so it is clear what is being edited.
    if (quad(0, 0, Math.max(layout.width, 1), Math.max(layout.height, 1))) {
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = c.selection;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    const { start, end } = session.range();
    for (const r of selectionRects(map, start, end)) {
      if (!quad(r.x, r.y, r.x + r.width, r.y + r.height)) continue;
      ctx.globalAlpha = 0.4;
      ctx.fillStyle = c.selection;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    if (session.composition) {
      const { start: cs, end: ce } = session.composition;
      ctx.lineWidth = 2;
      ctx.strokeStyle = c.selection;
      for (const r of selectionRects(map, cs, ce)) {
        const a = toScreen(r.x, r.y + r.height * 0.92);
        const b = toScreen(r.x + r.width, r.y + r.height * 0.92);
        if (!a || !b) continue;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }
    const caret = caretRect(map, session.focus);
    const top = toScreen(caret.x, caret.top);
    const bottom = toScreen(caret.x, caret.top + caret.height);
    if (top && bottom) {
      ctx.beginPath();
      ctx.moveTo(top.x, top.y);
      ctx.lineTo(bottom.x, bottom.y);
      ctx.lineCap = "round";
      ctx.lineWidth = 4;
      ctx.strokeStyle = c.selectionEdge;
      ctx.stroke();
      ctx.lineWidth = 2;
      ctx.strokeStyle = c.selection;
      ctx.stroke();
      ctx.lineCap = "butt";
      // The field follows the caret, so an input method's window opens beside it.
      const field = this.field;
      if (field) {
        field.style.left = `${Math.round(Math.min(top.x, bottom.x))}px`;
        field.style.top = `${Math.round(Math.min(top.y, bottom.y))}px`;
        field.style.height = `${Math.max(8, Math.round(Math.abs(bottom.y - top.y)))}px`;
      }
    }
  }

  /** Dev builds only: the state the end-to-end checks read. */
  debug(): unknown {
    const session = this.session;
    const placed = session ? this.placedEdit() : null;
    if (!session) return { active: false };
    const map = placed?.map;
    const screen = (x: number, y: number) => placed?.toScreen(x, y) ?? null;
    return {
      active: true,
      clip: session.clip,
      content: session.content,
      runs: session.runs,
      anchor: session.anchor,
      focus: session.focus,
      composition: session.composition,
      canUndo: session.canUndo,
      layoutText: placed?.layout.text ?? null,
      caret: map ? caretRect(map, session.focus) : null,
      caretScreen: map
        ? (() => {
            const r = caretRect(map, session.focus);
            return { top: screen(r.x, r.top), bottom: screen(r.x, r.top + r.height) };
          })()
        : null,
      selectionRects: map ? selectionRects(map, session.range().start, session.range().end) : [],
      lines: placed?.layout.lines.map((l) => ({
        start: l.start,
        end: l.end,
        top: l.top,
        height: l.height,
        level: l.level,
        x: l.x,
        width: l.width,
      })),
      glyphs: placed?.layout.glyphs.map((g) => ({
        start: g.start,
        end: g.end,
        line: g.line,
        run: g.run,
        advance: g.advance,
      })),
      runs_: placed?.layout.runs.map((r) => ({
        x: r.x,
        glyphStart: r.glyphStart,
        glyphEnd: r.glyphEnd,
        level: r.level,
      })),
    };
  }

  /** Dev builds only: a layout point of the text being edited on screen (for the checks). */
  screenOf(x: number, y: number): Point | null {
    return this.placedEdit()?.toScreen(x, y) ?? null;
  }
}

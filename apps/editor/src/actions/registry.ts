// The actions registry: one list of everything the editor can do. Toolbar buttons, menu items
// and keyboard shortcuts all read it, so a label, a shortcut or an enabled state is defined once.
//
// An action runs against a context the panels attach themselves to (the timeline, the viewer's
// engine link, the media bin). Shortcuts respect focus: nothing fires while typing in a field,
// inside an open dialog or menu, or (for Space and Enter) on a focused button. While a text is
// being typed on the viewer (its field is `[data-text-editor]`), only the text tool's own
// actions, scoped to that field, run.

import type { Automation } from "../automation/automation";
import type { Beats } from "../audio/beats";
import type { Ducking } from "../audio/ducking";
import type { NoiseReduction } from "../audio/noise";
import type { Loudness } from "../audio/loudness";
import type { VoiceOver } from "../audio/voice-over";
import type {
  ContentShare,
  Jobs,
  ProjectStore,
  RunStyleValue,
  Suggestions,
  ViewStore,
} from "@renderly/core";
import type { FontProvider } from "@renderly/text";
import type { IconName, ShownAs } from "@renderly/ui/react";
import type { ExportKind, ExportRange } from "../export/options";
import { actionLabel } from "../i18n";
import type { TimelineView } from "../timeline/view";
import type { EngineLink } from "../viewer/link";
import type { ScopeKind } from "@renderly/engine";

/** What the media bin offers to actions. */
export interface BinApi {
  importFiles(): void;
  importFolder(): void;
  canImportFolder: boolean;
  /** The bin item with keyboard focus, if any. */
  focused(): string | null;
  relink(media: string): void;
  reconnect(): void;
  /** Removes an item, asking first when clips use it. */
  remove(media: string): void;
  view: "grid" | "list";
  setView(view: "grid" | "list"): void;
}

/** What the viewer offers to actions. */
export interface ViewerApi {
  zoom: number | null;
  setZoom(zoom: number | null): void;
  safeArea: boolean;
  thirds: boolean;
  setOverlay(overlay: { safeArea?: boolean; thirds?: boolean }): void;
  /** The matte view: the selected clip's alpha as grey (S2.7). */
  matte: boolean;
  setMatte(on: boolean): void;
  /** The eyedropper is waiting for a click on the picture (S2.7). */
  picking: boolean;
  setPicking(on: boolean): void;
  /** The viewer fills the screen (Fullscreen API; spec §9.2). */
  fullscreen: boolean;
  setFullscreen(on: boolean): void;
  /** Why this page cannot go full screen, or null when it can. */
  fullscreenUnavailable: string | null;
  /** The magnifier (S6.4): the picture's own pixels, enlarged, under the pointer. */
  magnifier: boolean;
  setMagnifier(on: boolean): void;
}

/** Which scopes the scopes panel shows (S6.4); attached by the editor frame. */
export interface ScopesApi {
  shows(kind: ScopeKind): boolean;
  toggle(kind: ScopeKind): void;
}

/** What exporting offers to actions (S2.8). */
export interface ExportApi {
  /**
   * Opens the export dialog, on a kind of export and with a range of the timeline offered first
   * (the in/out range, once the timeline has one).
   */
  open(options?: { kind?: ExportKind; range?: ExportRange }): void;
  /** Asks where to save, then writes the frame at the playhead as a PNG. */
  exportFrame(): void;
  /** Shows or hides the jobs list. */
  toggleJobs(): void;
  /** Runs a failed export again: the same snapshot into the same file (decisions 0021, 0022). */
  retry(job: number): void;
  /** Whether a job failed and can be started again. */
  canRetry(job: number): boolean;
  jobs: Jobs;
}

/** Dialogs and panels the editing actions open (S2.9). */
export interface DialogsApi {
  /** The paste attributes chooser, for the selected clips. */
  pasteAttributes(): void;
  /** The marker editor: name, colour, note. */
  editMarker(id: string): void;
  historyOpen: boolean;
  toggleHistory(): void;
}

/** What the panel layout offers to actions (S2.10). */
export interface LayoutApi {
  /** Applies a preset ("edit", "colour", "vertical", "captions") or a saved layout by name. */
  apply(which: { preset: string } | { saved: string }): void;
  /** The preset the panels match now, if any. */
  matching(): string | null;
  /** Whether a panel is shown. */
  shown(panel: "library" | "inspector" | "scopes"): boolean;
  toggle(panel: "library" | "inspector" | "scopes"): void;
  /** Opens the dialog that names and saves the current layout. */
  saveAs(): void;
  remove(name: string): void;
  saved(): readonly string[];
}

/** Preview quality and the performance HUD (S2.11). */
export interface PreviewApi {
  hud: boolean;
  setHud(on: boolean): void;
  /** The chosen quality; "auto" follows the load. */
  quality: "auto" | 1 | 0.5 | 0.25;
  setQuality(quality: "auto" | 1 | 0.5 | 0.25): void;
}

/** The open project's packs (S3.5): missing ones, and moving a clip's effect to a newer version. */
export interface PacksApi {
  /** Pinned packs found in neither the project folder, this browser's cache nor the store. */
  missing(): readonly { id: string; version: string }[];
  /** Why a pinned pack is missing (where it was looked for), or nothing when it is not. */
  whyMissing(pack: string, version: string): readonly string[] | undefined;
  /** Looks for the missing packs again; a message for each one still missing. */
  retry(): Promise<string[]>;
  /** Moves one clip's effect to the newest installed version; why not, or null. */
  updateClip(clip: string, effect: string): string | null;
}

export interface ActionContext {
  store: ProjectStore;
  view: ViewStore;
  readOnly: boolean;
  timeline: TimelineView | null;
  link: EngineLink | null;
  bin: BinApi | null;
  viewer: ViewerApi | null;
  /** Exporting and the jobs list; absent until the editor frame attaches it. */
  exports?: ExportApi | null;
  /** Opens the keyboard shortcuts list. */
  showShortcuts: () => void;
  /** Opens the command palette (S2.10). */
  showPalette?: () => void;
  /** Opens the keymap editor (S2.10). */
  showKeymap?: () => void;
  /** Panel layouts; absent until the editor frame attaches them. */
  layout?: LayoutApi | null;
  dialogs?: DialogsApi | null;
  /** Tells the person why an action did nothing (a toast). */
  notify?: ((message: string, kind?: "info" | "danger") => void) | undefined;
  /** Tells the person that something worked (a plain toast, S3.10). */
  inform?: ((message: string) => void) | undefined;
  navigateHome: () => void;
  /** Preview quality and the performance HUD; attached by the viewer (S2.11). */
  preview?: PreviewApi | null;
  /** Opens the first-run tour again (S2.11). */
  openTour?: (() => void) | undefined;
  /** Opens the diagnostics setting (decision 0024); absent in a build without diagnostics. */
  openDiagnostics?: (() => void) | undefined;
  /** Opens the list of what this browser can and cannot do (decision 0026). */
  openBrowserFeatures?: (() => void) | undefined;
  /** Opens "Report a problem" (R.6, decision 0030). */
  openReportProblem?: (() => void) | undefined;
  /** The open project's packs; attached by the editor frame (S3.5). */
  packs?: PacksApi | null;
  /** Applying and importing LUTs; attached by the library's LUTs tab. */
  luts?: LutsApi | null;
  /** Pack Studio's panel (S3.6); attached by the editor frame. */
  studio?: StudioApi | null;
  /** The pack store's dialogs (S3.8); attached by the editor frame. */
  storeUi?: StoreUiApi | null;
  /** The caption editor (S4.6); attached by the library's Captions tab. */
  captions?: CaptionsApi | null;
  /** The project's fonts and the font picker (S4.2); attached by the editor frame. */
  fonts?: FontsApi | null;
  /** Speech recognition's dialogs (S4.7); attached by the editor frame. */
  speech?: SpeechUiApi | null;
  /** Typing on a text clip in the viewer (S4.4); attached by the viewer. */
  textEditing?: TextEditingApi | null;
  /** Which scopes the scopes panel shows (S6.4); attached by the editor frame. */
  scopes?: ScopesApi | null;
  /** Shows a tab of the library panel ("media", "captions", …); attached by the layout. */
  libraryTab?: ((tab: string) => void) | null;
  /** The viewer's rulers, guides and what align measures (S5.5); attached by the viewer. */
  layoutTools?: LayoutToolsApi | null;
  /** Loudness measurement and normalisation (S8.1); attached by the editor frame. */
  loudness?: LoudnessUiApi | null;
  /** Beat detection (S8.4); attached by the editor frame. */
  beats?: Beats | null;
  /** Noise reduction and ducking (S8.3); attached by the editor frame. */
  noise?: NoiseReduction | null;
  ducking?: Ducking | null;
  /** Recording a voice-over (S8.4); attached by the editor frame. */
  voiceOver?: VoiceOverUiApi | null;
  /** The windows of property links (S7.6); attached by the editor frame. */
  links?: LinksUiApi | null;
  /** The window that makes keyframes from a sound (S8.5); attached by the editor frame. */
  soundKeys?: SoundKeysUiApi | null;
  /** The transcript (S11.5); attached by the library's Transcript tab while it shows. */
  transcript?: TranscriptApi | null;
  /** The automation interface (S16.1); attached by the editor frame. */
  automation?: AutomationUiApi | null;
  /** A script's suggestion (S16.2), waiting for the person; attached by the editor frame. */
  suggestions?: Suggestions | null;
}

/** The transcript panel (S11.5): what is chosen in it, and the edits made of that. */
export interface TranscriptApi {
  /** How many of the selected words play, and how many are removed ones. */
  selected(): { playing: number; removed: number };
  remove(): void;
  restore(): void;
  reviewing: boolean;
  setReviewing(on: boolean): void;
  /** There are words to review. */
  hasWords: boolean;
  /** How many listed filler words and silences are ticked. */
  ticked(): number;
  removeTicked(): void;
  /** The first recording of the sequence with no transcript, or only a part of one. */
  missing(): string | null;
}

/** The automation interface (S16.1, decision 0062): its window and the work behind it. */
export interface AutomationUiApi {
  open(): void;
  readonly service: Automation;
}

/** Keyframes from a sound (S8.5): for one property, shown as its row does, or one to choose. */
export interface SoundKeysUiApi {
  open(target?: ExpressionEditTarget, row?: ShownAs): void;
}

/** Recording a voice-over (S8.4): its bar and the work behind it. */
export interface VoiceOverUiApi {
  readonly open: boolean;
  setOpen(on: boolean): void;
  readonly service: VoiceOver;
}

/** The numbers an expression is edited for: the same ones of every clip listed (S7.6). */
export interface ExpressionEditTarget {
  clips: string[];
  component: string;
  /** The id of an effect, an audio effect or a mask. */
  effect?: string;
  /** Paths below the component; several when they move together (a linked scale). */
  paths: string[];
  /** An effect's parameter that is not stored yet: the value to store first. */
  unstored?: unknown;
}

/** Property links (S7.6): the windows. */
export interface LinksUiApi {
  edit(target: ExpressionEditTarget): void;
  stagger(): void;
}

/** Loudness (S8.1): the dialog and the work behind it. */
export interface LoudnessUiApi {
  open(): void;
  readonly service: Loudness;
}

/** The viewer's layout tools (S5.5). */
export interface LayoutToolsApi {
  /** Rulers and guides are shown over the picture (and guides snap). */
  rulers: boolean;
  setRulers(on: boolean): void;
  /** Align and distribute go to the frame even with several clips selected. */
  toFrame: boolean;
  setToFrame(on: boolean): void;
  /** Shares of the frame for clips core cannot measure (texts' laid-out blocks), by clip. */
  shares(clips: readonly string[]): Record<string, ContentShare>;
}

/**
 * The viewer's text tool (S4.4). While a text is being edited, the store runs a gesture (each key
 * is previewed, the session commits as one undo step), so other commands are refused until it
 * ends: style edits to the edited text go through `setStyle`, which applies them to the
 * selection inside the session; anything else should `commit()` first.
 */
export interface TextEditingApi {
  /** Whether a text is being edited. */
  readonly active: boolean;
  /** The text clip being edited, or null. */
  readonly clip: string | null;
  /** The selected range [start, end) in UTF-16 code units, or null (a bare caret or no edit). */
  selection(): { start: number; end: number } | null;
  /** Why the selected text clip cannot be edited now, or null when it can. */
  whyNot(): string | null;
  /** Starts editing the selected text clip with all its text selected; why not, or null. */
  start(): string | null;
  /** Ends the edit, keeping it (one undo step when anything changed). */
  commit(): void;
  /** Ends the edit, dropping it (no undo step, the project unchanged). */
  cancel(): void;
  /**
   * Styles the selection, as `text.setStyle` with a range would (`clear` paths first), as a step
   * of the edit's own history; why not, or null.
   */
  setStyle(style: RunStyleValue, clear?: readonly string[]): string | null;
  /** Bold or italic on the selection: off when all of it has it, else on; why not, or null. */
  toggle(which: "bold" | "italic"): string | null;
  /** The edit's own undo and redo (typing, deleting, styling since it started). */
  undo(): boolean;
  redo(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  selectAll(): void;
}

/** The caption editor (S4.6): its selection, search fields and file dialogs. */
export interface CaptionsApi {
  /** Opens the file picker for a subtitle file, imported onto a caption track. */
  importFile(): void;
  /** Opens the export dialog (format, word timing, then where to save). */
  exportFile(): void;
  /** The selected caption page (its clip and words [from, to)) and selected word, if any. */
  selected(): { clip: string; from: number; to: number; word: number | null } | null;
  /** Starts editing the selected page's text in place. */
  edit(): void;
  /** What the search and replace fields hold. */
  search(): { find: string; replace: string };
  /** The page layout fields: characters per line and lines per page. */
  paging(): { maxChars: number; maxLines: number };
  /** The caption clip the style picker shows (S4.8): the selected page's, else the first. */
  styleClip(): string | null;
}

/** A font as the picker chooses it: a family, a style and variable axes' values. */
export interface FontChoice {
  family: string;
  weight: number;
  italic: boolean;
  axes: Readonly<Record<string, number>>;
}

/** The project's fonts (S4.2). */
export interface FontsApi {
  /** Opens the font picker. */
  open(): void;
  /** The font chosen in the picker, if any: what `fonts.add` adds. */
  chosen: FontChoice | null;
  /**
   * Saves a catalogue font's style into the project; why not, or null. `then` (a text taking the
   * font, S4.3) is dispatched in the same undo step and may refuse with a reason.
   */
  add(choice: FontChoice, then?: (face: string) => string | null): Promise<string | null>;
  /** Asks for font files on the computer and adds them to the project. */
  addLocal(): void;
  /** Removes a face from the project; why not, or null. */
  remove(id: string): string | null;
  /** Looks for missing fonts again (after going online, say). */
  retry(): void;
  /** The text engine's font provider over the project's fonts (the viewer's text tool lays text out with it). */
  provider?: FontProvider;
}

/** Speech recognition's windows (S4.7): the models list, download consent, a transcription. */
export interface SpeechUiApi {
  openModels(): void;
  /** Asks before downloading a model (size, licence, source). */
  askDownload(model: string): void;
  /** Starts a download the person agreed to. */
  download(model: string): void;
  cancelDownload(model: string): void;
  removeModel(model: string): Promise<void>;
  /** Opens the transcription window for a media item. */
  transcribe(media: string): void;
  /**
   * Opens the "Generate captions" window (S4.7): for a scope, or for the clips of a media item
   * (the bin's menu).
   */
  generateCaptions(request?: { scope?: "selection" | "range" | "sequence"; media?: string }): void;
}

/** Pack Studio's panel: whether it shows (in the inspector's place). */
export interface StudioApi {
  open: boolean;
  setOpen(on: boolean): void;
}

/** The pack store's windows (S3.8). */
export interface StoreUiApi {
  /** Opens the store, on a pack's page when given. */
  open(pack?: string): void;
  /** Opens the attributions panel. */
  openAttributions(): void;
}

/** The library's LUTs tab: applying a LUT and importing one. */
export interface LutsApi {
  /** Puts the LUT a library key names on `clips` (one undo step); why not, if it could not. */
  apply(
    key: string,
    clips: readonly string[],
  ): Promise<{ ok: true } | { ok: false; message: string }>;
  /** Opens the file picker for a `.cube` file, imported into the project. */
  importFile(): void;
}

export interface Action {
  id: string;
  label: string;
  group: "Project" | "Edit" | "Playback" | "Viewer" | "Timeline" | "Media" | "Layout" | "Help";
  icon?: IconName;
  /** Default keys, such as "Mod+Shift+Z", "Space", "Shift+Delete", ",". */
  keys?: readonly string[];
  /** Only when focus is inside an element matching this selector. */
  scope?: string;
  /** While the action cannot run its key is left to the browser (paste). */
  passThrough?: boolean;
  /** A key held down repeats the action. */
  repeat?: boolean;
  /**
   * Only runs with arguments its button or menu gives (a job, a track, a history step): it takes
   * no keys and is left out of the command palette and the keymap editor.
   */
  needsArgs?: boolean;
  enabled?: (ctx: ActionContext) => boolean;
  /** For toggles: whether it is on. */
  pressed?: (ctx: ActionContext) => boolean;
  /** Why it cannot run now (shown on its button and in the palette while it is disabled). */
  reason?: (ctx: ActionContext) => string | null;
  run: (ctx: ActionContext, args?: Record<string, unknown>) => unknown;
}

/** Groups in the order the shortcuts list, the keymap editor, the palette and the guide show them. */
export const ACTION_GROUPS: readonly Action["group"][] = [
  "Playback",
  "Timeline",
  "Viewer",
  "Edit",
  "Media",
  "Layout",
  "Project",
  "Help",
];

const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

/** Physical keys whose character changes with Shift or the layout: matched by code. */
const CODE_KEYS: Record<string, string> = {
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  BracketLeft: "[",
  BracketRight: "]",
  Equal: "=",
  Minus: "-",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
};

/** The key an event names, as written in `keys`: "Mod+Shift+Z", "Space", "Shift+,". */
export function eventKey(event: KeyboardEvent): string {
  let key = CODE_KEYS[event.code] ?? event.key;
  if (/^Key[A-Z]$/.test(event.code)) key = event.code.slice(3);
  else if (/^Digit\d$/.test(event.code)) key = event.code.slice(5);
  else if (key === " ") key = "Space";
  else if (key.length === 1) key = key.toUpperCase();
  const mod = isMac() ? event.metaKey : event.ctrlKey;
  const parts = [];
  if (mod) parts.push("Mod");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  parts.push(key);
  return parts.join("+");
}

const KEY_NAMES: Record<string, string> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  Delete: "Delete",
  Backspace: "Backspace",
  Escape: "Esc",
};

/** A key written the platform's way: "Ctrl Shift Z" or "⇧⌘Z". */
export function formatKey(key: string): string {
  const parts = key.split("+");
  const main = parts.pop() ?? "";
  const name = KEY_NAMES[main] ?? main;
  if (isMac()) {
    const symbols: Record<string, string> = { Mod: "⌘", Alt: "⌥", Shift: "⇧" };
    const order = ["Alt", "Shift", "Mod"];
    return `${order
      .filter((m) => parts.includes(m))
      .map((m) => symbols[m])
      .join("")}${name}`;
  }
  const words: Record<string, string> = { Mod: "Ctrl", Alt: "Alt", Shift: "Shift" };
  return [...parts.map((m) => words[m] ?? m), name].join(" ");
}

/** The element an event is for; null outside a DOM (tests) or for non-element targets. */
function targetOf(event: KeyboardEvent): Element | null {
  return typeof Element !== "undefined" && event.target instanceof Element ? event.target : null;
}

/** The text tool's field: only actions scoped to it run from it (see `handleKey`). */
export const TEXT_EDITOR = "[data-text-editor]";

/** True when a shortcut must not fire for this event (see the file comment). */
export function ignoredTarget(event: KeyboardEvent): boolean {
  const target = targetOf(event);
  if (!target) return false;
  if (target.closest("input, textarea, select, [contenteditable='true'], [contenteditable='']"))
    return true;
  // A design-system select keeps its keys (letters, Delete) as a native one does; shortcuts
  // with Ctrl, Cmd or Alt still work from it.
  if (target.closest("[role='combobox']") && !event.ctrlKey && !event.metaKey && !event.altKey)
    return true;
  if (target.closest("dialog[open], [role='menu']")) return true;
  if (
    (event.key === " " || event.key === "Enter") &&
    target.closest("button, a[href], summary, [role='button'], [role='menuitem']")
  )
    return true;
  return false;
}

declare global {
  interface Window {
    /** Dev builds only: the editor's actions, for the end-to-end checks. */
    renderlyActions?: Actions;
  }
}

export class Actions {
  private readonly actions = new Map<string, Action>();
  private readonly byKey = new Map<string, Action[]>();
  /** Keys chosen in the keymap (S2.10); actions not in it keep their default keys. */
  private bindings: Readonly<Record<string, readonly string[]>> = {};
  private readonly listeners = new Set<() => void>();
  /** Told the id of every action that runs (the opt-in diagnostics count them). */
  private readonly runListeners = new Set<(id: string) => void>();
  private version = 0;

  constructor(private context: ActionContext) {}

  get ctx(): ActionContext {
    return this.context;
  }

  register(list: readonly Action[]): void {
    for (const action of list) {
      if (this.actions.has(action.id)) throw new Error(`Action ${action.id} is registered twice`);
      // A locale may translate the label (the English one is the action's own).
      this.actions.set(action.id, { ...action, label: actionLabel(action.id, action.label) });
    }
    this.indexKeys();
    this.changed();
  }

  /** Uses a keymap: keys per action id (see keymap.ts). Actions not in it keep their defaults. */
  setBindings(bindings: Readonly<Record<string, readonly string[]>>): void {
    this.bindings = bindings;
    this.indexKeys();
    this.changed();
  }

  /** The keys that run an action now, first one shown on buttons and menus. */
  keysOf(id: string): readonly string[] {
    const action = this.get(id);
    if (action.needsArgs) return [];
    return this.bindings[id] ?? action.keys ?? [];
  }

  private indexKeys(): void {
    this.byKey.clear();
    for (const action of this.actions.values())
      for (const key of new Set(this.keysOf(action.id)))
        this.byKey.set(key, [...(this.byKey.get(key) ?? []), action]);
  }

  /** Adds or replaces parts of the context (a panel attaching itself) and refreshes buttons. */
  attach(parts: Partial<ActionContext>): void {
    this.context = { ...this.context, ...parts };
    this.changed();
  }

  get(id: string): Action {
    const action = this.actions.get(id);
    if (!action) throw new Error(`No action ${id}`);
    return action;
  }

  list(): Action[] {
    return [...this.actions.values()];
  }

  isEnabled(id: string): boolean {
    const action = this.get(id);
    return action.enabled ? action.enabled(this.context) : true;
  }

  /** Why a disabled action cannot run, when it says; null while it is enabled. */
  whyDisabled(id: string): string | null {
    if (this.isEnabled(id)) return null;
    return this.get(id).reason?.(this.context) ?? null;
  }

  isPressed(id: string): boolean | undefined {
    return this.get(id).pressed?.(this.context);
  }

  /** The first key, written for this platform; undefined when there is none. */
  shortcut(id: string): string | undefined {
    const key = this.keysOf(id)[0];
    return key ? formatKey(key) : undefined;
  }

  run(id: string, args?: Record<string, unknown>): boolean {
    if (!this.isEnabled(id)) return false;
    void this.get(id).run(this.context, args);
    for (const listener of this.runListeners) listener(id);
    this.changed();
    return true;
  }

  /** Calls `listener` with the id of each action that runs from now on; returns the way to stop. */
  onRun(listener: (id: string) => void): () => void {
    this.runListeners.add(listener);
    return () => this.runListeners.delete(listener);
  }

  /** Runs the action bound to a key event. Returns true when one ran. */
  handleKey(event: KeyboardEvent): boolean {
    if (event.defaultPrevented) return false;
    const target = targetOf(event);
    // Typing on the viewer (S4.4): only the text tool's own keys, scoped to its field, run.
    const textField = target?.closest(TEXT_EDITOR) ?? null;
    if (!textField && ignoredTarget(event)) return false;
    const candidates = this.byKey.get(eventKey(event));
    if (!candidates) return false;
    if (textField) {
      const own = candidates.find((a) => a.scope && textField.matches(a.scope));
      if (!own) return false;
      event.preventDefault();
      this.run(own.id);
      return true;
    }
    // A scoped action beats a global one when focus is inside its scope.
    const scoped = candidates.find((a) => a.scope && target?.closest(a.scope));
    const action = scoped ?? candidates.find((a) => !a.scope);
    if (!action) return false;
    if (action.passThrough && !this.isEnabled(action.id)) return false;
    if (event.repeat && !action.repeat) {
      event.preventDefault();
      return true;
    }
    event.preventDefault();
    this.run(action.id);
    return true;
  }

  /** Tells buttons to re-read enabled and pressed states. */
  changed(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getVersion(): number {
    return this.version;
  }
}

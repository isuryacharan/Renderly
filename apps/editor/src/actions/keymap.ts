// The keymap: which keys run which action. Every action has default keys in the registry; a preset
// keymap changes some of them, and the person's own changes go on top. The result is kept in this
// browser's localStorage under a versioned key, so it follows the person, not the project.
//
// Two actions clash when they share a key in the same scope (both global, or both scoped to the
// same part of the editor). A scoped key may share a global one: focus decides (see registry.ts).
// The keymap editor refuses to save while anything clashes.

import type { Action } from "./registry";

export const KEYMAP_STORAGE_KEY = "renderly:keymap:v1";

/** Keys per action id: the actions' own defaults, a preset's changes or a person's choice. */
export type KeyBindings = Readonly<Record<string, readonly string[]>>;

export interface KeymapPreset {
  id: string;
  name: string;
  description: string;
  /** Actions whose keys differ from the defaults, with their keys in this preset. */
  keys: KeyBindings;
}

/** What is stored: the chosen preset and the actions the person changed from it. */
export interface KeymapSettings {
  version: 1;
  preset: string;
  /** Action id → keys (an empty list unbinds the action). */
  overrides: KeyBindings;
}

export const KEYMAP_PRESETS: readonly KeymapPreset[] = [
  {
    id: "default",
    name: "Default",
    description: "J, K and L play, S splits, the arrows step through frames and cuts.",
    keys: {},
  },
  {
    id: "left-hand",
    name: "Left hand",
    description:
      "Transport and cutting under the left hand, so the right stays on the mouse: A, S and D play backwards, pause and play; C splits; F selects under the playhead (G shows the viewer full screen); Z and X step frames.",
    keys: {
      "playback.back": ["A"],
      "playback.pause": ["S"],
      "playback.play": ["D"],
      "timeline.split": ["C"],
      "timeline.selectAtPlayhead": ["F"],
      // F selects here, so the full screen viewer moves to G.
      "viewer.fullscreen": ["G"],
      "playback.frameBack": ["Z", "ArrowLeft"],
      "playback.frameForward": ["X", "ArrowRight"],
      "playback.previousCut": ["Alt+Z", "ArrowUp"],
      "playback.nextCut": ["Alt+C", "ArrowDown"],
    },
  },
  {
    id: "compact",
    name: "Compact keyboard",
    description:
      "For keyboards without Home and End: Ctrl (Cmd on a Mac) with Left and Right goes to the start and end, with Up and Down to the previous and next cut.",
    keys: {
      "playback.start": ["Home", "Mod+ArrowLeft"],
      "playback.end": ["End", "Mod+ArrowRight"],
      "playback.previousCut": ["ArrowUp", "Mod+ArrowUp"],
      "playback.nextCut": ["ArrowDown", "Mod+ArrowDown"],
    },
  },
];

export const DEFAULT_KEYMAP: KeymapSettings = { version: 1, preset: "default", overrides: {} };

export function presetById(id: string): KeymapPreset {
  return KEYMAP_PRESETS.find((p) => p.id === id) ?? (KEYMAP_PRESETS[0] as KeymapPreset);
}

const MODIFIERS = ["Mod", "Alt", "Shift"];
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "OS"]);

/**
 * True for a key written the registry's way: modifiers in the order Mod, Alt, Shift, then one key
 * that is not itself a modifier ("Mod+Shift+Z", "Alt+ArrowUp", ",").
 */
export function isKey(key: unknown): key is string {
  if (typeof key !== "string" || key.length === 0 || key.length > 40) return false;
  const parts = key.split("+");
  const main = parts.pop();
  if (!main || MODIFIER_KEYS.has(main) || MODIFIERS.includes(main)) return false;
  let last = -1;
  for (const part of parts) {
    const at = MODIFIERS.indexOf(part);
    if (at <= last) return false;
    last = at;
  }
  return true;
}

/** Keys a page cannot have: the browser keeps them, or they move focus. */
const REFUSED: Record<string, string> = {
  Tab: "Tab moves between controls.",
  "Shift+Tab": "Shift+Tab moves between controls.",
  Escape: "Escape closes dialogs and cancels drags.",
  "Mod+W": "The browser closes the tab with it.",
  "Mod+Shift+W": "The browser closes the window with it.",
  "Mod+T": "The browser opens a tab with it.",
  "Mod+Shift+T": "The browser reopens a tab with it.",
  "Mod+N": "The browser opens a window with it.",
  "Mod+Shift+N": "The browser opens a private window with it.",
  "Mod+Q": "The browser quits with it.",
};

/** Why a key cannot be chosen, or null when it can. */
export function refusedKey(key: string): string | null {
  if (!isKey(key)) return "That is not a key the editor can use.";
  return REFUSED[key] ?? null;
}

/** True when a key press is only a modifier going down (waiting for the real key). */
export const isModifierPress = (key: string) => MODIFIER_KEYS.has(key);

/** The keys every action gets from a preset and a person's overrides (defaults otherwise). */
export function resolveKeymap(actions: readonly Action[], settings: KeymapSettings): KeyBindings {
  const preset = presetById(settings.preset);
  const out: Record<string, readonly string[]> = {};
  for (const action of actions) {
    if (action.needsArgs) continue;
    out[action.id] = settings.overrides[action.id] ?? preset.keys[action.id] ?? action.keys ?? [];
  }
  return out;
}

/** An action's keys in a preset, before the person's changes. */
export function presetKeys(action: Action, presetId: string): readonly string[] {
  return presetById(presetId).keys[action.id] ?? action.keys ?? [];
}

export interface KeyConflict {
  key: string;
  /** The scope both share; undefined for global keys. */
  scope: string | undefined;
  /** The actions bound to it, in registry order. */
  ids: string[];
}

/** Every key bound to more than one action in the same scope. */
export function findConflicts(actions: readonly Action[], bindings: KeyBindings): KeyConflict[] {
  const byKey = new Map<string, KeyConflict>();
  for (const action of actions) {
    for (const key of new Set(bindings[action.id] ?? [])) {
      const slot = `${action.scope ?? ""}\u0000${key}`;
      const entry = byKey.get(slot) ?? { key, scope: action.scope, ids: [] };
      entry.ids.push(action.id);
      byKey.set(slot, entry);
    }
  }
  return [...byKey.values()].filter((c) => c.ids.length > 1);
}

/**
 * Reads stored settings, keeping only what is valid: an unknown preset becomes the default, and
 * overrides that are not lists of keys are dropped. Unknown action ids are kept (an action may
 * come back in a later version) and ignored while resolving. Anything else gives the default.
 */
export function parseKeymapSettings(raw: unknown): KeymapSettings {
  if (typeof raw !== "object" || raw === null) return DEFAULT_KEYMAP;
  const value = raw as { version?: unknown; preset?: unknown; overrides?: unknown };
  if (value.version !== 1) return DEFAULT_KEYMAP;
  const preset =
    typeof value.preset === "string" && KEYMAP_PRESETS.some((p) => p.id === value.preset)
      ? value.preset
      : "default";
  const overrides: Record<string, string[]> = {};
  if (typeof value.overrides === "object" && value.overrides !== null)
    for (const [id, keys] of Object.entries(value.overrides as Record<string, unknown>))
      if (Array.isArray(keys) && keys.every(isKey)) overrides[id] = [...new Set(keys)];
  return { version: 1, preset, overrides };
}

/**
 * The overrides for a set of chosen keys: only the actions whose keys differ from the preset, so
 * a later change to a default reaches everyone who did not change that action.
 */
export function overridesFor(
  actions: readonly Action[],
  presetId: string,
  bindings: KeyBindings,
): KeyBindings {
  const out: Record<string, readonly string[]> = {};
  for (const action of actions) {
    const keys = bindings[action.id];
    if (!keys || action.needsArgs) continue;
    if (!sameKeys(keys, presetKeys(action, presetId))) out[action.id] = keys;
  }
  return out;
}

export const sameKeys = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((k, i) => k === b[i]);

/** The person's keymap in this browser, shared by its tabs (a change in one reaches the others). */
export class KeymapStore {
  private settings: KeymapSettings;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly storage: Storage | null = safeStorage()) {
    this.settings = this.read();
  }

  get(): KeymapSettings {
    return this.settings;
  }

  /** Saves new settings. Returns false when they could not be stored (they still apply here). */
  set(settings: KeymapSettings): boolean {
    this.settings = parseKeymapSettings(settings);
    let stored = true;
    try {
      this.storage?.setItem(KEYMAP_STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      stored = false;
    }
    this.emit();
    return stored;
  }

  /** Re-reads the stored settings (another tab saved). */
  reload(): void {
    this.settings = this.read();
    this.emit();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private read(): KeymapSettings {
    try {
      return parseKeymapSettings(JSON.parse(this.storage?.getItem(KEYMAP_STORAGE_KEY) ?? "null"));
    } catch {
      return DEFAULT_KEYMAP;
    }
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

// Mouse wheel modifiers (spec §9.10, "configurable modifiers"): which modifier held with the wheel
// zooms the timeline and which scrolls its tracks. Kept in this browser's localStorage under a
// versioned key, like the keymap, so it follows the person, not the project. A trackpad pinch
// always zooms, whatever is chosen (see `wheelIntent`).

import {
  DEFAULT_WHEEL_MODIFIERS,
  modifiersOverlap,
  type WheelModifier,
  type WheelModifiers,
} from "./geometry";

export const WHEEL_STORAGE_KEY = "renderly:wheel:v1";

/** What is stored. */
export interface WheelSettings extends WheelModifiers {
  version: 1;
}

export const DEFAULT_WHEEL: WheelSettings = { version: 1, ...DEFAULT_WHEEL_MODIFIERS };

/** The choices offered for zooming, in menu order. */
export const ZOOM_MODIFIERS: readonly WheelModifier[] = ["mod-alt", "mod", "alt", "shift"];
/** The choices offered for scrolling the tracks, in menu order. */
export const TRACK_MODIFIERS: readonly WheelSettings["tracks"][] = ["shift", "alt", "mod"];

/** The tracks choices that do not clash with a zoom choice. */
export const trackChoices = (zoom: WheelModifier) =>
  TRACK_MODIFIERS.filter((m) => !modifiersOverlap(zoom, m));

/**
 * The settings with the tracks modifier moved off the zoom one when they share a key (the first
 * free choice), so both can always be used.
 */
export function withZoom(settings: WheelSettings, zoom: WheelModifier): WheelSettings {
  const free = trackChoices(zoom);
  const tracks = free.includes(settings.tracks)
    ? settings.tracks
    : (free[0] ?? DEFAULT_WHEEL.tracks);
  return { ...settings, zoom, tracks };
}

/** Reads stored settings: anything unknown, or two choices sharing a modifier, gives the default. */
export function parseWheelSettings(raw: unknown): WheelSettings {
  if (typeof raw !== "object" || raw === null) return DEFAULT_WHEEL;
  const value = raw as { version?: unknown; zoom?: unknown; tracks?: unknown };
  if (value.version !== 1) return DEFAULT_WHEEL;
  const zoom = ZOOM_MODIFIERS.find((m) => m === value.zoom);
  const tracks = TRACK_MODIFIERS.find((m) => m === value.tracks);
  if (!zoom || !tracks || modifiersOverlap(zoom, tracks)) return DEFAULT_WHEEL;
  return { version: 1, zoom, tracks };
}

/** The person's wheel modifiers in this browser, shared by its tabs. */
export class WheelStore {
  private settings: WheelSettings;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly storage: Storage | null = safeStorage()) {
    this.settings = this.read();
  }

  get(): WheelSettings {
    return this.settings;
  }

  /** Saves new settings. Returns false when they could not be stored (they still apply here). */
  set(settings: WheelSettings): boolean {
    this.settings = parseWheelSettings(settings);
    let stored = true;
    try {
      this.storage?.setItem(WHEEL_STORAGE_KEY, JSON.stringify(this.settings));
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

  private read(): WheelSettings {
    try {
      return parseWheelSettings(JSON.parse(this.storage?.getItem(WHEEL_STORAGE_KEY) ?? "null"));
    } catch {
      return DEFAULT_WHEEL;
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

let shared: WheelStore | null = null;

/** This page's wheel settings: the timeline reads them, the keymap dialog changes them. */
export function wheelStore(): WheelStore {
  shared ??= new WheelStore();
  return shared;
}

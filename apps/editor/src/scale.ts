// Interface scale (decision 0025): 90 % to 150 % of the whole interface (text, controls,
// spacing, panels), kept in this browser's localStorage. It is CSS `zoom` on the root element, so
// every token, style and panel size scales together; canvases size their backing store from their
// zoom and map pointers through it (`cssZoom`, `localPoint` in @renderly/ui/react).

import { useSyncExternalStore } from "react";

export const SCALES = [0.9, 1, 1.1, 1.25, 1.5] as const;
export type UiScale = (typeof SCALES)[number];
export const DEFAULT_SCALE: UiScale = 1;
export const SCALE_KEY = "renderly:ui-scale:v1";

export interface ScaleSettings {
  version: 1;
  scale: UiScale;
}

/** The stored setting from its text: anything broken, unknown or out of the list is 100 %. */
export function parseScale(text: string | null | undefined): UiScale {
  if (!text) return DEFAULT_SCALE;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return DEFAULT_SCALE;
  }
  if (typeof raw !== "object" || raw === null) return DEFAULT_SCALE;
  const { version, scale } = raw as Record<string, unknown>;
  if (version !== 1) return DEFAULT_SCALE;
  return SCALES.find((s) => s === scale) ?? DEFAULT_SCALE;
}

export function serializeScale(scale: UiScale): string {
  const settings: ScaleSettings = { version: 1, scale };
  return JSON.stringify(settings);
}

/** "125%" */
export function scaleLabel(scale: UiScale): string {
  return `${Math.round(scale * 100)}%`;
}

/** Standardised CSS zoom (Chromium 128+, Firefox 126+) reports itself through `currentCSSZoom`. */
export function scaleSupported(): boolean {
  return typeof Element !== "undefined" && "currentCSSZoom" in Element.prototype;
}

let current: UiScale = DEFAULT_SCALE;
const listeners = new Set<() => void>();

export function uiScale(): UiScale {
  return current;
}

export function savedScale(): UiScale {
  try {
    return parseScale(localStorage.getItem(SCALE_KEY));
  } catch {
    return DEFAULT_SCALE;
  }
}

/**
 * Puts a scale on screen: `zoom` on the root and `--ui-scale` for the few styles in viewport
 * units (which zoom multiplies). A browser without standardised zoom stays at 100 %.
 */
export function applyScale(scale: UiScale, { save = true } = {}): void {
  const next = scaleSupported() ? scale : DEFAULT_SCALE;
  const root = document.documentElement;
  if (next === 1) {
    root.style.removeProperty("zoom");
    root.style.removeProperty("--ui-scale");
  } else {
    root.style.setProperty("zoom", String(next));
    root.style.setProperty("--ui-scale", String(next));
  }
  if (save) {
    try {
      localStorage.setItem(SCALE_KEY, serializeScale(scale));
    } catch {
      // private mode: the choice lasts for this page only
    }
  }
  if (next === current) return;
  current = next;
  for (const listener of [...listeners]) listener();
}

/** Calls `listener` after the scale changes. Returns a function that stops it. */
export function onScaleChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Another tab's change arrives through the `storage` event. */
export function followOtherTabs(): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === SCALE_KEY) applyScale(parseScale(event.newValue), { save: false });
  };
  addEventListener("storage", onStorage);
  return () => removeEventListener("storage", onStorage);
}

/** The scale on screen, for components that draw canvases: they render again when it changes. */
export function useUiScale(): UiScale {
  return useSyncExternalStore(onScaleChange, uiScale);
}

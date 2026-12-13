// The inspector's tabs: which groups of sections a selection has, and the tab chosen last (a
// setting of this browser, not part of the project).

/** The inspector's tabs, each a group of sections. */
export type InspectorTab =
  | "captions"
  | "text"
  | "generator"
  | "shape"
  | "video"
  | "animation"
  | "colour"
  | "effects"
  | "transition"
  | "audio"
  | "speed";

export const INSPECTOR_TABS: readonly InspectorTab[] = [
  "captions",
  "text",
  "generator",
  "shape",
  "video",
  "animation",
  "colour",
  "effects",
  "transition",
  "audio",
  "speed",
];

export const TAB_KEY = "renderly:inspector-tab:v1";

/** How many of each kind of clip are selected. */
export interface SelectionCounts {
  /** Clips on picture tracks with a picture of their own. */
  pictures: number;
  /** Adjustment layers. */
  adjustments: number;
  /** Everything on picture tracks: pictures and adjustment layers. */
  clips: number;
  /** Clips that play media or a compound's sequence (speed applies). */
  timed: number;
  /** Clips with sound. */
  sounding: number;
  /** Text clips (S4.3); they also count as pictures and clips. */
  texts?: number;
  /** Generator clips (S12.1): counted as pictures and clips; their own tab, no transition. */
  generators?: number;
  /** Shape clips (S10.3); they also count as pictures and clips. */
  shapes?: number;
  /** Caption clips: counted apart from everything else. */
  captions?: number;
  /** Nulls (S7.3): counted as pictures and clips, but they have only a transform. */
  nulls?: number;
  /** Compound clips (S7.2): counted as pictures and clips, but they take no transition. */
  compounds?: number;
  /** Cameras (S7.4): counted in clips only. */
  cameras?: number;
}

/**
 * The tabs a selection has, in order: Video (transform, blending, crop, key and mask, or an
 * adjustment layer's amount), Colour and Effects for picture clips and adjustment layers,
 * Transition for picture clips, Audio for clips with sound, Speed for clips that play media.
 * Text clips (S4.3) put their Text tab first; they have Video (transform, blending, mask),
 * Animation (their in, out and loop animations) and Effects, but no Colour or Transition.
 * Shape clips (S10.3) put their Shape tab first, and have the tabs a text has.
 * Caption clips have their Captions tab (their look over their caption style) before all.
 * Compound clips (S7.2) have the picture tabs without Transition, and Audio when something inside
 * sounds.
 * Generator clips (S12.1) put their Generator tab first and have the picture tabs without
 * Transition.
 * Nulls (S7.3) have Video (their transform) and Animation only, and so do cameras (S7.4: their
 * viewfinder and camera moves).
 */
export function inspectorTabs(counts: SelectionCounts): InspectorTab[] {
  const tabs: InspectorTab[] = [];
  const texts = counts.texts ?? 0;
  const shapes = counts.shapes ?? 0;
  const nulls = counts.nulls ?? 0;
  const compounds = counts.compounds ?? 0;
  const generators = counts.generators ?? 0;
  const cameras = counts.cameras ?? 0;
  if ((counts.captions ?? 0) > 0) tabs.push("captions");
  if (texts > 0) tabs.push("text");
  if (generators > 0) tabs.push("generator");
  if (shapes > 0) tabs.push("shape");
  if (counts.pictures > 0 || counts.adjustments > 0 || cameras > 0) tabs.push("video");
  // Animation presets (S3.10) move a picture, or a camera.
  if (counts.pictures > 0 || cameras > 0) tabs.push("animation");
  if (counts.clips > texts + shapes + nulls + cameras) tabs.push("colour");
  if (counts.clips > nulls + cameras) tabs.push("effects");
  if (counts.pictures > texts + shapes + nulls + compounds + generators) tabs.push("transition");
  if (counts.sounding > 0) tabs.push("audio");
  if (counts.timed > 0) tabs.push("speed");
  return tabs;
}

/** The tab to show: the one chosen last while the selection has it, else the first. */
export function shownTab(tabs: readonly InspectorTab[], wanted: InspectorTab): InspectorTab {
  return tabs.includes(wanted) ? wanted : (tabs[0] ?? "video");
}

/** The tab chosen last in this browser; "video" when none is stored or storage is off. */
export function storedTab(storage: Pick<Storage, "getItem"> | undefined = globalStorage()) {
  try {
    const stored = storage?.getItem(TAB_KEY);
    if (stored && (INSPECTOR_TABS as readonly string[]).includes(stored))
      return stored as InspectorTab;
  } catch {
    // Storage may be unavailable (a private window); the first tab shows.
  }
  return "video";
}

export function rememberTab(
  tab: InspectorTab,
  storage: Pick<Storage, "setItem"> | undefined = globalStorage(),
): void {
  try {
    storage?.setItem(TAB_KEY, tab);
  } catch {
    // Not remembered: nothing else depends on it.
  }
}

function globalStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

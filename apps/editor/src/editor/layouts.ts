// Panel layouts (S2.10): the sizes of the library, inspector and timeline and whether the library
// and inspector are shown, and the scopes panel (S6.4: its width and whether it shows). Four presets (Edit, Colour, Vertical, Captions) and layouts the person saves by
// name, kept in this browser's localStorage with the current layout. The viewer always fills what
// is left, and the timeline is always shown (its actions work even while it is small).

export interface PanelLayout {
  /** Library width, inspector width and timeline height, in CSS pixels. */
  library: number;
  inspector: number;
  timeline: number;
  showLibrary: boolean;
  showInspector: boolean;
  /** The scopes panel (S6.4), left of the viewer: its width in CSS pixels, and whether it shows. */
  scopes: number;
  showScopes: boolean;
}

export const LIMITS = {
  library: [160, 640],
  inspector: [200, 640],
  timeline: [120, 720],
  scopes: [200, 640],
} as const;

/** Scopes as stored layouts from before S6.4 have them: hidden, at the default width. */
const NO_SCOPES = { scopes: 320, showScopes: false } as const;

export const LAYOUT_PRESETS = {
  /** Cutting: everything at hand. */
  edit: {
    library: 280,
    inspector: 320,
    timeline: 280,
    showLibrary: true,
    showInspector: true,
    ...NO_SCOPES,
  },
  /**
   * Grading: no library, the scopes beside the viewer (S6.4), a wide inspector for the colour
   * controls, a big viewer.
   */
  colour: {
    library: 280,
    inspector: 440,
    timeline: 200,
    showLibrary: false,
    showInspector: true,
    scopes: 320,
    showScopes: true,
  },
  /**
   * Vertical video (9:16): a tall, narrow picture, so the viewer gets height (a short timeline)
   * and the side panels take the width it does not need.
   */
  vertical: {
    library: 360,
    inspector: 400,
    timeline: 160,
    showLibrary: true,
    showInspector: true,
    ...NO_SCOPES,
  },
  /**
   * Caption work: a wide library for the caption editor (the layout action also shows its
   * Captions tab), no inspector so the viewer is large, and a medium timeline to see the words
   * against the clips.
   */
  captions: {
    library: 400,
    inspector: 320,
    timeline: 240,
    showLibrary: true,
    showInspector: false,
    ...NO_SCOPES,
  },
} as const satisfies Record<string, PanelLayout>;

export type LayoutPresetId = keyof typeof LAYOUT_PRESETS;
export const PRESET_NAMES: Record<LayoutPresetId, string> = {
  edit: "Edit",
  colour: "Colour",
  vertical: "Vertical",
  captions: "Captions",
};

export interface SavedLayout {
  name: string;
  layout: PanelLayout;
}

export interface LayoutSettings {
  version: 2;
  current: PanelLayout;
  saved: SavedLayout[];
}

/** Version 1 kept only the three sizes, under its own key. */
export const LAYOUT_KEY_V1 = "renderly:layout:v1";
export const LAYOUT_KEY = "renderly:layout:v2";
export const MAX_SAVED = 20;
export const MAX_NAME = 40;

const clamp = (n: number, [min, max]: readonly [number, number]) =>
  Math.round(Math.min(max, Math.max(min, n)));

/** A layout from stored data: missing or broken fields take the Edit preset's, sizes are clamped. */
export function parseLayout(raw: unknown): PanelLayout {
  const value = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const base = LAYOUT_PRESETS.edit;
  const size = (key: "library" | "inspector" | "timeline" | "scopes") => {
    const n = value[key];
    return typeof n === "number" && Number.isFinite(n) ? clamp(n, LIMITS[key]) : base[key];
  };
  const flag = (key: "showLibrary" | "showInspector" | "showScopes") =>
    typeof value[key] === "boolean" ? value[key] : base[key];
  return {
    library: size("library"),
    inspector: size("inspector"),
    timeline: size("timeline"),
    showLibrary: flag("showLibrary"),
    showInspector: flag("showInspector"),
    scopes: size("scopes"),
    showScopes: flag("showScopes"),
  };
}

/**
 * Stored settings, from version 2 if there is one, else upgraded from version 1 (its sizes become
 * the current layout, with both panels shown), else the Edit preset.
 */
export function parseLayoutSettings(v2: unknown, v1: unknown = null): LayoutSettings {
  if (typeof v2 === "object" && v2 !== null && (v2 as { version?: unknown }).version === 2) {
    const value = v2 as { current?: unknown; saved?: unknown };
    const saved: SavedLayout[] = [];
    if (Array.isArray(value.saved))
      for (const entry of value.saved as unknown[]) {
        const name = (entry as { name?: unknown } | null)?.name;
        if (typeof name !== "string") continue;
        const clean = cleanName(name);
        if (!clean || saved.some((s) => s.name === clean)) continue;
        saved.push({ name: clean, layout: parseLayout((entry as { layout?: unknown }).layout) });
        if (saved.length === MAX_SAVED) break;
      }
    return { version: 2, current: parseLayout(value.current), saved };
  }
  return upgradeV1(v1);
}

/** Version 1 → 2: the three sizes, both panels shown. */
export function upgradeV1(v1: unknown): LayoutSettings {
  const current = parseLayout(
    typeof v1 === "object" && v1 !== null ? { ...(v1 as object), showLibrary: true } : null,
  );
  return { version: 2, current: { ...current, showInspector: true }, saved: [] };
}

/** A name as saved: trimmed, inner spaces collapsed, at most MAX_NAME characters. */
export const cleanName = (name: string) => name.trim().replace(/\s+/g, " ").slice(0, MAX_NAME);

export const sameLayout = (a: PanelLayout, b: PanelLayout) =>
  a.library === b.library &&
  a.inspector === b.inspector &&
  a.timeline === b.timeline &&
  a.showLibrary === b.showLibrary &&
  a.showInspector === b.showInspector &&
  a.scopes === b.scopes &&
  a.showScopes === b.showScopes;

/** The current layout and the saved ones, persisted on every change. */
export class LayoutStore {
  private settings: LayoutSettings;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly storage: Storage | null = safeStorage()) {
    this.settings = this.read();
  }

  get current(): PanelLayout {
    return this.settings.current;
  }

  get saved(): readonly SavedLayout[] {
    return this.settings.saved;
  }

  /** Changes the current layout (a splitter drag, a panel shown or hidden). */
  set(parts: Partial<PanelLayout>): void {
    this.update({ current: parseLayout({ ...this.settings.current, ...parts }) });
  }

  applyPreset(id: LayoutPresetId): void {
    this.update({ current: { ...LAYOUT_PRESETS[id] } });
  }

  applySaved(name: string): boolean {
    const entry = this.settings.saved.find((s) => s.name === name);
    if (entry) this.update({ current: { ...entry.layout } });
    return entry !== undefined;
  }

  /** The preset the current layout is, if it is one. */
  matching(): LayoutPresetId | null {
    for (const id of Object.keys(LAYOUT_PRESETS) as LayoutPresetId[])
      if (sameLayout(LAYOUT_PRESETS[id], this.settings.current)) return id;
    return null;
  }

  /**
   * Saves the current layout under a name; a layout already saved under it is replaced. Refuses
   * an empty name and a twenty-first layout.
   */
  save(name: string): { ok: true } | { ok: false; reason: string } {
    const clean = cleanName(name);
    if (!clean) return { ok: false, reason: "Give the layout a name." };
    const others = this.settings.saved.filter((s) => s.name !== clean);
    if (others.length >= MAX_SAVED)
      return {
        ok: false,
        reason: `There are already ${MAX_SAVED} saved layouts. Delete one first.`,
      };
    this.update({ saved: [...others, { name: clean, layout: { ...this.settings.current } }] });
    return { ok: true };
  }

  remove(name: string): void {
    this.update({ saved: this.settings.saved.filter((s) => s.name !== name) });
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private update(parts: Partial<LayoutSettings>): void {
    this.settings = { ...this.settings, ...parts };
    try {
      this.storage?.setItem(LAYOUT_KEY, JSON.stringify(this.settings));
    } catch {
      // private mode or full: the layout lasts for this page only
    }
    for (const listener of this.listeners) listener();
  }

  private read(): LayoutSettings {
    const parse = (key: string): unknown => {
      try {
        return JSON.parse(this.storage?.getItem(key) ?? "null");
      } catch {
        return null;
      }
    };
    return parseLayoutSettings(parse(LAYOUT_KEY), parse(LAYOUT_KEY_V1));
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

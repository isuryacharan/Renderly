// Font settings (S4.2): where font files come from, and the picker's favourites and recents. This
// browser's own, kept in localStorage; every read and write is wrapped, so blocked storage only
// means they are not kept.
//
// The source is one setting: the catalogue's own servers (Google), or the Renderly mirror. The
// mirror has no address yet (hosting is the owner's open question 2), so a build has none unless
// it is given one at build time with `VITE_RENDERLY_FONT_MIRROR`; development builds also take
// `?font-mirror=<url>` on the page, so the browser checks can serve one themselves. Without a
// mirror address the setting stays on Google.

import type { FontSource } from "@renderly/fonts";

const KEY = "renderly:fonts:v1";
/** Families kept in the recent list, newest first. */
export const RECENT_FONTS = 16;

interface Stored {
  version: 1;
  source: "google" | "mirror";
  favourites: string[];
  recent: string[];
}

/** The mirror's base URL (ending in "/"), or null when this build has none. */
export function mirrorBaseUrl(): string | null {
  const fromPage =
    import.meta.env.DEV && typeof location !== "undefined"
      ? new URLSearchParams(location.search).get("font-mirror")
      : null;
  const configured =
    fromPage || (import.meta.env["VITE_RENDERLY_FONT_MIRROR"] as string | undefined);
  if (!configured) return null;
  try {
    const url = new URL(configured, typeof location !== "undefined" ? location.href : undefined);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    return url.href;
  } catch {
    return null;
  }
}

function read(): Stored {
  const empty: Stored = { version: 1, source: "google", favourites: [], recent: [] };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<Stored>;
    const list = (v: unknown) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    return {
      version: 1,
      source: parsed.source === "mirror" ? "mirror" : "google",
      favourites: list(parsed.favourites),
      recent: list(parsed.recent).slice(0, RECENT_FONTS),
    };
  } catch {
    return empty;
  }
}

class FontSettings {
  private state = read();
  private readonly listeners = new Set<() => void>();
  private version = 0;

  constructor() {
    try {
      addEventListener("storage", (event) => {
        if (event.key !== KEY) return;
        this.state = read();
        this.changed();
      });
    } catch {
      // No window (tests): nothing to follow.
    }
  }

  /** The chosen source; the mirror only when this build has its address. */
  source(): FontSource {
    const base = mirrorBaseUrl();
    return this.state.source === "mirror" && base ? { kind: "mirror", base } : { kind: "google" };
  }

  setSource(kind: "google" | "mirror"): void {
    this.state = { ...this.state, source: kind };
    this.save();
  }

  isFavourite(family: string): boolean {
    return this.state.favourites.includes(family);
  }

  favourites(): readonly string[] {
    return this.state.favourites;
  }

  recent(): readonly string[] {
    return this.state.recent;
  }

  toggleFavourite(family: string): void {
    const on = this.isFavourite(family);
    this.state = {
      ...this.state,
      favourites: on
        ? this.state.favourites.filter((f) => f !== family)
        : [...this.state.favourites, family],
    };
    this.save();
  }

  /** A family was chosen: it moves to the front of the recent list. */
  used(family: string): void {
    this.state = {
      ...this.state,
      recent: [family, ...this.state.recent.filter((f) => f !== family)].slice(0, RECENT_FONTS),
    };
    this.save();
  }

  /** Changes whenever a setting does (for `useSyncExternalStore`). */
  revision(): number {
    return this.version;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private save(): void {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.state));
    } catch {
      // Not kept; the change still applies in this tab.
    }
    this.changed();
  }

  private changed(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }
}

export const fontSettings = new FontSettings();

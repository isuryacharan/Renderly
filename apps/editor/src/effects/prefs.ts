// The library's favourites and recents (S3.4): this browser's own, kept in localStorage. Every read
// and write is wrapped, so a private window or blocked storage only means they are not kept.

const KEY = "renderly:library:v1";
/** Items kept in the recent list, newest first. */
export const RECENT_LIMIT = 24;

interface Stored {
  version: 1;
  favourites: string[];
  recent: string[];
}

function read(): Stored {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { version: 1, favourites: [], recent: [] };
    const parsed = JSON.parse(raw) as Partial<Stored>;
    const list = (v: unknown) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    return {
      version: 1,
      favourites: list(parsed.favourites),
      recent: list(parsed.recent).slice(0, RECENT_LIMIT),
    };
  } catch {
    return { version: 1, favourites: [], recent: [] };
  }
}

class LibraryPrefs {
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

  isFavourite(key: string): boolean {
    return this.state.favourites.includes(key);
  }

  favourites(): readonly string[] {
    return this.state.favourites;
  }

  /** Recently applied items, newest first. */
  recent(): readonly string[] {
    return this.state.recent;
  }

  toggleFavourite(key: string): void {
    const on = this.isFavourite(key);
    this.state = {
      ...this.state,
      favourites: on
        ? this.state.favourites.filter((k) => k !== key)
        : [...this.state.favourites, key],
    };
    this.save();
  }

  /** An item was applied: it moves to the front of the recent list. */
  used(key: string): void {
    this.state = {
      ...this.state,
      recent: [key, ...this.state.recent.filter((k) => k !== key)].slice(0, RECENT_LIMIT),
    };
    this.save();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get revision(): number {
    return this.version;
  }

  private save(): void {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.state));
    } catch {
      // Not kept: the lists still work for this page.
    }
    this.changed();
  }

  private changed(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }
}

export const libraryPrefs = new LibraryPrefs();

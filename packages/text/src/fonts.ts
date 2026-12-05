// The font input of the text engine. `FontKey` and `FontProvider` are defined here, once: the font
// loader (@renderly/fonts) implements `FontProvider` and re-exports both. The engine asks for the
// sfnt bytes of a key and shapes and draws with them.

/** A font as text asks for it: a family in a weight and slant, and variable axes' values. */
export interface FontKey {
  family: string;
  weight: number;
  italic: boolean;
  axes?: Readonly<Record<string, number>>;
  /**
   * One file of a face that comes split by script (the catalogue serves a file per subset:
   * "latin", "latin-ext", "arabic"…); absent, the face's main file. The files of one face share
   * everything else, and the layout tries them one after another (`FallbackChain.siblings`).
   */
  subset?: string;
}

/** Gives the text engine sfnt bytes (TTF/OTF, never WOFF) for a key, or null when it has none. */
export interface FontProvider {
  load(key: FontKey): Promise<Uint8Array | null>;
}

/**
 * Where to look for a character the requested font does not have. Lists are tried in order:
 * first the requested font, then `byScript[script]` (ISO 15924 code, e.g. "Arab"), then
 * `common`. Clusters that should show as emoji try `emoji` first.
 */
export interface FallbackChain {
  byScript: Readonly<Record<string, readonly FontKey[]>>;
  common: readonly FontKey[];
  emoji: readonly FontKey[];
  /** The other files of a key's face (split by script), tried right after the key itself. */
  siblings?: (key: FontKey) => readonly FontKey[];
}

const regular = (family: string): FontKey => ({ family, weight: 400, italic: false });

/** The Noto families per script, as the Google Fonts catalogue names them. */
export const NOTO_FALLBACK: FallbackChain = {
  byScript: {
    Latn: [regular("Noto Sans")],
    Grek: [regular("Noto Sans")],
    Cyrl: [regular("Noto Sans")],
    Arab: [regular("Noto Sans Arabic")],
    Hebr: [regular("Noto Sans Hebrew")],
    Deva: [regular("Noto Sans Devanagari")],
    Taml: [regular("Noto Sans Tamil")],
    Thai: [regular("Noto Sans Thai")],
    Hani: [regular("Noto Sans JP")],
    Hira: [regular("Noto Sans JP")],
    Kana: [regular("Noto Sans JP")],
    Hang: [regular("Noto Sans KR")],
  },
  common: [regular("Noto Sans"), regular("Noto Sans JP")],
  emoji: [regular("Noto Color Emoji")],
};

/** A stable string for a key, used as a cache and atlas key. */
export function fontKeyId(key: FontKey): string {
  const axes = key.axes
    ? Object.keys(key.axes)
        .sort()
        .map((tag) => `${tag}=${(key.axes as Readonly<Record<string, number>>)[tag]}`)
        .join(",")
    : "";
  const subset = key.subset ? `|${key.subset}` : "";
  return `${key.family}|${key.weight}|${key.italic ? "i" : "n"}|${axes}${subset}`;
}

/** The fonts to try for a script, the requested font first, without repeats. */
export function fallbackFor(
  requested: FontKey,
  script: string,
  chain: FallbackChain,
  emoji: boolean,
): FontKey[] {
  const out: FontKey[] = [];
  const seen = new Set<string>();
  const one = (key: FontKey) => {
    const id = fontKeyId(key);
    if (seen.has(id)) return;
    seen.add(id);
    out.push(key);
  };
  const add = (key: FontKey) => {
    one(key);
    for (const sibling of chain.siblings?.(key) ?? []) one(sibling);
  };
  if (emoji) chain.emoji.forEach(add);
  add(requested);
  (chain.byScript[script] ?? []).forEach(add);
  chain.common.forEach(add);
  if (!emoji) chain.emoji.forEach(add);
  return out;
}

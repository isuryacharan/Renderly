// The font catalogue snapshot (S4.2): every family of the Google Fonts catalogue with its styles,
// variable axes, subsets (scripts), category, popularity and licence, built by
// scripts/make-font-catalogue.mjs into catalogue/google-fonts.json. The file is compact (one row
// per family, indexes into shared lists); `parseCatalogue` turns it into plain objects once.

/** A variable axis of a family: its tag (`wght`, `wdth`, `opsz`, …) and range. */
export interface CatalogueAxis {
  tag: string;
  min: number;
  max: number;
  default: number;
}

export interface CatalogueFamily {
  family: string;
  /** "Sans Serif", "Serif", "Display", "Handwriting" or "Monospace". */
  category: string;
  /** Rank in the catalogue's popularity order: 1 is the most used. */
  popularity: number;
  /** SPDX id: OFL-1.1, Apache-2.0 or UFL-1.0. */
  licence: string;
  /** Subsets (scripts) the family covers, e.g. "latin", "arabic", "devanagari". */
  subsets: string[];
  /** The subset of the family's own script: "arabic" for an Arabic family, else usually "latin". */
  primarySubset: string;
  /** Weights with an upright style, ascending. */
  weights: number[];
  /** Weights with an italic style, ascending (empty when there is no italic). */
  italicWeights: number[];
  /** Variable axes; empty for a family of static fonts. */
  axes: CatalogueAxis[];
}

export interface FontCatalogue {
  /** The day the snapshot was made (YYYY-MM-DD). */
  generated: string;
  families: readonly CatalogueFamily[];
  categories: readonly string[];
  subsets: readonly string[];
  /** Display names of registered axes by tag ("wght" → "Weight"). */
  axisNames: Readonly<Record<string, string>>;
  /** A family by name, case ignored. */
  find(family: string): CatalogueFamily | undefined;
}

type Row = [string, number, number, number, number[], number, string, string, (string | number)[]];

const weightsOf = (digits: string) =>
  [...digits].map((d) => (d === "X" ? 1000 : Number(d) * 100)).filter((w) => w > 0);

/** Reads the snapshot's JSON; throws with a reason when it is not one. */
export function parseCatalogue(json: unknown): FontCatalogue {
  const doc = json as {
    format?: unknown;
    version?: unknown;
    generated?: unknown;
    categories?: unknown;
    subsets?: unknown;
    licences?: unknown;
    axisNames?: unknown;
    families?: unknown;
  };
  if (doc?.format !== "renderly-font-catalogue") throw new Error("not a font catalogue");
  if (doc.version !== 1) throw new Error(`font catalogue version ${String(doc.version)}`);
  const categories = doc.categories as string[];
  const subsets = doc.subsets as string[];
  const licences = doc.licences as string[];
  if (![categories, subsets, licences, doc.families].every(Array.isArray))
    throw new Error("font catalogue lists are missing");
  const families = (doc.families as Row[]).map((row, i): CatalogueFamily => {
    if (!Array.isArray(row) || row.length !== 9 || typeof row[0] !== "string")
      throw new Error(`font catalogue row ${i} is malformed`);
    const [family, category, popularity, licence, own, primary, upright, italic, axes] = row;
    const flat = axes ?? [];
    const axisList: CatalogueAxis[] = [];
    for (let a = 0; a + 3 < flat.length; a += 4)
      axisList.push({
        tag: String(flat[a]),
        min: Number(flat[a + 1]),
        max: Number(flat[a + 2]),
        default: Number(flat[a + 3]),
      });
    return {
      family,
      category: categories[category] ?? "Sans Serif",
      popularity,
      licence: licences[licence] ?? "OFL-1.1",
      subsets: own.map((s) => subsets[s] ?? "").filter(Boolean),
      primarySubset: subsets[primary] ?? "latin",
      weights: weightsOf(upright),
      italicWeights: weightsOf(italic),
      axes: axisList,
    };
  });
  const byName = new Map(families.map((f) => [f.family.toLowerCase(), f]));
  return {
    generated: String(doc.generated ?? ""),
    families,
    categories,
    subsets,
    axisNames: (doc.axisNames ?? {}) as Record<string, string>,
    find: (family) => byName.get(family.trim().toLowerCase()),
  };
}

export const isVariable = (family: CatalogueFamily) => family.axes.length > 0;

export interface CatalogueQuery {
  /** Words that must all appear in the family name (case and accents ignored). */
  text?: string;
  category?: string | null;
  /** Only families covering this subset. */
  subset?: string | null;
  /** Only these families (favourites, recents), kept in the catalogue's order. */
  only?: ReadonlySet<string> | null;
  sort?: "popular" | "name";
}

const fold = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/** The families matching a query, most popular first unless sorted by name. */
export function searchCatalogue(
  catalogue: FontCatalogue,
  query: CatalogueQuery = {},
): CatalogueFamily[] {
  const words = fold(query.text ?? "")
    .split(/\s+/)
    .filter(Boolean);
  const out = catalogue.families.filter(
    (f) =>
      (!query.category || f.category === query.category) &&
      (!query.subset || f.subsets.includes(query.subset)) &&
      (!query.only || query.only.has(f.family)) &&
      words.every((w) => fold(f.family).includes(w)),
  );
  if ((query.sort ?? "popular") === "popular")
    out.sort((a, b) => a.popularity - b.popularity || a.family.localeCompare(b.family, "en"));
  // An exact name match comes first, so typing a whole family name finds it at the top.
  const exact = words.join(" ");
  const at = out.findIndex((f) => fold(f.family) === exact);
  if (at > 0) out.unshift(...out.splice(at, 1));
  return out;
}

/**
 * The available weight closest to `wanted`, by the CSS font-matching rule: from 400 to 500 look
 * up to 500 first, then down, then up; below 400 look down first; above 500 look up first.
 */
export function nearestWeight(available: readonly number[], wanted: number): number | null {
  if (available.length === 0) return null;
  if (available.includes(wanted)) return wanted;
  const sorted = [...available].sort((a, b) => a - b);
  const below = sorted.filter((w) => w < wanted).reverse();
  const above = sorted.filter((w) => w > wanted);
  if (wanted >= 400 && wanted <= 500) {
    const upTo500 = above.filter((w) => w <= 500);
    return upTo500[0] ?? below[0] ?? above[0] ?? null;
  }
  return wanted < 400 ? (below[0] ?? above[0] ?? null) : (above[0] ?? below[0] ?? null);
}

/** A style the family has: the weight nearest the one asked for, upright when there is no italic. */
export function familyStyle(
  family: CatalogueFamily,
  weight: number,
  italic: boolean,
): { weight: number; italic: boolean } {
  const wght = family.axes.find((a) => a.tag === "wght");
  const useItalic = italic && family.italicWeights.length > 0;
  if (wght) {
    const clamped = Math.min(wght.max, Math.max(wght.min, weight));
    return { weight: Math.round(clamped), italic: useItalic };
  }
  const list = useItalic ? family.italicWeights : family.weights;
  const fallback = family.weights.length > 0 ? family.weights : family.italicWeights;
  return {
    weight: nearestWeight(list.length > 0 ? list : fallback, weight) ?? 400,
    italic: useItalic || (family.weights.length === 0 && family.italicWeights.length > 0),
  };
}

/** Readable name of a subset: "latin-ext" → "Latin Extended", "chinese-simplified" → "Chinese (Simplified)". */
export function subsetLabel(subset: string): string {
  const named: Record<string, string> = {
    "latin-ext": "Latin Extended",
    "cyrillic-ext": "Cyrillic Extended",
    "greek-ext": "Greek Extended",
    "chinese-simplified": "Chinese (Simplified)",
    "chinese-traditional": "Chinese (Traditional)",
    "chinese-hongkong": "Chinese (Hong Kong)",
    "canadian-aboriginal": "Canadian Aboriginal",
    symbols2: "Symbols 2",
  };
  return (
    named[subset] ??
    subset
      .split("-")
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ")
  );
}

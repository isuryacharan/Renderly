// Substitution (S4.2): what stands in for a font a project names but cannot load (a missing file,
// a source that is offline, a local font that was never saved). The text still shows, in a font
// of the same kind for the same script, and the editor says which font was replaced and by what.
//
// Rules, in order (docs/decisions/0013-fonts.md):
// 1. A face of the project that is available, of the same family in another style: nearest
//    weight, same slant if it has one.
// 2. A face of the project that is available, of the same category (any, when the category is
//    not known) and covering the script.
// 3. The Noto family of the same style for the script: "Noto Serif Devanagari" for a serif
//    Devanagari font, "Noto Sans Arabic" for any Arabic one; "Noto Serif", "Noto Sans Mono" and
//    "Noto Sans" for Latin, Greek and Cyrillic. Handwriting and display fonts take the sans.
// 4. Nothing: the text engine's own fallback.

import { familyStyle, nearestWeight, type FontCatalogue } from "./catalogue";
import type { FontKey } from "./types";

/** What substitution needs to know of a missing font. */
export interface MissingFont {
  family: string;
  /** The catalogue's category; from the catalogue when it lists the family. */
  category?: string | undefined;
  /** The script the text needs, as a subset name; from the catalogue when it lists the family. */
  subset?: string | undefined;
}

/** Subsets whose Noto family is the plain "Noto Sans"/"Noto Serif". */
const PLAIN = new Set([
  "latin",
  "latin-ext",
  "vietnamese",
  "cyrillic",
  "cyrillic-ext",
  "greek",
  "greek-ext",
]);

/** The script's word in Noto family names, where it is not just the subset in title case. */
const NOTO_SCRIPT: Record<string, string> = {
  japanese: "JP",
  korean: "KR",
  "chinese-simplified": "SC",
  "chinese-traditional": "TC",
  "chinese-hongkong": "HK",
};

const title = (subset: string) =>
  NOTO_SCRIPT[subset] ??
  subset
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

/** Candidate Noto families for a category and script, best first (rule 3). */
export function notoCandidates(category: string | undefined, subset: string | undefined): string[] {
  const style = category === "Serif" ? "Serif" : category === "Monospace" ? "Mono" : "Sans";
  const script = subset ?? "latin";
  if (PLAIN.has(script))
    return style === "Serif"
      ? ["Noto Serif", "Noto Sans"]
      : style === "Mono"
        ? ["Noto Sans Mono", "Noto Sans"]
        : ["Noto Sans"];
  const name = title(script);
  return [
    ...(style === "Serif" ? [`Noto Serif ${name}`] : []),
    `Noto Sans ${name}`,
    ...(script === "arabic" ? ["Noto Naskh Arabic", "Noto Kufi Arabic"] : []),
    style === "Serif" ? "Noto Serif" : "Noto Sans",
  ];
}

/** A face the project can load, as substitution sees it. */
export interface AvailableFace {
  family: string;
  weight: number;
  italic: boolean;
  axes?: Readonly<Record<string, readonly [number, number]>> | undefined;
  category?: string | undefined;
  /** Subsets the face's files cover ("all" for a whole local font). */
  subsets: readonly string[];
}

export interface Substitute {
  key: FontKey;
  /** Which rule chose it: "family" (another style), "project" (a face of the project), "noto". */
  rule: "family" | "project" | "noto";
}

const weightFits = (face: AvailableFace, weight: number) => {
  const range = face.axes?.["wght"];
  return range ? weight >= range[0] && weight <= range[1] : face.weight === weight;
};

/** The face of `faces` nearest a weight and slant: the CSS rule within each slant. */
export function nearestFace<T extends AvailableFace>(
  faces: readonly T[],
  weight: number,
  italic: boolean,
): T | undefined {
  const sameSlant = faces.filter((f) => f.italic === italic);
  const pool = sameSlant.length > 0 ? sameSlant : faces;
  const exact = pool.find((f) => weightFits(f, weight));
  if (exact) return exact;
  const best = nearestWeight(
    pool.map((f) => f.weight),
    weight,
  );
  return pool.find((f) => f.weight === best);
}

/**
 * The stand-in for a key no face can serve. `available` are the project's faces that load;
 * `catalogue` (when there is one) names the Noto families and fills in category and script.
 */
export function substitute(
  key: FontKey,
  missing: MissingFont,
  available: readonly AvailableFace[],
  catalogue: FontCatalogue | null,
): Substitute | null {
  const listed = catalogue?.find(key.family);
  const category = missing.category ?? listed?.category;
  const subset = missing.subset ?? listed?.primarySubset ?? "latin";
  const keyOf = (face: AvailableFace): FontKey => ({
    family: face.family,
    weight: weightFits(face, key.weight) ? key.weight : face.weight,
    italic: face.italic,
    ...(key.axes ? { axes: key.axes } : {}),
  });

  const sameFamily = available.filter((f) => f.family.toLowerCase() === key.family.toLowerCase());
  const family = nearestFace(sameFamily, key.weight, key.italic);
  if (family) return { key: keyOf(family), rule: "family" };

  const covers = (f: AvailableFace) =>
    f.subsets.includes("all") ||
    f.subsets.includes(subset) ||
    f.subsets.some((s) => s.startsWith(`${subset}-`));
  const kin = available.filter((f) => (!category || f.category === category) && covers(f));
  const project = nearestFace(kin, key.weight, key.italic);
  if (project) return { key: keyOf(project), rule: "project" };

  if (!catalogue) return null;
  for (const name of notoCandidates(category, subset)) {
    const noto = catalogue.find(name);
    if (!noto || noto.family.toLowerCase() === key.family.toLowerCase()) continue;
    const style = familyStyle(noto, key.weight, key.italic);
    return { key: { family: noto.family, ...style }, rule: "noto" };
  }
  return null;
}

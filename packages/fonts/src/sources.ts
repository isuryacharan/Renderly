// Where font files come from (S4.2): the catalogue's own servers or a Renderly mirror, one user
// setting. Both answer with a stylesheet of @font-face rules, one per subset (script), each with
// its file's URL and the characters it covers, so one parser serves both:
//
// - Google: https://fonts.googleapis.com/css2?family=<spec>, which a browser receives as WOFF2
//   files split by script (unicode-range). No API key.
// - Mirror: <base><slug>/<variant>.css with the same rules and URLs relative to that file, a
//   static layout any web server can host (docs/decisions/0013-fonts.md). <slug> is the family in
//   lowercase letters and digits ("Noto Sans Arabic" → "notosansarabic"); <variant> is "variable"
//   or "variable-italic" for a variable family, else the weight with "italic" after it for an
//   italic ("400", "700italic"). A preview stylesheet for the picker is at <base><slug>/preview.css.

import { isVariable, type CatalogueFamily } from "./catalogue";

export type FontSource = { kind: "google" } | { kind: "mirror"; base: string };

export const GOOGLE_CSS = "https://fonts.googleapis.com/css2";

/** A style of a family to fetch: for a variable family, the weight only picks the italic or not. */
export interface FaceStyle {
  weight: number;
  italic: boolean;
}

/** The family's folder name on a mirror. */
export const familySlug = (family: string) => family.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Axis tags in the order the stylesheet API wants them: lowercase tags first, each alphabetical. */
export function sortAxisTags(tags: readonly string[]): string[] {
  const lower = (t: string) => t === t.toLowerCase();
  return [...tags].sort((a, b) =>
    lower(a) !== lower(b) ? (lower(a) ? -1 : 1) : a < b ? -1 : a > b ? 1 : 0,
  );
}

/**
 * The `family=` value asking for one style: a variable family with every axis over its whole
 * range (one file per subset covers all its instances), a static one at its weight.
 */
export function familySpec(family: CatalogueFamily, style: FaceStyle): string {
  const name = family.family.replace(/ /g, "+");
  const italic = style.italic && family.italicWeights.length > 0;
  if (isVariable(family)) {
    const axes = new Map(family.axes.map((a) => [a.tag, `${a.min}..${a.max}`]));
    if (italic) axes.set("ital", "1");
    const tags = sortAxisTags([...axes.keys()]);
    return `${name}:${tags.join(",")}@${tags.map((t) => axes.get(t)).join(",")}`;
  }
  return italic ? `${name}:ital,wght@1,${style.weight}` : `${name}:wght@${style.weight}`;
}

/** The mirror's name for a style's stylesheet. */
export function variantName(family: CatalogueFamily, style: FaceStyle): string {
  const italic = style.italic && family.italicWeights.length > 0;
  if (isVariable(family)) return italic ? "variable-italic" : "variable";
  return `${style.weight}${italic ? "italic" : ""}`;
}

/** The stylesheet listing a style's files, from the chosen source. */
export function faceStylesheetUrl(
  source: FontSource,
  family: CatalogueFamily,
  style: FaceStyle,
): string {
  if (source.kind === "mirror")
    return new URL(
      `${familySlug(family.family)}/${variantName(family, style)}.css`,
      withSlash(source.base),
    ).href;
  return `${GOOGLE_CSS}?family=${familySpec(family, style)}`;
}

/**
 * The stylesheet of a small preview font: only the glyphs of `text` (the family's name) in its
 * regular style, a few kilobytes, so the picker can show each family in itself.
 */
export function previewStylesheetUrl(
  source: FontSource,
  family: CatalogueFamily,
  text: string,
): string {
  if (source.kind === "mirror")
    return new URL(`${familySlug(family.family)}/preview.css`, withSlash(source.base)).href;
  const weight = family.weights.includes(400)
    ? 400
    : (family.weights[0] ?? family.italicWeights[0] ?? 400);
  const italic = family.weights.length === 0;
  const name = family.family.replace(/ /g, "+");
  const spec = italic ? `${name}:ital,wght@1,${weight}` : `${name}:wght@${weight}`;
  return `${GOOGLE_CSS}?family=${spec}&text=${encodeURIComponent(text)}`;
}

const withSlash = (base: string) => (base.endsWith("/") ? base : `${base}/`);

/** One @font-face rule of a stylesheet. */
export interface FontFaceRule {
  /** The subset the rule's comment names ("latin", "arabic"); numbered slices become "<primary>-<n>". */
  subset: string;
  family: string;
  italic: boolean;
  /** One weight, or a range for a variable file. */
  weight: [number, number];
  /** The file's URL, resolved against the stylesheet's. */
  url: string;
  format: string | null;
  unicodeRange: string | null;
}

/**
 * The @font-face rules of a stylesheet, in order. `primarySubset` names the numbered slices a
 * large script is cut into (`/* [12] *\/` → "japanese-12"); a rule without a comment is "all".
 */
export function parseFontFaceCss(
  css: string,
  baseUrl: string,
  primarySubset = "all",
): FontFaceRule[] {
  const rules: FontFaceRule[] = [];
  const pattern = /(?:\/\*\s*([^*]*?)\s*\*\/\s*)?@font-face\s*\{([^}]*)\}/g;
  for (const match of css.matchAll(pattern)) {
    const label = (match[1] ?? "").trim();
    const body = match[2] ?? "";
    const prop = (name: string) =>
      new RegExp(`(?:^|;|\\s)${name}\\s*:\\s*([^;]+)`, "i").exec(body)?.[1]?.trim() ?? null;
    const src = prop("src") ?? "";
    const url = /url\(\s*(['"]?)([^'")]+)\1\s*\)/.exec(src)?.[2];
    if (!url) continue;
    const format = /format\(\s*['"]?([^'")]+)['"]?\s*\)/.exec(src)?.[1] ?? null;
    const weights = (prop("font-weight") ?? "400")
      .split(/\s+/)
      .map((w) => (w === "normal" ? 400 : w === "bold" ? 700 : Number(w)))
      .filter((w) => Number.isFinite(w));
    // A slice of a large script: "/* [12] */" before it in older stylesheets; no comment and a
    // file named "….12.woff2" in the ones served to current browsers.
    const slice = /^\[(\d+)\]$/.exec(label) ?? (label ? null : /\.(\d+)\.woff2?$/.exec(url));
    rules.push({
      subset: slice
        ? `${primarySubset}-${slice[1]}`
        : label
          ? label.toLowerCase().replace(/[^a-z0-9-]/g, "-")
          : "all",
      family: (prop("font-family") ?? "").replace(/^['"]|['"]$/g, ""),
      italic: /italic|oblique/i.test(prop("font-style") ?? ""),
      weight: [weights[0] ?? 400, weights[1] ?? weights[0] ?? 400],
      url: new URL(url, baseUrl).href,
      format,
      unicodeRange: prop("unicode-range"),
    });
  }
  // Rules no comment or file name tells apart still need names of their own.
  const unnamed = rules.filter((r) => r.subset === "all");
  if (unnamed.length > 1) unnamed.forEach((r, i) => (r.subset = `${primarySubset}-${i}`));
  return rules;
}

/** Code point ranges of a CSS unicode-range ("U+0000-00FF, U+0131, U+4??"). */
export function parseUnicodeRange(range: string): [number, number][] {
  const out: [number, number][] = [];
  for (const part of range.split(",")) {
    const text = part.trim().replace(/^u\+/i, "");
    if (!text) continue;
    if (text.includes("?")) {
      out.push([parseInt(text.replace(/\?/g, "0"), 16), parseInt(text.replace(/\?/g, "F"), 16)]);
    } else {
      const [a, b] = text.split("-");
      const from = parseInt(a ?? "", 16);
      const to = b === undefined ? from : parseInt(b, 16);
      if (Number.isFinite(from) && Number.isFinite(to)) out.push([from, to]);
    }
  }
  return out;
}

/** Whether any character of `text` is in the range (a missing range covers everything). */
export function rangeCovers(range: string | null | undefined, text: string): boolean {
  if (!range) return true;
  const ranges = parseUnicodeRange(range);
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (ranges.some(([a, b]) => code >= a && code <= b)) return true;
  }
  return false;
}

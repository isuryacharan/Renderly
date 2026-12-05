// Builds the font catalogue snapshot (S4.2, docs/decisions/0013-fonts.md) from public metadata,
// with no API key: the families, styles, axes, subsets, categories and popularity come from the
// Google Fonts catalogue's own metadata file, and the licence of each family from the folder it
// sits in in the public google/fonts repository (apache/ and ufl/ are listed; every other family
// is under ofl/). Written to packages/fonts/catalogue/google-fonts.json in the compact format
// `parseCatalogue` (packages/fonts/src/catalogue.ts) reads.
//
//   node scripts/make-font-catalogue.mjs [--metadata <file>] [--out <file>]
//
// `--metadata` reads a saved copy of https://fonts.google.com/metadata/fonts instead of fetching it.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const out = resolve(option("--out") ?? `${root}/packages/fonts/catalogue/google-fonts.json`);
const headers = { "user-agent": "renderly-font-catalogue (+open source video editor)" };

async function json(url) {
  const response = await fetch(url, { headers });
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  // The metadata endpoint may start with an anti-JSON-hijacking prefix.
  return JSON.parse((await response.text()).replace(/^\)\]\}'\s*/, ""));
}

const metadata = option("--metadata")
  ? JSON.parse(readFileSync(option("--metadata"), "utf8"))
  : await json("https://fonts.google.com/metadata/fonts");

/** Lowercase letters and digits only: how the repository names a family's folder. */
const folderName = (family) => family.toLowerCase().replace(/[^a-z0-9]/g, "");
const licenceFolders = new Map();
for (const [folder, licence] of [
  ["apache", "Apache-2.0"],
  ["ufl", "UFL-1.0"],
]) {
  const list = await json(`https://api.github.com/repos/google/fonts/contents/${folder}`);
  for (const entry of list) if (entry.type === "dir") licenceFolders.set(entry.name, licence);
}

/** ISO 15924 primary scripts to the subset that holds them. */
const SCRIPT_SUBSET = {
  Latn: "latin",
  Cyrl: "cyrillic",
  Grek: "greek",
  Arab: "arabic",
  Hebr: "hebrew",
  Deva: "devanagari",
  Beng: "bengali",
  Gujr: "gujarati",
  Guru: "gurmukhi",
  Knda: "kannada",
  Telu: "telugu",
  Mlym: "malayalam",
  Orya: "oriya",
  Taml: "tamil",
  Sinh: "sinhala",
  Khmr: "khmer",
  Thai: "thai",
  Laoo: "lao",
  Ethi: "ethiopic",
  Tfng: "tifinagh",
  Adlm: "adlam",
  Hira: "japanese",
  Jpan: "japanese",
  Kore: "korean",
  Hang: "korean",
  Hant: "chinese-traditional",
  Hans: "chinese-simplified",
  Armn: "armenian",
  Geor: "georgian",
  Tibt: "tibetan",
  Syrc: "syriac",
  Mymr: "myanmar",
  Cans: "canadian-aboriginal",
  Cher: "cherokee",
  Mong: "mongolian",
  Thaa: "thaana",
};
/** Subsets that never name a family's own script. */
const SHARED = new Set(["menu", "latin", "latin-ext", "vietnamese", "math", "symbols", "symbols2"]);

const families = metadata.familyMetadataList
  .filter((f) => f.isOpenSource !== false)
  .sort((a, b) => a.family.localeCompare(b.family, "en"));
const categories = [...new Set(families.map((f) => f.category))].sort();
const subsets = [...new Set(families.flatMap((f) => f.subsets.filter((s) => s !== "menu")))].sort();
const licences = ["OFL-1.1", "Apache-2.0", "UFL-1.0"];
const axisNames = Object.fromEntries(
  (metadata.axisRegistry ?? []).map((a) => [a.tag, a.displayName]),
);

/** Weights as digits (1-9 for 100-900, "X" for 1000), upright then italic. */
function styles(fonts) {
  const digits = (italic) =>
    Object.keys(fonts)
      .filter((k) => k.endsWith("i") === italic)
      .map((k) => Number.parseInt(k, 10))
      .sort((a, b) => a - b)
      .map((w) => (w === 1000 ? "X" : String(w / 100)))
      .join("");
  return [digits(false), digits(true)];
}

const round = (n) => Math.round(n * 1000) / 1000;
const rows = families.map((f) => {
  const own = f.subsets.filter((s) => s !== "menu");
  const primary =
    (SCRIPT_SUBSET[f.primaryScript] && own.includes(SCRIPT_SUBSET[f.primaryScript])
      ? SCRIPT_SUBSET[f.primaryScript]
      : undefined) ??
    (own.includes("latin") ? "latin" : (own.find((s) => !SHARED.has(s)) ?? own[0] ?? "latin"));
  const [upright, italic] = styles(f.fonts);
  return [
    f.family,
    categories.indexOf(f.category),
    f.popularity ?? 0,
    licences.indexOf(licenceFolders.get(folderName(f.family)) ?? "OFL-1.1"),
    own.map((s) => subsets.indexOf(s)),
    subsets.indexOf(primary),
    upright,
    italic,
    f.axes.flatMap((a) => [a.tag, round(a.min), round(a.max), round(a.defaultValue)]),
  ];
});

const catalogue = {
  format: "renderly-font-catalogue",
  version: 1,
  source:
    "Google Fonts metadata (fonts.google.com/metadata/fonts) and google/fonts licence folders",
  generated: new Date().toISOString().slice(0, 10),
  columns: [
    "family",
    "category",
    "popularity",
    "licence",
    "subsets",
    "primarySubset",
    "uprightWeights",
    "italicWeights",
    "axes",
  ],
  categories,
  subsets,
  licences,
  axisNames,
  families: rows,
};

mkdirSync(dirname(out), { recursive: true });
// One family per line: small diffs when the snapshot is rebuilt.
const text =
  JSON.stringify({ ...catalogue, families: [] }, null, 2).replace(
    '"families": []',
    `"families": [\n${rows.map((r) => `    ${JSON.stringify(r)}`).join(",\n")}\n  ]`,
  ) + "\n";
writeFileSync(out, text);
console.log(
  `${rows.length} families, ${rows.reduce((n, r) => n + r[6].length + r[7].length, 0)} styles, ` +
    `${rows.filter((r) => r[8].length > 0).length} variable; ${text.length} bytes → ${out}`,
);

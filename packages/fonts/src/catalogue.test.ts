import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  familyStyle,
  nearestWeight,
  parseCatalogue,
  searchCatalogue,
  subsetLabel,
} from "./catalogue";
import {
  faceStylesheetUrl,
  familySpec,
  parseFontFaceCss,
  parseUnicodeRange,
  previewStylesheetUrl,
  rangeCovers,
  sortAxisTags,
  variantName,
} from "./sources";

const snapshot = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "catalogue", "google-fonts.json"), "utf8"),
) as unknown;
const catalogue = parseCatalogue(snapshot);
const family = (name: string) => {
  const found = catalogue.find(name);
  if (!found) throw new Error(`${name} is not in the catalogue`);
  return found;
};

describe("the catalogue snapshot", () => {
  it("lists the whole catalogue with styles, axes, scripts, categories and licences", () => {
    expect(catalogue.families.length).toBeGreaterThan(1700);
    expect(catalogue.categories).toEqual([
      "Display",
      "Handwriting",
      "Monospace",
      "Sans Serif",
      "Serif",
    ]);
    const roboto = family("roboto");
    expect(roboto.family).toBe("Roboto");
    expect(roboto.category).toBe("Sans Serif");
    expect(roboto.licence).toBe("OFL-1.1");
    expect(roboto.weights).toEqual([100, 200, 300, 400, 500, 600, 700, 800, 900]);
    expect(roboto.italicWeights).toContain(400);
    expect(roboto.axes.find((a) => a.tag === "wght")).toEqual({
      tag: "wght",
      min: 100,
      max: 900,
      default: 400,
    });
    expect(roboto.subsets).toEqual(expect.arrayContaining(["latin", "cyrillic", "greek"]));
    expect(roboto.primarySubset).toBe("latin");
    const arabic = family("Noto Sans Arabic");
    expect(arabic.primarySubset).toBe("arabic");
    expect(family("Noto Sans Devanagari").primarySubset).toBe("devanagari");
    expect(family("Roboto Flex").weights).toContain(1000);
    // Apache-licensed families sit in the repository's apache/ folder.
    expect(catalogue.families.some((f) => f.licence === "Apache-2.0")).toBe(true);
    // Every family has at least one style.
    expect(catalogue.families.every((f) => f.weights.length + f.italicWeights.length > 0)).toBe(
      true,
    );
    expect(catalogue.axisNames["wght"]).toBe("Weight");
  });

  it("refuses something that is not a catalogue", () => {
    expect(() => parseCatalogue({})).toThrow(/not a font catalogue/);
    expect(() => parseCatalogue({ format: "renderly-font-catalogue", version: 2 })).toThrow(
      /version/,
    );
    expect(() =>
      parseCatalogue({
        format: "renderly-font-catalogue",
        version: 1,
        categories: [],
        subsets: [],
        licences: [],
        families: [["x"]],
      }),
    ).toThrow(/row 0/);
  });

  it("searches by words, category and script, most popular first", () => {
    const all = searchCatalogue(catalogue);
    expect(all).toHaveLength(catalogue.families.length);
    for (let i = 1; i < all.length; i++)
      expect(all[i]!.popularity).toBeGreaterThanOrEqual(all[i - 1]!.popularity);
    const notoArabic = searchCatalogue(catalogue, { text: "noto ARABIC" });
    expect(notoArabic.length).toBeGreaterThan(2);
    expect(notoArabic.every((f) => /noto/i.test(f.family) && /arabic/i.test(f.family))).toBe(true);
    const serif = searchCatalogue(catalogue, { category: "Serif", subset: "devanagari" });
    expect(serif.length).toBeGreaterThan(0);
    expect(serif.every((f) => f.category === "Serif" && f.subsets.includes("devanagari"))).toBe(
      true,
    );
    // A whole name comes first even when more popular families contain it.
    expect(searchCatalogue(catalogue, { text: "Roboto" })[0]?.family).toBe("Roboto");
    expect(searchCatalogue(catalogue, { text: "lato" })[0]?.family).toBe("Lato");
    const byName = searchCatalogue(catalogue, {
      sort: "name",
      only: new Set(["Lato", "Abel", "Roboto"]),
    });
    expect(byName.map((f) => f.family)).toEqual(["Abel", "Lato", "Roboto"]);
    // Accents are ignored.
    expect(searchCatalogue(catalogue, { text: "Bé" }).length).toBe(
      searchCatalogue(catalogue, { text: "be" }).length,
    );
  });

  it("picks the nearest weight by the CSS rule", () => {
    expect(nearestWeight([100, 300, 700], 400)).toBe(300);
    expect(nearestWeight([100, 500, 700], 400)).toBe(500);
    expect(nearestWeight([300, 600], 450)).toBe(300);
    expect(nearestWeight([100, 900], 200)).toBe(100);
    expect(nearestWeight([300, 900], 200)).toBe(300);
    expect(nearestWeight([400, 800], 600)).toBe(800);
    expect(nearestWeight([400], 900)).toBe(400);
    expect(nearestWeight([], 400)).toBeNull();
  });

  it("gives a family's nearest style", () => {
    expect(familyStyle(family("Roboto"), 950, true)).toEqual({ weight: 900, italic: true });
    expect(familyStyle(family("Roboto"), 432, false)).toEqual({ weight: 432, italic: false });
    // A static family without italic: upright at the nearest weight.
    const lato = family("Lato");
    expect(familyStyle(lato, 500, false)).toEqual({ weight: 400, italic: false });
    expect(familyStyle(lato, 600, false)).toEqual({ weight: 700, italic: false });
    const noItalic = catalogue.families.find(
      (f) => f.axes.length === 0 && f.italicWeights.length === 0,
    )!;
    expect(familyStyle(noItalic, 400, true).italic).toBe(false);
  });

  it("names subsets for people", () => {
    expect(subsetLabel("latin-ext")).toBe("Latin Extended");
    expect(subsetLabel("devanagari")).toBe("Devanagari");
    expect(subsetLabel("chinese-simplified")).toBe("Chinese (Simplified)");
    expect(subsetLabel("old-italic")).toBe("Old Italic");
  });
});

describe("font sources", () => {
  it("ask for a variable family with every axis over its range, lowercase tags first", () => {
    expect(sortAxisTags(["wght", "GRAD", "opsz", "XTRA", "ital", "wdth"])).toEqual([
      "ital",
      "opsz",
      "wdth",
      "wght",
      "GRAD",
      "XTRA",
    ]);
    expect(familySpec(family("Roboto"), { weight: 700, italic: false })).toBe(
      "Roboto:wdth,wght@75..100,100..900",
    );
    expect(familySpec(family("Roboto"), { weight: 700, italic: true })).toBe(
      "Roboto:ital,wdth,wght@1,75..100,100..900",
    );
    expect(familySpec(family("Roboto Flex"), { weight: 400, italic: false })).toMatch(
      /^Roboto\+Flex:opsz,slnt,wdth,wght,GRAD,XOPQ,XTRA,YOPQ,YTAS,YTDE,YTFI,YTLC,YTUC@8\.\.144,-10\.\.0,/,
    );
    expect(familySpec(family("Lato"), { weight: 700, italic: true })).toBe("Lato:ital,wght@1,700");
    expect(familySpec(family("Lato"), { weight: 300, italic: false })).toBe("Lato:wght@300");
  });

  it("build Google and mirror addresses", () => {
    const lato = family("Lato");
    expect(faceStylesheetUrl({ kind: "google" }, lato, { weight: 700, italic: false })).toBe(
      "https://fonts.googleapis.com/css2?family=Lato:wght@700",
    );
    expect(
      faceStylesheetUrl({ kind: "mirror", base: "http://localhost:5411/fonts" }, lato, {
        weight: 700,
        italic: true,
      }),
    ).toBe("http://localhost:5411/fonts/lato/700italic.css");
    expect(variantName(family("Noto Sans Arabic"), { weight: 400, italic: false })).toBe(
      "variable",
    );
    expect(variantName(family("Roboto"), { weight: 400, italic: true })).toBe("variable-italic");
    expect(
      previewStylesheetUrl({ kind: "google" }, family("Noto Sans Arabic"), "Noto Sans Arabic"),
    ).toBe(
      "https://fonts.googleapis.com/css2?family=Noto+Sans+Arabic:wght@400&text=Noto%20Sans%20Arabic",
    );
    expect(previewStylesheetUrl({ kind: "mirror", base: "https://m.example/" }, lato, "Lato")).toBe(
      "https://m.example/lato/preview.css",
    );
  });

  it("read the @font-face rules of a stylesheet, subsets and numbered slices", () => {
    const css = `/* cyrillic */
@font-face {
  font-family: 'Roboto';
  font-style: italic;
  font-weight: 100 900;
  font-stretch: 100%;
  src: url(https://fonts.gstatic.com/s/roboto/v51/a.woff2) format('woff2');
  unicode-range: U+0301, U+0400-045F, U+0490-0491;
}
/* latin */
@font-face {
  font-family: 'Roboto';
  font-style: normal;
  font-weight: 400;
  src: url(files/b.woff2) format("woff2");
  unicode-range: U+0000-00FF, U+4??;
}
/* [12] */
@font-face {
  font-family: 'Noto Sans JP';
  font-style: normal;
  font-weight: 400;
  src: url(c.woff2) format('woff2');
  unicode-range: U+9a00-9aff;
}
@font-face { font-family: 'Plain'; src: url(d.ttf) format('truetype'); }`;
    const rules = parseFontFaceCss(
      css,
      "http://localhost:5411/fonts/roboto/variable.css",
      "japanese",
    );
    expect(rules.map((r) => r.subset)).toEqual(["cyrillic", "latin", "japanese-12", "all"]);
    expect(rules[0]).toMatchObject({
      family: "Roboto",
      italic: true,
      weight: [100, 900],
      url: "https://fonts.gstatic.com/s/roboto/v51/a.woff2",
      format: "woff2",
      unicodeRange: "U+0301, U+0400-045F, U+0490-0491",
    });
    expect(rules[1]?.url).toBe("http://localhost:5411/fonts/roboto/files/b.woff2");
    expect(rules[1]?.weight).toEqual([400, 400]);
    expect(rules[3]).toMatchObject({ format: "truetype", unicodeRange: null, italic: false });
    // Current browsers are served slices with no comment, numbered in the file's name.
    const sliced = `@font-face { font-family: 'Kosugi Maru'; src: url(https://x/k.2.woff2) format('woff2'); unicode-range: U+ffd7; }
@font-face { font-family: 'Kosugi Maru'; src: url(https://x/k.3.woff2) format('woff2'); unicode-range: U+ff00; }
/* latin */
@font-face { font-family: 'Kosugi Maru'; src: url(https://x/k.woff2) format('woff2'); }`;
    expect(parseFontFaceCss(sliced, "https://x/", "japanese").map((r) => r.subset)).toEqual([
      "japanese-2",
      "japanese-3",
      "latin",
    ]);
    // Several rules nothing tells apart get numbers.
    const plain = `@font-face { src: url(a.ttf); } @font-face { src: url(b.ttf); }`;
    expect(parseFontFaceCss(plain, "https://x/", "latin").map((r) => r.subset)).toEqual([
      "latin-0",
      "latin-1",
    ]);
  });

  it("read unicode ranges, wildcards included", () => {
    expect(parseUnicodeRange("U+0000-00FF, U+0131, u+4??")).toEqual([
      [0, 255],
      [0x131, 0x131],
      [0x400, 0x4ff],
    ]);
    expect(rangeCovers("U+0600-06FF", "abc")).toBe(false);
    expect(rangeCovers("U+0600-06FF", "ab ب")).toBe(true);
    expect(rangeCovers("U+1F600-1F64F", "😀")).toBe(true);
    expect(rangeCovers(null, "x")).toBe(true);
  });
});

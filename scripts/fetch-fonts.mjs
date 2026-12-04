// Downloads the Noto fonts the text engine's tests use into .cache/fonts/ (git-ignored).
// All are under the SIL Open Font License 1.1, from the google/fonts repository at a pinned
// commit, so every run gets the same bytes. Files already present with the right hash are kept.
//
//   node scripts/fetch-fonts.mjs

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const COMMIT = "4662aa00aa3cbe69de11428b65ead922c2ab9683";
const BASE = `https://raw.githubusercontent.com/google/fonts/${COMMIT}/`;
export const FONT_DIR = join(import.meta.dirname, "..", ".cache", "fonts");

/** File name in the cache → path in google/fonts, and its SHA-256 . */
export const FONTS = {
  "NotoSans.ttf": [
    "ofl/notosans/NotoSans[wdth,wght].ttf",
    "bfb7bb691513f12e734dc346c03a03f784912432d7e3fa8e56efcf906fe86b3d",
  ],
  "NotoSansArabic.ttf": [
    "ofl/notosansarabic/NotoSansArabic[wdth,wght].ttf",
    "63111b5b2e074dd48cc67692e0a2726d86ee94c1c37fe8598257b7b4e87e869e",
  ],
  "NotoSansHebrew.ttf": [
    "ofl/notosanshebrew/NotoSansHebrew[wdth,wght].ttf",
    "7ef36a2c3593758cdb622e1bdef4f84523e92fbc3ccc667438dd80ff54c2de88",
  ],
  "NotoSansDevanagari.ttf": [
    "ofl/notosansdevanagari/NotoSansDevanagari[wdth,wght].ttf",
    "14ec4af41f27482216d1c2229f417ff9b1425e1babb014e57d1d40d03229853e",
  ],
  "NotoSansTamil.ttf": [
    "ofl/notosanstamil/NotoSansTamil[wdth,wght].ttf",
    "aa3a9b321f4b0bb2c40203ffbde9af89713227866e0e13f76e5b9eeea727cf88",
  ],
  "NotoSansThai.ttf": [
    "ofl/notosansthai/NotoSansThai[wdth,wght].ttf",
    "5a1c559bb539583c8a1fd99d1c5b9491e5e14478c9cd2bd0970d5c3096cc9ef8",
  ],
  "NotoSansJP.ttf": [
    "ofl/notosansjp/NotoSansJP[wght].ttf",
    "c2f3b4d463500a2ddcd3849cded1fceeb9fd6d1c32e6cbecd568453ba50fc68f",
  ],
  "NotoColorEmoji.ttf": [
    "ofl/notocoloremoji/NotoColorEmoji-Regular.ttf",
    "4d82a18d8d95f60ba883ce242bbadbf84a576e987745dd7ba38d71c67cff2d73",
  ],
  "OFL.txt": [
    "ofl/notosans/OFL.txt",
    "cee9892f9f0cc8fe882c9e9537ee6a89621d86ee7ceaf70b02e2b2b1c25c061a",
  ],
};

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export async function fetchFonts({ quiet = false } = {}) {
  await mkdir(FONT_DIR, { recursive: true });
  for (const [name, [path, hash]] of Object.entries(FONTS)) {
    const file = join(FONT_DIR, name);
    const have = await readFile(file).catch(() => null);
    if (have && (!hash || sha256(have) === hash)) continue;
    const url = BASE + path.replace(/\[/g, "%5B").replace(/\]/g, "%5D");
    if (!quiet) console.log(`fetching ${name} from ${url}`);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (hash && sha256(bytes) !== hash)
      throw new Error(`${name}: SHA-256 ${sha256(bytes)}, expected ${hash}`);
    await writeFile(file, bytes);
    if (!quiet) console.log(`  ${bytes.length} bytes, sha256 ${sha256(bytes)}`);
  }
}

if (
  import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, "/")}` ||
  process.argv[1]?.endsWith("fetch-fonts.mjs")
)
  await fetchFonts();

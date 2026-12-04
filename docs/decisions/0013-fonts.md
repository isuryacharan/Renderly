# 0013. Fonts: a catalogue snapshot, WOFF2 decoded to sfnt per script, saved in the project

- Status: Proposed
- Date: 2026-12-05
- Slice: S4.2 (fonts)

## Context

Text and captions (M4) use the Google Fonts catalogue (decision of 2026-11-24), and the fonts a
project uses are stored with the project. The text engine (S4.1, HarfBuzz in WASM) needs the
font's own tables, so it asks a `FontProvider` for sfnt bytes (TrueType or OpenType), not for a
CSS family. Four questions had to be answered:

1. Where the list of families comes from, with no API key and nothing sent about the project.
2. How a browser gets sfnt bytes. The catalogue's CSS API serves browsers WOFF2 only, split per
   script with a `unicode-range`, and large scripts (Japanese, Korean, Chinese) in about a
   hundred numbered slices. Its zip download sends no CORS headers, so a page cannot read it.
3. Where the files live, so a project folder opens the same on another computer and offline.
4. What happens when a font cannot be found.

## Options

**The list.** (a) The Developer API: needs a key, which the app must not ship. (b) The public
metadata the catalogue's own site uses (`fonts.google.com/metadata/fonts`), turned by a script
into a compact snapshot committed with the app. (c) Fetch the metadata at run time: a network
request on every start, and a third-party format changing under the app.

**The bytes.** (a) Ask the CSS API for TrueType with another browser's User-Agent: a page cannot
set its User-Agent. (b) Fetch the WOFF2 files a browser is given and decode them in the page.
(c) Run our own server that converts: a server, which the project does not want before the store
is hosted (open question 2).

**The decoder.** (a) Our own Brotli and WOFF2 transform reversal: a large, risky piece of code.
(b) `woff2-encoder` (MIT): Google's reference `woff2` and Brotli compiled to WASM, with a
decompress-only entry. (c) The browser decodes WOFF2 for `FontFace`, but never hands back the
tables.

## Decision

- **Catalogue**: `scripts/make-font-catalogue.mjs` reads the public metadata (or a saved copy,
  `--metadata`) and the licence folders of the catalogue's public repository (Apache and UFL;
  everything else is OFL-1.1), and writes `packages/fonts/catalogue/google-fonts.json`: format
  `renderly-font-catalogue` version 1, one family per line as
  `[family, category, popularity, licence, subsets, primary subset, upright weights, italic
  weights, axes]`, with shared tables of categories, scripts, licences and axis names. 1,961
  families, 8,037 styles, 567 variable; 132,656 bytes, 28 KB gzipped. The app imports it as a
  built file (`?url`), fetched when the picker or a project's fonts need it, and precached by the
  service worker.
- **Sources**: one setting, Google or the Renderly mirror. The mirror has no address until the
  owner hosts one (`VITE_RENDERLY_FONT_MIRROR` at build time; development builds also take
  `?font-mirror=<url>` on the page, for tests). Its layout is `<slug>/<variant>.css` (variant
  `variable`, `variable-italic`, `400`, `700italic`) and `<slug>/preview.css`, where the slug is
  the family name in lower case with only letters and digits; the stylesheets have the CSS API's
  own form, so one parser reads both. Requests carry only the family, the style and, for picker
  previews, the family's own name as `text=`: never project data. No API key.
- **Bytes**: a style is fetched per script: the family's main script and Latin by default (all
  slices of a sliced script). Each WOFF2 file is decoded to sfnt by `woff2-encoder` (loaded on
  first use, 295 KB including its WASM); WOFF 1.0 is unpacked by our own code through
  `DecompressionStream("deflate")`; collections are refused. Variable families are fetched over
  each axis's full range, so one file serves every weight.
- **Storage**: project schema version 13 adds `fonts`, faces of `{ id, family, source
  ("google" | "local"), weight, italic, axes?, category?, files }`; each file is
  `{ subset, unicodeRange?, file: "fonts/<id>.<subset>.<ttf|otf>", hash: "sha256-…" }` over the
  decoded sfnt bytes. Commands `font.add`, `font.addFiles` (more scripts for a face) and
  `font.remove` (refused while a font is in use, once S4.3 has text clips). The browser keeps a
  font cache in OPFS (`font-cache/files/<sha-256>.<ext>`, never changed in place, and
  `requests/<slug-variant>.json`, what a fetch gave), shared by every project.
- **Loading** (`FontLibrary`, `packages/fonts/src/loader.ts`): shelves in order, the project
  folder, the font cache, the source; a copy whose hash differs from the recorded one is passed
  over, except that the source's copy is taken when no shelf has the recorded one (the catalogue
  updates its files) and marked `changed`. A copy found on a later shelf is written back to the
  earlier ones, into the project only by the tab that is the writer. `load(key)` gives the face's
  main file (its own script, else Latin, else the first); `faces(key)` gives every file with its
  `unicodeRange`, for the text engine's fallback chain.
- **Missing fonts**: `resolve(key)` says ok, substituted or missing. Stand-ins, in order: the same
  family in another style of the project; a project face of the same category that covers the
  script (any category when the font's own is unknown); the Noto family for the category and
  script, only when it can be fetched; any project face that loads, nearest in weight; else
  missing. The editor says once per face and session which font is missing and what shows in its
  place, and the fonts dialog shows it beside the face, with an icon and words.
- **Local files**: TTF, OTF, WOFF and WOFF2 are added as `source: "local"` faces, decoded and
  saved like the others, with the family, weight, style and axes read from the font itself.

## Consequences

- A project folder holds every font it needs, byte for byte, and opens offline the same
  everywhere: checked in a fresh browser profile with every request outside the app's server
  blocked (`pnpm test:app --only fonts`, and `--network` for ten families from Google).
- A Japanese face is over a hundred files (Kosugi Maru: 118 slices plus Latin). Saving
  the slices a project's text needs, instead of all of them, waits for text clips (S4.3).
- Fonts are stored decoded: Geist's Latin and Cyrillic files and Geist Mono's Latin are
  136,644 bytes as sfnt against 67,612 as WOFF2, about 2×. Storing WOFF2 and
  decoding on load would halve the folder but put the decoder on every open; not done.
- The catalogue snapshot ages. Running the script again and committing the result is the update;
  a family dropped from the catalogue still opens from the project folder.
- The mirror needs the owner's hosting (open question 2); until then the setting offers Google
  only. A mirror can be filled from the same stylesheets and files.
- `woff2-encoder` ships in the app (NOTICE). If it ever has to go, the decoder sits behind
  `toSfnt` in `packages/fonts/src/sfnt.ts`.

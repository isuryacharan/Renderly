// Fonts that ship with the app (S4.3): Geist and Geist Mono (OFL-1.1, packages/ui), the default
// style's family. A text naming one of them when the project has no face of that family is drawn
// from the app's own files, which every copy of the app has, so a new text renders without adding
// a font to the project and the project stays portable. The packages ship WOFF2 split by script;
// the text engine reads sfnt, so each file is unpacked once (`toSfnt`) and kept for the session.

import { toSfnt, type FontKey } from "@renderly/fonts";
import geistLatin from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?url";
import geistLatinExt from "@fontsource-variable/geist/files/geist-latin-ext-wght-normal.woff2?url";
import geistCyrillic from "@fontsource-variable/geist/files/geist-cyrillic-wght-normal.woff2?url";
import geistCyrillicExt from "@fontsource-variable/geist/files/geist-cyrillic-ext-wght-normal.woff2?url";
import geistVietnamese from "@fontsource-variable/geist/files/geist-vietnamese-wght-normal.woff2?url";
import geistLatinI from "@fontsource-variable/geist/files/geist-latin-wght-italic.woff2?url";
import geistLatinExtI from "@fontsource-variable/geist/files/geist-latin-ext-wght-italic.woff2?url";
import geistCyrillicI from "@fontsource-variable/geist/files/geist-cyrillic-wght-italic.woff2?url";
import geistCyrillicExtI from "@fontsource-variable/geist/files/geist-cyrillic-ext-wght-italic.woff2?url";
import geistVietnameseI from "@fontsource-variable/geist/files/geist-vietnamese-wght-italic.woff2?url";
import monoLatin from "@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2?url";
import monoLatinExt from "@fontsource-variable/geist-mono/files/geist-mono-latin-ext-wght-normal.woff2?url";
import monoCyrillic from "@fontsource-variable/geist-mono/files/geist-mono-cyrillic-wght-normal.woff2?url";
import monoCyrillicExt from "@fontsource-variable/geist-mono/files/geist-mono-cyrillic-ext-wght-normal.woff2?url";
import monoVietnamese from "@fontsource-variable/geist-mono/files/geist-mono-vietnamese-wght-normal.woff2?url";
import monoSymbols from "@fontsource-variable/geist-mono/files/geist-mono-symbols2-wght-normal.woff2?url";
import monoLatinI from "@fontsource-variable/geist-mono/files/geist-mono-latin-wght-italic.woff2?url";
import monoLatinExtI from "@fontsource-variable/geist-mono/files/geist-mono-latin-ext-wght-italic.woff2?url";
import monoCyrillicI from "@fontsource-variable/geist-mono/files/geist-mono-cyrillic-wght-italic.woff2?url";
import monoCyrillicExtI from "@fontsource-variable/geist-mono/files/geist-mono-cyrillic-ext-wght-italic.woff2?url";
import monoVietnameseI from "@fontsource-variable/geist-mono/files/geist-mono-vietnamese-wght-italic.woff2?url";
import monoSymbolsI from "@fontsource-variable/geist-mono/files/geist-mono-symbols2-wght-italic.woff2?url";

type Files = Record<string, string>;
/** By family (lower case), upright then italic: subset → file URL, Latin first. */
const BUILTIN: Record<string, [Files, Files]> = {
  geist: [
    {
      latin: geistLatin,
      "latin-ext": geistLatinExt,
      cyrillic: geistCyrillic,
      "cyrillic-ext": geistCyrillicExt,
      vietnamese: geistVietnamese,
    },
    {
      latin: geistLatinI,
      "latin-ext": geistLatinExtI,
      cyrillic: geistCyrillicI,
      "cyrillic-ext": geistCyrillicExtI,
      vietnamese: geistVietnameseI,
    },
  ],
  "geist mono": [
    {
      latin: monoLatin,
      "latin-ext": monoLatinExt,
      cyrillic: monoCyrillic,
      "cyrillic-ext": monoCyrillicExt,
      vietnamese: monoVietnamese,
      symbols2: monoSymbols,
    },
    {
      latin: monoLatinI,
      "latin-ext": monoLatinExtI,
      cyrillic: monoCyrillicI,
      "cyrillic-ext": monoCyrillicExtI,
      vietnamese: monoVietnameseI,
      symbols2: monoSymbolsI,
    },
  ],
};

const unpacked = new Map<string, Promise<Uint8Array | null>>();
function sfnt(url: string): Promise<Uint8Array | null> {
  let loading = unpacked.get(url);
  if (!loading) {
    loading = fetch(url)
      .then(async (r) => (r.ok ? toSfnt(new Uint8Array(await r.arrayBuffer())) : null))
      .catch(() => null);
    unpacked.set(url, loading);
  }
  return loading;
}

/** True when `family` ships with the app. */
export const isBuiltinFamily = (family: string) => family.trim().toLowerCase() in BUILTIN;

/** The app's own files for a key (variable fonts: any weight), Latin first; null when not built in. */
export async function builtinFiles(
  key: FontKey,
): Promise<{ subset: string; bytes: Uint8Array }[] | null> {
  const family = BUILTIN[key.family.trim().toLowerCase()];
  if (!family) return null;
  const files = family[key.italic ? 1 : 0];
  const loaded = await Promise.all(
    Object.entries(files).map(async ([subset, url]) => ({ subset, bytes: await sfnt(url) })),
  );
  return loaded.flatMap((f) => (f.bytes ? [{ subset: f.subset, bytes: f.bytes }] : []));
}

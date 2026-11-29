// Colour lookup tables (S2.6): `.cube` files kept in the project's luts/ folder, named by the
// project's `luts` entries. Part of the project (not a cache): copying the folder keeps them.

import { readText, subdir, writeText, type Dir } from "./fs";

/** Writes a LUT's text as luts/<id>.cube; returns the path the project records. */
export async function saveLut(project: Dir, id: string, text: string): Promise<string> {
  await writeText(await subdir(project, "luts"), `${id}.cube`, text);
  return `luts/${id}.cube`;
}

/** The text of a LUT at `file` (luts/<name>.cube), or null when it is missing. */
export async function readLut(project: Dir, file: string): Promise<string | null> {
  const name = file.replace(/^luts\//, "");
  try {
    return await readText(await subdir(project, "luts", false), name);
  } catch {
    return null;
  }
}

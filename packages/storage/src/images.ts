// Pictures a project uses as sequence backgrounds (schema version 18), kept in its images/ folder
// as copies of the files the person chose. Part of the project (not a cache): copying the folder
// keeps them. They are still pictures of limited size (the engine keeps at most 4096 pixels a
// side), read whole like LUTs, not media files.

import { subdir, writeText, type Dir } from "./fs";

/** Writes a picture's bytes as images/<name>; returns the path the project records. */
export async function saveImage(project: Dir, name: string, bytes: Blob): Promise<string> {
  await writeText(await subdir(project, "images"), name, bytes);
  return `images/${name}`;
}

/** The bytes of a picture at `file` (images/<name>), or null when it is missing. */
export async function readImage(project: Dir, file: string): Promise<Uint8Array | null> {
  const name = file.replace(/^images\//, "");
  try {
    const handle = await (await subdir(project, "images", false)).getFileHandle(name);
    return new Uint8Array(await (await handle.getFile()).arrayBuffer());
  } catch {
    return null;
  }
}

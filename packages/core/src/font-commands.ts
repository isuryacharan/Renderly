// Font commands (S4.2): the project's fonts. Like LUTs, the files are written into the project's
// fonts/ folder before `font.add` names them; removing a face leaves its files (the cache clean-up
// deletes unreferenced files), so undo brings it back intact.

import { z } from "zod";
import { CommandError, defineCommand } from "./commands";
import { FontFile, Id, ProjectFontFace, type Project } from "./schema";

const sameStyle = (
  a: { family: string; weight: number; italic: boolean },
  b: { family: string; weight: number; italic: boolean },
) =>
  a.family.toLowerCase() === b.family.toLowerCase() &&
  a.weight === b.weight &&
  a.italic === b.italic;

/**
 * Faces something in the project uses, by id. Nothing names a font yet: text clips (S4.3) add
 * their check here, so a face in use cannot be removed.
 */
export function fontsInUse(project: Project): Set<string> {
  void project;
  return new Set();
}

/** Adds a face whose files the importer has stored in the project folder. */
export const AddFont = defineCommand({
  type: "font.add",
  payload: ProjectFontFace,
  label: ({ family }) => `Add font ${family}`,
  apply: (project, face) => {
    if (project.fonts.some((f) => f.id === face.id))
      throw new CommandError("rejected", `Font ${face.id} is already in the project`, "id");
    if (project.fonts.some((f) => sameStyle(f, face)))
      throw new CommandError(
        "rejected",
        `${face.family} ${face.weight}${face.italic ? " italic" : ""} is already in the project`,
        "family",
      );
    project.fonts.push(face);
  },
});

/**
 * Adds files to a face: the parts of a catalogue font for scripts the project did not need
 * before. A subset the face already has is refused.
 */
export const AddFontFiles = defineCommand({
  type: "font.addFiles",
  payload: z.strictObject({ id: Id, files: z.array(FontFile).min(1) }),
  label: ({ files }) => `Add ${files.length} font file${files.length === 1 ? "" : "s"}`,
  apply: (project, { id, files }) => {
    const face = project.fonts.find((f) => f.id === id);
    if (!face) throw new CommandError("not-found", `No font ${id}`, "id");
    for (const file of files)
      if (face.files.some((f) => f.subset === file.subset))
        throw new CommandError("rejected", `The font already has ${file.subset}`, "files");
    face.files.push(...files);
  },
});

/** Removes faces nothing uses; a face in use is refused, so no text changes font by surprise. */
export const RemoveFonts = defineCommand({
  type: "font.remove",
  payload: z.strictObject({ ids: z.array(Id).min(1) }),
  label: ({ ids }) => `Remove ${ids.length} font${ids.length === 1 ? "" : "s"}`,
  apply: (project, { ids }) => {
    const used = fontsInUse(project);
    for (const id of ids) {
      if (!project.fonts.some((f) => f.id === id))
        throw new CommandError("not-found", `No font ${id}`, "ids");
      if (used.has(id)) throw new CommandError("rejected", "The font is used by text", "ids");
    }
    project.fonts = project.fonts.filter((f) => !ids.includes(f.id));
  },
});

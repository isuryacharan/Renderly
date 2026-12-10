// Font commands (S4.2): the project's fonts. Like LUTs, the files are written into the project's
// fonts/ folder before `font.add` names them; removing a face leaves its files (the cache clean-up
// deletes unreferenced files), so undo brings it back intact.

import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { FontFile, Id, ProjectFontFace, type Project } from "./schema";
import { DEFAULT_CAPTION_TEXT_STYLE } from "./caption-style";
import { MASK_TEXT_FONT } from "./components";

const sameStyle = (
  a: { family: string; weight: number; italic: boolean },
  b: { family: string; weight: number; italic: boolean },
) =>
  a.family.toLowerCase() === b.family.toLowerCase() &&
  a.weight === b.weight &&
  a.italic === b.italic;

/** A font as a text asks for it: family, weight and slant. */
export interface UsedFont {
  family: string;
  weight: number;
  italic: boolean;
}

type FontPatch = { family?: string; weight?: number; italic?: boolean } | undefined;
type TextLike = {
  type?: unknown;
  style?: { font?: FontPatch };
  runs?: { style?: { font?: FontPatch } }[];
  keys?: Record<string, { v: unknown }[]>;
};

/**
 * Every font the project's text clips ask for (their own style, each run's font over it, and any
 * keyed weight), each once, in the order first met. Caption tracks style their text later (S4.8)
 * and ask for nothing yet.
 */
export function textFontsInUse(project: Project): UsedFont[] {
  const out = new Map<string, UsedFont>();
  const add = (font: UsedFont) => {
    const key = `${font.family.toLowerCase()}|${font.weight}|${font.italic}`;
    if (!out.has(key)) out.set(key, font);
  };
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      // A text mask (version 18) on a clip of any track writes its words in its own font.
      for (const clip of track.clips)
        for (const component of clip.components as {
          type?: unknown;
          shape?: unknown;
          fontFamily?: string;
          fontWeight?: number;
          fontItalic?: boolean;
        }[]) {
          if (component.type !== "mask" || component.shape !== "text") continue;
          add({
            family: component.fontFamily ?? MASK_TEXT_FONT.family,
            weight: component.fontWeight ?? MASK_TEXT_FONT.weight,
            italic: component.fontItalic ?? MASK_TEXT_FONT.italic,
          });
        }
      if (track.kind !== "text") continue;
      for (const clip of track.clips)
        for (const component of clip.components as TextLike[]) {
          // A caption's own font (`captionLook`): its weight and slant over the default caption
          // style's, as the style's own are pack data the core does not read.
          if (component.type === "captionLook") {
            const font = component.style?.font;
            if (font?.family)
              add({
                family: font.family,
                weight: font.weight ?? DEFAULT_CAPTION_TEXT_STYLE.font.weight,
                italic: font.italic ?? DEFAULT_CAPTION_TEXT_STYLE.font.italic,
              });
            continue;
          }
          if (component.type !== "text") continue;
          const base = component.style?.font;
          const family = base?.family ?? "Geist";
          const weight = base?.weight ?? 400;
          const italic = base?.italic ?? false;
          add({ family, weight, italic });
          for (const key of component.keys?.["style.font.weight"] ?? [])
            if (typeof key.v === "number") add({ family, weight: Math.round(key.v), italic });
          for (const run of component.runs ?? []) {
            const font = run.style?.font;
            if (!font) continue;
            add({
              family: font.family ?? family,
              weight: font.weight ?? weight,
              italic: font.italic ?? italic,
            });
          }
        }
    }
  return [...out.values()];
}

const weightFits = (face: Project["fonts"][number], weight: number) => {
  const range = face.axes?.["wght"];
  return range ? weight >= range[0] && weight <= range[1] : face.weight === weight;
};

/** The weight of `available` the CSS matching rule picks for `wanted`. */
function nearestWeight(available: readonly number[], wanted: number): number | undefined {
  if (available.includes(wanted)) return wanted;
  const sorted = [...available].sort((a, b) => a - b);
  const below = sorted.filter((w) => w < wanted).reverse();
  const above = sorted.filter((w) => w > wanted);
  if (wanted >= 400 && wanted <= 500)
    return above.filter((w) => w <= 500)[0] ?? below[0] ?? above[0];
  return wanted < 400 ? (below[0] ?? above[0]) : (above[0] ?? below[0]);
}

/**
 * The project face that serves a font a text asks for: the same family (any case), the same slant
 * when it has one, a face covering the weight, else the nearest weight (the font loader's rule).
 */
export function faceFor(project: Project, font: UsedFont): Project["fonts"][number] | undefined {
  const family = project.fonts.filter(
    (f) => f.family.toLowerCase() === font.family.trim().toLowerCase(),
  );
  const slant = family.filter((f) => f.italic === font.italic);
  const pool = slant.length > 0 ? slant : family;
  const exact = pool.find((f) => weightFits(f, font.weight));
  if (exact) return exact;
  const best = nearestWeight(
    pool.map((f) => f.weight),
    font.weight,
  );
  return pool.find((f) => f.weight === best);
}

/**
 * Faces the project's text uses, by id: the face serving each font a text asks for. A face in use
 * cannot be removed, and faces not in this set are unused.
 */
export function fontsInUse(project: Project): Set<string> {
  const used = new Set<string>();
  for (const font of textFontsInUse(project)) {
    const face = faceFor(project, font);
    if (face) used.add(face.id);
  }
  return used;
}

/** Fonts the project's text asks for that no project face serves (they show in a stand-in). */
export function fontsWithoutFace(project: Project): UsedFont[] {
  return textFontsInUse(project).filter((font) => !faceFor(project, font));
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

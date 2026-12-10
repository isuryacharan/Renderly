// Colour commands (S2.6): the project's colour lookup tables. The `.cube` file itself is written
// to the project folder by the importer before `lut.add`; removing a LUT leaves the file (the
// cache clean-up deletes unreferenced files), so undo brings it back intact.

import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { Id, Lut } from "./schema";

/** Adds a LUT the importer has stored in the project folder. */
export const AddLut = defineCommand({
  type: "lut.add",
  payload: Lut,
  label: ({ name }) => `Import LUT ${name}`,
  apply: (project, lut) => {
    if (project.luts.some((l) => l.id === lut.id))
      throw new CommandError("rejected", `LUT ${lut.id} is already in the project`, "id");
    project.luts.push(lut);
  },
});

/** Removes LUTs no clip uses; a LUT in use is refused, so no grade disappears by surprise. */
export const RemoveLuts = defineCommand({
  type: "lut.remove",
  payload: z.strictObject({ ids: z.array(Id).min(1) }),
  label: ({ ids }) => `Remove ${ids.length} LUT${ids.length === 1 ? "" : "s"}`,
  apply: (project, { ids }) => {
    for (const id of ids) {
      if (!project.luts.some((l) => l.id === id))
        throw new CommandError("not-found", `No LUT ${id}`, "ids");
      const used = project.sequences.some((s) =>
        s.tracks.some((t) =>
          t.clips.some((c) =>
            (c.components as { type: string; lut?: string }[]).some(
              (k) => k.type === "lut" && k.lut === id,
            ),
          ),
        ),
      );
      if (used) throw new CommandError("rejected", "The LUT is used by clips", "ids");
    }
    project.luts = project.luts.filter((l) => !ids.includes(l.id));
  },
});

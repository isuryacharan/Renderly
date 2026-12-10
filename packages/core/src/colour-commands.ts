// Colour commands (S2.6): the project's colour lookup tables. The `.cube` file itself is written
// to the project folder by the importer before `lut.add`; removing a LUT leaves the file (the
// cache clean-up deletes unreferenced files), so undo brings it back intact. And (S6.1) the
// curves of a clip's `curves` component.

import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { Id, Lut } from "./schema";
import { componentDefaults } from "./components";
import { CURVE_CHANNELS, CurvePointsSchema } from "./colour-depth";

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

/**
 * Sets one curve of the `curves` component (S6.1) on several clips in one step; clips without the
 * component get it, the other curves at the identity. A drag in the curve editor is a gesture of
 * this command, so one undo step.
 */
export const SetCurve = defineCommand({
  type: "curves.set",
  payload: z.strictObject({
    clips: z.array(Id).min(1),
    channel: z.enum(CURVE_CHANNELS),
    points: CurvePointsSchema,
  }),
  label: ({ channel, clips }) =>
    `Change the ${channel} curve${clips.length > 1 ? ` on ${clips.length} clips` : ""}`,
  apply: (project, { clips, channel, points }) => {
    for (const id of clips) {
      const clip = project.sequences
        .flatMap((s) => s.tracks.flatMap((t) => t.clips))
        .find((c) => c.id === id);
      if (!clip) throw new CommandError("not-found", `No clip ${id}`, "clips");
      const components = clip.components as Record<string, unknown>[];
      let target = components.find((c) => c["type"] === "curves");
      if (!target) {
        target = componentDefaults("curves");
        components.push(target);
      }
      target[channel] = points.map((p) => [p[0], p[1]]);
    }
  },
});

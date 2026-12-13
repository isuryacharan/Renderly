// The reverse command (S9.5, decision 0052); the rules it keeps are in reverse.ts.

import type { Draft } from "immer";
import { CommandError, defineCommand } from "./commands";
import type { Clip, Project } from "./schema";
import { Id } from "./schema";
import { beatMarkerId, isBeatMarker } from "./layout";
import { isReversed, reversedSource } from "./reverse";
import { isRemapped } from "./remap";
import { isImage, sourceSpan } from "./timeline";
import { withLinked } from "./timeline-commands";
import { z } from "./zod";

type AnyComponent = Record<string, unknown>;

const plural = (n: number) => `${n} clip${n === 1 ? "" : "s"}`;

/**
 * Plays clips backwards, or forwards again. Each clip keeps its place, its length, its speed (a
 * speed curve keeps its shape in playing order) and the footage it covers; its keys and effects
 * keep their times on the clip. Clip markers stay on their pictures. Linked sound turns with its
 * picture. Freeze frames, texts and captions are left as they are; a compound clip is refused.
 */
export const ReverseClips = defineCommand({
  type: "clip.reverse",
  payload: z.strictObject({
    clips: z.array(Id).min(1),
    reversed: z.boolean(),
    linked: z.boolean().default(true),
  }),
  label: ({ clips, reversed }) =>
    `${reversed ? "Reverse" : "Play forwards"} ${plural(clips.length)}`,
  apply: (project, { clips, reversed, linked }) => {
    const all = linked ? withLinked(project, clips) : clips;
    let turned = 0;
    let remapped = false;
    for (const id of all) {
      const clip = unlockedClip(project, id);
      if (clip.sequence !== undefined) {
        if (!clips.includes(id)) continue;
        throw new CommandError("rejected", "A compound clip cannot play backwards", "clips");
      }
      if (isImage(project.media.find((m) => m.id === clip.media))) {
        if (!clips.includes(id)) continue;
        throw new CommandError("rejected", "An image cannot play backwards", "clips");
      }
      if (clip.media === undefined || clip.speed === 0) continue;
      if (isRemapped(clip)) {
        remapped = true;
        continue;
      }
      turned++;
      if (isReversed(clip) === reversed) continue;
      const media = project.media.find((m) => m.id === clip.media);
      if (!media) throw new CommandError("not-found", `No media ${clip.media}`, "clips");
      clip.in = reversedSource(media.duration, clip.in + sourceSpan(clip));
      if (clip.markers)
        clip.markers = clip.markers
          .map((m) => {
            const t = Math.max(0, reversedSource(media.duration, m.t));
            // A beat marker (S8.4) is known by the id its time gives, so it stays one.
            return { ...m, id: isBeatMarker({ ...m }) ? beatMarkerId(t) : m.id, t };
          })
          .reverse();
      const components = clip.components as AnyComponent[];
      if (reversed) components.push({ type: "reverse" });
      else
        components.splice(
          components.findIndex((c) => c["type"] === "reverse"),
          1,
        );
    }
    if (turned === 0 && remapped)
      throw new CommandError(
        "rejected",
        "A remapped clip plays backwards where its time remap runs down",
        "clips",
      );
    if (turned === 0)
      throw new CommandError(
        "rejected",
        "Only clips of video or sound that play can be reversed",
        "clips",
      );
  },
});

function unlockedClip(project: Draft<Project>, id: string): Draft<Clip> {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (!clip) continue;
      if (track.locked) throw new CommandError("rejected", `Track ${track.id} is locked`, "clips");
      return clip;
    }
  throw new CommandError("not-found", `No clip ${id}`, "clips");
}

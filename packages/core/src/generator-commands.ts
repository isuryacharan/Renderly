// Generator clips (S12.1, schema version 32, decision 0061): `generator.add` puts a clip whose
// picture a pack's generator item makes on a video track, pinning its pack like an effect's;
// `generator.seed` gives it another variation. Its parameters, keys and version change through the
// effects' commands, which name it by its id (`effect.set`, `effect.update`, `keyframe.*`).

import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { componentDefaults, EffectParamValue } from "./components";
import { pinPack } from "./effect-commands";
import { stableHash } from "./evaluate";
import { Flicks, Id } from "./schema";
import { AddClips } from "./timeline-commands";

const Seed = z.int().min(0).max(0xffffffff);

/** The seed a new generator starts with: its own, the same whenever the command is replayed. */
const seedOf = (id: string) => parseInt(stableHash(["generator", id]).slice(0, 8), 16) >>> 0;

export const AddGenerator = defineCommand({
  type: "generator.add",
  payload: z.strictObject({
    track: Id,
    mode: z.enum(["overwrite", "insert"]).default("overwrite"),
    /** The new clip's id (made by the caller, so the command is deterministic). */
    id: Id,
    start: Flicks,
    duration: z.int().positive(),
    pack: z.string().min(1).max(64),
    item: z.string().min(1).max(64),
    version: z.string().regex(/^\d+\.\d+\.\d+$/, "must be MAJOR.MINOR.PATCH"),
    /** The pack's content hash; needed for every pack but the app's own (`builtin.`). */
    hash: z
      .string()
      .regex(/^sha256-[A-Za-z0-9+/=]+$/, "must be a sha256 content hash")
      .optional(),
    /** Values to start from; every parameter left out is at the item's default. */
    params: z.record(z.string(), EffectParamValue).default({}),
    /** What its randomness starts from; from the clip's id when left out. */
    seed: Seed.optional(),
  }),
  label: ({ item }) => `Add the ${item} generator`,
  apply: (
    project,
    { track, mode, id, start, duration, pack, item, version, hash, params, seed },
  ) => {
    pinPack(project, pack, version, hash);
    const generator = {
      type: "generator",
      id,
      pack,
      item,
      version,
      seed: seed ?? seedOf(id),
      params,
    };
    const payload = AddClips.payload.parse({
      track,
      mode,
      clips: [{ id, start, duration, components: [componentDefaults("transform"), generator] }],
    });
    AddClips.apply(project, payload);
  },
});

/** Another variation of a generator: its randomness starts from `seed`. */
export const SetGeneratorSeed = defineCommand({
  type: "generator.seed",
  payload: z.strictObject({ clip: Id, seed: Seed }),
  label: () => "Change the generator's variation",
  apply: (project, { clip: id, seed }) => {
    for (const sequence of project.sequences)
      for (const track of sequence.tracks) {
        const clip = track.clips.find((c) => c.id === id);
        if (!clip) continue;
        if (track.locked) throw new CommandError("rejected", `Track ${track.id} is locked`, "clip");
        const generator = (clip.components as Record<string, unknown>[]).find(
          (c) => c["type"] === "generator",
        );
        if (!generator) throw new CommandError("rejected", "The clip is not a generator", "clip");
        generator["seed"] = seed;
        return;
      }
    throw new CommandError("not-found", `No clip ${id}`, "clip");
  },
});

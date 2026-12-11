// Which mask a command acts on (version 28, S7.5): a clip may hold several masks, each named by
// an id. A command that names one acts on it; one that names none acts on the first, made with
// its defaults when the clip has none (as every clip had one mask before).

import { CommandError } from "./commands";
import { componentDefaults } from "./components";
import { deriveId } from "./ids";

type Component = Record<string, unknown>;

/** A new mask id for `clip`, derived from its id and not used by its other masks. */
export function newMaskId(clip: { id: string; components: unknown[] }): string {
  const used = new Set(
    (clip.components as Component[]).filter((c) => c["type"] === "mask").map((c) => c["id"]),
  );
  for (let n = 0; ; n++) {
    const id = deriveId(`${clip.id}mask${n}`);
    if (!used.has(id)) return id;
  }
}

/**
 * The mask `id` of `clip`, or its first mask when `id` is left out; with `add`, a first mask is
 * made (defaults, a new id) when the clip has none. Null when there is none to act on.
 */
export function maskOn(
  clip: { id: string; components: unknown[] },
  id: string | undefined,
  add: boolean,
): Component | null {
  const components = clip.components as Component[];
  if (id !== undefined) {
    const found = components.find((c) => c["type"] === "mask" && c["id"] === id);
    if (!found) throw new CommandError("not-found", `The clip has no mask ${id}`, "mask");
    return found;
  }
  const first = components.find((c) => c["type"] === "mask");
  if (first || !add) return first ?? null;
  const made = { ...componentDefaults("mask"), id: newMaskId(clip) };
  components.push(made);
  return made;
}

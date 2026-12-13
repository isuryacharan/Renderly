// Generators (S12.1) in the editor: a clip's generator, its name, and the variation it shows.

import { effectItemKey, type Clip } from "@renderly/core";
import { effectLibrary } from "./library";

export interface GeneratorUse {
  type: "generator";
  id: string;
  pack: string;
  item: string;
  version: string;
  seed: number;
}

/** The clip's generator, or null for any other clip. */
export const generatorOf = (clip: Clip): GeneratorUse | null =>
  (clip.components as { type: string }[]).find((c): c is GeneratorUse => c.type === "generator") ??
  null;

/** The name of a clip's generator (its item id while its pack is not here); null for other clips. */
export function generatorName(clip: Clip): string | null {
  const use = generatorOf(clip);
  return use && (effectLibrary.info(effectItemKey(use))?.name ?? use.item);
}

/** The seed after `seed`: "Another variation" walks the same list for everyone, so it can be undone and repeated. */
export function nextSeed(seed: number): number {
  return (Math.imul(seed, 1664525) + 1013904223) >>> 0;
}

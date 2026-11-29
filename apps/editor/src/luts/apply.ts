// The library's LUTs tab (owner's request of 2026-11-30): what it lists and how a LUT reaches a
// clip. It lists the project's own LUTs and the pack filters installed in this browser. Applying
// one sets the clips' `lut` component through `component.setMany`; a filter the project does not
// have yet is first written into the project's luts/ folder as `.cube` text and added with
// `lut.add`, in the same undo step. A filter whose table the project already holds reuses that
// LUT instead of adding a copy.

import type { LutData } from "@renderly/engine";
import type { ProjectLut, ProjectStore } from "@renderly/core";
import type { FilterEntry } from "./filters";
import { sameLut } from "./png-lut";

/** Library keys of LUT tiles: a project LUT by id, a pack filter by `pack/item@version`. */
export const projectLutKey = (id: string) => `lut:${id}`;
export const filterKey = (key: string) => `filter:${key}`;
export const isLutKey = (key: string) => key.startsWith("lut:") || key.startsWith("filter:");

/** What the tab needs of the project's LUTs (`ProjectLuts`). */
export interface LutShelf {
  get(id: string): LutData | undefined;
  all(): ReadonlyMap<string, LutData>;
  write(
    text: string,
    fallbackName: string,
  ): Promise<{ ok: true; lut: ProjectLut } | { ok: false; reason: string }>;
}

/** What the filter library offers (`FilterLibrary`). */
export interface FilterShelf {
  get(key: string): FilterEntry | undefined;
}

export type LutApplyResult = { ok: true; lut: string } | { ok: false; message: string };

/** The project LUT holding exactly `table`, if there is one. */
export function matchingLut(
  luts: readonly ProjectLut[],
  shelf: Pick<LutShelf, "get">,
  table: LutData,
): string | undefined {
  return luts.find((l) => {
    const loaded = shelf.get(l.id);
    return loaded !== undefined && sameLut(loaded, table);
  })?.id;
}

/**
 * Puts the LUT `key` names on `clips`, in one undo step: a project LUT at the clips' intensity, a
 * filter at its own starting intensity (written into the project first when it is new there).
 */
export async function applyLut(
  store: ProjectStore,
  luts: LutShelf,
  filters: FilterShelf,
  key: string,
  clips: readonly string[],
): Promise<LutApplyResult> {
  if (clips.length === 0)
    return { ok: false, message: "Select a clip or an adjustment layer to apply the LUT to." };
  if (key.startsWith("lut:")) {
    const id = key.slice("lut:".length);
    if (!store.project.luts.some((l) => l.id === id))
      return { ok: false, message: "That LUT is no longer in the project." };
    return set(store, clips, id, null, null);
  }
  const filter = key.startsWith("filter:") ? filters.get(key.slice("filter:".length)) : undefined;
  if (!filter) return { ok: false, message: "That LUT is not in the library." };
  const existing = matchingLut(store.project.luts, luts, filter.lut);
  if (existing) return set(store, clips, existing, null, filter.item.intensity);
  const written = await luts.write(filter.text, filter.item.name);
  if (!written.ok) return { ok: false, message: written.reason };
  // The project lists it under the item's name, as the tab showed it (not the file's title).
  const lut = { ...written.lut, name: filter.item.name };
  return set(store, clips, lut.id, lut, filter.item.intensity);
}

function set(
  store: ProjectStore,
  clips: readonly string[],
  id: string,
  add: ProjectLut | null,
  intensity: number | null,
): LutApplyResult {
  let failure: string | null = null;
  const fail = (result: ReturnType<ProjectStore["dispatch"]>) => {
    if (!result.ok) failure = result.error.message;
    return result.ok;
  };
  const ok = store.transaction(add ? `Apply LUT ${add.name}` : "Apply LUT", () => {
    if (add && !fail(store.dispatch({ type: "lut.add", payload: add }))) return false;
    if (
      !fail(
        store.dispatch({
          type: "component.setMany",
          payload: { clips: [...clips], component: "lut", field: "lut", value: id },
        }),
      )
    )
      return false;
    if (intensity === null) return true;
    return fail(
      store.dispatch({
        type: "component.setMany",
        payload: { clips: [...clips], component: "lut", field: "intensity", value: intensity },
      }),
    );
  });
  return ok ? { ok: true, lut: id } : { ok: false, message: failure ?? "Could not apply the LUT." };
}

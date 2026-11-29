// The library's LUTs tab (owner's request of 2026-11-30): the project's own LUTs and the pack
// filters installed in this browser, each with a thumbnail of it over the sample picture rendered
// by the engine's thumbnail worker (the compositor's own LUT stage). Click applies one to the
// selected clips, "+" to the clip under the playhead, a drag onto a clip in the timeline applies it
// there; "Import LUT" adds a `.cube` file to the project. Applying goes through commands
// (`apply.ts`), one undo step each.

import type { ProjectStore, ViewStore } from "@renderly/core";
import { useToast } from "@renderly/ui/react";
import { useEffect, useMemo, useRef } from "react";
import { ActionTextButton } from "../actions/react";
import { useActions } from "../actions/react";
import type { ProjectLuts } from "../colour/luts";
import { setLutApplier } from "../effects/apply";
import { EffectsLibrary, type LibrarySource } from "../effects/EffectsLibrary";
import {
  itemThumbnailUrl,
  itemThumbnailsVersion,
  requestLutThumbnail,
  subscribeItemThumbnails,
} from "../effects/item-thumbnails";
import type { LibraryEntry } from "../effects/library";
import { libraryPrefs } from "../effects/prefs";
import { t } from "../i18n";
import { applyLut, filterKey, matchingLut, projectLutKey, type LutShelf } from "./apply";
import { filterLibrary } from "./filters";

/**
 * The tab's tiles: the project's LUTs first (in the order they were added), then filters. A
 * project LUT that is a copy of an installed filter (applied from it) shows as that filter only.
 */
export function lutEntries(
  store: ProjectStore,
  luts: Pick<LutShelf, "get">,
  filters: typeof filterLibrary = filterLibrary,
): LibraryEntry[] {
  const installed = filters.all();
  const copies = new Set(
    installed.flatMap((f) => matchingLut(store.project.luts, luts, f.lut) ?? []),
  );
  const own = store.project.luts
    .filter((l) => !copies.has(l.id))
    .map((l) => ({
      key: projectLutKey(l.id),
      kind: "lut",
      name: l.name,
      description: t("library.lut.size", { size: l.size }),
      category: "project",
      tags: [],
      builtin: false,
    }));
  const packs = installed.map((f) => ({
    key: filterKey(f.key),
    kind: "lut",
    name: f.item.name,
    description: f.item.description ?? "",
    category: f.item.category ?? "other",
    tags: f.item.tags ?? [],
    builtin: f.pack.startsWith("builtin."),
  }));
  return [...own, ...packs];
}

function lutSource(store: ProjectStore, luts: ProjectLuts): LibrarySource {
  let version = 0;
  const listeners = new Set<() => void>();
  const bump = () => {
    version++;
    for (const listener of listeners) listener();
  };
  let stops: (() => void)[] = [];
  const table = (key: string) =>
    key.startsWith("lut:")
      ? luts.get(key.slice("lut:".length))
      : filterLibrary.get(key.slice("filter:".length))?.lut;
  return {
    kind: "lut",
    entries: () => lutEntries(store, luts),
    subscribe: (listener) => {
      if (listeners.size === 0)
        stops = [store.subscribe(bump), luts.subscribe(bump), filterLibrary.subscribe(bump)];
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) for (const stop of stops.splice(0)) stop();
      };
    },
    revision: () => version,
    thumbnailUrl: itemThumbnailUrl,
    requestThumbnail: (key) => void requestLutThumbnail(key, table(key)),
    subscribeThumbnails: subscribeItemThumbnails,
    thumbnailsVersion: itemThumbnailsVersion,
    problem: (key) =>
      key.startsWith("lut:") && luts.problem(key.slice("lut:".length))
        ? t("library.lut.cannotRead")
        : undefined,
    applyAction: "luts.apply",
    addAction: "luts.addAtPlayhead",
    icon: "image",
    hoverPreview: false,
    draggable: true,
  };
}

export function LutLibrary({
  store,
  view,
  readOnly,
  luts,
}: {
  store: ProjectStore;
  view: ViewStore;
  readOnly: boolean;
  luts: ProjectLuts;
}) {
  const actions = useActions();
  const toast = useToast();
  const picker = useRef<HTMLInputElement>(null);
  const source = useMemo(() => lutSource(store, luts), [store, luts]);

  useEffect(() => {
    const apply = async (key: string, clips: readonly string[]) => {
      const result = await applyLut(store, luts, filterLibrary, key, clips);
      if (!result.ok) return result;
      libraryPrefs.used(key);
      return { ok: true as const };
    };
    actions.attach({ luts: { apply, importFile: () => picker.current?.click() } });
    setLutApplier((key, clips) => {
      void apply(key, clips).then((result) => {
        if (!result.ok) toast(result.message, { kind: "danger" });
      });
    });
    return () => {
      actions.attach({ luts: null });
      setLutApplier(null);
    };
  }, [actions, store, luts, toast]);

  const importLut = async (file: File) => {
    const result = await luts.import(file);
    if (!result.ok) toast(result.reason, { kind: "danger" });
  };

  return (
    <>
      <EffectsLibrary
        store={store}
        view={view}
        readOnly={readOnly}
        source={source}
        toolbar={<ActionTextButton id="luts.import" />}
      />
      <input
        ref={picker}
        type="file"
        accept=".cube"
        hidden
        aria-label={t("library.lut.importLabel")}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void importLut(file);
        }}
      />
    </>
  );
}

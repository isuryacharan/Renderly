// The library's LUTs tab (owner's request of 2026-11-30): the project's own LUTs, the filters of
// the app's pack catalogue (listed from its index, with its still and preview, before their pack
// is fetched) and the pack filters installed in this browser. Tiles without a still show the LUT
// over the sample picture, rendered by the engine's thumbnail worker (the compositor's own LUT
// stage). A catalogue filter's pack is fetched (once, then from the pack cache) when it is first
// applied. Click applies one to the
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
import { catalogue } from "../effects/catalogue";
import { EffectsLibrary, type LibrarySource } from "../effects/EffectsLibrary";
import {
  itemThumbnailUrl,
  itemThumbnailsVersion,
  requestLutThumbnail,
  subscribeItemThumbnails,
} from "../effects/item-thumbnails";
import { effectLibrary, type LibraryEntry } from "../effects/library";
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
  listed: Pick<typeof catalogue, "items" | "url"> = catalogue,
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
  // The catalogue's filters, loaded or not (their stills and previews from its index), then
  // installed ones it does not list.
  const media = (path: string | undefined) => (path ? listed.url(path) : undefined);
  const indexed: LibraryEntry[] = listed
    .items()
    .filter((i) => i.kind === "filter")
    .map((i) => {
      const thumbnail = media(i.thumbnail);
      const preview = media(i.preview);
      return {
        key: filterKey(i.key),
        kind: "lut",
        name: i.name,
        description: i.description ?? "",
        category: i.category ?? "other",
        tags: i.tags ?? [],
        builtin: i.pack.startsWith("builtin."),
        ...(thumbnail ? { thumbnail } : {}),
        ...(preview ? { preview } : {}),
      };
    });
  const known = new Set(indexed.map((e) => e.key));
  const packs = installed
    .filter((f) => !known.has(filterKey(f.key)))
    .map((f) => ({
      key: filterKey(f.key),
      kind: "lut",
      name: f.item.name,
      description: f.item.description ?? "",
      category: f.item.category ?? "other",
      tags: f.item.tags ?? [],
      builtin: f.pack.startsWith("builtin."),
    }));
  return [...own, ...indexed, ...packs];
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
        stops = [
          store.subscribe(bump),
          luts.subscribe(bump),
          filterLibrary.subscribe(bump),
          // The catalogue's index arrives with the effect library.
          effectLibrary.subscribe(bump),
        ];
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

  // A project LUT applied from a catalogue filter is listed as that filter, which takes its table:
  // once the project has LUTs, the catalogue's filter packs are fetched (once; they are small).
  useEffect(() => {
    const asked = new Set<string>();
    const check = () => {
      if (store.project.luts.length === 0) return;
      for (const item of catalogue.items())
        if (item.kind === "filter" && !filterLibrary.get(item.key) && !asked.has(item.key)) {
          asked.add(item.key);
          void effectLibrary.loadPack(item.pack, item.version);
        }
    };
    check();
    const stops = [store.subscribe(check), effectLibrary.subscribe(check)];
    return () => stops.forEach((stop) => stop());
  }, [store]);

  useEffect(() => {
    const apply = async (key: string, clips: readonly string[]) => {
      // A catalogue filter not yet here: its pack is fetched first (once, then from the cache).
      const filter = key.startsWith("filter:") ? key.slice("filter:".length) : null;
      const listed = filter && !filterLibrary.get(filter) ? catalogue.item(filter) : undefined;
      if (listed) {
        const reasons = await effectLibrary.loadPack(listed.pack, listed.version);
        if (reasons)
          return {
            ok: false as const,
            message: `${listed.name} could not be loaded: ${reasons.join("; ")}.`,
          };
      }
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

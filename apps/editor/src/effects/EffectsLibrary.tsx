// The library's item tabs (S3.4; Transitions and LUTs tabs from the owner's requests of
// 2026-11-30): every item of one kind, by category, with search, favourites and recently used.
// One panel serves every kind; a `LibrarySource` says where its items, thumbnails and actions come
// from. Each tile's thumbnail is the pack catalogue's still of the item, loaded when the tile first
// comes into view (an item without one, such as a pack added by hand or a project LUT, is rendered
// by the engine on the sample picture instead); pointing at or focusing a tile plays its animated
// preview over the still, fetched then (once).
//
// - Effects: pointing at a tile (or focusing it) shows the effect on the selected clip, else on the
//   clip the "+" would add it to, through the engine's preview override: no command, no undo
//   step, nothing saved; leaving the tile puts the picture back. Click applies it to the selected
//   clips, "+" to the clip under the playhead; a tile can be dragged onto a clip or effect track.
// - Transitions: click puts it on the cuts after the selected clips, "+" on the cut nearest the
//   playhead, and a tile can be dragged onto a cut in the timeline.
// - LUTs (LutLibrary.tsx): click applies it to the selected clips, "+" to the clip under the
//   playhead, and a tile can be dragged onto a clip.

import type { ProjectStore, ViewStore } from "@renderly/core";
import { Icon, IconButton, Select, type IconName } from "@renderly/ui/react";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useActions } from "../actions/react";
import { englishKeys, t, type MessageKey } from "../i18n";
import { startEffectDrag } from "../timeline/drag";
import { previewTarget } from "./apply";
import { effectLibrary, type LibraryEntry } from "./library";
import { libraryPrefs } from "./prefs";
import { previewsVersion, previewUrl, requestPreview, subscribePreviews } from "./previews";
import {
  requestThumbnail,
  subscribeThumbnails,
  thumbnailUrl,
  thumbnailsVersion,
} from "./thumbnails";
import { transitionLibrary } from "./transitions";
import { storeRevision, subscribeWithStore, withStore } from "../store/library-entries";
import {
  itemThumbnailUrl,
  itemThumbnailsVersion,
  requestTransitionThumbnail,
  subscribeItemThumbnails,
} from "./item-thumbnails";

/** The order categories are listed in; any other category follows, by name. */
const CATEGORY_ORDER = [
  "project",
  "personal",
  "animation-in",
  "animation-out",
  "animation-combo",
  "speed",
  "easing",
  "adjustment",
  "background",
  "texture",
  "shapes",
  "animated",
  "basic",
  "looks",
  "people",
  "film",
  "glitch",
  "retro",
  "light",
  "cinematic",
  "wipe",
  "slide",
  "motion",
];

export function categoryLabel(category: string): string {
  const key = `library.category.${category}`;
  return englishKeys.includes(key as MessageKey)
    ? t(key as "library.category.other")
    : category.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
}

const rank = (category: string) => {
  const i = CATEGORY_ORDER.indexOf(category);
  return i < 0 ? CATEGORY_ORDER.length : i;
};

/** Search: every word must start a word of the name, a tag or the category (or sit in the name). */
export function matches(entry: LibraryEntry, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = [entry.name, entry.category, categoryLabel(entry.category), ...entry.tags]
    .join(" ")
    .toLowerCase();
  const starts = haystack.split(/[\s-]+/);
  return words.every(
    (w) => starts.some((s) => s.startsWith(w)) || entry.name.toLowerCase().includes(w),
  );
}

/** Where one tab's items, thumbnails and actions come from. */
export interface LibrarySource {
  kind: "effect" | "generator" | "transition" | "lut" | "preset" | "sticker";
  entries(): LibraryEntry[];
  subscribe(listener: () => void): () => void;
  /** Changes whenever the list (or anything a tile shows) changes. */
  revision(): number;
  thumbnailUrl(key: string): string | undefined;
  requestThumbnail(key: string): void;
  subscribeThumbnails(listener: () => void): () => void;
  thumbnailsVersion(): number;
  /** Why an item cannot be used, shown on its tile. */
  problem?(key: string): string | undefined;
  /** The action a click on a tile runs, and the one its "+" runs (both with `{ key }`). */
  applyAction: string;
  addAction: string;
  /** The icon a tile shows until its thumbnail is made. */
  icon: IconName;
  /** Pointing at a tile previews it on a clip (effects only). */
  hoverPreview: boolean;
  /** Tiles can be dragged onto clips in the timeline. */
  draggable: boolean;
}

export const effectSource: LibrarySource = {
  kind: "effect",
  // Installed effects, then the store's not installed yet (S3.8).
  entries: () => withStore("effect", effectLibrary.entries()),
  subscribe: (l) => subscribeWithStore((m) => effectLibrary.subscribe(m), l),
  revision: () => effectLibrary.revision + storeRevision(),
  thumbnailUrl,
  requestThumbnail: (key) => void requestThumbnail(key),
  subscribeThumbnails,
  thumbnailsVersion,
  problem: (key) => (effectLibrary.statusOf(key)?.error ? t("library.cannotRun") : undefined),
  applyAction: "effects.apply",
  addAction: "effects.addAtPlayhead",
  icon: "effect",
  hoverPreview: true,
  draggable: true,
};

/** Generators (S12.1) are effect items that make their own picture: a click adds a clip. */
export const generatorSource: LibrarySource = {
  ...effectSource,
  kind: "generator",
  entries: () => withStore("generator", effectLibrary.entries("generator")),
  applyAction: "generators.apply",
  addAction: "generators.addAtPlayhead",
  icon: "generator",
  hoverPreview: false,
  draggable: false,
};

export const transitionSource: LibrarySource = {
  kind: "transition",
  entries: () => withStore("transition", transitionLibrary.entries()),
  subscribe: (l) => subscribeWithStore((m) => transitionLibrary.subscribe(m), l),
  revision: () => transitionLibrary.revision + storeRevision(),
  thumbnailUrl: itemThumbnailUrl,
  requestThumbnail: (key) => void requestTransitionThumbnail(key),
  subscribeThumbnails: subscribeItemThumbnails,
  thumbnailsVersion: itemThumbnailsVersion,
  applyAction: "transitions.apply",
  addAction: "transitions.addAtPlayhead",
  icon: "crossfade",
  hoverPreview: false,
  draggable: true,
};

/** Words that differ by tab. */
function words(kind: LibrarySource["kind"]) {
  if (kind === "transition")
    return {
      search: t("library.search.transition"),
      results: t("library.results.transition"),
      favourites: t("library.empty.favourites.transition"),
      recent: t("library.empty.recent.transition"),
      hint: t("library.hint.transition"),
      none: t("library.empty.transition"),
    };
  if (kind === "preset" || kind === "sticker" || kind === "generator")
    return {
      search: t(`library.search.${kind}`),
      results: t(`library.results.${kind}`),
      favourites: t(`library.empty.favourites.${kind}`),
      recent: t(`library.empty.recent.${kind}`),
      hint: t(`library.hint.${kind}`),
      none: t(`library.empty.${kind}`),
    };
  if (kind === "lut")
    return {
      search: t("library.search.lut"),
      results: t("library.results.lut"),
      favourites: t("library.empty.favourites.lut"),
      recent: t("library.empty.recent.lut"),
      hint: t("library.hint.lut"),
      none: t("library.empty.lut"),
    };
  return {
    search: t("library.search"),
    results: t("library.results"),
    favourites: t("library.empty.favourites"),
    recent: t("library.empty.recent"),
    hint: t("library.hint"),
    none: null,
  };
}

function useStore<T>(subscribe: (listener: () => void) => () => void, read: () => T): T {
  return useSyncExternalStore(subscribe, read);
}

export function EffectsLibrary({
  store,
  view,
  readOnly,
  source,
  toolbar,
}: {
  store: ProjectStore;
  view: ViewStore;
  readOnly: boolean;
  /** The kind of item this tab lists, and where it comes from. */
  source: LibrarySource;
  /** More controls for the toolbar (the LUTs tab's import button). */
  toolbar?: ReactNode;
}) {
  const revision = useStore(
    (l) => source.subscribe(l),
    () => source.revision(),
  );
  useStore(
    (l) => libraryPrefs.subscribe(l),
    () => libraryPrefs.revision,
  );
  const [query, setQuery] = useState("");
  const [show, setShow] = useState("all");
  const text = words(source.kind);
  const entries = source.entries();
  const categories = [...new Set(entries.map((e) => e.category))].sort(
    (a, b) => rank(a) - rank(b) || a.localeCompare(b),
  );

  let listed: LibraryEntry[];
  if (show === "favourites") listed = entries.filter((e) => libraryPrefs.isFavourite(e.key));
  else if (show === "recent")
    listed = libraryPrefs
      .recent()
      .map((key) => entries.find((e) => e.key === key))
      .filter((e): e is LibraryEntry => e !== undefined);
  else if (show.startsWith("category:"))
    listed = entries.filter((e) => e.category === show.slice("category:".length));
  else listed = entries;
  listed = listed.filter((e) => matches(e, query));
  // Grouped by category, except in the recent list (newest first) and while searching.
  const grouped = show === "all" && query.trim() === "";
  const groups = grouped
    ? categories
        .map((category) => ({ category, items: listed.filter((e) => e.category === category) }))
        .filter((g) => g.items.length > 0)
    : [{ category: "", items: listed }];

  const empty =
    listed.length > 0
      ? null
      : query.trim()
        ? t("library.empty.search", { query: query.trim() })
        : show === "favourites"
          ? text.favourites
          : show === "recent"
            ? text.recent
            : text.none;

  return (
    <div className="r-library" data-library={source.kind}>
      <div className="r-library__toolbar">
        <label className="r-field r-field--sm r-library__search">
          <Icon name="search" />
          <input
            type="search"
            aria-label={text.search}
            placeholder={t("library.searchPlaceholder")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <Select
          className="r-library__show"
          size="sm"
          aria-label={t("library.show")}
          value={show}
          options={[
            { value: "all", label: t("library.show.all") },
            { value: "favourites", label: t("library.show.favourites") },
            { value: "recent", label: t("library.show.recent") },
            ...categories.map((c) => ({ value: `category:${c}`, label: categoryLabel(c) })),
          ]}
          onChange={setShow}
        />
      </div>
      {toolbar && <div className="r-library__toolbar">{toolbar}</div>}
      <p className="r-library__hint text-small">{text.hint}</p>
      {empty && (
        <p className="r-library__empty text-small" role="status">
          {empty}
        </p>
      )}
      {groups.map((group) => (
        <section
          key={group.category || "all"}
          className="r-library__group"
          aria-label={group.category ? categoryLabel(group.category) : text.results}
        >
          {group.category && (
            <h3 className="r-library__heading text-caption">{categoryLabel(group.category)}</h3>
          )}
          <ul className="r-library__items">
            {group.items.map((entry) => (
              <Tile
                key={entry.key}
                entry={entry}
                source={source}
                revision={revision}
                store={store}
                view={view}
                readOnly={readOnly}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Tile({
  entry,
  source,
  revision,
  store,
  view,
  readOnly,
}: {
  entry: LibraryEntry;
  source: LibrarySource;
  /** The source's revision: a thumbnail that could not be made yet is asked for again. */
  revision: number;
  store: ProjectStore;
  view: ViewStore;
  readOnly: boolean;
}) {
  const actions = useActions();
  const ref = useRef<HTMLLIElement>(null);
  const hovering = useRef(false);
  // Pointed at or focused: the tile plays its animated preview, fetched now (once).
  const [shown, setShown] = useState(false);
  useStore(source.subscribeThumbnails, source.thumbnailsVersion);
  useStore(subscribePreviews, previewsVersion);
  const url = entry.thumbnail ?? source.thumbnailUrl(entry.key);
  const playing = shown && entry.preview ? previewUrl(entry.preview) : undefined;
  const problem = source.problem?.(entry.key);
  // A store item not installed yet (S3.8): a click installs its pack; no live preview, no drag.
  const inStore = entry.download === "available" || entry.download === "downloading";

  // The thumbnail is made when the tile first comes into view.
  useEffect(() => {
    const element = ref.current;
    if (!element || url) return;
    const seen = new IntersectionObserver((records) => {
      if (records.some((r) => r.isIntersecting)) {
        seen.disconnect();
        source.requestThumbnail(entry.key);
      }
    });
    seen.observe(element);
    return () => seen.disconnect();
  }, [entry.key, url, source, revision]);

  const preview = (on: boolean) => {
    setShown(on);
    if (on) {
      if (entry.preview) void requestPreview(entry.preview);
      // The live preview on the clip needs the item's pack (fetched once, then cached).
      if (source.hoverPreview && !inStore) void effectLibrary.load(entry.key);
    }
    const link = actions.ctx.link;
    if (!source.hoverPreview || inStore || !link) return;
    if (!on) {
      if (hovering.current && link.previewing?.key === entry.key) link.previewEffect(null);
      hovering.current = false;
      return;
    }
    const clip = previewTarget(store, view);
    hovering.current = true;
    link.previewEffect(clip ? { clip, key: entry.key } : null);
  };
  // A tile that goes away while it is shown (the list is filtered) ends its preview too.
  const latest = useRef(preview);
  latest.current = preview;
  useEffect(() => () => latest.current(false), []);

  const favourite = libraryPrefs.isFavourite(entry.key);
  const name = entry.name;
  return (
    <li
      ref={ref}
      className="r-library__item"
      data-key={entry.key}
      onPointerEnter={() => preview(true)}
      onPointerLeave={() => preview(false)}
    >
      <button
        type="button"
        className="r-library__apply"
        aria-label={inStore ? t("store.library.install", { name }) : t("library.apply", { name })}
        title={entry.description}
        disabled={inStore ? entry.download === "downloading" : readOnly}
        draggable={!readOnly && !inStore && source.draggable}
        onFocus={() => preview(true)}
        onBlur={() => preview(false)}
        onClick={() =>
          inStore
            ? actions.run("store.install", { id: entry.pack })
            : actions.run(source.applyAction, { key: entry.key })
        }
        onDragStart={(event) => {
          if (!source.draggable || inStore) return;
          preview(false);
          startEffectDrag(event.nativeEvent, entry.key);
        }}
      >
        <span className="r-library__thumb">
          {url ? (
            <img src={url} alt="" loading="lazy" draggable={false} crossOrigin="anonymous" />
          ) : (
            <Icon name={source.icon} />
          )}
          {/* Over the still, never in its place: a click that starts on the still must end on it. */}
          {playing && <video src={playing} autoPlay loop muted playsInline aria-hidden="true" />}
        </span>
        <span className="r-library__name">{name}</span>
        {problem && (
          <span className="r-badge r-badge--danger">
            <Icon name="error" />
            {problem}
          </span>
        )}
        {inStore && (
          <span className="r-badge" data-download={entry.download}>
            <Icon name="download" />
            {entry.download === "downloading"
              ? t("store.library.downloading")
              : t("store.library.available")}
          </span>
        )}
        {entry.unreviewed && (
          <span className="r-badge r-badge--warning" title={t("store.unreviewed.why")}>
            <Icon name="unreviewed" />
            {t("store.unreviewed")}
          </span>
        )}
      </button>
      <span className="r-library__actions">
        <IconButton
          icon="favourite"
          label={t("library.favourite", { name })}
          size="sm"
          aria-pressed={favourite}
          className={favourite ? "r-library__favourite--on" : undefined}
          onClick={() => actions.run("effects.favourite", { key: entry.key })}
        />
        {!inStore && (
          <IconButton
            icon="add"
            label={t("library.addAtPlayhead", { name })}
            size="sm"
            disabled={readOnly}
            onClick={() => actions.run(source.addAction, { key: entry.key })}
          />
        )}
      </span>
    </li>
  );
}

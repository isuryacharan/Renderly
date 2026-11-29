// The effects library (S3.4): every effect the app knows, by category, with search, favourites
// and recently used. Each tile's thumbnail is the catalogue's still of the item (or, for a pack
// added by hand, the item rendered by the engine on the sample picture), loaded when the tile
// first comes into view; pointing at a tile plays its animated preview, fetched then (once).
//
// - Pointing at a tile (or focusing it) shows the effect on the selected clip, else on the clip
//   the "+" would add it to, through the engine's preview override: no command, no undo step,
//   nothing saved; leaving the tile puts the picture back.
// - Clicking a tile applies it to the selected clips, "+" to the clip under the playhead (both are
//   actions), and a tile can be dragged onto a clip or an effect track in the timeline.

import type { ProjectStore, ViewStore } from "@renderly/core";
import { Icon, IconButton } from "@renderly/ui/react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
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

/** The order categories are listed in; any other category follows, by name. */
const CATEGORY_ORDER = ["looks", "film", "glitch", "retro", "light", "cinematic", "motion"];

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

function useStore<T>(subscribe: (listener: () => void) => () => void, read: () => T): T {
  return useSyncExternalStore(subscribe, read);
}

export function EffectsLibrary({
  store,
  view,
  readOnly,
  kind,
}: {
  store: ProjectStore;
  view: ViewStore;
  readOnly: boolean;
  /** The kind of item this tab lists ("effect"). */
  kind: string;
}) {
  useStore(
    (l) => effectLibrary.subscribe(l),
    () => effectLibrary.revision,
  );
  useStore(
    (l) => libraryPrefs.subscribe(l),
    () => libraryPrefs.revision,
  );
  const [query, setQuery] = useState("");
  const [show, setShow] = useState("all");
  const entries = effectLibrary.entries().filter((e) => e.kind === kind);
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
          ? t("library.empty.favourites")
          : show === "recent"
            ? t("library.empty.recent")
            : null;

  return (
    <div className="r-library">
      <div className="r-library__toolbar">
        <label className="r-field r-field--sm r-library__search">
          <Icon name="search" />
          <input
            type="search"
            aria-label={t("library.search")}
            placeholder={t("library.searchPlaceholder")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <label className="r-field r-field--sm r-library__show">
          <select
            aria-label={t("library.show")}
            value={show}
            onChange={(event) => setShow(event.target.value)}
          >
            <option value="all">{t("library.show.all")}</option>
            <option value="favourites">{t("library.show.favourites")}</option>
            <option value="recent">{t("library.show.recent")}</option>
            {categories.map((c) => (
              <option key={c} value={`category:${c}`}>
                {categoryLabel(c)}
              </option>
            ))}
          </select>
          <Icon name="chevron-down" />
        </label>
      </div>
      <p className="r-library__hint text-small">{t("library.hint")}</p>
      {empty && (
        <p className="r-library__empty text-small" role="status">
          {empty}
        </p>
      )}
      {groups.map((group) => (
        <section
          key={group.category || "all"}
          className="r-library__group"
          aria-label={group.category ? categoryLabel(group.category) : t("library.results")}
        >
          {group.category && (
            <h3 className="r-library__heading text-caption">{categoryLabel(group.category)}</h3>
          )}
          <ul className="r-library__items">
            {group.items.map((entry) => (
              <Tile key={entry.key} entry={entry} store={store} view={view} readOnly={readOnly} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Tile({
  entry,
  store,
  view,
  readOnly,
}: {
  entry: LibraryEntry;
  store: ProjectStore;
  view: ViewStore;
  readOnly: boolean;
}) {
  const actions = useActions();
  const ref = useRef<HTMLLIElement>(null);
  const hovering = useRef(false);
  // Pointed at or focused: the tile plays its animated preview, fetched now (once).
  const [shown, setShown] = useState(false);
  useStore(subscribeThumbnails, thumbnailsVersion);
  useStore(subscribePreviews, previewsVersion);
  const url = thumbnailUrl(entry.key);
  const playing = shown && entry.preview ? previewUrl(entry.preview) : undefined;
  const status = effectLibrary.statusOf(entry.key);

  // The thumbnail is made when the tile first comes into view.
  useEffect(() => {
    const element = ref.current;
    if (!element || url) return;
    const seen = new IntersectionObserver((records) => {
      if (records.some((r) => r.isIntersecting)) {
        seen.disconnect();
        void requestThumbnail(entry.key);
      }
    });
    seen.observe(element);
    return () => seen.disconnect();
  }, [entry.key, url]);

  const preview = (on: boolean) => {
    setShown(on);
    if (on) {
      if (entry.preview) void requestPreview(entry.preview);
      // The live preview on the clip needs the item's pack (fetched once, then cached).
      void effectLibrary.load(entry.key);
    }
    const link = actions.ctx.link;
    if (!link) return;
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
        aria-label={t("library.apply", { name })}
        title={entry.description}
        disabled={readOnly}
        draggable={!readOnly}
        onFocus={() => preview(true)}
        onBlur={() => preview(false)}
        onClick={() => actions.run("effects.apply", { key: entry.key })}
        onDragStart={(event) => {
          preview(false);
          startEffectDrag(event.nativeEvent, entry.key);
        }}
      >
        <span className="r-library__thumb">
          {url ? <img src={url} alt="" loading="lazy" draggable={false} /> : <Icon name="effect" />}
          {/* Over the still, never in its place: a click that starts on the still must end on it. */}
          {playing && <video src={playing} autoPlay loop muted playsInline aria-hidden="true" />}
        </span>
        <span className="r-library__name">{name}</span>
        {status?.error && (
          <span className="r-badge r-badge--danger">
            <Icon name="error" />
            {t("library.cannotRun")}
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
        <IconButton
          icon="add"
          label={t("library.addAtPlayhead", { name })}
          size="sm"
          disabled={readOnly}
          onClick={() => actions.run("effects.addAtPlayhead", { key: entry.key })}
        />
      </span>
    </li>
  );
}

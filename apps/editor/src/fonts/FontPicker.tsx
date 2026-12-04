// The font picker (S4.2, docs/design-system/components/font-picker.md): search, filters by
// category and script, favourites, recents and the project's fonts over the whole catalogue,
// each family drawn in itself, then the chosen family's styles and variable axes. Reusable: the
// fonts dialog hosts it now; the text inspector (S4.3) hosts it next, with the same props.
//
// The list is virtualised: only the rows on screen (and a few around them) are rendered, placed
// absolutely in a spacer as tall as all of them, so scrolling the ~2,000 families costs the same
// as scrolling twenty. Previews load for the rows on screen once scrolling settles.

import {
  familyStyle,
  searchCatalogue,
  subsetLabel,
  type CatalogueFamily,
  type FontCatalogue,
} from "@renderly/fonts";
import { Icon, IconButton, PropertyChoice, PropertyRow, Select } from "@renderly/ui/react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import { useActions } from "../actions/react";
import type { FontChoice } from "../actions/registry";
import { t } from "../i18n";
import { previewFamilyName, previewReady, requestPreviews, subscribePreviews } from "./previews";
import { fontSettings } from "./settings";

export type { FontChoice };

export interface FontPickerProps {
  catalogue: FontCatalogue;
  /** The chosen font; its family is highlighted and its styles shown. */
  value: FontChoice | null;
  onChange: (choice: FontChoice) => void;
  /** Families the project has: marked "In project" and offered as a filter. */
  projectFamilies?: ReadonlySet<string>;
  /** Families the project names that cannot load: marked "Missing". */
  missingFamilies?: ReadonlySet<string>;
}

/** Rows rendered above and below the ones on screen. */
const OVERSCAN = 6;
/** How long scrolling must rest before previews are asked for (ms). */
const SETTLE = 120;

type Show = "all" | "favourites" | "recent" | "project";

const CATEGORY_KEYS = {
  "Sans Serif": "fonts.category.Sans Serif",
  Serif: "fonts.category.Serif",
  Display: "fonts.category.Display",
  Handwriting: "fonts.category.Handwriting",
  Monospace: "fonts.category.Monospace",
} as const;
export const categoryLabel = (category: string) =>
  category in CATEGORY_KEYS ? t(CATEGORY_KEYS[category as keyof typeof CATEGORY_KEYS]) : category;

const styleCount = (f: CatalogueFamily) => f.weights.length + f.italicWeights.length;

/** The default choice for a family: regular (or its nearest), its axes at their defaults. */
export function defaultChoice(family: CatalogueFamily, previous?: FontChoice | null): FontChoice {
  const style = familyStyle(family, previous?.weight ?? 400, previous?.italic ?? false);
  const axes = Object.fromEntries(
    family.axes.filter((a) => a.tag !== "wght").map((a) => [a.tag, a.default]),
  );
  return { family: family.family, ...style, axes };
}

export function FontPicker({
  catalogue,
  value,
  onChange,
  projectFamilies,
  missingFamilies,
}: FontPickerProps) {
  const actions = useActions();
  const settingsRevision = useSyncExternalStore(
    (l) => fontSettings.subscribe(l),
    () => fontSettings.revision(),
  );
  useSyncExternalStore(subscribePreviews, () => previewTick);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string>("");
  const [script, setScript] = useState<string>("");
  const [show, setShow] = useState<Show>("all");
  const [sort, setSort] = useState<"popular" | "name">("popular");

  const families = useMemo(() => {
    const only =
      show === "favourites"
        ? new Set(fontSettings.favourites())
        : show === "recent"
          ? new Set(fontSettings.recent())
          : show === "project"
            ? new Set(projectFamilies ?? [])
            : null;
    const found = searchCatalogue(catalogue, {
      text: query,
      category: category || null,
      subset: script || null,
      only,
      sort,
    });
    if (show === "recent" && !query) {
      const order = fontSettings.recent();
      found.sort((a, b) => order.indexOf(a.family) - order.indexOf(b.family));
    }
    return found;
    // settingsRevision: favourites and recents changed.
  }, [catalogue, query, category, script, show, sort, projectFamilies, settingsRevision]);

  const scripts = useMemo(
    () =>
      [...catalogue.subsets]
        .filter((s) => s !== "menu")
        .sort((a, b) => subsetLabel(a).localeCompare(subsetLabel(b))),
    [catalogue],
  );
  // The script filter lists every script the catalogue has (about 180): made again only when
  // its value changes, so the picker's other updates (project fonts, previews) stay cheap.
  const scriptSelect = useMemo(
    () => (
      <Select
        className="r-font-picker__filter"
        size="sm"
        aria-label={t("fonts.script")}
        value={script}
        options={[
          { value: "", label: t("fonts.script.all") },
          ...scripts.map((s) => ({ value: s, label: subsetLabel(s) })),
        ]}
        onChange={setScript}
      />
    ),
    [script, scripts],
  );
  const chosen = value ? catalogue.find(value.family) : undefined;
  const empty =
    families.length > 0
      ? null
      : show === "favourites" && !query
        ? t("fonts.empty.favourites")
        : show === "recent" && !query
          ? t("fonts.empty.recent")
          : show === "project" && !query
            ? t("fonts.empty.project")
            : t("fonts.empty");

  const choose = (family: CatalogueFamily) => onChange(defaultChoice(family, value));

  return (
    <div className="r-font-picker">
      <div className="r-font-picker__toolbar">
        <label className="r-field r-field--sm r-font-picker__search">
          <Icon name="search" />
          <input
            type="search"
            aria-label={t("fonts.search")}
            placeholder={t("fonts.searchPlaceholder", {
              count: catalogue.families.length.toLocaleString(),
            })}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <Select
          className="r-font-picker__filter"
          size="sm"
          aria-label={t("fonts.category")}
          value={category}
          options={[
            { value: "", label: t("fonts.category.all") },
            ...catalogue.categories.map((c) => ({ value: c, label: categoryLabel(c) })),
          ]}
          onChange={setCategory}
        />
        {scriptSelect}
        <Select<Show>
          className="r-font-picker__filter"
          size="sm"
          aria-label={t("fonts.show")}
          value={show}
          options={[
            { value: "all", label: t("fonts.show.all") },
            { value: "favourites", label: t("fonts.show.favourites") },
            { value: "recent", label: t("fonts.show.recent") },
            ...(projectFamilies
              ? [{ value: "project" as const, label: t("fonts.show.project") }]
              : []),
          ]}
          onChange={setShow}
        />
        <Select<"popular" | "name">
          className="r-font-picker__filter"
          size="sm"
          aria-label={t("fonts.sort")}
          value={sort}
          options={[
            { value: "popular", label: t("fonts.sort.popular") },
            { value: "name", label: t("fonts.sort.name") },
          ]}
          onChange={setSort}
        />
      </div>
      <p className="r-font-picker__count text-small" role="status">
        {empty ?? t("fonts.results", { count: families.length.toLocaleString() })}
      </p>
      <FamilyList
        families={families}
        chosen={chosen?.family ?? null}
        onChoose={choose}
        projectFamilies={projectFamilies}
        missingFamilies={missingFamilies}
        onFavourite={(family) => actions.run("fonts.favourite", { family })}
      />
      {chosen && value ? (
        <StyleDetails
          family={chosen}
          value={value}
          onChange={onChange}
          axisNames={catalogue.axisNames}
        />
      ) : (
        <p className="r-font-picker__hint text-small">{t("fonts.choose")}</p>
      )}
    </div>
  );
}

/** Bumped when a preview loads, so rows redraw in their font. */
let previewTick = 0;
subscribePreviews(() => previewTick++);

function FamilyList({
  families,
  chosen,
  onChoose,
  projectFamilies,
  missingFamilies,
  onFavourite,
}: {
  families: readonly CatalogueFamily[];
  chosen: string | null;
  onChoose: (family: CatalogueFamily) => void;
  projectFamilies: ReadonlySet<string> | undefined;
  missingFamilies: ReadonlySet<string> | undefined;
  onFavourite: (family: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [rowHeight, setRowHeight] = useState(44);
  const [view, setView] = useState({ top: 0, height: 0 });
  const [focus, setFocus] = useState<number | null>(null);
  const frame = useRef(0);

  // The row height is the `font-row` token; the list's height is what the layout gives it.
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    const row = parseFloat(getComputedStyle(element).getPropertyValue("--font-row"));
    if (row > 0) setRowHeight(row);
    const measure = () => setView({ top: element.scrollTop, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // A new list (another search) starts at the top.
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
    setView((v) => ({ ...v, top: 0 }));
    setFocus(null);
  }, [families]);

  const first = Math.max(0, Math.floor(view.top / rowHeight) - OVERSCAN);
  const last = Math.min(
    families.length,
    Math.ceil((view.top + view.height) / rowHeight) + OVERSCAN,
  );
  const shown = families.slice(first, last);

  // Previews for the rows on screen, once scrolling has rested.
  useEffect(() => {
    const onScreen = families.slice(
      Math.floor(view.top / rowHeight),
      Math.ceil((view.top + view.height) / rowHeight) + 1,
    );
    const timer = setTimeout(() => requestPreviews(onScreen), SETTLE);
    return () => clearTimeout(timer);
  }, [families, view, rowHeight]);

  // Keyboard focus follows the arrow keys, scrolling the row into view first.
  useEffect(() => {
    if (focus === null) return;
    list.current?.querySelector<HTMLButtonElement>(`[data-index="${focus}"] button`)?.focus();
  }, [focus, first, last]);

  const onScroll = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const element = list.current;
      if (element) setView({ top: element.scrollTop, height: element.clientHeight });
    });
  };

  const move = (event: KeyboardEvent, index: number) => {
    const page = Math.max(1, Math.floor(view.height / rowHeight) - 1);
    const to =
      event.key === "ArrowDown"
        ? index + 1
        : event.key === "ArrowUp"
          ? index - 1
          : event.key === "PageDown"
            ? index + page
            : event.key === "PageUp"
              ? index - page
              : event.key === "Home"
                ? 0
                : event.key === "End"
                  ? families.length - 1
                  : null;
    if (to === null) return;
    event.preventDefault();
    const next = Math.max(0, Math.min(families.length - 1, to));
    const element = list.current;
    if (element) {
      const top = next * rowHeight;
      if (top < element.scrollTop) element.scrollTop = top;
      else if (top + rowHeight > element.scrollTop + element.clientHeight)
        element.scrollTop = top + rowHeight - element.clientHeight;
      setView({ top: element.scrollTop, height: element.clientHeight });
    }
    setFocus(next);
  };

  return (
    <div
      ref={list}
      className="r-font-picker__list"
      onScroll={onScroll}
      data-font-list=""
      aria-label={t("fonts.list")}
      role="region"
    >
      <ul
        id={listId}
        className="r-font-picker__rows"
        aria-label={t("fonts.list")}
        style={{ height: families.length * rowHeight }}
      >
        {shown.map((family, i) => {
          const index = first + i;
          const favourite = fontSettings.isFavourite(family.family);
          const ready = previewReady(family.family);
          const inProject = projectFamilies?.has(family.family);
          const missing = missingFamilies?.has(family.family);
          const variable = family.axes.length > 0;
          return (
            <li
              key={family.family}
              data-index={index}
              data-family={family.family}
              aria-setsize={families.length}
              aria-posinset={index + 1}
              className={
                family.family === chosen
                  ? "r-font-picker__row r-font-picker__row--chosen"
                  : "r-font-picker__row"
              }
              style={{ top: index * rowHeight }}
            >
              <button
                type="button"
                className="r-font-picker__choose"
                aria-pressed={family.family === chosen}
                tabIndex={index === (focus ?? first) ? 0 : -1}
                onClick={() => {
                  setFocus(index);
                  onChoose(family);
                }}
                onKeyDown={(event) => move(event, index)}
              >
                <span
                  className="r-font-picker__sample text-font-sample"
                  data-preview={ready ? "ready" : undefined}
                  style={
                    ready
                      ? { fontFamily: `"${previewFamilyName(family.family)}", var(--font-sans)` }
                      : undefined
                  }
                >
                  {family.family}
                </span>
                <span className="r-font-picker__meta text-caption">
                  {categoryLabel(family.category)} ·{" "}
                  {t("fonts.styles", { count: styleCount(family) })}
                  {variable && ` · ${t("fonts.variable")}`}
                  {inProject && !missing && (
                    <span className="r-badge">
                      <Icon name="check" />
                      {t("fonts.inProject")}
                    </span>
                  )}
                  {missing && (
                    <span className="r-badge r-badge--warning">
                      <Icon name="warning" />
                      {t("fonts.missing")}
                    </span>
                  )}
                </span>
              </button>
              <IconButton
                icon="favourite"
                size="sm"
                label={t("fonts.favourite", { family: family.family })}
                aria-pressed={favourite}
                className={favourite ? "r-font-picker__favourite--on" : undefined}
                tabIndex={-1}
                onClick={() => onFavourite(family.family)}
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The chosen family's styles: weight (a row per axis for a variable family) and italic. */
function StyleDetails({
  family,
  value,
  onChange,
  axisNames,
}: {
  family: CatalogueFamily;
  value: FontChoice;
  onChange: (choice: FontChoice) => void;
  /** Display names of axes by tag ("wdth" → "Width"). */
  axisNames: Readonly<Record<string, string>>;
}) {
  const weightId = useId();
  const italicId = useId();
  const wght = family.axes.find((a) => a.tag === "wght");
  const hasItalic = family.italicWeights.length > 0;
  const weights = value.italic && hasItalic ? family.italicWeights : family.weights;
  const set = (change: Partial<FontChoice>) => onChange({ ...value, ...change });
  const scripts = family.subsets
    .filter((s) => s !== "menu")
    .map(subsetLabel)
    .slice(0, 6)
    .join(", ");
  return (
    <section className="r-font-picker__details" aria-label={family.family}>
      <h3
        className="r-font-picker__details-title text-font-sample"
        style={
          previewReady(family.family)
            ? { fontFamily: `"${previewFamilyName(family.family)}", var(--font-sans)` }
            : undefined
        }
      >
        {family.family}
      </h3>
      <p className="r-font-picker__hint text-small">
        {t("fonts.licence", {
          category: categoryLabel(family.category),
          licence: family.licence,
          scripts: family.subsets.length > 6 ? `${scripts}, …` : scripts,
        })}
      </p>
      {wght ? (
        <PropertyRow
          label={t("fonts.weight")}
          value={value.weight}
          min={wght.min}
          max={wght.max}
          step={1}
          defaultValue={wght.default}
          onPreview={(weight) => set({ weight: Math.round(weight) })}
          onCommit={(weight) => set({ weight: Math.round(weight) })}
        />
      ) : (
        <PropertyChoice label={t("fonts.weight")} id={weightId}>
          <Select<number>
            id={weightId}
            size="sm"
            value={value.weight}
            options={(weights.length > 0 ? weights : family.italicWeights).map((w) => ({
              value: w,
              label: String(w),
            }))}
            onChange={(weight) => set({ weight })}
          />
        </PropertyChoice>
      )}
      {family.axes
        .filter((a) => a.tag !== "wght")
        .map((axis) => (
          <PropertyRow
            key={axis.tag}
            label={axisNames[axis.tag] ?? axis.tag}
            value={value.axes[axis.tag] ?? axis.default}
            min={axis.min}
            max={axis.max}
            step={axis.max - axis.min > 20 ? 1 : 0.1}
            precision={axis.max - axis.min > 20 ? 0 : 1}
            defaultValue={axis.default}
            onPreview={(v) => set({ axes: { ...value.axes, [axis.tag]: v } })}
            onCommit={(v) => set({ axes: { ...value.axes, [axis.tag]: v } })}
          />
        ))}
      {hasItalic && (
        <PropertyChoice label={t("fonts.italic")} id={italicId}>
          <input
            id={italicId}
            type="checkbox"
            className="r-checkbox"
            checked={value.italic}
            onChange={(event) =>
              onChange({
                ...value,
                ...familyStyle(family, value.weight, event.target.checked),
              })
            }
          />
        </PropertyChoice>
      )}
    </section>
  );
}

// The caption editor (S4.6), the library's Captions tab: every caption page of the sequence in a
// virtualised list (only the rows in view are in the DOM, so thousands of captions stay quick),
// inline text editing, the selected page's word timing on a canvas strip, search and replace,
// page layout, and importing and exporting subtitle files. A click moves the playhead to the
// page; while playing, the page on screen is marked and kept in view. Every edit is a command
// through the actions registry or the store, one undo step each.

import {
  captionsOf,
  flicksPerFrame,
  formatTimecode,
  isCaptionTrack,
  pageLines,
  searchPattern,
  sequenceCaptionPages,
  timelinePageAt,
  type CaptionWordValue,
  type Clip,
  type ProjectStore,
  type SubtitleFormat,
  type ViewStore,
} from "@renderly/core";
import { Button, Dialog, NumericField, Select, useToast } from "@renderly/ui/react";
import { spacing, textStyles } from "@renderly/ui/tokens";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ActionButton, ActionTextButton, useActionsRegistry } from "../actions/react";
import { t } from "../i18n";
import { exportSubtitles, FORMAT_EXTENSIONS, importSubtitles, saveText } from "./io";
import { CaptionStylePicker } from "./CaptionStylePicker";
import { WordStrip } from "./WordStrip";

/** Row layout (CSS pixels): padding, the time line, then one line per caption line. */
const PAD = spacing.space6;
const TIME_LINE = textStyles.timecode.lineHeight;
const TEXT_LINE = textStyles.body.lineHeight;
const rowHeight = (lines: number) => PAD * 2 + TIME_LINE + spacing.space2 + lines * TEXT_LINE;
/** An edited row holds a text box one line taller than its text, and its hint. */
const editHeight = (lines: number) =>
  rowHeight(Math.max(2, lines) + 1) + spacing.space8 + textStyles.caption.lineHeight;
/** Rows drawn beyond the visible part, above and below. */
const OVERSCAN = 400;

interface Selected {
  clip: string;
  /** The first word of the selected page (an index into its clip's words). */
  from: number;
  word: number | null;
}

/** The last index whose offset is <= y. */
function rowAt(offsets: readonly number[], y: number): number {
  let lo = 0;
  let hi = offsets.length - 1;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((offsets[mid] ?? 0) <= y) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

export function CaptionEditor({
  store,
  view,
  readOnly,
  projectName,
}: {
  store: ProjectStore;
  view: ViewStore;
  readOnly: boolean;
  projectName: string;
}) {
  const actions = useActionsRegistry();
  const toast = useToast();
  const project = useSyncExternalStore(
    useCallback((listener) => store.subscribe(listener), [store]),
    () => store.project,
  );
  const sequenceId = useSyncExternalStore(
    useCallback((listener) => view.select((s) => s.sequence, listener), [view]),
    () => view.get().sequence,
  );
  const sequence = project.sequences.find((s) => s.id === sequenceId) ?? project.sequences[0];
  const hasTrack = sequence?.tracks.some(isCaptionTrack) ?? false;

  // Pages and their lines: recomputed when the sequence changes (pages per clip are cached by
  // their words, so an edit elsewhere costs a walk over the list).
  const pages = useMemo(() => (sequence ? sequenceCaptionPages(sequence) : []), [sequence]);
  const clips = useMemo(() => {
    const map = new Map<string, Clip>();
    for (const track of sequence?.tracks ?? [])
      if (isCaptionTrack(track)) for (const clip of track.clips) map.set(clip.id, clip);
    return map;
  }, [sequence]);
  const wordsOf = useCallback(
    (clip: string): readonly CaptionWordValue[] => {
      const found = clips.get(clip);
      return (found && captionsOf(found)?.words) ?? [];
    },
    [clips],
  );
  const lines = useMemo(
    () => pages.map((p) => pageLines(wordsOf(p.clip), p.page)),
    [pages, wordsOf],
  );
  const texts = useMemo(() => lines.map((l) => l.map((w) => w.join(" ")).join("\n")), [lines]);

  // Selection, editing and search.
  const [selected, setSelected] = useState<Selected | null>(null);
  const [editing, setEditing] = useState<{ index: number; draft: string } | null>(null);
  const [find, setFind] = useState("");
  const [replace, setReplace] = useState("");
  const firstPaging = useMemo(() => {
    const clip = [...clips.values()][0];
    return (clip && captionsOf(clip)?.paging) ?? { maxChars: 42, maxLines: 2 };
  }, [clips]);
  const [paging, setPaging] = useState<{ maxChars: number; maxLines: number } | null>(null);
  const pagingShown = paging ?? { maxChars: firstPaging.maxChars, maxLines: firstPaging.maxLines };

  const selectedIndex = useMemo(() => {
    if (!selected) return -1;
    const exact = pages.findIndex(
      (p) => p.clip === selected.clip && p.page.from <= selected.from && selected.from < p.page.to,
    );
    if (exact >= 0) return exact;
    // The page's words went (deleted): the next page of the clip, else the last one.
    const later = pages.findIndex((p) => p.clip === selected.clip && p.page.from > selected.from);
    if (later >= 0) return later;
    return pages.findLastIndex((p) => p.clip === selected.clip);
  }, [pages, selected]);
  const entry = selectedIndex >= 0 ? pages[selectedIndex] : undefined;
  const selectedWord =
    entry &&
    selected?.word != null &&
    selected.word >= entry.page.from &&
    selected.word < entry.page.to
      ? selected.word
      : null;

  const matches = useMemo(() => {
    const pattern = searchPattern(find);
    if (!pattern) return null;
    const out = new Set<number>();
    texts.forEach((text, i) => {
      pattern.lastIndex = 0;
      if (pattern.test(text)) out.add(i);
    });
    return out;
  }, [find, texts]);

  // The page on screen at the playhead: re-renders only when it changes.
  const current = useSyncExternalStore(
    useCallback((listener) => view.select((s) => s.playhead, listener), [view]),
    () => timelinePageAt(pages, view.get().playhead),
  );

  // Row offsets for the virtual list.
  const editingLines = editing ? editing.draft.split("\n").length : 0;
  const offsets = useMemo(() => {
    const out = new Array<number>(lines.length + 1);
    let y = 0;
    lines.forEach((l, i) => {
      out[i] = y;
      y +=
        editing?.index === i ? editHeight(Math.max(l.length, editingLines)) : rowHeight(l.length);
    });
    out[lines.length] = y;
    return out;
  }, [lines, editing?.index, editingLines]);
  const total = offsets[lines.length] ?? 0;

  const list = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ top: 0, height: 0 });
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    const measure = () => setScroll({ top: element.scrollTop, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasTrack]);

  const scrollTo = useCallback(
    (index: number) => {
      const element = list.current;
      if (!element || index < 0) return;
      const top = offsets[index] ?? 0;
      const bottom = offsets[index + 1] ?? top;
      if (top < element.scrollTop) element.scrollTop = top;
      else if (bottom > element.scrollTop + element.clientHeight)
        element.scrollTop = bottom - element.clientHeight;
    },
    [offsets],
  );

  // While playing, keep the page on screen in view (unless a caption is being edited).
  useEffect(() => {
    if (current >= 0 && view.get().playing && !editing) scrollTo(current);
  }, [current, editing, scrollTo, view]);

  const select = useCallback(
    (index: number, options: { seek?: boolean; word?: number | null } = {}) => {
      const p = pages[index];
      if (!p) return;
      setSelected({ clip: p.clip, from: p.page.from, word: options.word ?? null });
      if (options.seek !== false) view.set({ playhead: p.start });
      scrollTo(index);
    },
    [pages, view, scrollTo],
  );

  const startEdit = useCallback(
    (index: number) => {
      if (readOnly || !pages[index]) return;
      closed.current = false;
      setEditing({ index, draft: texts[index] ?? "" });
    },
    [pages, texts, readOnly],
  );

  // Set when an edit closes (saved or cancelled), so the field's blur that follows does not save
  // it again; cleared when the next edit opens.
  const closed = useRef(false);
  const commitEdit = useCallback(() => {
    if (!editing || closed.current) return;
    closed.current = true;
    const p = pages[editing.index];
    const before = texts[editing.index];
    setEditing(null);
    if (!p || editing.draft === before) return;
    const result = store.dispatch({
      type: "captions.edit",
      payload: { clip: p.clip, from: p.page.from, to: p.page.to, text: editing.draft },
    });
    if (!result.ok) toast(result.error.message, { kind: "danger" });
    list.current?.focus();
  }, [editing, pages, texts, store, toast]);

  // The style picker's clip (S4.8): the selected page's, else the first caption clip.
  const styleClip = (entry && clips.get(entry.clip)) ?? [...clips.values()][0];
  // The actions read the panel's state through refs, always the latest.
  const state = useRef({
    entry,
    selectedWord,
    selectedIndex,
    find,
    replace,
    pagingShown,
    startEdit,
    styleClip: styleClip?.id ?? null,
  });
  state.current = {
    entry,
    selectedWord,
    selectedIndex,
    find,
    replace,
    pagingShown,
    startEdit,
    styleClip: styleClip?.id ?? null,
  };
  const picker = useRef<HTMLInputElement>(null);
  const [exporting, setExporting] = useState(false);
  useEffect(() => {
    actions.attach({
      captions: {
        importFile: () => picker.current?.click(),
        exportFile: () => setExporting(true),
        selected: () => {
          const { entry: e, selectedWord: w } = state.current;
          return e ? { clip: e.clip, from: e.page.from, to: e.page.to, word: w } : null;
        },
        edit: () => state.current.startEdit(state.current.selectedIndex),
        search: () => ({ find: state.current.find, replace: state.current.replace }),
        paging: () => state.current.pagingShown,
        styleClip: () => state.current.styleClip,
      },
    });
    return () => actions.attach({ captions: null });
  }, [actions]);
  // Buttons follow the selection and the search field.
  useEffect(() => actions.changed(), [actions, entry, selectedWord, find, pages, styleClip]);

  const importFile = async (file: File) => {
    if (!sequence) return;
    const result = importSubtitles(store, sequence, file.name, await file.text());
    if (!result.ok) {
      toast(t("captions.importFailed", { name: file.name, reason: result.reason }), {
        kind: "danger",
      });
      return;
    }
    toast(t("captions.imported", { count: result.count }));
    setSelected({ clip: result.clip, from: 0, word: null });
  };

  // Rows in view.
  const first = rowAt(offsets, Math.max(0, scroll.top - OVERSCAN));
  const last = Math.min(lines.length - 1, rowAt(offsets, scroll.top + scroll.height + OVERSCAN));
  const frame = sequence ? flicksPerFrame(sequence.fps) : 1;
  const fps = sequence?.fps ?? [30, 1];
  const rowId = (i: number) => `caption-row-${i}`;

  return (
    <div className="captions">
      <div className="captions__toolbar">
        <ActionButton id="captions.addTrack" />
        <ActionTextButton id="ai.generateCaptions" />
        <ActionTextButton id="captions.import" />
        <ActionTextButton id="captions.export" />
        <span className="captions__count text-caption">
          {t("captions.count", { count: pages.length })}
        </span>
      </div>
      {!hasTrack || pages.length === 0 ? (
        <p className="r-panel__empty captions__empty">
          {hasTrack ? t("captions.noPages") : t("captions.empty")}
        </p>
      ) : (
        <>
          <div className="captions__search">
            <div className="r-field r-field--sm">
              <input
                type="search"
                aria-label={t("captions.search")}
                placeholder={t("captions.search")}
                value={find}
                onChange={(event) => setFind(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || !matches || matches.size === 0) return;
                  event.preventDefault();
                  const order = [...matches].sort((a, b) => a - b);
                  const next =
                    (event.shiftKey
                      ? [...order].reverse().find((i) => i < selectedIndex)
                      : order.find((i) => i > selectedIndex)) ??
                    (event.shiftKey ? order.at(-1) : order[0]);
                  if (next !== undefined) select(next);
                }}
              />
            </div>
            <div className="r-field r-field--sm">
              <input
                type="text"
                aria-label={t("captions.replaceWith")}
                placeholder={t("captions.replaceWith")}
                value={replace}
                onChange={(event) => setReplace(event.target.value)}
              />
            </div>
            <ActionTextButton id="captions.replaceAll" />
            <span className="captions__count text-caption" role="status">
              {matches === null
                ? ""
                : matches.size === 0
                  ? t("captions.noMatches")
                  : t("captions.matches", { count: matches.size })}
            </span>
          </div>
          <div
            ref={list}
            className="captions__list"
            role="listbox"
            tabIndex={0}
            aria-label={t("captions.list")}
            aria-activedescendant={selectedIndex >= 0 ? rowId(selectedIndex) : undefined}
            onScroll={(event) =>
              setScroll({
                top: event.currentTarget.scrollTop,
                height: event.currentTarget.clientHeight,
              })
            }
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return;
              const moves: Record<string, number> = {
                ArrowUp: -1,
                ArrowDown: 1,
                PageUp: -10,
                PageDown: 10,
              };
              let next: number | null = null;
              if (event.key in moves) next = Math.max(0, selectedIndex) + (moves[event.key] ?? 0);
              else if (event.key === "Home") next = 0;
              else if (event.key === "End") next = pages.length - 1;
              if (next === null) return;
              event.preventDefault();
              select(Math.min(pages.length - 1, Math.max(0, next)));
            }}
          >
            <div className="captions__rows" style={{ height: total }}>
              {lines.slice(first, last + 1).map((rowLines, k) => {
                const i = first + k;
                const p = pages[i];
                if (!p) return null;
                const words = wordsOf(p.clip);
                const isEditing = editing?.index === i;
                let w = p.page.from;
                const classes = [
                  "captions__row",
                  i === selectedIndex ? "captions__row--selected" : "",
                  i === current ? "captions__row--current" : "",
                  matches?.has(i) ? "captions__row--match" : "",
                ].join(" ");
                return (
                  <div
                    key={`${p.clip}:${p.page.from}`}
                    id={rowId(i)}
                    role="option"
                    aria-selected={i === selectedIndex}
                    aria-current={i === current ? "time" : undefined}
                    aria-label={t("captions.page", {
                      index: i + 1,
                      from: formatTimecode(p.start, fps),
                      to: formatTimecode(p.end, fps),
                    })}
                    className={classes}
                    style={{ top: offsets[i], height: (offsets[i + 1] ?? 0) - (offsets[i] ?? 0) }}
                    onClick={() => {
                      if (!isEditing) select(i);
                      list.current?.focus();
                    }}
                    onDoubleClick={() => startEdit(i)}
                  >
                    <span className="captions__time text-timecode">
                      {formatTimecode(p.start, fps)} – {formatTimecode(p.end, fps)}
                    </span>
                    {isEditing ? (
                      <>
                        <textarea
                          className="captions__textarea"
                          aria-label={t("captions.editText")}
                          autoFocus
                          rows={Math.max(2, editingLines) + 1}
                          value={editing.draft}
                          onClick={(event) => event.stopPropagation()}
                          onChange={(event) => setEditing({ index: i, draft: event.target.value })}
                          onBlur={commitEdit}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" && !event.shiftKey) {
                              event.preventDefault();
                              commitEdit();
                            } else if (event.key === "Escape") {
                              event.preventDefault();
                              event.stopPropagation();
                              closed.current = true;
                              setEditing(null);
                              list.current?.focus();
                            }
                          }}
                        />
                        <span className="captions__hint text-caption">
                          {t("captions.editHint")}
                        </span>
                      </>
                    ) : (
                      <span className="captions__text text-body">
                        {rowLines.map((line, l) => (
                          <span key={l} className="captions__line">
                            {line.map((text, n) => {
                              const word = words[w++];
                              return (
                                <span key={n}>
                                  {n > 0 ? " " : ""}
                                  {word?.emphasis ? (
                                    <strong
                                      className="captions__em"
                                      title={t("captions.emphasised")}
                                    >
                                      {text}
                                    </strong>
                                  ) : (
                                    text
                                  )}
                                </span>
                              );
                            })}
                          </span>
                        ))}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          {entry && (
            <div className="captions__selected">
              <div className="captions__tools">
                <ActionButton id="captions.edit" />
                <ActionButton id="captions.split" />
                <ActionButton id="captions.merge" />
                <ActionButton id="captions.emphasis" />
                <ActionButton id="captions.delete" />
              </div>
              <WordStrip
                store={store}
                clip={entry.clip}
                page={entry.page}
                words={wordsOf(entry.clip)}
                word={selectedWord}
                onWord={(word) => setSelected({ clip: entry.clip, from: entry.page.from, word })}
                readOnly={readOnly}
                frame={frame}
              />
            </div>
          )}
          <div className="captions__paging" role="group" aria-label={t("captions.pages")}>
            <span className="text-caption">{t("captions.maxChars")}</span>
            <NumericField
              size="sm"
              label={t("captions.maxChars")}
              value={pagingShown.maxChars}
              min={4}
              max={200}
              onChange={(maxChars) => setPaging({ ...pagingShown, maxChars })}
            />
            <span className="text-caption">{t("captions.maxLines")}</span>
            <NumericField
              size="sm"
              label={t("captions.maxLines")}
              value={pagingShown.maxLines}
              min={1}
              max={4}
              onChange={(maxLines) => setPaging({ ...pagingShown, maxLines })}
            />
            <ActionButton id="captions.repaginate" />
          </div>
          <CaptionStylePicker store={store} clip={styleClip} readOnly={readOnly} />
        </>
      )}
      <input
        ref={picker}
        type="file"
        accept=".srt,.vtt,.ass,.ssa"
        hidden
        aria-label={t("captions.importLabel")}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void importFile(file);
        }}
      />
      {exporting && sequence && (
        <ExportSubtitlesDialog
          onClose={() => setExporting(false)}
          onSave={async (format, wordTimes) => {
            setExporting(false);
            const text = exportSubtitles(sequence, format, wordTimes);
            if (!text) {
              toast(t("captions.nothingToExport"), { kind: "danger" });
              return;
            }
            try {
              const saved = await saveText(
                text,
                `${projectName}${FORMAT_EXTENSIONS[format]}`,
                format,
              );
              if (saved) toast(t("captions.exported", { name: saved }));
            } catch (error) {
              toast(error instanceof Error ? error.message : String(error), { kind: "danger" });
            }
          }}
        />
      )}
    </div>
  );
}

function ExportSubtitlesDialog({
  onClose,
  onSave,
}: {
  onClose: () => void;
  onSave: (format: SubtitleFormat, wordTimes: boolean) => void;
}) {
  const [format, setFormat] = useState<SubtitleFormat>("srt");
  const [wordTimes, setWordTimes] = useState(false);
  return (
    <Dialog
      open
      onClose={onClose}
      title={t("captions.exportTitle")}
      actions={
        <>
          <Button onClick={onClose}>{t("captions.cancel")}</Button>
          <Button variant="primary" onClick={() => onSave(format, wordTimes && format !== "srt")}>
            {t("captions.save")}
          </Button>
        </>
      }
    >
      <div className="r-form">
        <label htmlFor="caption-export-format">{t("captions.format")}</label>
        <Select
          id="caption-export-format"
          value={format}
          onChange={setFormat}
          options={[
            { value: "srt", label: t("captions.format.srt") },
            { value: "vtt", label: t("captions.format.vtt") },
            { value: "ass", label: t("captions.format.ass") },
          ]}
        />
      </div>
      <label className="r-choice">
        <input
          type="checkbox"
          className="r-checkbox"
          checked={wordTimes}
          disabled={format === "srt"}
          onChange={(event) => setWordTimes(event.target.checked)}
        />
        {t("captions.wordTimes")}
      </label>
      <p className="captions__note text-small">{t("captions.exportNote")}</p>
    </Dialog>
  );
}

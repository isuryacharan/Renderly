// The transcript (S11.5, decision 0060), the library's Transcript tab: the words the sequence's
// clips speak, read from the transcripts kept for their files, as text to edit by. A click moves
// the playhead to a word and the spoken word is marked while playing; deleting words takes their
// picture and sound out of the sequence (`words.remove`), and words no clip plays any more stay,
// struck through, to be restored (`words.restore`). Nothing here is stored: the text is worked out
// from the clips and the kept transcripts each time either changes.

import {
  cutsForReview,
  cutsForWords,
  DEFAULT_REVIEW,
  flicksPerFrame,
  FLICKS_PER_SECOND,
  restoresForWords,
  reviewOf,
  soundingSpeech,
  spokenAt,
  transcriptOf,
  wordKey,
  type LevelOf,
  type Speech,
  type TranscriptParagraph,
  type TranscriptWord,
  type ViewStore,
  type WordCuts,
} from "@renderly/core";
import type { ProjectSession } from "@renderly/storage";
import { useToast } from "@renderly/ui/react";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { ActionButton, ActionTextButton, useActionsRegistry } from "../actions/react";
import { analysisCacheFor } from "../editor/analysis";
import { t } from "../i18n";
import { Review, type SilenceChoice } from "./Review";
import { useSequenceSpeech, type Recording } from "./speech";
import { clock, piecesOf, selectedSpan, sentenceAt, type Selection, type Span } from "./words";

const wordId = (index: number) => `transcript-word-${index}`;
const NO_WORDS: ReturnType<typeof transcriptOf> = { paragraphs: [], words: [], spoken: [] };

export function TranscriptPanel({
  session,
  view,
  visible,
}: {
  session: ProjectSession;
  view: ViewStore;
  visible: boolean;
}) {
  const { store } = session;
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
  const {
    recordings,
    words: kept,
    skipped,
  } = useSequenceSpeech(project, sequence, analysisCacheFor(session), visible);
  // How loud a file is at a time, from the timeline's waveforms: where a cut is quietest.
  const level = useCallback<LevelOf>(
    (media, stream, from, to) => {
      const item = store.project.media.find((m) => m.id === media);
      const peaks = item && actions.ctx.timeline?.waveforms?.get(item, stream);
      const peak = peaks?.peakBetween(from / FLICKS_PER_SECOND, to / FLICKS_PER_SECOND) ?? -1;
      return peak < 0 ? null : peak / 255;
    },
    [store, actions],
  );

  const loudness = useLoudnessKnown(actions, recordings, visible);
  // The words without the pauses the recogniser stretched them over, once the waveforms are known
  // (`loudness`).
  const words = useMemo(
    () => new Map<string, Speech>([...kept].map(([k, v]) => [k, soundingSpeech(v, level)])),
    [kept, level, loudness],
  );
  const transcript = useMemo(
    () => (visible && sequence ? transcriptOf(project, sequence.id, words) : NO_WORDS),
    [visible, project, sequence, words],
  );
  const order = useMemo(
    () => new Map(transcript.words.map((w, i) => [w.id, i] as const)),
    [transcript],
  );
  /** The index of each paragraph's first word. */
  const firstOf = useMemo(() => {
    let at = 0;
    return transcript.paragraphs.map((p) => (at += p.words.length) - p.words.length);
  }, [transcript]);
  /** Tracks are named only when more than one speaks. */
  const trackNames = useMemo(() => {
    const speaking = new Set(transcript.paragraphs.map((p) => p.track));
    const names = new Map<string, string>();
    const counts = new Map<string, number>();
    for (const track of sequence?.tracks ?? []) {
      const n = (counts.get(track.kind) ?? 0) + 1;
      counts.set(track.kind, n);
      if (speaking.size > 1 && speaking.has(track.id))
        names.set(track.id, t(`timeline.trackName.${track.kind}`, { n }));
    }
    return names;
  }, [transcript, sequence]);

  const [selection, setSelection] = useState<Selection | null>(null);
  const span = useMemo(() => selectedSpan(order, selection), [order, selection]);
  /** Long runs of removed words shown in full, by any of their words. */
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

  // --- filler words and silences ---

  const [reviewing, setReviewing] = useState(false);
  const [silence, setSilence] = useState<SilenceChoice>({
    longer: DEFAULT_REVIEW.minSilence / FLICKS_PER_SECOND,
    leave: DEFAULT_REVIEW.keepSilence / FLICKS_PER_SECOND,
  });
  /** What the person ticked or unticked, by the word it is at: it outlives the cuts around it. */
  const [ticks, setTicks] = useState<ReadonlyMap<string, boolean>>(new Map());
  const items = useMemo(
    () =>
      reviewing && sequence
        ? reviewOf(project, sequence.id, transcript, {
            minSilence: silence.longer * FLICKS_PER_SECOND,
            keepSilence: silence.leave * FLICKS_PER_SECOND,
            level,
            language: (key) => words.get(key)?.language,
          })
        : [],
    [reviewing, project, sequence, transcript, silence, level, words],
  );
  const ticked = items.filter((i) => ticks.get(i.at) ?? i.sure);

  // --- edits ---

  const state = useRef({ project, sequence, transcript, span, ticked, recordings, reviewing });
  state.current = { project, sequence, transcript, span, ticked, recordings, reviewing };

  const cut = useCallback(
    ({ also, ...payload }: WordCuts): boolean => {
      const id = state.current.sequence?.id;
      if (!id) return false;
      if (payload.ranges.length === 0) {
        toast(t("transcript.nothing"), { kind: "danger" });
        return false;
      }
      const result = store.dispatch({
        type: "words.remove",
        payload: { sequence: id, ...payload },
      });
      if (!result.ok) {
        toast(result.error.message, { kind: "danger" });
        return false;
      }
      view.set({ playhead: payload.ranges[0]?.from ?? 0 });
      if (also.length > 0) toast(t("transcript.also", { count: also.length }));
      return true;
    },
    [store, view, toast],
  );

  useEffect(() => {
    if (!visible) return;
    const chosen = (removed: boolean) => {
      const { span, transcript } = state.current;
      if (!span) return [];
      return transcript.words
        .slice(span.from, span.to + 1)
        .filter((w) => (w.removed !== undefined) === removed);
    };
    const ids = (list: readonly TranscriptWord[]) => new Set(list.map((w) => w.id));
    actions.attach({
      transcript: {
        selected: () => ({ playing: chosen(false).length, removed: chosen(true).length }),
        remove: () => {
          const { project, sequence, transcript } = state.current;
          const gone = chosen(false);
          const [a, b] = [gone[0], gone.at(-1)];
          if (!sequence || !a || !b) return;
          // The same words, now removed ones, stay selected: "Restore" is one step away.
          if (cut(cutsForWords(project, sequence.id, transcript, ids(gone), level)))
            setSelection({ anchor: wordKey(a), focus: wordKey(b) });
        },
        restore: () => {
          const { project, sequence, transcript } = state.current;
          const back = chosen(true);
          if (!sequence || !back[0]) return;
          const result = store.dispatch({
            type: "words.restore",
            payload: {
              sequence: sequence.id,
              ...restoresForWords(project, sequence.id, transcript, ids(back), level),
            },
          });
          if (!result.ok) {
            toast(result.error.message, { kind: "danger" });
            return;
          }
          setSelection(null);
          view.set({ playhead: back[0].start });
        },
        get reviewing() {
          return state.current.reviewing;
        },
        setReviewing,
        get hasWords() {
          return state.current.transcript.spoken.length > 0;
        },
        ticked: () => state.current.ticked.length,
        removeTicked: () => {
          const { project, sequence, transcript, ticked } = state.current;
          if (!sequence || ticked.length === 0) return;
          if (cut(cutsForReview(project, sequence.id, transcript, ticked, level)))
            toast(t("transcript.review.done", { count: ticked.length }));
        },
        missing: () =>
          state.current.recordings.find((r) => r.heard === null || r.heard?.whole === false)?.item
            .id ?? null,
      },
    });
    return () => actions.attach({ transcript: null });
  }, [visible, actions, store, view, toast, level, cut]);
  // Buttons follow the selection, the ticks and the words.
  useEffect(
    () => actions.changed(),
    [actions, transcript, span, reviewing, ticked.length, recordings.length, words],
  );

  // --- the words ---

  const list = useRef<HTMLDivElement>(null);
  const spoken = useSyncExternalStore(
    useCallback((listener) => view.select((s) => s.playhead, listener), [view]),
    () => spokenAt(transcript, view.get().playhead)?.id,
  );
  const spokenIndex = spoken === undefined ? -1 : (order.get(spoken) ?? -1);

  const reveal = useCallback((index: number) => {
    const box = list.current;
    const word = document.getElementById(wordId(index));
    if (!box || !word) return;
    const [outer, inner] = [box.getBoundingClientRect(), word.getBoundingClientRect()];
    // A third of the way down, so the words that follow are read before the next move.
    if (inner.top < outer.top || inner.bottom > outer.bottom)
      box.scrollTop += (inner.top - outer.top - outer.height / 3) / box.currentCSSZoom;
  }, []);
  useEffect(() => {
    if (view.get().playing && spokenIndex >= 0) reveal(spokenIndex);
  }, [spokenIndex, reveal, view]);

  /** Moves the playhead onto the first frame at or after a time. */
  const goTo = useCallback(
    (time: number) => {
      const fps = state.current.sequence?.fps;
      if (!fps) return;
      const frame = flicksPerFrame(fps);
      view.set({ playhead: Math.ceil(time / frame) * frame });
    },
    [view],
  );
  const choose = useCallback(
    (from: number, to: number, extend = false) => {
      const all = state.current.transcript.words;
      const [a, b] = [all[from], all[to]];
      if (!a || !b) return;
      setSelection((before) => ({
        anchor: extend && before ? before.anchor : a.id,
        focus: b.id,
      }));
      if (!extend) goTo(a.start);
      reveal(to);
    },
    [goTo, reveal],
  );

  const indexAt = (target: EventTarget | null) => {
    const word = target instanceof Element ? target.closest<HTMLElement>("[data-word]") : null;
    return word ? Number(word.dataset["word"]) : null;
  };
  const dragging = useRef(false);
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const at = indexAt(event.target);
    if (at === null) return;
    const run = (event.target as Element).closest<HTMLElement>("[data-run-end]");
    if (run) {
      // A run of removed words opens, all of it selected.
      const word = transcript.words[at];
      if (word) setOpen((before) => new Set(before).add(word.id));
      choose(at, Number(run.dataset["runEnd"]));
      return;
    }
    dragging.current = true;
    choose(at, at, event.shiftKey);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    if ((event.buttons & 1) === 0) {
      dragging.current = false;
      return;
    }
    const focus = indexAt(document.elementFromPoint(event.clientX, event.clientY));
    const id = focus === null ? undefined : transcript.words[focus]?.id;
    if (id) setSelection((s) => (s && s.focus !== id ? { ...s, focus: id } : s));
  };
  const paragraphOf = (index: number): Span => {
    const p = firstOf.findLastIndex((from) => from <= index);
    const from = firstOf[p] ?? 0;
    return { from, to: from + (transcript.paragraphs[p]?.words.length ?? 1) - 1 };
  };
  const onDoubleClick = (event: { target: EventTarget | null }) => {
    const at = indexAt(event.target);
    if (at === null) return;
    const sentence = sentenceAt(transcript.words, at, paragraphOf(at));
    choose(sentence.from, sentence.to);
  };
  const closedRunAt = (index: number): Span | null => {
    const p = paragraphOf(index);
    for (const piece of piecesOf(transcript.words.slice(p.from, p.to + 1), open))
      if ("run" in piece && p.from + piece.run.from <= index && index <= p.from + piece.run.to)
        return { from: p.from + piece.run.from, to: p.from + piece.run.to };
    return null;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const last = transcript.words.length - 1;
    const at = (selection && order.get(selection.focus)) ?? Math.max(0, spokenIndex);
    if (event.key === "Escape" && selection) {
      event.preventDefault();
      setSelection(null);
      return;
    }
    const closed = closedRunAt(at);
    if (event.key === "Enter" && closed) {
      event.preventDefault();
      const word = transcript.words[at];
      if (word) setOpen((before) => new Set(before).add(word.id));
      return;
    }
    let next: number | null = null;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const word = document.getElementById(wordId(closed?.from ?? at));
      const rtl = word !== null && getComputedStyle(word).direction === "rtl";
      const forward = (event.key === "ArrowRight") !== rtl;
      next = forward ? (closed?.to ?? at) + 1 : (closed?.from ?? at) - 1;
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown")
      next = wordOnNextLine(closed?.from ?? at, event.key === "ArrowDown" ? 1 : -1, last);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = last;
    if (next === null) return;
    event.preventDefault();
    const to = Math.min(last, Math.max(0, next));
    // A closed run of removed words is one step: all of it.
    const run = closedRunAt(to);
    if (run && !event.shiftKey) choose(run.from, run.to);
    else if (run) choose(to, to > at ? run.to : run.from, true);
    else choose(to, to, event.shiftKey);
  };

  const untold = recordings.filter((r) => r.heard === null || r.heard?.whole === false);
  const silent = recordings.filter((r) => r.heard?.whole && r.heard.transcript.words.length === 0);
  const looking = recordings.some((r) => r.heard === undefined);
  const left = (["reversed", "remapped", "compound"] as const)
    .map((reason) => ({ reason, count: skipped.filter((s) => s.reason === reason).length }))
    .filter((s) => s.count > 0);
  const hasWords = transcript.words.length > 0;
  const active = selection ? order.get(selection.focus) : undefined;
  const activeRun = active === undefined ? null : closedRunAt(active);

  return (
    <div className="transcript">
      {hasWords && (
        <div className="transcript__toolbar">
          <ActionButton id="transcript.delete" />
          <ActionButton id="transcript.restore" />
          <ActionTextButton id="transcript.review">{t("transcript.cleanUp")}</ActionTextButton>
          <span className="transcript__count text-caption" role="status">
            {span
              ? t("transcript.selected", { count: span.to - span.from + 1 })
              : t("transcript.count", { count: transcript.spoken.length })}
          </span>
        </div>
      )}
      {untold.map((r) => (
        <div key={r.key} className="transcript__missing">
          <span>
            {r.heard === null
              ? t("transcript.missing", { name: r.item.name })
              : t("transcript.partial", { name: r.item.name })}
          </span>
          <ActionTextButton id="transcript.transcribe" args={{ media: r.item.id }}>
            {t("transcript.transcribe")}
          </ActionTextButton>
        </div>
      ))}
      {silent.map((r) => (
        <p key={r.key} className="transcript__note text-caption">
          {t("transcript.noWords", { name: r.item.name })}
        </p>
      ))}
      {left.map(({ reason, count }) => (
        <p key={reason} className="transcript__note text-caption">
          {t(`transcript.skip.${reason}`, { count })}
        </p>
      ))}
      {recordings.length === 0 ? (
        <p className="r-panel__empty">{t("transcript.empty")}</p>
      ) : looking && !hasWords ? (
        <p className="r-panel__empty">{t("transcript.looking")}</p>
      ) : null}
      {reviewing && hasWords && (
        <Review
          items={items}
          ticks={ticks}
          onTick={(at, on) =>
            setTicks((before) => new Map([...before, ...at.map((a) => [a, on] as const)]))
          }
          silence={silence}
          onSilence={setSilence}
          onGoTo={goTo}
        />
      )}
      {hasWords && (
        <>
          <div
            ref={list}
            className="transcript__list"
            role="listbox"
            aria-multiselectable
            tabIndex={0}
            aria-label={t("transcript.words")}
            aria-activedescendant={
              active === undefined ? undefined : wordId(activeRun?.from ?? active)
            }
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={() => (dragging.current = false)}
            onDoubleClick={onDoubleClick}
            onKeyDown={onKeyDown}
          >
            {transcript.paragraphs.map((p, i) => {
              const from = firstOf[i] ?? 0;
              const to = from + p.words.length - 1;
              const inside = span !== null && span.to >= from && span.from <= to;
              return (
                <Paragraph
                  key={p.id}
                  paragraph={p}
                  first={from}
                  track={trackNames.get(p.track)}
                  selectedFrom={inside ? span.from : -1}
                  selectedTo={inside ? span.to : -1}
                  spoken={spokenIndex >= from && spokenIndex <= to ? spokenIndex : -1}
                  open={open}
                />
              );
            })}
          </div>
          {!reviewing && <p className="transcript__note text-caption">{t("transcript.hint")}</p>}
        </>
      )}
    </div>
  );
}

/** The word nearest above or below a word, by where they are drawn. */
function wordOnNextLine(at: number, step: 1 | -1, last: number): number {
  const rect = (i: number) => document.getElementById(wordId(i))?.getBoundingClientRect();
  const here = rect(at);
  if (!here) return at + step;
  const x = (here.left + here.right) / 2;
  let line: number | null = null;
  let best = at;
  let distance = Infinity;
  for (let i = at + step; i >= 0 && i <= last; i += step) {
    const r = rect(i);
    if (!r || Math.abs(r.top - here.top) < here.height / 2) continue;
    if (line === null) line = r.top;
    else if (Math.abs(r.top - line) > here.height / 2) break;
    const d = Math.abs((r.left + r.right) / 2 - x);
    if (d < distance) [best, distance] = [i, d];
  }
  return best;
}

const Paragraph = memo(function Paragraph({
  paragraph,
  first,
  track,
  selectedFrom,
  selectedTo,
  spoken,
  open,
}: {
  paragraph: TranscriptParagraph;
  /** The index of its first word in the whole transcript. */
  first: number;
  track: string | undefined;
  selectedFrom: number;
  selectedTo: number;
  spoken: number;
  open: ReadonlySet<string>;
}) {
  const time = clock(paragraph.start);
  return (
    <div
      className="transcript__paragraph"
      role="group"
      aria-label={track ? t("transcript.paragraph", { track, time }) : time}
    >
      <span className="transcript__time text-timecode" aria-hidden>
        {track ? `${track} ${time}` : time}
      </span>
      <div className="transcript__text" dir="auto">
        {piecesOf(paragraph.words, open).map((piece) => {
          const at = first + ("run" in piece ? piece.run.from : piece.word);
          const word = paragraph.words[at - first] as TranscriptWord;
          const selected = at >= selectedFrom && at <= selectedTo;
          const end = "run" in piece ? first + piece.run.to : null;
          const classes = [
            "transcript__word",
            selected && "transcript__word--selected",
            word.removed && "transcript__word--removed",
            at === spoken && "transcript__word--spoken",
            end !== null && "transcript__run",
          ];
          return (
            // The space after a word is outside it, so a line can break there.
            <span key={word.id}>
              <span
                id={wordId(at)}
                role="option"
                aria-selected={selected}
                className={classes.filter(Boolean).join(" ")}
                data-word={at}
                {...(end !== null
                  ? { "data-run-end": end }
                  : word.removed
                    ? { "aria-label": t("transcript.removedWord", { word: word.text }) }
                    : {})}
              >
                {end === null ? word.text : t("transcript.removedRun", { count: end - at + 1 })}
              </span>{" "}
            </span>
          );
        })}
      </div>
    </div>
  );
});

/** Changes once the recordings' waveforms are all known: what is quiet is asked again then. */
function useLoudnessKnown(
  actions: ReturnType<typeof useActionsRegistry>,
  recordings: readonly Recording[],
  on: boolean,
): number {
  const [tick, setTick] = useState(0);
  const latest = useRef(recordings);
  latest.current = recordings;
  const which = recordings.map((r) => r.key).join(" ");
  useEffect(() => {
    if (!on) return;
    const known = () =>
      latest.current.every(
        ({ item, stream }) => actions.ctx.timeline?.waveforms?.get(item, stream)?.complete ?? false,
      );
    if (known()) {
      setTick((n) => n + 1);
      return;
    }
    let tries = 0;
    const timer = setInterval(() => {
      const done = known();
      if (done) setTick((n) => n + 1);
      // An offline file never has one.
      if (done || ++tries > 240) clearInterval(timer);
    }, 250);
    return () => clearInterval(timer);
  }, [on, actions, which]);
  return tick;
}

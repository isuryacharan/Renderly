// The inspector's Text tab (S4.3): a text clip's words, font, fill, strokes, shadow, glow and
// background box, and its style presets. Every number and colour is a standard property row with
// keyframes (keys sit on the text component under "style.<path>": "style.size",
// "style.strokes.0.width").
//
// Where an edit goes: when the on-canvas editor (S4.4) has part of the text selected
// (`ctx.textEditing.selection()`), to that range (`text.setStyle` with `range`); otherwise to the
// whole text of every selected text clip (`text.setStyle`, which stops runs overriding what it
// sets). A keyed value is set in its key at the playhead: `text.setStyle` with `time`, or
// `component.setMany` for a value inside the strokes list, which `text.setStyle` replaces whole.
// In record mode (S5.2) both pass `record`, so a value that is not animated yet is keyed too, and
// a selected range is ignored (keys apply to the whole text).
// Alignment and line spacing shape whole lines, so they always go to the whole text.
// A drag is one store gesture (one undo step, Escape cancels); the font, chosen in the font
// picker, is saved into the project with the text taking it, in one undo step.

import {
  BOX_EXTENTS,
  CAPTION_ANCHORS,
  CAPTION_SIDES,
  baseStyleAt,
  captionGraphOf,
  captionLookOf,
  captionPlacementOf,
  captionStyleKey,
  captionStyleOfGraph,
  captionTextStyle,
  colourToKey,
  diffText,
  isHexColour,
  MAX_STROKES,
  resolveSpans,
  STROKE_JOINS,
  STROKE_POSITIONS,
  TEXT_ALIGNS,
  TEXT_CASES,
  TEXT_STYLE_PRESETS,
  type CaptionPlacementValue,
  type Clip,
  type Gesture,
  type Project,
  type ProjectStore,
  type RunStyleValue,
  type TextComponent,
  type TextStyleValue,
} from "@renderly/core";
import type { FontCatalogue } from "@renderly/fonts";
import {
  Button,
  Dialog,
  Icon,
  IconButton,
  KeyframeControl,
  PropertyChoice,
  PropertyRow,
  PropertySection,
  Select,
  useToast,
  type EasePreset,
  type KeyframeState,
} from "@renderly/ui/react";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { ActionTextButton, useActions } from "../actions/react";
import { captionStyleRefOf, captionStyles } from "../captions/caption-styles";
import { itemLibrary } from "../items/library";
import { applyStyleId } from "../actions/text-actions";
import type { FontChoice, TextEditingApi } from "../actions/registry";
import { fontCatalogue } from "../fonts/catalogue";
import { defaultChoice, FontPicker } from "../fonts/FontPicker";
import { t } from "../i18n";
import { GradientEditor } from "./ParamEditors";
import { CounterSection } from "./CounterSection";
import { useExpressions } from "../links/expressions";
import { shownClip } from "../links/properties";

type Command = { type: string; payload: Record<string, unknown> };
type Result = { ok: boolean; error?: { message: string } };

const textOf = (clip: Clip) =>
  clip.components.find((c) => (c as { type: string }).type === "text") as TextComponent | undefined;

const shared = <V,>(values: readonly V[]): V | null => {
  const first = values[0];
  if (first === undefined) return null;
  const key = JSON.stringify(first);
  return values.every((v) => JSON.stringify(v) === key) ? first : null;
};

/** Paths that shape whole lines: never set on a range. */
const LINE_PATHS = new Set(["align", "lineSpacing"]);

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** A style patch setting one path (a value inside the strokes list replaces the whole list). */
function patchFor(path: string, value: unknown, base: TextStyleValue): Record<string, unknown> {
  const parts = path.split(".");
  if (parts[0] === "strokes" && parts.length > 1) {
    const strokes = clone(base.strokes) as unknown as Record<string, unknown>[];
    const stroke = strokes[Number(parts[1])];
    if (stroke && parts[2]) stroke[parts[2]] = value;
    return { strokes };
  }
  const patch: Record<string, unknown> = {};
  let node = patch;
  parts.forEach((part, i) => {
    if (i === parts.length - 1) node[part] = clone(value);
    else node = node[part] = {};
  });
  return patch;
}

/**
 * Caption clips (`CaptionLookSection`): each clip's text style as drawn (its caption style's base
 * with its own look over it). Their changes go to `captions.setLook`, never keyed or on a range.
 */
interface CaptionMode {
  styles: TextStyleValue[];
}

/**
 * The selected text clips' styles at the playhead (or at the selected range's start) and the
 * commands that change them; or, with `caption`, the selected caption clips'.
 */
function useTextEditor(
  store: ProjectStore,
  clips: readonly Clip[],
  readOnly: boolean,
  caption?: CaptionMode,
) {
  const toast = useToast();
  const actions = useActions();
  const view = actions.ctx.view;
  const gesture = useRef<Gesture | null>(null);
  const playhead = useSyncExternalStore(
    (listener) => view.select((s) => s.playhead, listener),
    () => view.get().playhead,
  );
  // The viewer's text editor (S4.4) tells the actions registry when its selection changes.
  const selection = useSyncExternalStore(
    (listener) => actions.subscribe(listener),
    () => selectionKey(actions.ctx.textEditing ?? null),
  );
  const ids = clips.map((c) => c.id);
  const texts = caption ? [] : clips.map((clip) => textOf(clip) as TextComponent);
  const range = caption ? null : parseSelection(selection, ids);
  const expression = useExpressions(caption ? [] : clips, texts as never, { component: "text" });
  const sequence = store.project.sequences.find((s) =>
    s.tracks.some((track) => track.clips.some((c) => c.id === ids[0])),
  );
  const styles =
    caption?.styles ??
    clips.map((clip) => {
      // A number that follows an expression shows what it gives (S7.6).
      const text = textOf(shownClip(sequence, clip)) as TextComponent;
      const local = playhead - clip.start;
      if (range && range.clip === clip.id) {
        const span = resolveSpans(text, local).find(
          (s) => s.start <= range.start && range.start < s.end,
        );
        if (span) return span.style;
      }
      return baseStyleAt(text, local);
    });
  const base = styles[0] as TextStyleValue;
  const pick = <V,>(get: (s: TextStyleValue) => V): V | null => shared(styles.map(get));
  const keyedIn = (text: TextComponent, path: string) =>
    (text.keys?.[`style.${path}`]?.length ?? 0) > 0;
  const keyed = (path: string) => texts.some((text) => keyedIn(text, path));

  const command = (path: string, value: unknown): Command => {
    // Record mode keys the whole text at the playhead, so it never styles a range.
    const record = view.get().record;
    if (caption)
      return {
        type: "captions.setLook",
        payload: { clips: ids, style: patchFor(path, value, base) },
      };
    if (range && !record && !LINE_PATHS.has(path) && !keyed(path))
      return {
        type: "text.setStyle",
        payload: {
          clips: [range.clip],
          range: [range.start, range.end],
          style: patchFor(path, value, base),
        },
      };
    if (path.startsWith("strokes.") && (keyed(path) || record))
      return {
        type: "component.setMany",
        payload: {
          clips: ids,
          component: "text",
          field: `style.${path}`,
          value: isHexColour(value) ? colourToKey(value) : value,
          time: playhead,
          ...(record ? { record: true } : {}),
        },
      };
    return {
      type: "text.setStyle",
      payload: {
        clips: ids,
        style: patchFor(path, value, base),
        time: playhead,
        ...(record ? { record: true } : {}),
      },
    };
  };
  const report = (result: Result) => {
    if (!result.ok && result.error) toast(result.error.message, { kind: "danger" });
    return result.ok;
  };
  /** The text being edited in the viewer, when an edit runs (its gesture holds the store). */
  const live = () => {
    const editing = actions.ctx.textEditing;
    return editing?.active ? editing : null;
  };
  /** Ends a running edit in the viewer, keeping it, so the store takes commands again. */
  const settle = () => live()?.commit();
  /** Whether a command styles the selection of the edit running in the viewer. */
  const inEdit = (c: Command) => {
    const editing = live();
    const p = c.payload as { clips?: string[]; range?: unknown };
    return !!editing && c.type === "text.setStyle" && !!p.range && p.clips?.[0] === editing.clip;
  };
  const dispatch = (c: Command) => {
    const editing = live();
    if (editing && inEdit(c)) {
      // A step of the edit's own history (F's contract): merged like `text.setStyle` with a range.
      const why = editing.setStyle((c.payload as { style: RunStyleValue }).style);
      if (why) toast(why, { kind: "danger" });
      return why === null;
    }
    settle();
    return report(store.dispatch(c as never));
  };
  /** A store gesture for a drag, or null when the command goes to the viewer's edit instead. */
  const begin = (key: string, sample: Command): Gesture | null => {
    if (inEdit(sample)) return null;
    settle();
    try {
      return store.beginGesture(key, sample.type);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { kind: "danger" });
      return null;
    }
  };
  const setNow = (path: string, value: unknown) => dispatch(command(path, value));

  /** Property row handlers for a number at `path` (`index`: one element of a pair). */
  const handlers = (path: string, index?: number) => {
    const full = (v: number) => {
      if (index === undefined) return v;
      const pair = [...((pick((s) => getIn(s, path)) as number[] | null) ?? [0, 0])];
      pair[index] = v;
      return pair;
    };
    const axis = index === undefined ? "" : index === 0 ? ".x" : ".y";
    return {
      expression: expression([`style.${path}${axis}`]),
      onBegin: () => {
        if (view.get().playing) actions.run("playback.pause");
        gesture.current = begin(`inspector:text.${path}`, command(path, full(0)));
      },
      onPreview: (v: number) => void gesture.current?.preview(command(path, full(v)).payload),
      onCommit: (v: number) => {
        const running = gesture.current;
        gesture.current = null;
        const next = command(path, full(v));
        if (running) report(running.commit(next.payload));
        else dispatch(next);
      },
      onCancel: () => {
        gesture.current?.cancel();
        gesture.current = null;
      },
      disabled: readOnly,
    };
  };

  /** The keyframe control of style paths (keys apply to the whole text). */
  const keyframe = (paths: readonly string[]): KeyframeState | undefined => {
    // Captions animate through their style: their own changes are never keyed.
    if (caption) return undefined;
    const fields = paths.map((p) => `style.${p}`);
    const local = (clip: Clip) => playhead - clip.start;
    const keyTimes = clips.flatMap((clip, i) =>
      fields.flatMap((field) =>
        (texts[i]?.keys?.[field] ?? []).filter((k) => k.t >= 0).map((k) => clip.start + k.t),
      ),
    );
    const on = clips.some((clip, i) =>
      fields.some((field) => texts[i]?.keys?.[field]?.some((k) => k.t === local(clip))),
    );
    const inside = clips.filter((clip) => local(clip) >= 0 && local(clip) <= clip.duration);
    const earlier = keyTimes.filter((k) => k < playhead);
    const later = keyTimes.filter((k) => k > playhead);
    const go = (time: number) => {
      void actions.ctx.link?.pause();
      view.set({ playhead: time });
    };
    return {
      state: on ? "on" : keyTimes.length > 0 ? "animated" : "none",
      onToggle: () => {
        if (readOnly) return;
        if (inside.length === 0) {
          toast(t("inspector.keyframe.outside"));
          return;
        }
        if (view.get().playing) actions.run("playback.pause");
        dispatch({
          type: on ? "keyframe.remove" : "keyframe.add",
          payload: {
            clips: inside.map((c) => c.id),
            component: "text",
            fields,
            time: view.get().playhead,
          },
        });
      },
      onPrevious: earlier.length ? () => go(Math.max(...earlier)) : undefined,
      onNext: later.length ? () => go(Math.min(...later)) : undefined,
      onEase: (preset: EasePreset) =>
        dispatch({
          type: "keyframe.ease",
          payload: { clips: ids, component: "text", fields, time: playhead, preset },
        }),
    };
  };

  /** The command setting a list (gradient stops) whole: never keyed. */
  const listCommand = (path: string, value: unknown): Command =>
    caption
      ? command(path, value)
      : {
          type: "text.setStyle",
          payload: range
            ? {
                clips: [range.clip],
                range: [range.start, range.end],
                style: patchFor(path, value, base),
              }
            : { clips: ids, style: patchFor(path, value, base) },
        };

  return {
    store,
    caption: caption !== undefined,
    listCommand,
    begin,
    settle,
    ids,
    texts,
    styles,
    base,
    range,
    pick,
    handlers,
    keyframe,
    setNow,
    dispatch,
    report,
  };
}

type Editor = ReturnType<typeof useTextEditor>;

const getIn = (style: TextStyleValue, path: string): unknown =>
  path.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], style);

interface TextSelection {
  clip: string;
  start: number;
  end: number;
}

const selectionKey = (editing: TextEditingApi | null) => {
  const range = editing?.active ? editing.selection() : null;
  return editing && range ? `${editing.clip}:${range.start}:${range.end}` : "";
};

function parseSelection(key: string, ids: readonly string[]): TextSelection | null {
  if (!key || ids.length !== 1) return null;
  const [clip = "", start = "0", end = "0"] = key.split(":");
  if (clip !== ids[0] || Number(end) <= Number(start)) return null;
  return { clip, start: Number(start), end: Number(end) };
}

export function TextSection({
  store,
  project,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  project: Project;
  clips: Clip[];
  readOnly: boolean;
}) {
  const editor = useTextEditor(store, clips, readOnly);
  const one = clips.length === 1 ? clips[0] : undefined;
  return (
    <>
      {editor.range && (
        <p className="inspector__note text-small" role="status" data-text-range="">
          {t("text.range", { count: editor.range.end - editor.range.start })}
        </p>
      )}
      <ContentSection store={store} clip={one} editor={editor} readOnly={readOnly} />
      <CounterSection store={store} clips={clips} readOnly={readOnly} />
      <FontSection project={project} editor={editor} readOnly={readOnly} />
      <FillSection editor={editor} readOnly={readOnly} />
      <StrokesSection editor={editor} single={one !== undefined} readOnly={readOnly} />
      <ShadowSection editor={editor} readOnly={readOnly} />
      <GlowSection editor={editor} readOnly={readOnly} />
      <BoxSection editor={editor} readOnly={readOnly} />
      <PropertySection title={t("text.presets")}>
        <div className="inspector__toggles" role="group" aria-label={t("text.presets")}>
          {TEXT_STYLE_PRESETS.map((preset) => (
            <ActionTextButton key={preset.id} id={applyStyleId(preset.id)}>
              {preset.name}
            </ActionTextButton>
          ))}
        </div>
      </PropertySection>
    </>
  );
}

/**
 * The inspector's Captions tab: the selected caption clips' own look over their caption style
 * (`captions.setLook`): the Text tab's font, fill, strokes, shadow, glow and box rows (never keyed,
 * no range, no words: those are edited in the caption editor), where the block sits, and
 * "apply to all captions" and "reset to the style". The values shown are the style's with the
 * clip's changes over them, so they follow the style chosen in the Captions library tab.
 */
export function CaptionLookSection({
  store,
  project,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  project: Project;
  clips: Clip[];
  readOnly: boolean;
}) {
  // Styles arrive as their packs load; the values shown follow.
  useSyncExternalStore(
    (listener) => itemLibrary.subscribe(listener),
    () => itemLibrary.revision,
  );
  useEffect(() => captionStyles.ensure(project), [project]);
  const resolved = clips.map((clip) => {
    const graph = captionGraphOf(clip, project.packs);
    if (!graph) return null;
    const style = captionStyleOfGraph(graph.caption, captionStyles.resolve);
    return {
      text: captionTextStyle(graph.caption, graph.style, style),
      placement: captionPlacementOf(graph.caption, style),
    };
  });
  const styles = resolved.map((r) => r?.text).filter((s): s is TextStyleValue => !!s);
  const editor = useTextEditor(store, clips, readOnly, { styles });
  if (styles.length === 0) return null;
  const placements = resolved.map((r) => r?.placement).filter((p) => !!p);
  const refs = clips.map((clip) => {
    const ref = captionStyleRefOf(clip);
    return ref ? captionStyleKey(ref) : "";
  });
  const key = shared(refs);
  const name =
    key === null
      ? t("inspector.mixed")
      : key === ""
        ? t("captions.style.default")
        : (captionStyles.tiles().find((tile) => tile.key === key)?.name ?? key);
  const changed = clips.some((clip) => captionLookOf(clip) !== undefined);
  return (
    <>
      <p className="inspector__note text-small" data-caption-style="">
        {t("captions.look.style", { name })}
        {changed ? ` ${t("captions.look.changed")}` : ""}
      </p>
      <FontSection project={project} editor={editor} readOnly={readOnly} />
      <PlacementSection
        ids={editor.ids}
        placements={placements}
        editor={editor}
        readOnly={readOnly}
      />
      <FillSection editor={editor} readOnly={readOnly} />
      <StrokesSection editor={editor} single={clips.length === 1} readOnly={readOnly} />
      <ShadowSection editor={editor} readOnly={readOnly} />
      <GlowSection editor={editor} readOnly={readOnly} />
      <BoxSection editor={editor} readOnly={readOnly} />
      <PropertySection title={t("captions.look.all")}>
        <div className="inspector__toggles">
          <ActionTextButton id="captions.lookToAll">{t("captions.look.toAll")}</ActionTextButton>
          <ActionTextButton id="captions.resetLook">{t("captions.look.reset")}</ActionTextButton>
        </div>
      </PropertySection>
    </>
  );
}

// In reading order, as they sit on the frame.
const ANCHOR_ORDER = [
  "top",
  "middle",
  "bottom",
] as const satisfies readonly (typeof CAPTION_ANCHORS)[number][];
const SIDE_ORDER = [
  "left",
  "center",
  "right",
] as const satisfies readonly (typeof CAPTION_SIDES)[number][];

const ANCHOR_LABELS = {
  top: t("captions.look.top"),
  middle: t("captions.look.middle"),
  bottom: t("captions.look.bottom"),
} as const;

const SIDE_LABELS = {
  left: t("captions.look.left"),
  center: t("captions.look.center"),
  right: t("captions.look.right"),
} as const;

/** Where the caption block sits: edge, margins and widest share of the frame. */
function PlacementSection({
  ids,
  placements,
  editor,
  readOnly,
}: {
  ids: string[];
  placements: CaptionPlacementValue[];
  editor: Editor;
  readOnly: boolean;
}) {
  const actions = useActions();
  const gesture = useRef<Gesture | null>(null);
  const pick = <K extends keyof CaptionPlacementValue>(field: K) =>
    shared(placements.map((p) => p[field]));
  const command = (field: keyof CaptionPlacementValue, value: unknown): Command => ({
    type: "captions.setLook",
    payload: { clips: ids, placement: { [field]: value } },
  });
  const set = (field: keyof CaptionPlacementValue, value: unknown) =>
    editor.dispatch(command(field, value));
  const handlers = (field: "margin" | "sideMargin" | "maxWidth") => ({
    onBegin: () => {
      if (actions.ctx.view.get().playing) actions.run("playback.pause");
      gesture.current = editor.begin(`inspector:caption.${field}`, command(field, 0));
    },
    onPreview: (v: number) => void gesture.current?.preview(command(field, v).payload),
    onCommit: (v: number) => {
      const running = gesture.current;
      gesture.current = null;
      if (running) editor.report(running.commit(command(field, v).payload));
      else set(field, v);
    },
    onCancel: () => {
      gesture.current?.cancel();
      gesture.current = null;
    },
    disabled: readOnly,
  });
  const anchor = pick("anchor");
  const side = pick("side");
  return (
    <PropertySection title={t("captions.look.placement")}>
      <PropertyChoice label={t("captions.look.anchor")}>
        <div
          className="r-segmented r-segmented--sm"
          role="group"
          aria-label={t("captions.look.anchor")}
        >
          {ANCHOR_ORDER.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={anchor === value}
              disabled={readOnly}
              onClick={() => set("anchor", value)}
            >
              {ANCHOR_LABELS[value]}
            </button>
          ))}
        </div>
      </PropertyChoice>
      {anchor !== "middle" && (
        <PropertyRow
          label={t("captions.look.margin")}
          value={pick("margin")}
          min={0}
          max={0.45}
          step={0.005}
          display={100}
          precision={1}
          unit="%"
          defaultValue={0.1}
          {...handlers("margin")}
        />
      )}
      <PropertyChoice label={t("captions.look.side")}>
        <div
          className="r-segmented r-segmented--sm"
          role="group"
          aria-label={t("captions.look.side")}
        >
          {SIDE_ORDER.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={side === value}
              disabled={readOnly}
              onClick={() => set("side", value)}
            >
              {SIDE_LABELS[value]}
            </button>
          ))}
        </div>
      </PropertyChoice>
      {side !== "center" && (
        <PropertyRow
          label={t("captions.look.sideMargin")}
          value={pick("sideMargin")}
          min={0}
          max={0.45}
          step={0.005}
          display={100}
          precision={1}
          unit="%"
          defaultValue={0.1}
          {...handlers("sideMargin")}
        />
      )}
      <PropertyRow
        label={t("captions.look.maxWidth")}
        value={pick("maxWidth")}
        min={0.1}
        max={1}
        step={0.01}
        display={100}
        precision={0}
        unit="%"
        defaultValue={0.9}
        {...handlers("maxWidth")}
      />
    </PropertySection>
  );
}

/** The words, edited as a whole on blur (one undo step), and how the block is sized. */
function ContentSection({
  store,
  clip,
  editor,
  readOnly,
}: {
  store: ProjectStore;
  clip: Clip | undefined;
  editor: Editor;
  readOnly: boolean;
}) {
  const id = useId();
  const content = clip ? (textOf(clip)?.content ?? "") : null;
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => setDraft(null), [clip?.id]);
  const commit = () => {
    if (!clip || draft === null || content === null) return;
    setDraft(null);
    // An edit running in the viewer ends first; the words are then compared with what it left.
    editor.settle();
    const now =
      textOf(
        store.project.sequences
          .flatMap((s) => s.tracks)
          .flatMap((tr) => tr.clips)
          .find((c) => c.id === clip.id) ?? clip,
      )?.content ?? content;
    if (draft === now) return;
    editor.dispatch({
      type: "text.setContent",
      payload: { clip: clip.id, edit: diffText(now, draft) },
    });
  };
  const boxMode = shared(editor.texts.map((text) => text.boxMode));
  const width = shared(editor.texts.map((text) => text.width));
  const setField = (field: string, value: unknown) =>
    editor.dispatch({
      type: "component.setMany",
      payload: { clips: editor.ids, component: "text", field, value },
    });
  const gesture = useRef<Gesture | null>(null);
  const payload = (v: number) => ({
    clips: editor.ids,
    component: "text",
    field: "width",
    value: v,
  });
  return (
    <PropertySection title={t("text.content")}>
      {content === null ? (
        <p className="inspector__note text-small">{t("text.content.many")}</p>
      ) : clip?.components.some((c) => (c as { type: string }).type === "counter") ? (
        <p className="inspector__note text-small">{t("links.counter.note")}</p>
      ) : (
        <div className="inspector__text-content">
          <label className="r-label text-caption" htmlFor={id}>
            {t("text.content.label")}
          </label>
          <textarea
            id={id}
            className="inspector__textarea text-small"
            rows={3}
            value={draft ?? content}
            disabled={readOnly}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setDraft(null);
              }
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) commit();
            }}
          />
        </div>
      )}
      <PropertyChoice label={t("text.boxMode")}>
        <div className="r-segmented r-segmented--sm" role="group" aria-label={t("text.boxMode")}>
          {(
            [
              ["auto", t("text.boxMode.auto")],
              ["fixed", t("text.boxMode.fixed")],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={boxMode === value}
              disabled={readOnly}
              onClick={() => setField("boxMode", value)}
            >
              {label}
            </button>
          ))}
        </div>
      </PropertyChoice>
      {boxMode === "fixed" && (
        <PropertyRow
          label={t("text.width")}
          value={width}
          min={40}
          max={4000}
          step={1}
          unit="px"
          defaultValue={960}
          disabled={readOnly}
          onBegin={() => {
            gesture.current = editor.begin("inspector:text.width", {
              type: "component.setMany",
              payload: payload(0),
            });
          }}
          onPreview={(v) => void gesture.current?.preview(payload(v))}
          onCommit={(v) => {
            const running = gesture.current;
            gesture.current = null;
            if (running) editor.report(running.commit(payload(v)));
            else setField("width", v);
          }}
          onCancel={() => {
            gesture.current?.cancel();
            gesture.current = null;
          }}
        />
      )}
    </PropertySection>
  );
}

/** A colour with its keyframe control: the native colour well, keeping the colour's alpha. */
export function ColourRow({
  label,
  value,
  onChange,
  keyframe,
  readOnly,
}: {
  label: string;
  value: string | null;
  onChange: (hex: string) => void;
  keyframe: KeyframeState | undefined;
  readOnly: boolean;
}) {
  const id = useId();
  const hex = value ?? "#000000";
  const alpha = hex.length === 9 ? hex.slice(7) : "";
  return (
    <PropertyChoice label={label} id={id}>
      <div className="inspector__param-colour">
        <div
          className={`r-field r-field--sm inspector__colour${readOnly ? " r-field--disabled" : ""}`}
        >
          <input
            id={id}
            type="color"
            value={hex.slice(0, 7)}
            disabled={readOnly}
            onChange={(event) => onChange(`${event.target.value.toLowerCase()}${alpha}`)}
          />
          <span className="r-tabular">{value ?? t("inspector.mixed")}</span>
        </div>
        <KeyframeControl label={label} keyframe={keyframe} disabled={readOnly} />
      </div>
    </PropertyChoice>
  );
}

/** An on/off pair of buttons for a style switch (shadow, glow, box, italic). */
function Toggle({
  label,
  value,
  onLabel,
  offLabel,
  onChange,
  readOnly,
}: {
  label: string;
  value: boolean | null;
  onLabel: string;
  offLabel: string;
  onChange: (on: boolean) => void;
  readOnly: boolean;
}) {
  return (
    <PropertyChoice label={label}>
      <div className="r-segmented r-segmented--sm" role="group" aria-label={label}>
        {[false, true].map((on) => (
          <button
            key={String(on)}
            type="button"
            aria-pressed={value === on}
            disabled={readOnly}
            onClick={() => onChange(on)}
          >
            {on ? onLabel : offLabel}
          </button>
        ))}
      </div>
    </PropertyChoice>
  );
}

export function ChoiceRow<T extends string>({
  label,
  value,
  options,
  onChange,
  readOnly,
}: {
  label: string;
  value: T | null;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  readOnly: boolean;
}) {
  const id = useId();
  return (
    <PropertyChoice label={label} id={id}>
      <Select<T>
        id={id}
        size="sm"
        value={value}
        placeholder={t("inspector.mixed")}
        disabled={readOnly}
        options={options}
        onChange={onChange}
      />
    </PropertyChoice>
  );
}

const ALIGN_LABELS = {
  left: t("text.align.left"),
  center: t("text.align.center"),
  right: t("text.align.right"),
  justify: t("text.align.justify"),
} as const;
const CASE_LABELS = {
  none: t("text.case.none"),
  upper: t("text.case.upper"),
  lower: t("text.case.lower"),
  title: t("text.case.title"),
} as const;

function FontSection({
  project,
  editor,
  readOnly,
}: {
  project: Project;
  editor: Editor;
  readOnly: boolean;
}) {
  const { pick, handlers, keyframe, setNow } = editor;
  const family = pick((s) => s.font.family);
  const align = pick((s) => s.align);
  const [choosing, setChoosing] = useState(false);
  return (
    <PropertySection title={t("text.font")}>
      <PropertyChoice label={t("text.font.family")} id="inspector-text-font">
        <button
          id="inspector-text-font"
          type="button"
          className={`r-field r-field--sm r-select inspector__font-button${readOnly ? " r-field--disabled" : ""}`}
          aria-haspopup="dialog"
          disabled={readOnly}
          onClick={() => setChoosing(true)}
        >
          <span className="r-select__value">{family ?? t("inspector.mixed")}</span>
          <Icon name="chevron-down" />
        </button>
      </PropertyChoice>
      {choosing && (
        <TextFontDialog project={project} editor={editor} onClose={() => setChoosing(false)} />
      )}
      <PropertyRow
        label={t("text.weight")}
        keyframe={keyframe(["font.weight"])}
        value={pick((s) => s.font.weight)}
        min={100}
        max={900}
        step={1}
        defaultValue={400}
        {...handlers("font.weight")}
      />
      <Toggle
        label={t("text.italic")}
        value={pick((s) => s.font.italic)}
        onLabel={t("text.italic.on")}
        offLabel={t("text.italic.off")}
        onChange={(on) => setNow("font.italic", on)}
        readOnly={readOnly}
      />
      <PropertyRow
        label={t("text.size")}
        keyframe={keyframe(["size"])}
        value={pick((s) => s.size)}
        min={4}
        max={600}
        step={1}
        unit="px"
        defaultValue={96}
        {...handlers("size")}
      />
      <PropertyRow
        label={t("text.letterSpacing")}
        keyframe={keyframe(["letterSpacing"])}
        value={pick((s) => s.letterSpacing)}
        min={-0.5}
        max={2}
        step={0.005}
        display={100}
        precision={1}
        unit="%"
        defaultValue={0}
        {...handlers("letterSpacing")}
      />
      <PropertyRow
        label={t("text.lineSpacing")}
        keyframe={keyframe(["lineSpacing"])}
        value={pick((s) => s.lineSpacing)}
        min={0.5}
        max={4}
        step={0.01}
        precision={2}
        unit="×"
        defaultValue={1.2}
        {...handlers("lineSpacing")}
      />
      <PropertyChoice label={t("text.align")}>
        <div className="r-segmented r-segmented--sm" role="group" aria-label={t("text.align")}>
          {TEXT_ALIGNS.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={align === value}
              disabled={readOnly}
              onClick={() => setNow("align", value)}
            >
              {ALIGN_LABELS[value]}
            </button>
          ))}
        </div>
      </PropertyChoice>
      <ChoiceRow
        label={t("text.case")}
        value={pick((s) => s.case)}
        options={TEXT_CASES.map((value) => ({ value, label: CASE_LABELS[value] }))}
        onChange={(value) => setNow("case", value)}
        readOnly={readOnly}
      />
    </PropertySection>
  );
}

/**
 * The font picker in a dialog. "Use this font" saves the chosen style's files into the project
 * (through the fonts API, which fetches them from the font source or the cache) and has the text
 * take it, in one undo step.
 */
function TextFontDialog({
  project,
  editor,
  onClose,
}: {
  project: Project;
  editor: Editor;
  onClose: () => void;
}) {
  const actions = useActions();
  const toast = useToast();
  const [catalogue, setCatalogue] = useState<FontCatalogue | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const current = editor.base.font;
  const [choice, setChoice] = useState<FontChoice | null>(null);
  useEffect(() => {
    let cancelled = false;
    fontCatalogue()
      .then((c) => {
        if (cancelled) return;
        setCatalogue(c);
        const family = c.find(current.family);
        setChoice(
          family
            ? defaultChoice(family, { ...current, axes: current.axes ?? {} })
            : { family: current.family, weight: current.weight, italic: current.italic, axes: {} },
        );
      })
      .catch((error: unknown) => !cancelled && setProblem(String(error)));
    return () => {
      cancelled = true;
    };
    // Only the text's font when the dialog opened: later edits do not move the choice.
  }, []);
  const use = async () => {
    if (!choice) return;
    setBusy(true);
    const font = {
      family: choice.family,
      weight: choice.weight,
      italic: choice.italic,
      ...(Object.keys(choice.axes).length > 0 ? { axes: { ...choice.axes } } : {}),
    };
    const take = () => {
      const result = editor.setNow("font", font);
      return result ? null : t("text.font.failed");
    };
    const fonts = actions.ctx.fonts;
    // Adding the face is a store command, so an edit running in the viewer ends first.
    editor.settle();
    const failed = fonts ? await fonts.add(choice, take) : take();
    setBusy(false);
    if (failed) toast(failed, { kind: "danger" });
    else onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={t("text.font.title")}
      wide
      actions={
        <>
          <Button onClick={onClose}>{t("inspector.cancel")}</Button>
          <Button variant="primary" disabled={!choice || busy} onClick={() => void use()}>
            {busy ? t("text.font.saving") : t("text.font.use")}
          </Button>
        </>
      }
    >
      {!catalogue ? (
        <p className="r-font-picker__hint text-small" role="status">
          {problem ? t("fonts.loadFailed", { problem }) : t("fonts.loading")}
        </p>
      ) : (
        <FontPicker
          catalogue={catalogue}
          value={choice}
          onChange={setChoice}
          projectFamilies={new Set(project.fonts.map((f) => f.family))}
        />
      )}
    </Dialog>
  );
}

const FILL_LABELS = {
  solid: t("text.fill.solid"),
  linear: t("text.fill.linear"),
  radial: t("text.fill.radial"),
} as const;

function FillSection({ editor, readOnly }: { editor: Editor; readOnly: boolean }) {
  const { pick, handlers, keyframe, setNow, base } = editor;
  const kind = pick((s) => s.fill.kind);
  const stops = pick((s) => s.fill.stops) ?? base.fill.stops;
  const gesture = useRef<Gesture | null>(null);
  return (
    <PropertySection title={t("text.fill")}>
      <PropertyChoice label={t("text.fill.kind")}>
        <div className="r-segmented r-segmented--sm" role="group" aria-label={t("text.fill.kind")}>
          {(["solid", "linear", "radial"] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={kind === value}
              disabled={readOnly}
              onClick={() => setNow("fill.kind", value)}
            >
              {FILL_LABELS[value]}
            </button>
          ))}
        </div>
      </PropertyChoice>
      {kind === "solid" || kind === null ? (
        <ColourRow
          label={t("text.colour")}
          value={pick((s) => s.fill.color)}
          onChange={(hex) => setNow("fill.color", hex)}
          keyframe={keyframe(["fill.color"])}
          readOnly={readOnly}
        />
      ) : (
        <>
          <GradientEditor
            label={t("text.fill.gradient")}
            id="inspector-text-gradient"
            stops={stops}
            defaultStops={[
              { at: 0, color: "#ffffff" },
              { at: 1, color: "#9a9a9a" },
            ]}
            readOnly={readOnly}
            gesture={{
              begin: () => {
                gesture.current = editor.begin(
                  "inspector:text.fill.stops",
                  editor.listCommand("fill.stops", stops ?? []),
                );
              },
              preview: (next) =>
                void gesture.current?.preview(editor.listCommand("fill.stops", next).payload),
              commit: (next) => {
                const running = gesture.current;
                gesture.current = null;
                if (running)
                  editor.report(running.commit(editor.listCommand("fill.stops", next).payload));
                else setNow("fill.stops", next);
              },
              cancel: () => {
                gesture.current?.cancel();
                gesture.current = null;
              },
            }}
          />
          {kind === "linear" && (
            <PropertyRow
              label={t("text.fill.angle")}
              keyframe={keyframe(["fill.angle"])}
              value={pick((s) => s.fill.angle)}
              min={-180}
              max={360}
              step={1}
              unit="°"
              defaultValue={90}
              {...handlers("fill.angle")}
            />
          )}
        </>
      )}
    </PropertySection>
  );
}

const POSITION_LABELS = {
  outside: t("text.stroke.outside"),
  center: t("text.stroke.center"),
  inside: t("text.stroke.inside"),
} as const;
const JOIN_LABELS = {
  miter: t("text.stroke.miter"),
  round: t("text.stroke.round"),
  bevel: t("text.stroke.bevel"),
} as const;

function StrokesSection({
  editor,
  single,
  readOnly,
}: {
  editor: Editor;
  single: boolean;
  readOnly: boolean;
}) {
  const { base, handlers, keyframe, setNow } = editor;
  const strokes = base.strokes;
  const change = (list: unknown[]) => setNow("strokes", list);
  return (
    <PropertySection title={t("text.strokes")}>
      {!single ? (
        <p className="inspector__note text-small">{t("text.strokes.many")}</p>
      ) : (
        <>
          {strokes.length === 0 && (
            <p className="inspector__note text-small">{t("text.strokes.none")}</p>
          )}
          {strokes.map((stroke, i) => {
            const name = t("text.stroke.name", { n: i + 1 });
            return (
              <div
                key={i}
                className="inspector__group"
                role="group"
                aria-label={name}
                data-text-stroke={i}
              >
                <div className="inspector__param-editor-header">
                  <h4 className="inspector__group-title text-caption">{name}</h4>
                  <span className="r-toolbar__spacer" />
                  <IconButton
                    icon="chevron-up"
                    label={t("text.stroke.up", { n: i + 1 })}
                    size="sm"
                    disabled={readOnly || i === 0}
                    onClick={() => {
                      const list = clone(strokes);
                      list.splice(i - 1, 0, ...list.splice(i, 1));
                      change(list);
                    }}
                  />
                  <IconButton
                    icon="chevron-down"
                    label={t("text.stroke.down", { n: i + 1 })}
                    size="sm"
                    disabled={readOnly || i === strokes.length - 1}
                    onClick={() => {
                      const list = clone(strokes);
                      list.splice(i + 1, 0, ...list.splice(i, 1));
                      change(list);
                    }}
                  />
                  <IconButton
                    icon="delete"
                    label={t("text.stroke.remove", { n: i + 1 })}
                    size="sm"
                    disabled={readOnly}
                    onClick={() => change(strokes.filter((_, k) => k !== i))}
                  />
                </div>
                <ColourRow
                  label={t("text.stroke.colour")}
                  value={stroke.color}
                  onChange={(hex) => setNow(`strokes.${i}.color`, hex)}
                  keyframe={keyframe([`strokes.${i}.color`])}
                  readOnly={readOnly}
                />
                <PropertyRow
                  label={t("text.stroke.width")}
                  keyframe={keyframe([`strokes.${i}.width`])}
                  value={stroke.width}
                  min={0}
                  max={100}
                  step={0.5}
                  precision={1}
                  unit="px"
                  defaultValue={4}
                  {...handlers(`strokes.${i}.width`)}
                />
                <ChoiceRow
                  label={t("text.stroke.position")}
                  value={stroke.position}
                  options={STROKE_POSITIONS.map((value) => ({
                    value,
                    label: POSITION_LABELS[value],
                  }))}
                  onChange={(value) => setNow(`strokes.${i}.position`, value)}
                  readOnly={readOnly}
                />
                <ChoiceRow
                  label={t("text.stroke.join")}
                  value={stroke.join}
                  options={STROKE_JOINS.map((value) => ({ value, label: JOIN_LABELS[value] }))}
                  onChange={(value) => setNow(`strokes.${i}.join`, value)}
                  readOnly={readOnly}
                />
              </div>
            );
          })}
          <div className="inspector__toggles">
            <Button
              size="sm"
              disabled={readOnly || strokes.length >= MAX_STROKES}
              onClick={() =>
                change([
                  ...clone(strokes),
                  {
                    color: strokes.length % 2 ? "#ffffff" : "#000000",
                    width: 4 + 6 * strokes.length,
                    join: "round",
                    position: "outside",
                  },
                ])
              }
            >
              {t("text.stroke.add")}
            </Button>
          </div>
        </>
      )}
    </PropertySection>
  );
}

function ShadowSection({ editor, readOnly }: { editor: Editor; readOnly: boolean }) {
  const { pick, handlers, keyframe, setNow } = editor;
  return (
    <PropertySection title={t("text.shadow")}>
      <Toggle
        label={t("text.shadow.show")}
        value={pick((s) => s.shadow.enabled)}
        onLabel={t("text.on")}
        offLabel={t("text.off")}
        onChange={(on) => setNow("shadow.enabled", on)}
        readOnly={readOnly}
      />
      <ColourRow
        label={t("text.shadow.colour")}
        value={pick((s) => s.shadow.color)}
        onChange={(hex) => setNow("shadow.color", hex)}
        keyframe={keyframe(["shadow.color"])}
        readOnly={readOnly}
      />
      <PropertyRow
        label={t("text.shadow.x")}
        keyframe={keyframe(["shadow.offset"])}
        value={pick((s) => s.shadow.offset[0])}
        min={-100}
        max={100}
        step={1}
        unit="px"
        defaultValue={4}
        {...handlers("shadow.offset", 0)}
      />
      <PropertyRow
        label={t("text.shadow.y")}
        keyframe={keyframe(["shadow.offset"])}
        value={pick((s) => s.shadow.offset[1])}
        min={-100}
        max={100}
        step={1}
        unit="px"
        defaultValue={4}
        {...handlers("shadow.offset", 1)}
      />
      <PropertyRow
        label={t("text.shadow.blur")}
        keyframe={keyframe(["shadow.blur"])}
        value={pick((s) => s.shadow.blur)}
        min={0}
        max={100}
        step={1}
        unit="px"
        defaultValue={8}
        {...handlers("shadow.blur")}
      />
    </PropertySection>
  );
}

function GlowSection({ editor, readOnly }: { editor: Editor; readOnly: boolean }) {
  const { pick, handlers, keyframe, setNow } = editor;
  return (
    <PropertySection title={t("text.glow")}>
      <Toggle
        label={t("text.glow.show")}
        value={pick((s) => s.glow.enabled)}
        onLabel={t("text.on")}
        offLabel={t("text.off")}
        onChange={(on) => setNow("glow.enabled", on)}
        readOnly={readOnly}
      />
      <ColourRow
        label={t("text.glow.colour")}
        value={pick((s) => s.glow.color)}
        onChange={(hex) => setNow("glow.color", hex)}
        keyframe={keyframe(["glow.color"])}
        readOnly={readOnly}
      />
      <PropertyRow
        label={t("text.glow.radius")}
        keyframe={keyframe(["glow.radius"])}
        value={pick((s) => s.glow.radius)}
        min={0}
        max={100}
        step={1}
        unit="px"
        defaultValue={16}
        {...handlers("glow.radius")}
      />
      <PropertyRow
        label={t("text.glow.strength")}
        keyframe={keyframe(["glow.strength"])}
        value={pick((s) => s.glow.strength)}
        min={0}
        max={1}
        step={0.01}
        display={100}
        unit="%"
        defaultValue={1}
        {...handlers("glow.strength")}
      />
    </PropertySection>
  );
}

const EXTENT_LABELS = {
  block: t("text.box.block"),
  line: t("text.box.line"),
} as const;

function BoxSection({ editor, readOnly }: { editor: Editor; readOnly: boolean }) {
  const { pick, handlers, keyframe, setNow } = editor;
  return (
    <PropertySection title={t("text.box")}>
      <Toggle
        label={t("text.box.show")}
        value={pick((s) => s.box.enabled)}
        onLabel={t("text.on")}
        offLabel={t("text.off")}
        onChange={(on) => setNow("box.enabled", on)}
        readOnly={readOnly}
      />
      <ColourRow
        label={t("text.box.colour")}
        value={pick((s) => s.box.color)}
        onChange={(hex) => setNow("box.color", hex)}
        keyframe={keyframe(["box.color"])}
        readOnly={readOnly}
      />
      <PropertyRow
        label={t("text.box.paddingX")}
        keyframe={keyframe(["box.padding"])}
        value={pick((s) => s.box.padding[0])}
        min={0}
        max={200}
        step={1}
        unit="px"
        defaultValue={24}
        {...handlers("box.padding", 0)}
      />
      <PropertyRow
        label={t("text.box.paddingY")}
        keyframe={keyframe(["box.padding"])}
        value={pick((s) => s.box.padding[1])}
        min={0}
        max={200}
        step={1}
        unit="px"
        defaultValue={12}
        {...handlers("box.padding", 1)}
      />
      <PropertyRow
        label={t("text.box.radius")}
        keyframe={keyframe(["box.radius"])}
        value={pick((s) => s.box.radius)}
        min={0}
        max={200}
        step={1}
        unit="px"
        defaultValue={8}
        {...handlers("box.radius")}
      />
      <ChoiceRow
        label={t("text.box.extent")}
        value={pick((s) => s.box.extent)}
        options={BOX_EXTENTS.map((value) => ({ value, label: EXTENT_LABELS[value] }))}
        onChange={(value) => setNow("box.extent", value)}
        readOnly={readOnly}
      />
    </PropertySection>
  );
}

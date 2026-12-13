// The graph editor (S5.3): a panel in the timeline's place showing the selected clip's animated
// properties as a value graph or a speed graph, drawn on a canvas from the same key lists the
// evaluator plays. Dragging a keyframe (value graph, one-value lists) moves it in time and value;
// dragging a handle (either graph) shapes the curve, its key's other handle following so the
// motion stays smooth (Alt drags one alone). Each drag is one store gesture over `keyframe.set`:
// one undo step; Escape cancels. A click elsewhere moves the playhead.

import {
  axisOf,
  flicksPerFrame,
  isSeparated,
  snapToFrame,
  sourceDuration,
  type Clip,
  type Gesture,
  type Key,
  type Project,
  type ProjectStore,
  type Sequence,
  type ViewStore,
} from "@renderly/core";
import { cssZoom, localPoint, useToast, windowPoint } from "@renderly/ui/react";
import { colors, fonts } from "@renderly/ui/tokens";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActionButton, ActionSegment, ActionTextButton, useActions } from "../actions/react";
import { onCanvasRestored } from "../gpu/canvas-loss";
import { t } from "../i18n";
import { useUiScale } from "../scale";
import { onThemeChange, resolvedTheme } from "../theme";
import { drawDiamond, drawHandle, strokeCurve, type Frame, type Palette } from "./draw";
import {
  elementAt,
  extent,
  handleFromSpeedPoint,
  handleFromValuePoint,
  handlesOf,
  mirrored,
  speedAt,
  speedHandlePoint,
  valueHandlePoint,
  type Handle,
  type Side,
} from "./model";
import { chosenProperty, graphProperties, type GraphProperty } from "./properties";
import { graphState, type GraphMode } from "./state";

/** The clip the graph shows: the first selected clip with keys, else the first selected. */
export function graphClip(
  sequence: Sequence | undefined,
  selection: readonly string[],
): Clip | null {
  if (!sequence) return null;
  const wanted = new Set(selection);
  const clips = sequence.tracks.flatMap((track) => track.clips).filter((c) => wanted.has(c.id));
  return (
    clips.find((clip) =>
      clip.components.some((c) => Object.keys((c as { keys?: object }).keys ?? {}).length > 0),
    ) ??
    clips[0] ??
    null
  );
}

/** The action that keys each pair per axis. */
const SEPARATE = {
  position: "keyframes.separatePosition",
  scale: "keyframes.separateScale",
  anchor: "keyframes.separateAnchor",
} as const;

const transformOf = (clip: Clip) =>
  (clip.components.find((c) => (c as { type: string }).type === "transform") ?? {}) as {
    separated?: string[];
  };

const PAD = { left: 56, right: 16, top: 12, bottom: 22 };
const HIT = 8;
const KEY_SIZE = 9;

type Target = { kind: "key"; index: number } | { kind: "handle"; index: number; side: Side };

interface Drag {
  target: Target;
  gesture: Gesture;
  keys: Key[];
  range: [number, number];
  payload: Record<string, unknown> | null;
}

export function GraphEditor({
  store,
  project,
  view,
  readOnly,
}: {
  store: ProjectStore;
  project: Project;
  view: ViewStore;
  readOnly: boolean;
}) {
  const state = useSyncExternalStore(
    (listener) => graphState.subscribe(listener),
    () => graphState.get(),
  );
  const selection = useSyncExternalStore(
    (listener) => view.select((s) => s.selection, listener),
    () => view.get().selection,
  );
  const playhead = useSyncExternalStore(
    (listener) => view.select((s) => s.playhead, listener),
    () => view.get().playhead,
  );
  const sequence =
    project.sequences.find((s) => s.id === view.get().sequence) ?? project.sequences[0];
  const clip = graphClip(sequence, selection);
  const properties =
    clip && sequence ? graphProperties(clip, sequence, sourceDuration(project, clip)) : [];
  const property = chosenProperty(properties, state.property);
  // The chosen property's pair, when it is one that can be keyed per axis.
  const named =
    property?.component === "transform" ? (axisOf(property.field)?.pair ?? property.field) : null;
  const pair = named === "position" || named === "scale" || named === "anchor" ? named : null;

  return (
    <section className="r-panel graph" aria-label={t("graph.title")}>
      <div className="r-panel__header graph__toolbar">
        <h2 className="text-body-strong graph__title">{t("graph.title")}</h2>
        <ActionSegment ids={["graph.valueGraph", "graph.speedGraph"]} label={t("graph.mode")} />
        <ActionButton id="graph.lane" />
        {pair && (
          <ActionTextButton id={SEPARATE[pair]}>
            {clip && isSeparated(transformOf(clip), pair)
              ? t(`inspector.join.${pair}`)
              : t(`inspector.separate.${pair}`)}
          </ActionTextButton>
        )}
        <span className="r-toolbar__spacer" />
        <ActionButton id="graph.toggle" />
      </div>
      <div className="graph__body">
        <ul className="graph__list" aria-label={t("graph.properties")}>
          {properties.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className="graph__property text-small"
                aria-pressed={p.id === property?.id}
                onClick={() => graphState.set({ property: p.id })}
              >
                {p.label}
              </button>
            </li>
          ))}
        </ul>
        <div className="graph__canvas-wrap">
          {!clip || !property || !sequence ? (
            <p className="graph__empty text-small">
              {clip ? t("graph.empty.keys") : t("graph.empty.selection")}
            </p>
          ) : (
            <>
              <GraphCanvas
                store={store}
                view={view}
                clip={clip}
                sequence={sequence}
                property={property}
                mode={state.mode}
                playhead={playhead}
                readOnly={readOnly}
              />
              {property.dims > 1 && state.mode === "value" && (
                <p className="graph__note text-caption">{t("graph.pairNote")}</p>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function GraphCanvas({
  store,
  view,
  clip,
  sequence,
  property,
  mode,
  playhead,
  readOnly,
}: {
  store: ProjectStore;
  view: ViewStore;
  clip: Clip;
  sequence: Sequence;
  property: GraphProperty;
  mode: GraphMode;
  playhead: number;
  readOnly: boolean;
}) {
  const toast = useToast();
  const actions = useActions();
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);
  const [theme, setTheme] = useState(resolvedTheme);
  const [hover, setHover] = useState<Target | null>(null);
  useEffect(() => onThemeChange(() => setTheme(resolvedTheme())), []);
  useUiScale();

  const keys = property.keys;
  const scale = property.scale;
  const editableValues = property.dims === 1;

  /** The values drawn (display units): each element's curve, or the speed. */
  const series = (list: readonly Key[]) =>
    mode === "speed"
      ? [(t: number) => speedAt(list, t, scale)]
      : Array.from(
          { length: property.dims },
          (_, i) => (t: number) => elementAt(list, t, i, scale[i] ?? 1),
        );

  /** Where each key and handle is drawn, in display units. */
  const points = (list: readonly Key[]) =>
    list.map((key, i) => {
      const at =
        mode === "speed"
          ? speedAt(list, Math.min(key.t + 1, (list[list.length - 1] as Key).t), scale)
          : elementAt(list, key.t, 0, scale[0] ?? 1);
      const handles = handlesOf(list, i);
      const shown: Partial<Record<Side, { t: number; v: number }>> = {};
      for (const side of ["in", "out"] as const) {
        const handle = handles[side];
        if (!handle) continue;
        if (mode === "speed") shown[side] = speedHandlePoint(list, i, side, handle, scale);
        else if (editableValues)
          shown[side] = valueHandlePoint(list, i, side, handle, scale[0] ?? 1);
      }
      return { key, at, handles: shown };
    });

  const from = 0;
  const to = Math.max(clip.duration, 1);
  /** A time remap keeps keys outside the clip (S9.6): they shape the curve but are not shown. */
  const shownKey = (key: Key) => key.t >= from && key.t <= to;
  const rangeOf = (list: readonly Key[]): [number, number] => {
    const values: number[] = [];
    const steps = 200;
    for (let k = 0; k <= steps; k++) for (const f of series(list)) values.push(f((to * k) / steps));
    for (const p of points(list)) {
      if (!shownKey(p.key)) continue;
      values.push(p.at);
      for (const h of Object.values(p.handles)) if (h) values.push(h.v);
    }
    if (mode === "speed") values.push(0);
    return extent(values);
  };

  const geometry = (width: number, height: number, range: [number, number]) => {
    const w = Math.max(1, width - PAD.left - PAD.right);
    const h = Math.max(1, height - PAD.top - PAD.bottom);
    const [low, high] = range;
    return {
      toX: (time: number) => PAD.left + ((time - from) / (to - from)) * w,
      toY: (v: number) => PAD.top + (1 - (v - low) / (high - low)) * h,
      fromX: (px: number) => from + ((px - PAD.left) / w) * (to - from),
      fromY: (py: number) => low + (1 - (py - PAD.top) / h) * (high - low),
    };
  };

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const draw = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      const ratio = devicePixelRatio * cssZoom(element);
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      const g = element.getContext("2d");
      if (!g) return;
      const c: Palette = colors[theme];
      const range = drag.current?.range ?? rangeOf(keys);
      const geo = geometry(width, height, range);
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      g.fillStyle = c.field;
      g.fillRect(0, 0, width, height);
      drawGrid(
        g,
        geo,
        range,
        width,
        height,
        c,
        mode === "speed" ? (property.speedUnit ?? `${property.unit}/s`) : property.unit,
      );
      // The playhead, in clip time.
      const local = playhead - clip.start;
      if (local >= from && local <= to) {
        const x = Math.round(geo.toX(local)) + 0.5;
        g.strokeStyle = c.playhead;
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(x, PAD.top);
        g.lineTo(x, height - PAD.bottom);
        g.stroke();
      }
      const frame: Frame = { toX: geo.toX, toY: geo.toY };
      const steps = Math.ceil((width - PAD.left - PAD.right) / 2);
      // Pairs: the first element in the text colour, the second in the secondary text colour.
      series(keys).forEach((f, i) => {
        g.lineWidth = 2;
        g.lineJoin = "round";
        g.strokeStyle = i === 0 ? c.text : c.textSecondary;
        if (i > 0) g.setLineDash([5, 3]);
        strokeCurve(g, keys, from, to, frame, f, steps);
        g.setLineDash([]);
      });
      for (const [i, p] of points(keys).entries()) {
        if (!shownKey(p.key)) continue;
        const kx = geo.toX(p.key.t);
        const ky = geo.toY(p.at);
        for (const side of ["in", "out"] as const) {
          const h = p.handles[side];
          if (!h) continue;
          const active = hover?.kind === "handle" && hover.index === i && hover.side === side;
          drawHandle(g, { x: kx, y: ky }, { x: geo.toX(h.t), y: geo.toY(h.v) }, c, active);
        }
        const active = hover?.kind === "key" && hover.index === i;
        drawDiamond(g, kx, ky, active ? KEY_SIZE + 3 : KEY_SIZE, c.selection, c.selectionEdge);
      }
    };
    draw();
    const resize = new ResizeObserver(draw);
    resize.observe(element);
    const restored = onCanvasRestored(element, draw);
    return () => {
      resize.disconnect();
      restored();
    };
  });

  const size = () => ({
    width: canvas.current?.clientWidth ?? 0,
    height: canvas.current?.clientHeight ?? 0,
  });

  // Dev builds only: where each key and handle is drawn, in window pixels, for the end-to-end
  // checks (they drag them like a person would).
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const hook = {
      pointAt: (index: number, side?: Side) => {
        const element = canvas.current;
        const p = points(keys)[index];
        if (!element || !p) return null;
        const { width, height } = size();
        const geo = geometry(width, height, rangeOf(keys));
        const at = side ? p.handles[side] : { t: p.key.t, v: p.at };
        return at ? windowPoint(element, geo.toX(at.t), geo.toY(at.v)) : null;
      },
    };
    window.renderlyGraph = hook;
    return () => {
      if (window.renderlyGraph === hook) delete window.renderlyGraph;
    };
  });

  /** The key or handle under a pointer position, handles first. */
  const hit = (px: number, py: number, list: readonly Key[], range: [number, number]) => {
    const { width, height } = size();
    const geo = geometry(width, height, range);
    let best: Target | null = null;
    let distance = HIT;
    points(list).forEach((p, i) => {
      if (!shownKey(p.key)) return;
      for (const side of ["in", "out"] as const) {
        const h = p.handles[side];
        if (!h) continue;
        const d = Math.hypot(geo.toX(h.t) - px, geo.toY(h.v) - py);
        if (d <= distance) {
          distance = d;
          best = { kind: "handle", index: i, side };
        }
      }
    });
    if (best) return best;
    points(list).forEach((p, i) => {
      if (!shownKey(p.key)) return;
      const d = Math.hypot(geo.toX(p.key.t) - px, geo.toY(p.at) - py);
      if (d <= distance) {
        distance = d;
        best = { kind: "key", index: i };
      }
    });
    return best as Target | null;
  };

  const base = {
    clip: clip.id,
    component: property.component,
    ...(property.effect === undefined ? {} : { effect: property.effect }),
    field: property.field,
  };

  /** The value a key is dragged to: source times (S9.6) keep to frames and inside the source. */
  const keyValue = (value: number, frame: number) => {
    if (!property.limits) return value;
    const [low, high] = property.limits;
    return Math.min(high, Math.max(low, Math.round(value / frame) * frame));
  };

  /** The command a drag to (px, py) sends. */
  const payloadFor = (current: Drag, px: number, py: number, alone: boolean) => {
    const { width, height } = size();
    const geo = geometry(width, height, current.range);
    const list = current.keys;
    const target = current.target;
    const key = list[target.index] as Key;
    const time = clip.start + key.t;
    if (target.kind === "key") {
      // Keys snap to the sequence's frames and stay between their neighbours.
      const frame = flicksPerFrame(sequence.fps);
      const before = list[target.index - 1];
      const after = list[target.index + 1];
      const low = Math.max(0, before ? before.t + frame : 0);
      const high = Math.min(clip.duration, after ? after.t - frame : clip.duration);
      const local = snapToFrame(clip.start + geo.fromX(px), sequence.fps) - clip.start;
      const at = Math.min(high, Math.max(low, local));
      return {
        ...base,
        time,
        to: clip.start + at,
        value: keyValue(geo.fromY(py) / (scale[0] ?? 1), frame),
      };
    }
    const { side } = target;
    const current0 = handlesOf(list, target.index)[side] as Handle;
    const point = { t: geo.fromX(px), v: geo.fromY(py) };
    const handle =
      mode === "speed"
        ? handleFromSpeedPoint(list, target.index, side, point, current0, scale)
        : handleFromValuePoint(list, target.index, side, point, current0, scale[0] ?? 1);
    const other = alone ? null : mirrored(list, target.index, side, handle, scale);
    return {
      ...base,
      time,
      [side]: handle,
      ...(other ? { [side === "out" ? "in" : "out"]: other } : {}),
    };
  };

  const local = (event: { clientX: number; clientY: number }) =>
    canvas.current ? localPoint(canvas.current, event) : { x: 0, y: 0 };

  const cancel = () => {
    const current = drag.current;
    drag.current = null;
    current?.gesture.cancel();
  };

  return (
    <canvas
      ref={canvas}
      className="graph__canvas"
      role="img"
      tabIndex={0}
      aria-label={t("graph.canvas", { property: property.label, count: keys.length })}
      onPointerDown={(event) => {
        const at = local(event);
        const range = rangeOf(keys);
        const target = hit(at.x, at.y, keys, range);
        const editable =
          target && !readOnly && (target.kind === "handle" || (mode === "value" && editableValues));
        if (!target || !editable) {
          // A click elsewhere moves the playhead.
          const { width, height } = size();
          const time = geometry(width, height, range).fromX(at.x);
          view.set({
            playhead: clip.start + Math.min(clip.duration, Math.max(0, Math.round(time))),
          });
          return;
        }
        if (actions.isEnabled("playback.pause")) actions.run("playback.pause");
        try {
          const gesture = store.beginGesture("graph", "keyframe.set");
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = {
            target,
            gesture,
            keys: keys.map((k) => ({ ...k })),
            range,
            payload: null,
          };
        } catch (error) {
          toast(error instanceof Error ? error.message : String(error), { kind: "danger" });
        }
      }}
      onPointerMove={(event) => {
        const at = local(event);
        const current = drag.current;
        if (!current) {
          const over = hit(at.x, at.y, keys, rangeOf(keys));
          if (JSON.stringify(over) !== JSON.stringify(hover)) setHover(over);
          return;
        }
        const payload = payloadFor(current, at.x, at.y, event.altKey);
        current.payload = payload;
        const result = current.gesture.preview(payload);
        if (!result.ok && result.error) toast(result.error.message, { kind: "danger" });
      }}
      onPointerUp={() => {
        const current = drag.current;
        drag.current = null;
        if (!current) return;
        if (!current.payload) {
          current.gesture.cancel();
          // A click on a key goes to it.
          const key = current.keys[current.target.index];
          if (key) view.set({ playhead: clip.start + key.t });
          return;
        }
        const result = current.gesture.commit(current.payload);
        if (!result.ok && result.error) toast(result.error.message, { kind: "danger" });
      }}
      onPointerCancel={cancel}
      onPointerLeave={() => setHover(null)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && drag.current) {
          event.stopPropagation();
          cancel();
        }
      }}
    />
  );
}

declare global {
  interface Window {
    /** Dev builds only: the graph's keys and handles on screen, for the end-to-end checks. */
    renderlyGraph?: {
      pointAt: (index: number, side?: Side) => { x: number; y: number } | null;
    };
  }
}

/** Value lines with labels and time ticks in seconds. */
function drawGrid(
  g: CanvasRenderingContext2D,
  geo: GridGeometry,
  range: [number, number],
  width: number,
  height: number,
  c: Palette,
  unit: string,
) {
  const [low, high] = range;
  const step = niceStep((high - low) / 5);
  g.font = `500 10px ${fonts.mono}`;
  g.textBaseline = "middle";
  g.lineWidth = 1;
  for (let v = Math.ceil(low / step) * step; v <= high; v += step) {
    const y = Math.round(geo.toY(v)) + 0.5;
    g.strokeStyle = Math.abs(v) < step / 1000 ? c.borderStrong : c.border;
    g.beginPath();
    g.moveTo(PAD.left, y);
    g.lineTo(width - PAD.right, y);
    g.stroke();
    g.fillStyle = c.textTertiary;
    g.textAlign = "right";
    const label = `${Number(v.toFixed(3))}${unit}`;
    g.fillText(label, PAD.left - 6, y);
  }
  g.textAlign = "center";
  g.textBaseline = "top";
  const seconds = (geo.fromX(width - PAD.right) - geo.fromX(PAD.left)) / 705_600_000;
  const tick = niceStep(seconds / 8);
  for (let s = 0; s <= seconds + 1e-9; s += tick) {
    const x = Math.round(geo.toX(s * 705_600_000)) + 0.5;
    g.strokeStyle = c.border;
    g.beginPath();
    g.moveTo(x, PAD.top);
    g.lineTo(x, height - PAD.bottom);
    g.stroke();
    g.fillStyle = c.textTertiary;
    g.fillText(`${Number(s.toFixed(2))}s`, x, height - PAD.bottom + 4);
  }
  g.textAlign = "left";
}

/** Where values and times sit on the canvas. */
interface GridGeometry {
  toX: (t: number) => number;
  toY: (v: number) => number;
  fromX: (px: number) => number;
  fromY: (py: number) => number;
}

/** 1, 2 or 5 times a power of ten, at least `raw`. */
function niceStep(raw: number): number {
  if (!(raw > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (m * power >= raw) return m * power;
  return 10 * power;
}

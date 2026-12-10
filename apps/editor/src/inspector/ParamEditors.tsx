// Generated controls for an effect's curve and gradient parameters (S3.4). Both are canvases
// (they redraw while dragging) with property rows under them for the selected point or stop, so
// everything the pointer does can also be typed. A drag is one gesture: one undo step, Escape
// cancels it.

import { bakeCurve, bakeGradient } from "@renderly/packs";
import { colors, fonts, size, spacing } from "@renderly/ui/tokens";
import { cssZoom, IconButton, localPoint, PropertyChoice, PropertyRow } from "@renderly/ui/react";
import { useEffect, useRef, useState } from "react";
import { useUiScale } from "../scale";
import { onThemeChange, resolvedTheme } from "../theme";
import { t } from "../i18n";
import { onCanvasRestored } from "../gpu/canvas-loss";

export interface ValueGesture<T> {
  begin: () => void;
  preview: (value: T) => void;
  commit: (value: T) => void;
  cancel: () => void;
}

type Point = [number, number];
type Stop = { at: number; color: string };

/** Points closer than this in x are not allowed (each x strictly increases). */
const POINT_GAP = 0.01;

const round = (v: number, digits = 4) => Math.round(v * 10 ** digits) / 10 ** digits;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The theme on screen; also renders again when the interface scale changes (canvases redraw). */
export function useTheme() {
  useUiScale();
  const [theme, setTheme] = useState(resolvedTheme);
  useEffect(() => onThemeChange(() => setTheme(resolvedTheme())), []);
  return theme;
}

/** Moves point `i` of a curve: ends keep their x, inner points stay between their neighbours. */
export function movePoint(
  points: readonly Point[],
  i: number,
  x: number,
  y: number,
  min: number,
  max: number,
) {
  const next = points.map((p) => [...p] as Point);
  const last = points.length - 1;
  const px =
    i === 0
      ? 0
      : i === last
        ? 1
        : clamp(x, (next[i - 1]?.[0] ?? 0) + POINT_GAP, (next[i + 1]?.[0] ?? 1) - POINT_GAP);
  next[i] = [round(px), round(clamp(y, min, max))];
  return next;
}

export function CurveEditor({
  label,
  id,
  points,
  min,
  max,
  interpolation,
  defaultPoints,
  readOnly,
  gesture,
}: {
  label: string;
  id: string;
  points: readonly Point[];
  min: number;
  max: number;
  interpolation: "smooth" | "linear";
  defaultPoints: readonly Point[];
  readOnly: boolean;
  gesture: ValueGesture<Point[]>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ index: number; points: Point[] } | null>(null);
  const [shown, setShown] = useState<readonly Point[]>(points);
  const [selected, setSelected] = useState(0);
  const theme = useTheme();
  useEffect(() => {
    if (!drag.current) setShown(points);
  }, [points]);
  const index = Math.min(selected, shown.length - 1);
  const height = size.curveEditor;
  const pad = spacing.space8;
  const geometry = (width: number) => ({
    toX: (x: number) => pad + x * (width - 2 * pad),
    toY: (y: number) => pad + ((max - y) / (max - min)) * (height - 2 * pad),
    fromX: (px: number) => (px - pad) / (width - 2 * pad),
    fromY: (py: number) => max - ((py - pad) / (height - 2 * pad)) * (max - min),
  });

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const draw = () => {
      const width = element.clientWidth;
      // Device pixels per CSS pixel, the interface scale's zoom included.
      const ratio = devicePixelRatio * cssZoom(element);
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      const g = element.getContext("2d");
      if (!g) return;
      const c = colors[theme];
      const { toX, toY } = geometry(width);
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      g.fillStyle = c.field;
      g.fillRect(0, 0, width, height);
      g.strokeStyle = c.border;
      g.lineWidth = 1;
      for (const f of [0, 0.25, 0.5, 0.75, 1]) {
        const x = Math.round(toX(f)) + 0.5;
        const y = Math.round(toY(min + f * (max - min))) + 0.5;
        g.beginPath();
        g.moveTo(x, pad);
        g.lineTo(x, height - pad);
        g.moveTo(pad, y);
        g.lineTo(width - pad, y);
        g.stroke();
      }
      // The curve exactly as the shader reads it: the baked 256 values.
      const baked = bakeCurve(shown as Point[], interpolation);
      g.strokeStyle = c.accent;
      g.lineWidth = 2;
      g.beginPath();
      baked.forEach((y, i) => {
        const x = toX(i / (baked.length - 1));
        if (i === 0) g.moveTo(x, toY(y));
        else g.lineTo(x, toY(y));
      });
      g.stroke();
      shown.forEach(([x, y], i) => {
        g.beginPath();
        g.arc(toX(x), toY(y), i === index ? 5 : 4, 0, 2 * Math.PI);
        g.fillStyle = i === index ? c.accent : c.thumb;
        g.fill();
        g.lineWidth = 1.5;
        g.strokeStyle = i === index ? c.onAccent : c.borderStrong;
        g.stroke();
      });
      g.font = `500 10px ${fonts.mono}`;
      g.fillStyle = c.textTertiary;
      g.textBaseline = "top";
      g.fillText(String(max), pad + 2, pad + 2);
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(element);
    const restored = onCanvasRestored(element, draw);
    return () => {
      observer.disconnect();
      restored();
    };
  });

  const local = (event: { clientX: number; clientY: number }) => {
    const at = canvas.current ? localPoint(canvas.current, event) : { x: 0, y: 0 };
    return { px: at.x, py: at.y };
  };
  const hit = (px: number, py: number) => {
    const { toX, toY } = geometry(canvas.current?.clientWidth ?? 0);
    let best = -1;
    let distance = 10;
    shown.forEach(([x, y], i) => {
      const d = Math.hypot(toX(x) - px, toY(y) - py);
      if (d < distance) {
        distance = d;
        best = i;
      }
    });
    return best;
  };
  const point = shown[index] ?? [0, 0];
  const commitPoint = (next: Point[]) => gesture.commit(next);
  const addPoint = () => {
    // Half way along the widest gap, on the curve (it keeps its shape until moved).
    let at = 0;
    let widest = 0;
    for (let i = 0; i + 1 < shown.length; i++) {
      const gap = (shown[i + 1]?.[0] ?? 0) - (shown[i]?.[0] ?? 0);
      if (gap > widest) {
        widest = gap;
        at = i;
      }
    }
    if (widest < 2 * POINT_GAP || shown.length >= 32) return;
    const x = round(((shown[at]?.[0] ?? 0) + (shown[at + 1]?.[0] ?? 1)) / 2);
    const baked = bakeCurve(shown as Point[], interpolation);
    const y = round(baked[Math.round(x * 255)] ?? 0);
    const next = [...shown.slice(0, at + 1), [x, y] as Point, ...shown.slice(at + 1)].map(
      (p) => [...p] as Point,
    );
    setSelected(at + 1);
    commitPoint(next);
  };
  const removePoint = () => {
    if (index === 0 || index === shown.length - 1 || shown.length <= 2) return;
    setSelected(index - 1);
    commitPoint(shown.filter((_, i) => i !== index).map((p) => [...p] as Point));
  };
  const inner = index > 0 && index < shown.length - 1;

  return (
    <div className="inspector__param-editor" role="group" aria-label={label}>
      <div className="inspector__param-editor-header">
        <span className="r-property-row__label">{label}</span>
        <span className="r-toolbar__spacer" />
        <IconButton
          icon="add"
          label={t("inspector.effects.curve.add", { name: label })}
          size="sm"
          disabled={readOnly || shown.length >= 32}
          onClick={addPoint}
        />
        <IconButton
          icon="delete"
          label={t("inspector.effects.curve.remove", { name: label })}
          size="sm"
          disabled={readOnly || !inner}
          onClick={removePoint}
        />
        <IconButton
          icon="reset"
          label={t("inspector.effects.reset", { name: label })}
          size="sm"
          disabled={readOnly}
          onClick={() => gesture.commit(defaultPoints.map((p) => [...p] as Point))}
        />
      </div>
      <canvas
        ref={canvas}
        id={id}
        className="r-curve-editor"
        role="img"
        aria-label={t("inspector.effects.curve.label", {
          name: label,
          points: shown.map(([x, y]) => `${Math.round(x * 100)}% → ${round(y, 2)}`).join(", "),
        })}
        onPointerDown={(event) => {
          if (readOnly) return;
          const { px, py } = local(event);
          const i = hit(px, py);
          if (i < 0) return;
          setSelected(i);
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { index: i, points: shown.map((p) => [...p] as Point) };
          gesture.begin();
        }}
        onPointerMove={(event) => {
          const current = drag.current;
          if (!current) return;
          const { px, py } = local(event);
          const { fromX, fromY } = geometry(canvas.current?.clientWidth ?? 0);
          const next = movePoint(points, current.index, fromX(px), fromY(py), min, max);
          current.points = next;
          setShown(next);
          gesture.preview(next);
        }}
        onPointerUp={() => {
          const current = drag.current;
          drag.current = null;
          if (current) gesture.commit(current.points);
        }}
        onPointerCancel={() => {
          drag.current = null;
          setShown(points);
          gesture.cancel();
        }}
        onDoubleClick={(event) => {
          if (readOnly) return;
          const { px, py } = local(event);
          const i = hit(px, py);
          if (i > 0 && i < shown.length - 1) {
            setSelected(i - 1);
            commitPoint(shown.filter((_, k) => k !== i).map((p) => [...p] as Point));
            return;
          }
          if (i >= 0 || shown.length >= 32) return;
          const { fromX } = geometry(canvas.current?.clientWidth ?? 0);
          const x = round(fromX(px));
          const after = shown.findIndex(([px2]) => px2 > x);
          if (after <= 0) return;
          if (
            x - (shown[after - 1]?.[0] ?? 0) < POINT_GAP ||
            (shown[after]?.[0] ?? 1) - x < POINT_GAP
          )
            return;
          const baked = bakeCurve(shown as Point[], interpolation);
          const y = round(baked[Math.round(x * 255)] ?? 0);
          setSelected(after);
          commitPoint(
            [...shown.slice(0, after), [x, y] as Point, ...shown.slice(after)].map(
              (p) => [...p] as Point,
            ),
          );
        }}
      />
      <PropertyRow
        label={t("inspector.effects.curve.x")}
        value={point[0]}
        min={0}
        max={1}
        step={0.01}
        display={100}
        precision={0}
        unit="%"
        defaultValue={point[0]}
        disabled={readOnly || !inner}
        onBegin={gesture.begin}
        onPreview={(v) => gesture.preview(movePoint(points, index, v, point[1], min, max))}
        onCommit={(v) => gesture.commit(movePoint(points, index, v, point[1], min, max))}
        onCancel={gesture.cancel}
      />
      <PropertyRow
        label={t("inspector.effects.curve.y")}
        value={point[1]}
        min={min}
        max={max}
        step={(max - min) / 100}
        precision={2}
        defaultValue={point[1]}
        disabled={readOnly}
        onBegin={gesture.begin}
        onPreview={(v) => gesture.preview(movePoint(points, index, point[0], v, min, max))}
        onCommit={(v) => gesture.commit(movePoint(points, index, point[0], v, min, max))}
        onCancel={gesture.cancel}
      />
    </div>
  );
}

/** Stops sorted by place; ties keep their order (two stops at one place make a hard edge). */
const sortStops = (stops: readonly Stop[]) =>
  stops
    .map((s, i) => ({ s, i }))
    .sort((a, b) => a.s.at - b.s.at || a.i - b.i)
    .map(({ s }) => s);

export function GradientEditor({
  label,
  id,
  stops,
  defaultStops,
  readOnly,
  gesture,
}: {
  label: string;
  id: string;
  stops: readonly Stop[];
  defaultStops: readonly Stop[];
  readOnly: boolean;
  gesture: ValueGesture<Stop[]>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ index: number; stops: Stop[] } | null>(null);
  const [shown, setShown] = useState<readonly Stop[]>(stops);
  const [selected, setSelected] = useState(0);
  const theme = useTheme();
  useEffect(() => {
    if (!drag.current) setShown(stops);
  }, [stops]);
  const index = Math.min(selected, shown.length - 1);
  const bar = size.controlMd;
  const marker = spacing.space12;
  const height = bar + marker;
  const pad = spacing.space8;
  const toX = (width: number, at: number) => pad + at * (width - 2 * pad);
  const fromX = (width: number, px: number) => (px - pad) / (width - 2 * pad);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const draw = () => {
      const width = element.clientWidth;
      // Device pixels per CSS pixel, the interface scale's zoom included.
      const ratio = devicePixelRatio * cssZoom(element);
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      const g = element.getContext("2d");
      if (!g) return;
      const c = colors[theme];
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      g.fillStyle = c.field;
      g.fillRect(0, 0, width, height);
      // The gradient exactly as the shader reads it: the baked 256 colours.
      const baked = bakeGradient(shown);
      const inner = width - 2 * pad;
      for (let i = 0; i < 256; i++) {
        const [r = 0, gr = 0, b = 0] = baked.subarray(i * 4, i * 4 + 3);
        g.fillStyle = `rgb(${Math.round(r * 255)} ${Math.round(gr * 255)} ${Math.round(b * 255)})`;
        g.fillRect(pad + (i / 256) * inner, pad / 2, inner / 256 + 1, bar - pad);
      }
      shown.forEach((stop, i) => {
        const x = toX(width, stop.at);
        const y = bar - pad / 2 + 2;
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x + 5, y + 8);
        g.lineTo(x - 5, y + 8);
        g.closePath();
        g.fillStyle = i === index ? c.accent : c.thumb;
        g.fill();
        g.lineWidth = 1;
        g.strokeStyle = i === index ? c.onAccent : c.borderStrong;
        g.stroke();
      });
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(element);
    const restored = onCanvasRestored(element, draw);
    return () => {
      observer.disconnect();
      restored();
    };
  });

  const width = () => canvas.current?.clientWidth ?? 1;
  const local = (event: { clientX: number; clientY: number }) =>
    canvas.current ? localPoint(canvas.current, event).x : 0;
  const hit = (px: number) => {
    let best = -1;
    let distance = 8;
    shown.forEach((stop, i) => {
      const d = Math.abs(toX(width(), stop.at) - px);
      if (d < distance) {
        distance = d;
        best = i;
      }
    });
    return best;
  };
  /** Stop `i` moved to `at` and/or recoloured; the list stays in order, the selection follows. */
  const change = (from: readonly Stop[], i: number, patch: Partial<Stop>) => {
    const moved = from.map((s, k) =>
      k === i ? { ...s, ...patch, at: round(clamp(patch.at ?? s.at, 0, 1)) } : { ...s },
    );
    const target = moved[i];
    const sorted = sortStops(moved);
    return { stops: sorted, index: target ? sorted.indexOf(target) : i };
  };
  const stop = shown[index] ?? { at: 0, color: "#000000" };
  const addStop = () => {
    if (shown.length >= 32) return;
    let at = 0;
    let widest = -1;
    for (let i = 0; i + 1 < shown.length; i++) {
      const gap = (shown[i + 1]?.at ?? 1) - (shown[i]?.at ?? 0);
      if (gap > widest) {
        widest = gap;
        at = i;
      }
    }
    const place = round(((shown[at]?.at ?? 0) + (shown[at + 1]?.at ?? 1)) / 2);
    const baked = bakeGradient(shown);
    const k = Math.round(place * 255) * 4;
    const hex = (v: number) =>
      Math.round(clamp(v, 0, 1) * 255)
        .toString(16)
        .padStart(2, "0");
    const color = `#${hex(baked[k] ?? 0)}${hex(baked[k + 1] ?? 0)}${hex(baked[k + 2] ?? 0)}`;
    const next = [...shown.slice(0, at + 1), { at: place, color }, ...shown.slice(at + 1)].map(
      (s) => ({ ...s }),
    );
    setSelected(at + 1);
    gesture.commit(next);
  };
  const removeStop = () => {
    if (shown.length <= 2) return;
    setSelected(Math.max(0, index - 1));
    gesture.commit(shown.filter((_, i) => i !== index).map((s) => ({ ...s })));
  };

  return (
    <div className="inspector__param-editor" role="group" aria-label={label}>
      <div className="inspector__param-editor-header">
        <span className="r-property-row__label">{label}</span>
        <span className="r-toolbar__spacer" />
        <IconButton
          icon="add"
          label={t("inspector.effects.gradient.add", { name: label })}
          size="sm"
          disabled={readOnly || shown.length >= 32}
          onClick={addStop}
        />
        <IconButton
          icon="delete"
          label={t("inspector.effects.gradient.remove", { name: label })}
          size="sm"
          disabled={readOnly || shown.length <= 2}
          onClick={removeStop}
        />
        <IconButton
          icon="reset"
          label={t("inspector.effects.reset", { name: label })}
          size="sm"
          disabled={readOnly}
          onClick={() => gesture.commit(defaultStops.map((s) => ({ ...s })))}
        />
      </div>
      <canvas
        ref={canvas}
        id={id}
        className="r-curve-editor r-curve-editor--gradient"
        role="img"
        aria-label={t("inspector.effects.gradient.label", {
          name: label,
          stops: shown.map((s) => `${s.color} ${Math.round(s.at * 100)}%`).join(", "),
        })}
        onPointerDown={(event) => {
          if (readOnly) return;
          const i = hit(local(event));
          if (i < 0) return;
          setSelected(i);
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { index: i, stops: shown.map((s) => ({ ...s })) };
          gesture.begin();
        }}
        onPointerMove={(event) => {
          const current = drag.current;
          if (!current) return;
          const next = change(stops, current.index, { at: fromX(width(), local(event)) });
          current.stops = next.stops;
          setSelected(next.index);
          setShown(next.stops);
          gesture.preview(next.stops);
        }}
        onPointerUp={() => {
          const current = drag.current;
          drag.current = null;
          if (current) gesture.commit(current.stops);
        }}
        onPointerCancel={() => {
          drag.current = null;
          setShown(stops);
          gesture.cancel();
        }}
      />
      <PropertyRow
        label={t("inspector.effects.gradient.at")}
        value={stop.at}
        min={0}
        max={1}
        step={0.01}
        display={100}
        precision={0}
        unit="%"
        defaultValue={stop.at}
        disabled={readOnly}
        onBegin={gesture.begin}
        onPreview={(v) => gesture.preview(change(shown, index, { at: v }).stops)}
        onCommit={(v) => {
          const next = change(shown, index, { at: v });
          setSelected(next.index);
          gesture.commit(next.stops);
        }}
        onCancel={gesture.cancel}
      />
      <PropertyChoice label={t("inspector.effects.gradient.color")} id={`${id}-stop-colour`}>
        <div
          className={`r-field r-field--sm inspector__colour${readOnly ? " r-field--disabled" : ""}`}
        >
          <input
            id={`${id}-stop-colour`}
            type="color"
            value={stop.color.slice(0, 7)}
            disabled={readOnly}
            onChange={(event) =>
              gesture.commit(
                change(shown, index, { color: event.target.value.toLowerCase() }).stops,
              )
            }
          />
          <span className="r-tabular">{stop.color}</span>
        </div>
      </PropertyChoice>
    </div>
  );
}

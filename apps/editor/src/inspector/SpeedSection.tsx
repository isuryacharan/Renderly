// The inspector's speed (S2.5): a constant speed or a speed curve, the clip's length, and whether
// the sound keeps its pitch. Every change is the `clip.speed` command: a drag is one gesture (one
// undo step), and the timeline ripples as the clip's length follows.
//
// The curve editor is a canvas (canvas for anything redrawn while dragging): speed on a log scale
// from 0.1× to 10× over the clip's source. Its points are dragged, a double click adds a point
// (the curve keeps its shape) or removes one, and the selected point's speed and position are
// property rows, so the curve can be edited from the keyboard too.

import {
  imageOf,
  MAX_SPEED,
  MIN_SPEED,
  SPEED_PRESETS,
  curveLength,
  sourceSpan,
  speedAt,
  speedCurveOf,
  sequenceDuration,
  sourceOffset,
  isRemapped,
  isReversed,
  sourceDuration,
  speedAtTime,
  clipTiming,
  FLICKS_PER_SECOND,
  type Clip,
  type CurvePoint,
  type Gesture,
  type ProjectStore,
  type RemapComponent,
} from "@renderly/core";
import {
  cssZoom,
  localPoint,
  PropertyChoice,
  PropertyRow,
  PropertySection,
  Select,
  useToast,
} from "@renderly/ui/react";
import { colors, fonts, size } from "@renderly/ui/tokens";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActionTextButton, useActions } from "../actions/react";
import { t } from "../i18n";
import { useUiScale } from "../scale";
import { onThemeChange, resolvedTheme } from "../theme";
import { itemLibrary } from "../items/library";
import { SaveAsPackItem } from "./AnimationSection";
import { useComponentEditor, type Fields } from "./Inspector";
import { onCanvasRestored } from "../gpu/canvas-loss";

/** The closest two points may be moved together in the editor, as a fraction of the source. */
const POINT_GAP = 0.01;
const LOG_MIN = Math.log10(MIN_SPEED);
const LOG_MAX = Math.log10(MAX_SPEED);
const GRID = [0.1, 0.25, 0.5, 1, 2, 4, 10];

function shared<T>(items: readonly T[]): T | null {
  const first = items[0];
  if (first === undefined) return null;
  return items.every((item) => Object.is(item, first)) ? first : null;
}

const keepPitchOf = (clip: Clip) =>
  (clip.components as { type: string; keepPitch?: boolean }[]).find((c) => c.type === "speed")
    ?.keepPitch ?? true;

const sameCurve = (a: CurvePoint[] | undefined, b: CurvePoint[] | undefined) =>
  JSON.stringify(a) === JSON.stringify(b);

type SpeedPayload = {
  speed?: number;
  curve?: CurvePoint[] | null;
  keepPitch?: boolean;
};

/** Dispatching `clip.speed` for the selected clips, as one command or as a gesture. */
function useSpeedCommand(store: ProjectStore, ids: string[], readOnly: boolean) {
  const toast = useToast();
  const actions = useActions();
  const gesture = useRef<Gesture | null>(null);
  const report = (result: { ok: boolean; error?: { message: string } }) => {
    if (!result.ok && result.error) toast(result.error.message, { kind: "danger" });
  };
  const payload = (change: SpeedPayload) => ({ clips: ids, ...change });
  return {
    begin: () => {
      if (readOnly) return;
      if (actions.ctx.view.get().playing) actions.run("playback.pause");
      try {
        gesture.current = store.beginGesture("inspector:speed", "clip.speed");
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error), { kind: "danger" });
      }
    },
    preview: (change: SpeedPayload) => gesture.current?.preview(payload(change)),
    commit: (change: SpeedPayload) => {
      if (readOnly) return;
      const running = gesture.current;
      gesture.current = null;
      report(
        running
          ? running.commit(payload(change))
          : store.dispatch({ type: "clip.speed", payload: payload(change) }),
      );
    },
    cancel: () => {
      gesture.current?.cancel();
      gesture.current = null;
    },
  };
}

export function SpeedSection({
  store,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  clips: Clip[];
  readOnly: boolean;
}) {
  const timed = clips.filter((clip) => clip.speed > 0);
  const ids = timed.map((clip) => clip.id);
  const command = useSpeedCommand(store, ids, readOnly);
  useSyncExternalStore(
    (listener) => itemLibrary.subscribe(listener),
    () => itemLibrary.revision,
  );
  useEffect(() => void itemLibrary.loadKinds(["curve"]), []);
  const packCurves = itemLibrary.curves("speed");
  const toast = useToast();
  const [selected, setSelected] = useState(0);
  const view = useActions().ctx.view;
  const playhead = useSyncExternalStore(
    (listener) => view.select((s) => s.playhead, listener),
    () => view.get().playhead,
  );
  if (timed.length === 0)
    return (
      <PropertySection title={t("inspector.speed")} resetDisabled onReset={() => {}}>
        <p className="inspector__note text-small">{t("inspector.speed.freeze")}</p>
      </PropertySection>
    );

  // A compound clip (S7.2) plays at one speed: no curve, and its sounds keep their own pitch
  // settings.
  const compound = timed.some((clip) => clip.sequence !== undefined);
  // An animated image (decision 0064) plays forwards only and has no sound.
  const image = timed.some((clip) => imageOf(store.project, clip) !== undefined);
  const curves = timed.map((clip) => speedCurveOf(clip));
  const curved = curves.some(Boolean);
  const curve = curves.every((c) => sameCurve(c, curves[0])) ? curves[0] : undefined;
  const speed = shared(timed.map((clip) => clip.speed));
  const single = timed.length === 1 ? timed[0] : undefined;
  const duration = shared(timed.map((clip) => clip.duration));
  const keepPitch = shared(timed.map(keepPitchOf));
  const preset = curve ? SPEED_PRESETS.find((p) => sameCurve(p.points, curve))?.id : undefined;
  const reversed = shared(timed.map(isReversed));
  const remapped = timed.some(isRemapped);
  /** Keys the clips' source time, or takes that away (S9.6); their linked sound goes along. */
  const remap = (on: boolean) => {
    const result = store.dispatch({ type: "clip.remap", payload: { clips: ids, on } });
    if (!result.ok) toast(result.error.message, { kind: "danger" });
    return result.ok;
  };
  const isDefault = !remapped && !curved && speed === 1 && keepPitch === true && reversed === false;
  /** Turns the clips to play forwards or backwards; their linked sound turns with them. */
  const turn = (backwards: boolean) => {
    const result = store.dispatch({
      type: "clip.reverse",
      payload: { clips: ids, reversed: backwards },
    });
    if (!result.ok) toast(result.error.message, { kind: "danger" });
    return result.ok;
  };
  const point = curve?.[Math.min(selected, curve.length - 1)];
  const index = curve ? Math.min(selected, curve.length - 1) : 0;

  /** The curve with point `i` moved, kept between its neighbours. */
  const moved = (points: CurvePoint[], i: number, change: Partial<CurvePoint>): CurvePoint[] => {
    const next = points.map((p) => ({ ...p }));
    const p = next[i] as CurvePoint;
    if (change.v !== undefined) p.v = Math.min(MAX_SPEED, Math.max(MIN_SPEED, change.v));
    if (change.x !== undefined && i > 0 && i < next.length - 1) {
      const lo = (next[i - 1] as CurvePoint).x + POINT_GAP;
      const hi = (next[i + 1] as CurvePoint).x - POINT_GAP;
      p.x = Math.min(hi, Math.max(lo, change.x));
    }
    return next;
  };

  /** Clip time → source position (0..1) of the single selected clip, for the playhead mark. */
  const marker = (() => {
    if (!single) return null;
    const time = playhead - single.start;
    if (time < 0 || time > single.duration) return null;
    const span = sourceSpan(single);
    return span > 0 ? sourceOffset(clipTiming(single), time) / span : null;
  })();

  return (
    <PropertySection
      title={t("inspector.speed")}
      resetDisabled={readOnly || isDefault}
      onReset={() =>
        store.transaction(t("inspector.speed.resetStep"), () => {
          if (remapped) return remap(false);
          if (reversed !== false && !turn(false)) return false;
          command.commit({ speed: 1, keepPitch: true });
          return true;
        })
      }
    >
      {!compound && !image && !remapped && (
        <PropertyChoice label={t("inspector.speed.direction")}>
          <div
            className="r-segmented r-segmented--sm"
            role="group"
            aria-label={t("inspector.speed.direction")}
          >
            {[false, true].map((backwards) => (
              <button
                key={String(backwards)}
                type="button"
                aria-pressed={reversed === backwards}
                disabled={readOnly}
                onClick={() => reversed !== backwards && turn(backwards)}
              >
                {backwards ? t("inspector.speed.backwards") : t("inspector.speed.forwards")}
              </button>
            ))}
          </div>
        </PropertyChoice>
      )}
      <PropertyChoice label={t("inspector.speed.mode")}>
        <div
          className="r-segmented r-segmented--sm"
          role="group"
          aria-label={t("inspector.speed.modeLabel")}
        >
          <button
            type="button"
            aria-pressed={!curved && !remapped}
            disabled={readOnly}
            onClick={() => {
              if (remapped) remap(false);
              else if (curved) command.commit({ curve: null });
            }}
          >
            {t("inspector.speed.constant")}
          </button>
          {!compound && (
            <button
              type="button"
              aria-pressed={curved}
              disabled={readOnly}
              onClick={() => {
                if (curved) return;
                if (remapped) {
                  // From the speed that covers what the remap began and ended on.
                  store.transaction(t("inspector.speed.curveStep"), () => {
                    if (!remap(false)) return false;
                    const flat = [0, 1].map((x) => ({ x, v: 1 }));
                    const now = store.project.sequences
                      .flatMap((s) => s.tracks.flatMap((track) => track.clips))
                      .filter((c) => ids.includes(c.id) && c.speed > 0);
                    return now.every((c) => {
                      const v = Math.min(MAX_SPEED, Math.max(MIN_SPEED, c.speed));
                      const result = store.dispatch({
                        type: "clip.speed",
                        payload: { clips: [c.id], curve: flat.map((p) => ({ ...p, v })) },
                      });
                      if (!result.ok) toast(result.error.message, { kind: "danger" });
                      return result.ok;
                    });
                  });
                  return;
                }
                // Start from the clip's speed, flat: the length stays as it is.
                const v = Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed ?? 1));
                command.commit({
                  curve: [
                    { x: 0, v },
                    { x: 1, v },
                  ],
                });
              }}
            >
              {t("inspector.speed.curve")}
            </button>
          )}
          <button
            type="button"
            aria-pressed={remapped}
            disabled={readOnly}
            onClick={() => !remapped && remap(true)}
          >
            {t("inspector.speed.remap")}
          </button>
        </div>
      </PropertyChoice>
      {remapped && <RemapRows store={store} clips={timed} readOnly={readOnly} />}
      {!curved && !remapped && (
        <PropertyRow
          label={t("inspector.speed")}
          value={speed}
          min={MIN_SPEED}
          max={MAX_SPEED}
          step={0.05}
          precision={2}
          unit="×"
          defaultValue={1}
          disabled={readOnly}
          onBegin={command.begin}
          onPreview={(v) => command.preview({ speed: v })}
          onCommit={(v) => command.commit({ speed: v })}
          onCancel={command.cancel}
        />
      )}
      {!remapped && (
        <PropertyRow
          label={t("inspector.speed.duration")}
          value={duration}
          min={0}
          max={single ? sourceSpan(single) / MIN_SPEED : 0}
          step={FLICKS_PER_SECOND / 100}
          display={1 / FLICKS_PER_SECOND}
          precision={2}
          unit="s"
          defaultValue={single ? sourceSpan(single) : 0}
          disabled={readOnly || !single}
          onBegin={command.begin}
          onPreview={(d) => single && command.preview(forDuration(single, d))}
          onCommit={(d) => single && command.commit(forDuration(single, d))}
          onCancel={command.cancel}
        />
      )}
      {curved && (
        <>
          <PropertyChoice label={t("inspector.preset")} id="inspector-speed-preset">
            <Select
              id="inspector-speed-preset"
              size="sm"
              value={preset ?? null}
              placeholder={curve ? t("inspector.custom") : t("inspector.mixed")}
              disabled={readOnly}
              options={[
                ...SPEED_PRESETS.map((p) => ({ value: p.id, label: p.label })),
                // Speed curve presets from packs (S3.10).
                ...packCurves.map((c) => ({ value: `pack:${c.key}`, label: c.def.name })),
              ]}
              onChange={(id) => {
                const chosen = SPEED_PRESETS.find((p) => p.id === id);
                const pack = packCurves.find((c) => `pack:${c.key}` === id);
                const points = chosen?.points ?? pack?.def.points;
                if (points) {
                  setSelected(0);
                  command.commit({ curve: points.map((p) => ({ ...p })) });
                }
              }}
            />
          </PropertyChoice>
          {curve ? (
            <>
              <SpeedCurve
                points={curve}
                selected={index}
                marker={marker}
                readOnly={readOnly}
                onSelect={setSelected}
                onBegin={command.begin}
                onPreview={(points) => command.preview({ curve: points })}
                onCommit={(points) => command.commit({ curve: points })}
                onCancel={command.cancel}
                move={moved}
              />
              {point && (
                <>
                  <PropertyRow
                    label={t("inspector.speed.pointSpeed")}
                    value={point.v}
                    min={MIN_SPEED}
                    max={MAX_SPEED}
                    step={0.05}
                    precision={2}
                    unit="×"
                    defaultValue={1}
                    disabled={readOnly}
                    onBegin={command.begin}
                    onPreview={(v) => command.preview({ curve: moved(curve, index, { v }) })}
                    onCommit={(v) => command.commit({ curve: moved(curve, index, { v }) })}
                    onCancel={command.cancel}
                  />
                  <PropertyRow
                    label={t("inspector.speed.pointAt")}
                    value={point.x}
                    min={0}
                    max={1}
                    step={0.01}
                    display={100}
                    unit="%"
                    defaultValue={point.x}
                    disabled={readOnly || index === 0 || index === curve.length - 1}
                    onBegin={command.begin}
                    onPreview={(x) => command.preview({ curve: moved(curve, index, { x }) })}
                    onCommit={(x) => command.commit({ curve: moved(curve, index, { x }) })}
                    onCancel={command.cancel}
                  />
                </>
              )}
            </>
          ) : (
            <p className="inspector__note text-small">{t("inspector.speed.differentCurves")}</p>
          )}
        </>
      )}
      {curved && (
        <div className="inspector__toggles">
          <SaveAsPackItem kind="curve" disabled={readOnly || clips.length !== 1} />
        </div>
      )}
      {!compound && !image && (
        <PropertyChoice label={t("inspector.speed.pitch")}>
          <div
            className="r-segmented r-segmented--sm"
            role="group"
            aria-label={t("inspector.speed.pitch")}
          >
            <button
              type="button"
              aria-pressed={keepPitch === true}
              disabled={readOnly}
              onClick={() => command.commit({ keepPitch: true })}
            >
              {t("inspector.speed.keepPitch")}
            </button>
            <button
              type="button"
              aria-pressed={keepPitch === false}
              disabled={readOnly}
              onClick={() => command.commit({ keepPitch: false })}
            >
              {t("inspector.speed.followSpeed")}
            </button>
          </div>
        </PropertyChoice>
      )}
    </PropertySection>
  );
}

interface RemapFields extends Fields {
  time: number;
  keys?: NonNullable<RemapComponent["keys"]>;
}

/** A remapped clip (S9.6): the source time at the playhead with its keyframes, and the speed there. */
function RemapRows({
  store,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  clips: Clip[];
  readOnly: boolean;
}) {
  const remapped = clips.filter(isRemapped);
  const { pick, handlers, keyframe } = useComponentEditor<RemapFields>(
    store,
    remapped,
    "remap",
    ["time"],
    readOnly,
  );
  const view = useActions().ctx.view;
  const playhead = useSyncExternalStore(
    (listener) => view.select((s) => s.playhead, listener),
    () => view.get().playhead,
  );
  const length = Math.min(
    ...remapped.map((clip) => {
      const source = sourceDuration(store.project, clip);
      if (Number.isFinite(source)) return source;
      // A compound's nested sequence can run past its end: as far as its clips go.
      const nested = store.project.sequences.find((s) => s.id === clip.sequence);
      return Math.max(FLICKS_PER_SECOND, nested ? sequenceDuration(nested) : 0);
    }),
  );
  const speed = shared(
    remapped.map((clip) => {
      const at = Math.min(Math.max(0, playhead - clip.start), clip.duration - 1);
      return Math.round(speedAtTime(clipTiming(clip), at) * 100) / 100;
    }),
  );
  // Its keys are edited, but no expression drives where its time turns (decision 0056).
  const edit = { ...handlers("time"), expression: undefined };
  return (
    <>
      <PropertyRow
        label={t("inspector.speed.sourceTime")}
        keyframe={keyframe(["time"])}
        value={pick((r) => r.time)}
        min={0}
        max={Math.max(0, length - 1)}
        step={FLICKS_PER_SECOND / 100}
        display={1 / FLICKS_PER_SECOND}
        precision={2}
        unit="s"
        defaultValue={0}
        {...edit}
      />
      <PropertyChoice label={t("inspector.speed.here")}>
        <span className="inspector__contents text-small">
          {speed === null
            ? t("inspector.mixed")
            : speed === 0
              ? t("inspector.speed.held")
              : `${speed}×`}
        </span>
      </PropertyChoice>
      <div className="inspector__toggles">
        <ActionTextButton id="clip.remapGraph">{t("inspector.speed.remapGraph")}</ActionTextButton>
      </div>
      <p className="inspector__note text-small">{t("inspector.speed.remapNote")}</p>
    </>
  );
}

/** The change that gives `clip` the length `duration`: a speed, or the curve scaled. */
function forDuration(clip: Clip, duration: number): SpeedPayload {
  const span = sourceSpan(clip);
  const length = Math.max(1, duration);
  const curve = speedCurveOf(clip);
  if (!curve) return { speed: Math.min(MAX_SPEED, Math.max(MIN_SPEED, span / length)) };
  const factor = (span * curveLength(curve)) / length;
  return {
    curve: curve.map((p) => ({ ...p, v: Math.min(MAX_SPEED, Math.max(MIN_SPEED, p.v * factor)) })),
  };
}

/** The curve editor: speed (log scale) over the source, with draggable points. */
function SpeedCurve({
  points,
  selected,
  marker,
  readOnly,
  onSelect,
  onBegin,
  onPreview,
  onCommit,
  onCancel,
  move,
}: {
  points: CurvePoint[];
  selected: number;
  /** Where the playhead is, as a fraction of the source, or null. */
  marker: number | null;
  readOnly: boolean;
  onSelect: (index: number) => void;
  onBegin: () => void;
  onPreview: (points: CurvePoint[]) => void;
  onCommit: (points: CurvePoint[]) => void;
  onCancel: () => void;
  move: (points: CurvePoint[], i: number, change: Partial<CurvePoint>) => CurvePoint[];
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ index: number; points: CurvePoint[] } | null>(null);
  const [shown, setShown] = useState(points);
  const [theme, setTheme] = useState(resolvedTheme);
  useEffect(() => onThemeChange(() => setTheme(resolvedTheme())), []);
  // The canvas redraws at a new interface scale.
  useUiScale();
  useEffect(() => {
    if (!drag.current) setShown(points);
  }, [points]);

  const height = size.curveEditor;
  const pad = 8;
  /** Room on the left for the scale's labels. */
  const gutter = 36;
  const geometry = (width: number) => ({
    toX: (x: number) => gutter + x * (width - gutter - pad),
    toY: (v: number) =>
      pad + ((LOG_MAX - Math.log10(v)) / (LOG_MAX - LOG_MIN)) * (height - 2 * pad),
    fromX: (px: number) => (px - gutter) / (width - gutter - pad),
    fromY: (py: number) =>
      10 ** (LOG_MAX - ((py - pad) / (height - 2 * pad)) * (LOG_MAX - LOG_MIN)),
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
      g.font = `500 10px ${fonts.mono}`;
      g.textBaseline = "middle";
      for (const v of GRID) {
        const y = Math.round(toY(v)) + 0.5;
        g.strokeStyle = v === 1 ? c.borderStrong : c.border;
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(gutter, y);
        g.lineTo(width - pad, y);
        g.stroke();
        g.fillStyle = c.textTertiary;
        g.textAlign = "right";
        g.fillText(`${v}×`, gutter - 6, y);
        g.textAlign = "left";
      }
      if (marker !== null) {
        g.strokeStyle = c.playhead;
        g.beginPath();
        g.moveTo(Math.round(toX(marker)) + 0.5, pad);
        g.lineTo(Math.round(toX(marker)) + 0.5, height - pad);
        g.stroke();
      }
      // Log-linear between points: straight lines on this scale.
      g.strokeStyle = c.accent;
      g.lineWidth = 2;
      g.beginPath();
      shown.forEach((p, i) =>
        i === 0 ? g.moveTo(toX(p.x), toY(p.v)) : g.lineTo(toX(p.x), toY(p.v)),
      );
      g.stroke();
      shown.forEach((p, i) => {
        g.beginPath();
        g.arc(toX(p.x), toY(p.v), i === selected ? 5 : 4, 0, 2 * Math.PI);
        g.fillStyle = i === selected ? c.accent : c.thumb;
        g.fill();
        g.lineWidth = 1.5;
        g.strokeStyle = i === selected ? c.onAccent : c.borderStrong;
        g.stroke();
      });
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

  /** The point under a pointer position, if any. */
  const hit = (px: number, py: number) => {
    const { toX, toY } = geometry(canvas.current?.clientWidth ?? 0);
    let best = -1;
    let distance = 10;
    shown.forEach((p, i) => {
      const d = Math.hypot(toX(p.x) - px, toY(p.v) - py);
      if (d < distance) {
        distance = d;
        best = i;
      }
    });
    return best;
  };
  const local = (event: { clientX: number; clientY: number }) => {
    const at = canvas.current ? localPoint(canvas.current, event) : { x: 0, y: 0 };
    return { px: at.x, py: at.y };
  };

  return (
    <canvas
      ref={canvas}
      className="r-curve-editor"
      role="img"
      aria-label={t("inspector.speed.curveLabel", {
        points: shown
          .map((p) =>
            t("inspector.speed.curvePoint", {
              percent: Math.round(p.x * 100),
              speed: p.v.toFixed(2),
            }),
          )
          .join(", "),
      })}
      onPointerDown={(event) => {
        if (readOnly) return;
        const { px, py } = local(event);
        const index = hit(px, py);
        if (index < 0) return;
        onSelect(index);
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { index, points: shown };
        onBegin();
      }}
      onPointerMove={(event) => {
        const current = drag.current;
        if (!current) return;
        const { px, py } = local(event);
        const { fromX, fromY } = geometry(canvas.current?.clientWidth ?? 0);
        const next = move(points, current.index, { x: fromX(px), v: fromY(py) });
        current.points = next;
        setShown(next);
        onPreview(next);
      }}
      onPointerUp={() => {
        const current = drag.current;
        drag.current = null;
        if (current) onCommit(current.points);
      }}
      onPointerCancel={() => {
        drag.current = null;
        setShown(points);
        onCancel();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && drag.current) {
          drag.current = null;
          setShown(points);
          onCancel();
        }
      }}
      onDoubleClick={(event) => {
        if (readOnly) return;
        const { px, py } = local(event);
        const index = hit(px, py);
        if (index > 0 && index < points.length - 1) {
          onSelect(Math.max(0, index - 1));
          onCommit(points.filter((_, i) => i !== index));
          return;
        }
        if (index >= 0) return;
        const { fromX } = geometry(canvas.current?.clientWidth ?? 0);
        const x = fromX(px);
        const after = points.findIndex((p) => p.x > x);
        if (after <= 0) return;
        const before = points[after - 1] as CurvePoint;
        const next = points[after] as CurvePoint;
        if (x - before.x < POINT_GAP || next.x - x < POINT_GAP) return;
        // The new point sits on the curve, so the motion is unchanged until it is moved.
        const added = [
          ...points.slice(0, after),
          { x, v: speedAt(points, x) },
          ...points.slice(after),
        ];
        onSelect(after);
        onCommit(added);
      }}
    />
  );
}

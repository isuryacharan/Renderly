// Colour depth in the inspector's Colour tab (S6.1-S6.3): the lift, gamma, gain and offset wheels
// with their luminance rows, the luma, red, green and blue curves, and HSL by eight hue bands.
// Every drag is one gesture (one undo step; Escape cancels it). Wheels and HSL bands are
// keyframable; curves change as a whole (`curves.set`).

import {
  CURVE_CHANNELS,
  HSL_BANDS,
  IDENTITY_CURVE,
  WHEELS,
  type Clip,
  type CurveChannel,
  type ColourCurvePoint,
  type Gesture,
  type HslBand,
  type ProjectStore,
  type Triple,
  type Wheel,
} from "@renderly/core";
import { size } from "@renderly/ui/tokens";
import {
  ColourWheel,
  PropertyChoice,
  PropertyRow,
  PropertySection,
  Select,
  useToast,
} from "@renderly/ui/react";
import { useRef, useState } from "react";
import { useActions } from "../actions/react";
import { t } from "../i18n";
import { useComponentEditor, type Fields } from "./Inspector";
import { CurveEditor, useTheme, type ValueGesture } from "./ParamEditors";

type WheelFields = Record<Wheel, Triple> & Fields;
type HslFields = Record<HslBand, Triple> & Fields;
type CurveFields = Record<CurveChannel, ColourCurvePoint[]> & Fields;

const WHEEL_LABELS: Record<Wheel, string> = {
  lift: t("inspector.wheels.lift"),
  gamma: t("inspector.wheels.gamma"),
  gain: t("inspector.wheels.gain"),
  offset: t("inspector.wheels.offset"),
};
const CHANNEL_LABELS: Record<CurveChannel, string> = {
  luma: t("inspector.curves.luma"),
  red: t("inspector.curves.red"),
  green: t("inspector.curves.green"),
  blue: t("inspector.curves.blue"),
};
const BAND_LABELS: Record<HslBand, string> = {
  red: t("inspector.hsl.red"),
  orange: t("inspector.hsl.orange"),
  yellow: t("inspector.hsl.yellow"),
  green: t("inspector.hsl.green"),
  aqua: t("inspector.hsl.aqua"),
  blue: t("inspector.hsl.blue"),
  purple: t("inspector.hsl.purple"),
  magenta: t("inspector.hsl.magenta"),
};

/** A gesture of one command type for the selected clips (a drag is one undo step). */
function useGesture<P>(store: ProjectStore, key: string, type: string) {
  const toast = useToast();
  const actions = useActions();
  const running = useRef<Gesture | null>(null);
  const report = (result: { ok: boolean; error?: { message: string } }) => {
    if (!result.ok && result.error) toast(result.error.message, { kind: "danger" });
  };
  return {
    begin: () => {
      if (actions.ctx.view.get().playing) actions.run("playback.pause");
      try {
        running.current = store.beginGesture(key, type);
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error), { kind: "danger" });
      }
    },
    preview: (payload: P) => running.current?.preview(payload),
    commit: (payload: P) => {
      const gesture = running.current;
      running.current = null;
      if (gesture) report(gesture.commit(payload));
      else report(store.dispatch({ type, payload } as never));
    },
    cancel: () => {
      running.current?.cancel();
      running.current = null;
    },
  };
}

function WheelsSection({
  store,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  clips: Clip[];
  readOnly: boolean;
}) {
  const wheels = useComponentEditor<WheelFields>(store, clips, "wheels", WHEELS, readOnly);
  const theme = useTheme();
  const actions = useActions();
  return (
    <PropertySection
      title={t("inspector.wheels")}
      keyframe={wheels.keyframe(WHEELS)}
      resetDisabled={readOnly || wheels.isDefault}
      onReset={wheels.reset}
    >
      <div className="r-colour-wheels">
        {WHEELS.map((wheel) => (
          <WheelControl
            key={wheel}
            store={store}
            wheel={wheel}
            editor={wheels}
            theme={theme}
            readOnly={readOnly}
            time={() => actions.ctx.view.get().playhead}
          />
        ))}
      </div>
      <p className="inspector__note text-small">{t("inspector.wheels.hint")}</p>
      {/* Luminance rows under the wheels: a property row needs the section's full width. */}
      <p className="inspector__group-title text-caption">{t("inspector.wheels.luminance")}</p>
      {WHEELS.map((wheel) => (
        <PropertyRow
          key={wheel}
          label={WHEEL_LABELS[wheel]}
          keyframe={wheels.keyframe([wheel])}
          value={wheels.pick((w) => w[wheel][2])}
          min={-1}
          max={1}
          step={0.01}
          display={100}
          precision={0}
          defaultValue={0}
          {...wheels.handlers(wheel, 2)}
        />
      ))}
    </PropertySection>
  );
}

function WheelControl({
  store,
  wheel,
  editor,
  theme,
  readOnly,
  time,
}: {
  store: ProjectStore;
  wheel: Wheel;
  editor: ReturnType<typeof useComponentEditor<WheelFields>>;
  theme: ReturnType<typeof useTheme>;
  readOnly: boolean;
  time: () => number;
}) {
  const label = WHEEL_LABELS[wheel];
  const gesture = useGesture<object>(store, `inspector:wheels.${wheel}`, "component.setMany");
  const x = editor.pick((w) => w[wheel][0]);
  const y = editor.pick((w) => w[wheel][1]);
  // The point moves on every selected clip; each keeps its own luminance.
  const payload = (point: [number, number]) => ({
    clips: editor.ids,
    component: "wheels",
    field: wheel,
    values: editor.all.map((w) => [point[0], point[1], w[wheel][2]]),
    time: time(),
  });
  return (
    <div className="r-colour-wheels__item" role="group" aria-label={label}>
      <div className="r-colour-wheels__head">
        <span className="r-property-row__label">{label}</span>
      </div>
      <ColourWheel
        label={t("inspector.wheels.wheel", { name: label })}
        value={[x ?? 0, y ?? 0]}
        theme={theme}
        size={size.colourWheel}
        disabled={readOnly}
        valueText={(hue, amount) =>
          amount === 0
            ? t("inspector.wheels.centre", { name: label })
            : t("inspector.wheels.value", { name: label, hue, amount: Math.round(amount * 100) })
        }
        onBegin={gesture.begin}
        onPreview={(point) => gesture.preview(payload(point))}
        onCommit={(point) => gesture.commit(payload(point))}
        onCancel={gesture.cancel}
      />
    </div>
  );
}

function CurvesSection({
  store,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  clips: Clip[];
  readOnly: boolean;
}) {
  const curves = useComponentEditor<CurveFields>(store, clips, "curves", [], readOnly);
  const [channel, setChannel] = useState<CurveChannel>("luma");
  const gesture = useGesture<object>(store, "inspector:curves", "curves.set");
  const points = (curves.all[0]?.[channel] ?? IDENTITY_CURVE) as ColourCurvePoint[];
  const payload = (next: ColourCurvePoint[]) => ({ clips: curves.ids, channel, points: next });
  const valueGesture: ValueGesture<ColourCurvePoint[]> = {
    begin: gesture.begin,
    preview: (next) => gesture.preview(payload(next)),
    commit: (next) => gesture.commit(payload(next)),
    cancel: gesture.cancel,
  };
  const changed = (c: CurveChannel) =>
    curves.all.some((clip) => clip[c].some(([px, py]) => px !== py));
  return (
    <PropertySection
      title={t("inspector.curves")}
      resetDisabled={readOnly || curves.isDefault}
      onReset={curves.reset}
    >
      <PropertyChoice label={t("inspector.curves.channel")}>
        <div
          className="r-segmented r-segmented--sm"
          role="group"
          aria-label={t("inspector.curves.channel")}
        >
          {CURVE_CHANNELS.map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={channel === c}
              onClick={() => setChannel(c)}
            >
              {CHANNEL_LABELS[c]}
              {changed(c) ? " •" : ""}
            </button>
          ))}
        </div>
      </PropertyChoice>
      <CurveEditor
        key={channel}
        label={CHANNEL_LABELS[channel]}
        id={`inspector-curve-${channel}`}
        points={points}
        min={0}
        max={1}
        interpolation="smooth"
        defaultPoints={IDENTITY_CURVE}
        readOnly={readOnly}
        gesture={valueGesture}
      />
    </PropertySection>
  );
}

function HslSection({
  store,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  clips: Clip[];
  readOnly: boolean;
}) {
  const hsl = useComponentEditor<HslFields>(store, clips, "hsl", HSL_BANDS, readOnly);
  const [band, setBand] = useState<HslBand>("red");
  const rows = [
    ["inspector.hsl.hue", 0],
    ["inspector.hsl.saturation", 1],
    ["inspector.hsl.lightness", 2],
  ] as const;
  return (
    <PropertySection
      title={t("inspector.hsl")}
      keyframe={hsl.keyframe(HSL_BANDS)}
      resetDisabled={readOnly || hsl.isDefault}
      onReset={hsl.reset}
    >
      <PropertyChoice label={t("inspector.hsl.band")} id="inspector-hsl-band">
        <Select
          id="inspector-hsl-band"
          size="sm"
          value={band}
          options={HSL_BANDS.map((b) => ({
            value: b,
            label: hsl.all.some((c) => c[b].some((v) => v !== 0))
              ? `${BAND_LABELS[b]} •`
              : BAND_LABELS[b],
          }))}
          onChange={(b) => setBand(b as HslBand)}
        />
      </PropertyChoice>
      {rows.map(([label, index]) => (
        <PropertyRow
          key={`${band}-${index}`}
          label={t(label)}
          keyframe={hsl.keyframe([band])}
          value={hsl.pick((h) => h[band][index])}
          min={-1}
          max={1}
          step={0.01}
          display={100}
          precision={0}
          defaultValue={0}
          {...hsl.handlers(band, index)}
        />
      ))}
    </PropertySection>
  );
}

export function ColourDepthSection({
  store,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  clips: Clip[];
  readOnly: boolean;
}) {
  return (
    <>
      <WheelsSection store={store} clips={clips} readOnly={readOnly} />
      <CurvesSection store={store} clips={clips} readOnly={readOnly} />
      <HslSection store={store} clips={clips} readOnly={readOnly} />
    </>
  );
}

// The sequence's canvas: aspect ratio and size, frame rate, and what fills the frame behind the
// clips. Every change is one `sequence.set` command; the blur amount's drag is one gesture.
// Clips are placed as fractions of the frame from its centre, so a new size keeps them centred.
// A picture background (version 18) is a file copied into the project's images/ folder first,
// then named by one `sequence.set`. Motion blur's shutter and samples (S5.6) are set the same way.

import {
  SUPPORTED_RATES,
  type BackgroundSettings,
  type Gesture,
  type ProjectStore,
  type Sequence,
} from "@renderly/core";
import {
  Button,
  Icon,
  Select,
  NumericField,
  PropertyChoice,
  PropertyRow,
  PropertySection,
  useToast,
} from "@renderly/ui/react";
import { useRef } from "react";
import { t } from "../i18n";
import type { ProjectPictures } from "../colour/pictures";

/** Aspect ratio presets, as width : height. */
const RATIOS: { label: string; ratio: [number, number] }[] = [
  { label: t("inspector.canvas.ratio.landscape"), ratio: [16, 9] },
  { label: t("inspector.canvas.ratio.portrait"), ratio: [9, 16] },
  { label: t("inspector.canvas.ratio.square"), ratio: [1, 1] },
  { label: t("inspector.canvas.ratio.portrait45"), ratio: [4, 5] },
  { label: t("inspector.canvas.ratio.43"), ratio: [4, 3] },
  { label: t("inspector.canvas.ratio.wide"), ratio: [21, 9] },
];

/** Sample counts offered for motion blur (the schema takes 2 to 16). */
const SAMPLE_COUNTS = [2, 4, 8, 12, 16];

const even = (n: number) => Math.min(16384, Math.max(16, 2 * Math.round(n / 2)));

/**
 * The size for `ratio` that keeps the current shorter side: a 1080p frame becomes 1080 × 1920
 * portrait or 1080 × 1080 square, and a 4K frame keeps 2160.
 */
export function sizeForRatio(
  current: { width: number; height: number },
  [w, h]: readonly [number, number],
): { width: number; height: number } {
  const short = Math.min(current.width, current.height);
  return w >= h
    ? { width: even((short * w) / h), height: even(short) }
    : { width: even(short), height: even((short * h) / w) };
}

/** The preset matching a size exactly, if any. */
function ratioOf(sequence: Sequence): number {
  return RATIOS.findIndex(({ ratio: [w, h] }) => sequence.width * h === sequence.height * w);
}

const rateLabel = ([num, den]: readonly [number, number]) =>
  den === 1 ? `${num} fps` : `${(num / den).toFixed(2)} fps`;

export function CanvasSection({
  store,
  sequence,
  readOnly,
  pictures,
}: {
  store: ProjectStore;
  sequence: Sequence;
  readOnly: boolean;
  /** The project's background pictures (version 18); without it, no picture background. */
  pictures?: ProjectPictures;
}) {
  const toast = useToast();
  const gesture = useRef<Gesture | null>(null);
  const shutterGesture = useRef<Gesture | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const choosePicture = async (file: File) => {
    if (!pictures) return;
    const added = await pictures.add(file);
    if (!added.ok) {
      toast(added.reason, { kind: "danger" });
      return;
    }
    setBackground({ kind: "image", image: added.image });
  };
  const set = (fields: Record<string, unknown>) => {
    const result = store.dispatch({
      type: "sequence.set",
      payload: { sequence: sequence.id, ...fields },
    });
    if (!result.ok) toast(result.error.message, { kind: "danger" });
  };
  const background = sequence.background;
  const setBackground = (fields: Partial<BackgroundSettings>) => set({ background: fields });
  const ratio = ratioOf(sequence);
  const rateIndex = SUPPORTED_RATES.findIndex(
    ([n, d]) => n === sequence.fps[0] && d === sequence.fps[1],
  );
  const disabled = readOnly ? " r-field--disabled" : "";

  return (
    <PropertySection title={t("inspector.canvas")}>
      <PropertyChoice label={t("inspector.canvas.ratio")} id="canvas-ratio">
        <Select
          id="canvas-ratio"
          size="sm"
          value={ratio}
          placeholder={t("inspector.custom")}
          disabled={readOnly}
          options={RATIOS.map(({ label }, i) => ({ value: i, label }))}
          onChange={(i) => {
            const preset = RATIOS[i];
            if (preset) set(sizeForRatio(sequence, preset.ratio));
          }}
        />
      </PropertyChoice>
      <PropertyChoice label={t("inspector.canvas.size")}>
        <div className="inspector__size">
          <NumericField
            label={t("inspector.canvas.width")}
            size="sm"
            value={sequence.width}
            min={16}
            max={16384}
            step={2}
            unit="px"
            onChange={(width) => set({ width: even(width) })}
          />
          <span className="inspector__times" aria-hidden="true">
            ×
          </span>
          <NumericField
            label={t("inspector.canvas.height")}
            size="sm"
            value={sequence.height}
            min={16}
            max={16384}
            step={2}
            unit="px"
            onChange={(height) => set({ height: even(height) })}
          />
        </div>
      </PropertyChoice>
      <PropertyChoice label={t("inspector.canvas.frameRate")} id="canvas-rate">
        <Select
          id="canvas-rate"
          size="sm"
          value={rateIndex}
          disabled={readOnly}
          options={SUPPORTED_RATES.map((rate, i) => ({ value: i, label: rateLabel(rate) }))}
          onChange={(i) => {
            const rate = SUPPORTED_RATES[i];
            if (rate) set({ fps: [rate[0], rate[1]] });
          }}
        />
      </PropertyChoice>
      <PropertyChoice label={t("inspector.canvas.background")}>
        <div
          className="r-segmented r-segmented--sm"
          role="group"
          aria-label={t("inspector.canvas.background")}
        >
          {(
            [
              ["color", t("inspector.canvas.background.color")],
              ["blur", t("inspector.canvas.background.blur")],
              ...(pictures ? ([["image", t("inspector.canvas.background.image")]] as const) : []),
            ] as const
          ).map(([kind, label]) => (
            <button
              key={kind}
              type="button"
              aria-pressed={background.kind === kind}
              disabled={readOnly}
              onClick={() =>
                // A picture is chosen first when there is none yet.
                kind === "image" && !background.image
                  ? picker.current?.click()
                  : setBackground({ kind })
              }
            >
              {label}
            </button>
          ))}
        </div>
      </PropertyChoice>
      <PropertyChoice label={t("inspector.canvas.colour")} id="canvas-colour">
        <div className={`r-field r-field--sm inspector__colour${disabled}`}>
          <input
            id="canvas-colour"
            type="color"
            value={background.color}
            disabled={readOnly}
            onChange={(event) => setBackground({ color: event.target.value.toLowerCase() })}
          />
          <span className="r-tabular">{background.color}</span>
        </div>
      </PropertyChoice>
      {pictures && (
        <input
          ref={picker}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif"
          hidden
          aria-label={t("inspector.canvas.picture.choose")}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void choosePicture(file);
          }}
        />
      )}
      {background.kind === "image" && pictures && (
        <PropertyChoice label={t("inspector.canvas.picture")}>
          <div className="inspector__toggles">
            <span className="text-small inspector__picture-name" title={background.image?.name}>
              {background.image?.name ?? t("inspector.none")}
            </span>
            <Button size="sm" disabled={readOnly} onClick={() => picker.current?.click()}>
              {t("inspector.canvas.picture.change")}
            </Button>
          </div>
          {background.image && pictures.problem(background.image.file) && (
            <p className="inspector__note text-small" role="status">
              <Icon name="warning" /> {pictures.problem(background.image.file)}
            </p>
          )}
        </PropertyChoice>
      )}
      {background.kind === "blur" && (
        <PropertyRow
          label={t("inspector.canvas.blur")}
          value={background.blur}
          min={0}
          max={1}
          step={0.01}
          display={100}
          unit="%"
          defaultValue={0.5}
          disabled={readOnly}
          onBegin={() => {
            try {
              gesture.current = store.beginGesture("canvas:blur", "sequence.set");
            } catch (error) {
              toast(error instanceof Error ? error.message : String(error), { kind: "danger" });
            }
          }}
          onPreview={(blur) =>
            gesture.current?.preview({ sequence: sequence.id, background: { blur } })
          }
          onCommit={(blur) => {
            const running = gesture.current;
            gesture.current = null;
            if (running) running.commit({ sequence: sequence.id, background: { blur } });
            else setBackground({ blur });
          }}
          onCancel={() => {
            gesture.current?.cancel();
            gesture.current = null;
          }}
        />
      )}
      <h4 className="text-caption">{t("inspector.canvas.motionBlur")}</h4>
      <PropertyRow
        label={t("inspector.canvas.shutter")}
        value={sequence.motionBlur.shutter}
        min={1}
        max={720}
        step={1}
        precision={0}
        unit="°"
        defaultValue={180}
        disabled={readOnly}
        onBegin={() => {
          try {
            shutterGesture.current = store.beginGesture("canvas:shutter", "sequence.set");
          } catch (error) {
            toast(error instanceof Error ? error.message : String(error), { kind: "danger" });
          }
        }}
        onPreview={(shutter) =>
          shutterGesture.current?.preview({
            sequence: sequence.id,
            motionBlur: { shutter: Math.round(shutter) },
          })
        }
        onCommit={(shutter) => {
          const running = shutterGesture.current;
          shutterGesture.current = null;
          const motionBlur = { shutter: Math.round(shutter) };
          if (running) running.commit({ sequence: sequence.id, motionBlur });
          else set({ motionBlur });
        }}
        onCancel={() => {
          shutterGesture.current?.cancel();
          shutterGesture.current = null;
        }}
      />
      <PropertyChoice label={t("inspector.canvas.samples")} id="canvas-samples">
        <Select
          id="canvas-samples"
          size="sm"
          value={sequence.motionBlur.samples}
          disabled={readOnly}
          options={[...new Set([...SAMPLE_COUNTS, sequence.motionBlur.samples])]
            .sort((a, b) => a - b)
            .map((count) => ({
              value: count,
              label: t("inspector.canvas.samplesValue", { count }),
            }))}
          onChange={(samples) => set({ motionBlur: { samples } })}
        />
      </PropertyChoice>
    </PropertySection>
  );
}

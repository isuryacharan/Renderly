// The inspector's mask and chroma key (S2.7). The mask cuts a shape out of the clip after its
// colour; it also has handles in the viewer. The chroma key makes the clip's key colour
// transparent; the eyedropper (an action) picks that colour from the clip's own picture in the
// viewer. Every number is keyframable.

import {
  KEY_ANIMATABLE,
  MASK_ANIMATABLE,
  type Clip,
  type MaskShape,
  type ProjectStore,
} from "@renderly/core";
import { PropertyChoice, PropertyRow, PropertySection, Select } from "@renderly/ui/react";
import { ActionButton } from "../actions/react";
import { t } from "../i18n";
import { useComponentEditor, type Fields } from "./Inspector";

interface MaskFields extends Fields {
  shape: MaskShape;
  position: [number, number];
  size: [number, number];
  rotation: number;
  feather: number;
  expand: number;
  radius: number;
  invert: boolean;
}

interface KeyFields extends Fields {
  enabled: boolean;
  color: string;
  tolerance: number;
  softness: number;
  spill: number;
  smoothing: number;
}

const SHAPE_LABELS: Record<MaskShape, string> = {
  none: t("inspector.mask.none"),
  rectangle: t("inspector.mask.rectangle"),
  ellipse: t("inspector.mask.ellipse"),
  linear: t("inspector.mask.linear"),
  mirror: t("inspector.mask.mirror"),
  circle: t("inspector.mask.circle"),
};

/** The shapes in the order the menu lists them: the closed shapes first, circle by ellipse. */
const SHAPE_ORDER: MaskShape[] = ["none", "rectangle", "ellipse", "circle", "linear", "mirror"];

/** A share of something shown as a percentage. */
const percent = { step: 0.001, display: 100, precision: 1, unit: "%" } as const;

export function MaskSection({
  store,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  clips: Clip[];
  readOnly: boolean;
}) {
  const { pick, handlers, keyframe, setNow, reset, isDefault } = useComponentEditor<MaskFields>(
    store,
    clips,
    "mask",
    MASK_ANIMATABLE,
    readOnly,
  );
  const shape = pick((m) => m.shape);
  const invert = pick((m) => m.invert);
  const on = shape !== null && shape !== "none";
  const sized = shape === "rectangle" || shape === "ellipse";
  return (
    <PropertySection
      title={t("inspector.mask")}
      keyframe={on ? keyframe(MASK_ANIMATABLE) : undefined}
      resetDisabled={readOnly || isDefault}
      onReset={reset}
    >
      <PropertyChoice label={t("inspector.mask.shape")} id="inspector-mask-shape">
        <Select
          id="inspector-mask-shape"
          size="sm"
          value={shape}
          placeholder={t("inspector.mixed")}
          disabled={readOnly}
          options={SHAPE_ORDER.map((s) => ({ value: s, label: SHAPE_LABELS[s] }))}
          onChange={(s) => setNow("shape", s)}
        />
      </PropertyChoice>
      {on && (
        <>
          <PropertyRow
            label={t("inspector.positionX")}
            keyframe={keyframe(["position"])}
            value={pick((m) => m.position[0])}
            min={-1}
            max={1}
            defaultValue={0}
            {...percent}
            {...handlers("position", 0)}
          />
          <PropertyRow
            label={t("inspector.positionY")}
            keyframe={keyframe(["position"])}
            value={pick((m) => m.position[1])}
            min={-1}
            max={1}
            defaultValue={0}
            {...percent}
            {...handlers("position", 1)}
          />
          {sized && (
            <PropertyRow
              label={t("inspector.width")}
              keyframe={keyframe(["size"])}
              value={pick((m) => m.size[0])}
              min={0}
              max={2}
              defaultValue={0.5}
              {...percent}
              {...handlers("size", 0)}
            />
          )}
          {(sized || shape === "mirror") && (
            <PropertyRow
              label={
                shape === "mirror" ? t("inspector.mask.bandWidth") : t("inspector.mask.height")
              }
              keyframe={keyframe(["size"])}
              value={pick((m) => m.size[1])}
              min={0}
              max={2}
              defaultValue={0.5}
              {...percent}
              {...handlers("size", 1)}
            />
          )}
          {shape === "circle" && (
            // Round in pixels: the diameter is a share of the picture's shorter side, and both
            // halves of the size follow it.
            <PropertyRow
              label={t("inspector.mask.diameter")}
              keyframe={keyframe(["size"])}
              value={pick((m) => m.size[0])}
              min={0}
              max={2}
              defaultValue={0.5}
              {...percent}
              {...handlers("size", undefined, true)}
            />
          )}
          {shape !== "circle" && (
            <PropertyRow
              label={t("inspector.rotation")}
              keyframe={keyframe(["rotation"])}
              value={pick((m) => m.rotation)}
              min={-360}
              max={360}
              step={0.1}
              precision={1}
              unit="°"
              defaultValue={0}
              {...handlers("rotation")}
            />
          )}
          <PropertyRow
            label={t("inspector.mask.feather")}
            keyframe={keyframe(["feather"])}
            value={pick((m) => m.feather)}
            min={0}
            max={1}
            defaultValue={0}
            {...percent}
            {...handlers("feather")}
          />
          <PropertyRow
            label={t("inspector.mask.expand")}
            keyframe={keyframe(["expand"])}
            value={pick((m) => m.expand)}
            min={-1}
            max={1}
            defaultValue={0}
            {...percent}
            {...handlers("expand")}
          />
          {shape === "rectangle" && (
            <PropertyRow
              label={t("inspector.mask.radius")}
              keyframe={keyframe(["radius"])}
              value={pick((m) => m.radius)}
              min={0}
              max={1}
              defaultValue={0}
              {...percent}
              {...handlers("radius")}
            />
          )}
          <PropertyChoice label={t("inspector.mask.keep")}>
            <div
              className="r-segmented r-segmented--sm"
              role="group"
              aria-label={t("inspector.mask.keep")}
            >
              <button
                type="button"
                aria-pressed={invert === false}
                disabled={readOnly}
                onClick={() => setNow("invert", false)}
              >
                {t("inspector.mask.inside")}
              </button>
              <button
                type="button"
                aria-pressed={invert === true}
                disabled={readOnly}
                onClick={() => setNow("invert", true)}
              >
                {t("inspector.mask.outside")}
              </button>
            </div>
          </PropertyChoice>
        </>
      )}
    </PropertySection>
  );
}

export function ChromaKeySection({
  store,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  clips: Clip[];
  readOnly: boolean;
}) {
  const { pick, handlers, keyframe, setNow, reset, isDefault } = useComponentEditor<KeyFields>(
    store,
    clips,
    "chromaKey",
    KEY_ANIMATABLE,
    readOnly,
  );
  const enabled = pick((k) => k.enabled);
  const color = pick((k) => k.color);
  const rows: { field: (typeof KEY_ANIMATABLE)[number]; label: string; value: number }[] = [
    { field: "tolerance", label: t("inspector.key.tolerance"), value: 0.25 },
    { field: "softness", label: t("inspector.key.softness"), value: 0.1 },
    { field: "spill", label: t("inspector.key.spill"), value: 0.5 },
    { field: "smoothing", label: t("inspector.key.smoothing"), value: 0 },
  ];
  return (
    <PropertySection
      title={t("inspector.key")}
      keyframe={enabled ? keyframe(KEY_ANIMATABLE) : undefined}
      resetDisabled={readOnly || isDefault}
      onReset={reset}
    >
      <PropertyChoice label={t("inspector.key.key")}>
        <div className="r-segmented r-segmented--sm" role="group" aria-label={t("inspector.key")}>
          <button
            type="button"
            aria-pressed={enabled === false}
            disabled={readOnly}
            onClick={() => setNow("enabled", false)}
          >
            {t("inspector.key.off")}
          </button>
          <button
            type="button"
            aria-pressed={enabled === true}
            disabled={readOnly}
            onClick={() => setNow("enabled", true)}
          >
            {t("inspector.key.on")}
          </button>
        </div>
      </PropertyChoice>
      <PropertyChoice label={t("inspector.key.colour")} id="inspector-key-colour">
        <div className="inspector__key-colour">
          <div
            className={`r-field r-field--sm inspector__colour${readOnly ? " r-field--disabled" : ""}`}
          >
            <input
              id="inspector-key-colour"
              type="color"
              value={color ?? "#000000"}
              disabled={readOnly}
              onChange={(event) => setNow("color", event.target.value.toLowerCase())}
            />
            <span className="r-tabular">{color ?? "–"}</span>
          </div>
          <ActionButton id="viewer.pickKeyColour" />
        </div>
      </PropertyChoice>
      {rows.map(({ field, label, value }) => (
        <PropertyRow
          key={field}
          label={label}
          keyframe={keyframe([field])}
          value={pick((k) => k[field])}
          min={0}
          max={1}
          defaultValue={value}
          {...percent}
          {...handlers(field)}
          disabled={readOnly || enabled !== true}
        />
      ))}
    </PropertySection>
  );
}

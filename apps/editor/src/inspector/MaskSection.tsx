// The inspector's mask and chroma key (S2.7). The mask cuts a shape out of the clip after its
// colour; it also has handles in the viewer. The chroma key makes the clip's key colour
// transparent; the eyedropper (an action) picks that colour from the clip's own picture in the
// viewer. Every number is keyframable.

import {
  KEY_ANIMATABLE,
  MASK_ANIMATABLE,
  MASK_SHAPES,
  type Clip,
  type MaskShape,
  type ProjectStore,
} from "@renderly/core";
import { Icon, PropertyChoice, PropertyRow, PropertySection } from "@renderly/ui/react";
import { ActionButton } from "../actions/react";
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
  none: "None",
  rectangle: "Rectangle",
  ellipse: "Ellipse",
  linear: "Linear",
  mirror: "Mirror",
};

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
      title="Mask"
      keyframe={on ? keyframe(MASK_ANIMATABLE) : undefined}
      resetDisabled={readOnly || isDefault}
      onReset={reset}
    >
      <PropertyChoice label="Shape" id="inspector-mask-shape">
        <div className={`r-field r-field--sm${readOnly ? " r-field--disabled" : ""}`}>
          <select
            id="inspector-mask-shape"
            value={shape ?? ""}
            disabled={readOnly}
            onChange={(event) => setNow("shape", event.target.value)}
          >
            {shape === null && <option value="">Mixed</option>}
            {MASK_SHAPES.map((s) => (
              <option key={s} value={s}>
                {SHAPE_LABELS[s]}
              </option>
            ))}
          </select>
          <Icon name="chevron-down" />
        </div>
      </PropertyChoice>
      {on && (
        <>
          <PropertyRow
            label="Position X"
            keyframe={keyframe(["position"])}
            value={pick((m) => m.position[0])}
            min={-1}
            max={1}
            defaultValue={0}
            {...percent}
            {...handlers("position", 0)}
          />
          <PropertyRow
            label="Position Y"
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
              label="Width"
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
              label={shape === "mirror" ? "Band width" : "Height"}
              keyframe={keyframe(["size"])}
              value={pick((m) => m.size[1])}
              min={0}
              max={2}
              defaultValue={0.5}
              {...percent}
              {...handlers("size", 1)}
            />
          )}
          <PropertyRow
            label="Rotation"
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
          <PropertyRow
            label="Feather"
            keyframe={keyframe(["feather"])}
            value={pick((m) => m.feather)}
            min={0}
            max={1}
            defaultValue={0}
            {...percent}
            {...handlers("feather")}
          />
          <PropertyRow
            label="Expand"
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
              label="Corner radius"
              keyframe={keyframe(["radius"])}
              value={pick((m) => m.radius)}
              min={0}
              max={1}
              defaultValue={0}
              {...percent}
              {...handlers("radius")}
            />
          )}
          <PropertyChoice label="Keep">
            <div className="r-segmented r-segmented--sm" role="group" aria-label="Keep">
              <button
                type="button"
                aria-pressed={invert === false}
                disabled={readOnly}
                onClick={() => setNow("invert", false)}
              >
                Inside
              </button>
              <button
                type="button"
                aria-pressed={invert === true}
                disabled={readOnly}
                onClick={() => setNow("invert", true)}
              >
                Outside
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
    { field: "tolerance", label: "Tolerance", value: 0.25 },
    { field: "softness", label: "Edge softness", value: 0.1 },
    { field: "spill", label: "Spill", value: 0.5 },
    { field: "smoothing", label: "Smoothing", value: 0 },
  ];
  return (
    <PropertySection
      title="Chroma key"
      keyframe={enabled ? keyframe(KEY_ANIMATABLE) : undefined}
      resetDisabled={readOnly || isDefault}
      onReset={reset}
    >
      <PropertyChoice label="Key">
        <div className="r-segmented r-segmented--sm" role="group" aria-label="Chroma key">
          <button
            type="button"
            aria-pressed={enabled === false}
            disabled={readOnly}
            onClick={() => setNow("enabled", false)}
          >
            Off
          </button>
          <button
            type="button"
            aria-pressed={enabled === true}
            disabled={readOnly}
            onClick={() => setNow("enabled", true)}
          >
            On
          </button>
        </div>
      </PropertyChoice>
      <PropertyChoice label="Key colour" id="inspector-key-colour">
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

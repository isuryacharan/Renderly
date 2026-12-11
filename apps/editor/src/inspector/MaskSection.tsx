// The inspector's mask and chroma key (S2.7). The mask cuts a shape out of the clip after its
// colour; it also has handles in the viewer. The chroma key makes the clip's key colour
// transparent; the eyedropper (an action) picks that colour from the clip's own picture in the
// viewer. Every number is keyframable. Version 18 adds star, heart, polygon and text shapes, and a
// stroke and a shadow along the mask's edge (not for text masks).

import { useEffect, useRef, useState } from "react";
import {
  KEY_ANIMATABLE,
  MASK_ANIMATABLE,
  MASK_BOX_SHAPES,
  MASK_TEXT_FONT,
  type Clip,
  type MaskMode,
  type MaskShape,
  type ProjectStore,
} from "@renderly/core";
import {
  IconButton,
  PropertyChoice,
  PropertyRow,
  PropertySection,
  Select,
  useToast,
} from "@renderly/ui/react";
import { ActionButton, ActionTextButton } from "../actions/react";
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
  points: number;
  inner: number;
  text: string;
  fontFamily: string;
  fontWeight: number;
  fontItalic: boolean;
  strokeWidth: number;
  strokeColor: string;
  shadowOpacity: number;
  shadowColor: string;
  shadowOffset: [number, number];
  shadowBlur: number;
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
  star: t("inspector.mask.star"),
  heart: t("inspector.mask.heart"),
  polygon: t("inspector.mask.polygon"),
  text: t("inspector.mask.text"),
};

/** The shapes in the order the menu lists them: the closed shapes first, circle by ellipse. */
const SHAPE_ORDER: MaskShape[] = [
  "none",
  "rectangle",
  "ellipse",
  "circle",
  "star",
  "heart",
  "polygon",
  "text",
  "linear",
  "mirror",
];

const MODE_LABELS: Record<MaskMode, string> = {
  add: t("inspector.mask.mode.add"),
  subtract: t("inspector.mask.mode.subtract"),
  intersect: t("inspector.mask.mode.intersect"),
};

/**
 * A clip's masks in the order they combine (S7.5): each picks the mask the rows below edit, and
 * every mask after the first says how it combines with those before it. One step per change.
 */
function MaskList({
  store,
  clip,
  masks,
  active,
  onChoose,
  readOnly,
}: {
  store: ProjectStore;
  clip: Clip;
  masks: { id?: string; shape: MaskShape; mode: MaskMode }[];
  active: string | undefined;
  onChoose: (id: string | undefined) => void;
  readOnly: boolean;
}) {
  const toast = useToast();
  const report = (result: { ok: boolean; error?: { message: string } }) => {
    if (!result.ok && result.error) toast(result.error.message, { kind: "danger" });
  };
  const several = masks.length > 1;
  return (
    <div className="inspector__masks" role="group" aria-label={t("inspector.mask.list")}>
      {several &&
        masks.map((mask, i) => {
          const n = i + 1;
          const id = mask.id;
          return (
            <div className="inspector__effect-header" key={id ?? i}>
              <button
                type="button"
                className="r-button r-button--ghost r-button--sm inspector__mask-choose"
                aria-pressed={id === active}
                title={`${t("inspector.mask.item", { n })} · ${SHAPE_LABELS[mask.shape]}`}
                onClick={() => onChoose(id)}
              >
                <span>
                  {t("inspector.mask.item", { n })} · {SHAPE_LABELS[mask.shape]}
                </span>
              </button>
              {i > 0 && id && (
                <Select
                  size="sm"
                  aria-label={t("inspector.mask.mode")}
                  value={mask.mode}
                  disabled={readOnly}
                  options={(["add", "subtract", "intersect"] as const).map((m) => ({
                    value: m,
                    label: MODE_LABELS[m],
                  }))}
                  onChange={(value) =>
                    report(
                      store.dispatch({
                        type: "component.setMany",
                        payload: {
                          clips: [clip.id],
                          component: "mask",
                          mask: id,
                          field: "mode",
                          value,
                        },
                      }),
                    )
                  }
                />
              )}
              <IconButton
                icon="chevron-up"
                label={t("inspector.mask.moveUp", { n })}
                size="sm"
                disabled={readOnly || i === 0 || !id}
                onClick={() =>
                  id &&
                  report(
                    store.dispatch({
                      type: "mask.move",
                      payload: { clip: clip.id, mask: id, to: i - 1 },
                    }),
                  )
                }
              />
              <IconButton
                icon="delete"
                label={t("inspector.mask.remove", { n })}
                size="sm"
                disabled={readOnly || !id}
                onClick={() =>
                  id &&
                  report(
                    store.dispatch({ type: "mask.remove", payload: { clip: clip.id, mask: id } }),
                  )
                }
              />
            </div>
          );
        })}
      <ActionTextButton id="masks.add">{t("inspector.mask.add")}</ActionTextButton>
    </div>
  );
}

/** The built-in faces a text mask can use without adding a font to the project. */
const BUILT_IN_FAMILIES = ["Geist", "Geist Mono"];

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
  // One clip may have several masks (S7.5): the list picks the one the rows below edit.
  const single = clips.length === 1 ? clips[0] : undefined;
  const masks = (single?.components.filter((c) => (c as { type?: string }).type === "mask") ??
    []) as unknown as {
    id?: string;
    shape: MaskShape;
    mode: MaskMode;
  }[];
  const [chosen, setChosen] = useState<string | undefined>();
  const count = useRef(masks.length);
  useEffect(() => {
    // A mask just added is the one to edit.
    if (masks.length > count.current) setChosen(masks[masks.length - 1]?.id);
    count.current = masks.length;
  }, [masks]);
  const active = masks.some((m) => m.id === chosen) ? chosen : masks[0]?.id;
  const { pick, handlers, keyframe, setNow, reset, isDefault } = useComponentEditor<MaskFields>(
    store,
    clips,
    "mask",
    MASK_ANIMATABLE,
    readOnly,
    active,
  );
  const shape = pick((m) => m.shape);
  const invert = pick((m) => m.invert);
  const on = shape !== null && shape !== "none";
  const sized = shape !== null && MASK_BOX_SHAPES.includes(shape);
  const text = shape === "text";
  const families = [
    ...new Set([...BUILT_IN_FAMILIES, ...store.project.fonts.map((f) => f.family)]),
  ];
  const family = pick((m) => m.fontFamily);
  const weight = pick((m) => m.fontWeight);
  const strokeColor = pick((m) => m.strokeColor);
  const shadowColor = pick((m) => m.shadowColor);
  return (
    <PropertySection
      title={t("inspector.mask")}
      keyframe={on ? keyframe(MASK_ANIMATABLE) : undefined}
      resetDisabled={readOnly || isDefault}
      onReset={reset}
    >
      {single && (
        <MaskList
          store={store}
          clip={single}
          masks={masks}
          active={active}
          onChoose={setChosen}
          readOnly={readOnly}
        />
      )}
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
          {(sized || shape === "mirror" || text) && (
            <PropertyRow
              label={
                shape === "mirror"
                  ? t("inspector.mask.bandWidth")
                  : text
                    ? t("inspector.mask.letterSize")
                    : t("inspector.mask.height")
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
          {(shape === "star" || shape === "polygon") && (
            <PropertyRow
              label={shape === "star" ? t("inspector.mask.points") : t("inspector.mask.corners")}
              value={pick((m) => m.points)}
              min={3}
              max={24}
              step={1}
              precision={0}
              defaultValue={5}
              {...handlers("points")}
            />
          )}
          {shape === "star" && (
            <PropertyRow
              label={t("inspector.mask.inner")}
              keyframe={keyframe(["inner"])}
              value={pick((m) => m.inner)}
              min={0.05}
              max={1}
              defaultValue={0.5}
              {...percent}
              {...handlers("inner")}
            />
          )}
          {text && (
            <>
              <MaskWords
                value={pick((m) => m.text)}
                readOnly={readOnly}
                onCommit={(words) => setNow("text", words)}
              />
              <PropertyChoice label={t("inspector.mask.font")} id="inspector-mask-font">
                <Select
                  id="inspector-mask-font"
                  size="sm"
                  value={family}
                  placeholder={t("inspector.mixed")}
                  disabled={readOnly}
                  options={families.map((f) => ({ value: f, label: f }))}
                  onChange={(f) => setNow("fontFamily", f)}
                />
              </PropertyChoice>
              <PropertyChoice label={t("inspector.mask.weight")}>
                <div
                  className="r-segmented r-segmented--sm"
                  role="group"
                  aria-label={t("inspector.mask.weight")}
                >
                  {(
                    [
                      [400, t("inspector.mask.regular")],
                      [MASK_TEXT_FONT.weight, t("inspector.mask.bold")],
                    ] as const
                  ).map(([w, label]) => (
                    <button
                      key={w}
                      type="button"
                      aria-pressed={weight === w}
                      disabled={readOnly}
                      onClick={() => setNow("fontWeight", w)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </PropertyChoice>
            </>
          )}
          {!text && (
            <>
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
            </>
          )}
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
          {!text && (
            <>
              <PropertyRow
                label={t("inspector.mask.strokeWidth")}
                keyframe={keyframe(["strokeWidth"])}
                value={pick((m) => m.strokeWidth)}
                min={0}
                max={0.25}
                defaultValue={0}
                {...percent}
                {...handlers("strokeWidth")}
              />
              <ColourChoice
                id="inspector-mask-stroke-colour"
                label={t("inspector.mask.strokeColour")}
                value={strokeColor}
                readOnly={readOnly}
                onChange={(c) => setNow("strokeColor", c)}
              />
              <PropertyRow
                label={t("inspector.mask.shadowOpacity")}
                keyframe={keyframe(["shadowOpacity"])}
                value={pick((m) => m.shadowOpacity)}
                min={0}
                max={1}
                defaultValue={0}
                {...percent}
                {...handlers("shadowOpacity")}
              />
              <ColourChoice
                id="inspector-mask-shadow-colour"
                label={t("inspector.mask.shadowColour")}
                value={shadowColor}
                readOnly={readOnly}
                onChange={(c) => setNow("shadowColor", c)}
              />
              <PropertyRow
                label={t("inspector.mask.shadowX")}
                keyframe={keyframe(["shadowOffset"])}
                value={pick((m) => m.shadowOffset[0])}
                min={-1}
                max={1}
                defaultValue={0}
                {...percent}
                {...handlers("shadowOffset", 0)}
              />
              <PropertyRow
                label={t("inspector.mask.shadowY")}
                keyframe={keyframe(["shadowOffset"])}
                value={pick((m) => m.shadowOffset[1])}
                min={-1}
                max={1}
                defaultValue={0}
                {...percent}
                {...handlers("shadowOffset", 1)}
              />
              <PropertyRow
                label={t("inspector.mask.shadowBlur")}
                keyframe={keyframe(["shadowBlur"])}
                value={pick((m) => m.shadowBlur)}
                min={0}
                max={1}
                defaultValue={0}
                {...percent}
                {...handlers("shadowBlur")}
              />
            </>
          )}
        </>
      )}
    </PropertySection>
  );
}

/** A colour of the mask (stroke, shadow): one value for every selected clip, set at once. */
function ColourChoice({
  id,
  label,
  value,
  readOnly,
  onChange,
}: {
  id: string;
  label: string;
  value: string | null;
  readOnly: boolean;
  onChange: (colour: string) => void;
}) {
  return (
    <PropertyChoice label={label} id={id}>
      <div
        className={`r-field r-field--sm inspector__colour${readOnly ? " r-field--disabled" : ""}`}
      >
        <input
          id={id}
          type="color"
          value={value ?? "#000000"}
          disabled={readOnly}
          onChange={(event) => onChange(event.target.value.toLowerCase())}
        />
        <span className="r-tabular">{value ?? "–"}</span>
      </div>
    </PropertyChoice>
  );
}

/** A text mask's words: edited as a draft, set when the field is left or Enter is pressed. */
function MaskWords({
  value,
  readOnly,
  onCommit,
}: {
  value: string | null;
  readOnly: boolean;
  onCommit: (words: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null && draft !== value) onCommit(draft.slice(0, 200));
    setDraft(null);
  };
  return (
    <PropertyChoice label={t("inspector.mask.words")} id="inspector-mask-words">
      <div className={`r-field r-field--sm${readOnly ? " r-field--disabled" : ""}`}>
        <input
          id="inspector-mask-words"
          type="text"
          maxLength={200}
          value={draft ?? value ?? ""}
          placeholder={value === null ? t("inspector.mixed") : undefined}
          disabled={readOnly}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              setDraft(null);
            }
            if (event.key === "Enter") commit();
          }}
        />
      </div>
    </PropertyChoice>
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

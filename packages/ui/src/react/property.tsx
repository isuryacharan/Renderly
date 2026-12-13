// Property rows and sections (docs/design-system/components/property-row.md): the one pattern for
// a numeric value in the inspector. A drag on the slider or the label is a begin, previews and
// one commit, so the consumer can make it a single undo step; typing commits once.

import { useRef, type CSSProperties, type ReactNode } from "react";
import { NumericField } from "./controls";
import { Icon, IconButton } from "./icons";
import { MenuButton } from "./overlays";

/** The ease presets offered on a keyframe (keyframes.ts in @renderly/core). */
export type EasePreset = "linear" | "ease-in" | "ease-out" | "ease-in-out" | "auto" | "hold";

const EASES: [EasePreset, string][] = [
  ["linear", "Linear"],
  ["ease-in", "Ease in"],
  ["ease-out", "Ease out"],
  ["ease-in-out", "Ease in and out"],
  ["auto", "Auto (smooth)"],
  ["hold", "Hold"],
];

/** What a property does before its first key or after its last (keyframes.ts). */
export type KeyBehaviour = "hold" | "loop" | "pingPong" | "continue";

const BEHAVIOURS: [KeyBehaviour, string][] = [
  ["hold", "Hold"],
  ["loop", "Loop"],
  ["pingPong", "Ping-pong"],
  ["continue", "Continue"],
];

export interface KeyframeState {
  /** "on": the playhead is on a key; "animated": keyed elsewhere; "none": not animated. */
  state: "none" | "animated" | "on";
  /** Adds a key at the playhead, or removes the one there. */
  onToggle: () => void;
  /** Jump to the previous or next key; undefined when there is none. */
  onPrevious?: (() => void) | undefined;
  onNext?: (() => void) | undefined;
  /** Sets the easing of the key at the playhead (only offered when on one). */
  onEase: (preset: EasePreset) => void;
  /** More easings for the span after the key (curve presets from packs), by name. */
  curves?: readonly { label: string; onSelect: () => void }[] | undefined;
  /** Before the first key and after the last (when animated), and how to change them. */
  behaviour?:
    | {
        before: KeyBehaviour;
        after: KeyBehaviour;
        onChange: (side: "before" | "after", behaviour: KeyBehaviour) => void;
      }
    | undefined;
}

/** A property that can follow an expression or another property (a link). */
export interface ExpressionState {
  /** Its expression; null when several selected things have different ones; undefined: none. */
  source?: string | null | undefined;
  /** The links' names and what they read, for the tooltip. */
  detail?: string | undefined;
  /** The value typed or keyed is part of it ("value" in its text), so it can still be changed. */
  usesValue?: boolean;
  /** Opens the expression editor. */
  onEdit: () => void;
  /** Takes the expression away. */
  onRemove: () => void;
  /** Opens "Keyframes from a sound" for the property, shown as its row shows it. */
  onSound?: ((row: ShownAs) => void) | undefined;
}

/** How a row shows its number: shown value = value × `display`. */
export interface ShownAs {
  label: string;
  display: number;
  precision: number;
  unit?: string | undefined;
  /** The stored values that can be typed there. */
  range: readonly [number, number];
}

/** Previous key, add/remove (right-click: easing), next key. */
export function KeyframeControl({
  label,
  keyframe,
  disabled = false,
  expression,
  onSound,
}: {
  label: string;
  keyframe?: KeyframeState | undefined;
  disabled?: boolean;
  /** Offers "Keyframes from a sound…" in the right-click menu. */
  onSound?: (() => void) | undefined;
  /** Offers "Expression or link…" in the right-click menu. */
  expression?: ExpressionState | undefined;
}) {
  const state = keyframe?.state ?? "none";
  const diamond = `r-keyframe${state === "on" ? " r-keyframe--on" : state === "animated" ? " r-keyframe--animated" : ""}`;
  if (!keyframe)
    return (
      <span className="r-keyframe-control">
        <button
          type="button"
          className="r-button r-button--icon r-button--sm"
          aria-label={`Keyframes for ${label} (not available here)`}
          disabled
        >
          <span className="r-keyframe" />
        </button>
      </span>
    );
  return (
    <span className="r-keyframe-control">
      <button
        type="button"
        className="r-keyframe-control__step"
        aria-label={`Previous ${label} keyframe`}
        disabled={disabled || !keyframe.onPrevious}
        onClick={keyframe.onPrevious}
      >
        <Icon name="chevron-left" />
      </button>
      <MenuButton
        label={<span className={diamond} />}
        aria-label={
          state === "on"
            ? `Remove the ${label} keyframe (right-click for easing)`
            : `Add a ${label} keyframe`
        }
        tooltip={
          state === "on"
            ? `Remove keyframe · right-click: easing, before and after${expression ? ", expression" : ""}`
            : state === "animated"
              ? `Add keyframe · right-click: before and after${expression ? ", expression" : ""}`
              : `Add keyframe${expression ? " · right-click: expression or link" : ""}`
        }
        className="r-button r-button--icon r-button--sm"
        opensOn="contextmenu"
        onPress={keyframe.onToggle}
        disabled={disabled}
        items={[
          ...(expression
            ? [
                { label: "Expression or link…", onSelect: expression.onEdit },
                ...(onSound ? [{ label: "Keyframes from a sound…", onSelect: onSound }] : []),
                ...(expression.source !== undefined
                  ? [{ label: "Remove the expression", onSelect: expression.onRemove }]
                  : []),
                "separator" as const,
              ]
            : []),
          ...(state === "on"
            ? [
                ...EASES.map(([preset, name]) => ({
                  label: name,
                  onSelect: () => keyframe.onEase(preset),
                })),
                ...(keyframe.curves ?? []),
              ]
            : state === "animated" && keyframe.behaviour
              ? []
              : [{ label: "Add a keyframe first", onSelect: () => {}, disabled: true }]),
          ...(state !== "none" && keyframe.behaviour
            ? (["before", "after"] as const).flatMap((side) => [
                ...(state === "on" || side === "after" ? ["separator" as const] : []),
                ...BEHAVIOURS.map(([behaviour, name]) => ({
                  label: `${side === "before" ? "Before the first key" : "After the last key"}: ${name}`,
                  checked: keyframe.behaviour?.[side] === behaviour,
                  onSelect: () => keyframe.behaviour?.onChange(side, behaviour),
                })),
              ])
            : []),
        ]}
      />
      <button
        type="button"
        className="r-keyframe-control__step"
        aria-label={`Next ${label} keyframe`}
        disabled={disabled || !keyframe.onNext}
        onClick={keyframe.onNext}
      >
        <Icon name="chevron-right" />
      </button>
    </span>
  );
}

export interface PropertyRowProps {
  label: string;
  /** The value, or null when several selected things differ ("mixed"). */
  value: number | null;
  min: number;
  max: number;
  step?: number;
  /** Shown value = value × display, e.g. 100 for a 0–1 value shown in percent. */
  display?: number;
  precision?: number;
  unit?: string;
  defaultValue: number;
  /** A drag started (slider or label). */
  onBegin?: () => void;
  /** During a drag: show this value without recording it. */
  onPreview: (value: number) => void;
  /** Record this value: the end of a drag, a typed value, a step or a reset. */
  onCommit: (value: number) => void;
  /** The drag was cancelled (Escape): put back what was there. */
  onCancel?: () => void;
  disabled?: boolean;
  /** The property's keyframes; left out, the keyframe slot is inactive. */
  keyframe?: KeyframeState | undefined;
  /**
   * False for a property that can never be keyed where it is shown: the slot stays, empty, so
   * the row lines up with keyed rows.
   */
  keyable?: boolean;
  /**
   * "log" spreads the slider (and a label drag) evenly over ratios, for ranges that span decades
   * such as frequencies; `min` must be above 0. Typed and stored values are unchanged.
   */
  scale?: "linear" | "log";
  /** What typing accepts, when that is wider than the slider (default: `min` to `max`). */
  typedRange?: readonly [number, number];
  /**
   * The property's expression, when it can have one. While it has, the row shows its text where
   * the slider is (press it to edit), and the number is the property's own value when the
   * expression uses it, else what the expression gives, not editable.
   */
  expression?: ExpressionState | undefined;
}

/** Slider positions of a logarithmic row (the range input works in these). */
const LOG_STEPS = 1000;

/** Label (drag to scrub), slider, numeric field, keyframe slot, reset — on one line. */
export function PropertyRow({
  label,
  value,
  min,
  max,
  step = 0.01,
  display = 1,
  precision = 0,
  unit,
  defaultValue,
  onBegin,
  onPreview,
  onCommit,
  onCancel,
  disabled = false,
  keyframe,
  keyable = true,
  scale = "linear",
  expression,
  typedRange = [min, max],
}: PropertyRowProps) {
  const driven = expression !== undefined && expression.source !== undefined;
  const onSound = expression?.onSound;
  const drag = useRef<{ last: number } | null>(null);
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  const log = scale === "log" && min > 0 && max > min;
  const snap = (n: number) => clamp(Math.round(n / step) * step);
  /** Slider position (0-1) of a value, and back. */
  const toShare = (v: number) =>
    max === min ? 0 : log ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min);
  const fromShare = (f: number) => snap(log ? min * Math.pow(max / min, f) : min + f * (max - min));
  const shown = value ?? (log ? Math.sqrt(min * max) : (min + max) / 2);
  const share = Math.min(1, Math.max(0, toShare(shown))) * 100;

  const begin = (start: number) => {
    drag.current = { last: start };
    onBegin?.();
    // Escape cancels a drag in progress.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      drag.current = null;
      onCancel?.();
    };
    addEventListener("keydown", escape, { capture: true });
    return () => removeEventListener("keydown", escape, { capture: true });
  };
  const preview = (next: number) => {
    if (!drag.current) return;
    drag.current.last = next;
    onPreview(next);
  };
  const end = () => {
    const current = drag.current;
    drag.current = null;
    if (current) onCommit(current.last);
  };

  return (
    <div className="r-property-row">
      <span
        className="r-property-row__label"
        title={label}
        onPointerDown={(event) => {
          if (disabled || driven || event.button !== 0) return;
          const target = event.currentTarget;
          target.setPointerCapture(event.pointerId);
          const startX = event.clientX;
          const startValue = shown;
          const stop = begin(startValue);
          // One pixel moves one step, or 1/2000 of the range when steps are finer than that
          // (a 1920 px wide position then moves about 4 px a pixel); Shift is ten times finer.
          // A logarithmic row moves 1/500 of its slider a pixel.
          const coarse = Math.max(step, (max - min) / 2000);
          const move = (e: PointerEvent) => {
            const fine = e.shiftKey ? 0.1 : 1;
            if (log) {
              preview(fromShare(toShare(startValue) + ((e.clientX - startX) / 500) * fine));
              return;
            }
            const raw = startValue + (e.clientX - startX) * coarse * fine;
            preview(snap(raw));
          };
          const up = () => {
            target.removeEventListener("pointermove", move);
            target.removeEventListener("pointerup", up);
            target.removeEventListener("pointercancel", up);
            stop();
            end();
          };
          target.addEventListener("pointermove", move);
          target.addEventListener("pointerup", up);
          target.addEventListener("pointercancel", up);
        }}
      >
        {label}
      </span>
      {driven ? (
        <ExpressionButton label={label} expression={expression} disabled={disabled} />
      ) : (
        <input
          type="range"
          className={`r-slider${value === null ? " r-slider--mixed" : ""}`}
          aria-label={value === null ? `${label}, mixed values` : label}
          min={log ? 0 : min}
          max={log ? LOG_STEPS : max}
          step={log ? 1 : step}
          value={log ? Math.round(toShare(shown) * LOG_STEPS) : shown}
          {...(log && value !== null
            ? {
                "aria-valuetext": `${Number((value * display).toFixed(precision))}${unit ? ` ${unit}` : ""}`,
              }
            : {})}
          disabled={disabled}
          style={{ "--value": `${share}%` } as CSSProperties}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            const stop = begin(shown);
            const up = () => {
              removeEventListener("pointerup", up, true);
              removeEventListener("pointercancel", up, true);
              stop();
              end();
            };
            addEventListener("pointerup", up, true);
            addEventListener("pointercancel", up, true);
          }}
          onChange={(event) => {
            const next = log
              ? fromShare(Number(event.target.value) / LOG_STEPS)
              : Number(event.target.value);
            // A drag previews; a key on the focused slider commits at once.
            if (drag.current) preview(next);
            else onCommit(next);
          }}
          onDoubleClick={() => onCommit(defaultValue)}
        />
      )}
      <NumericField
        size="sm"
        label={driven && expression.usesValue ? `${label}, its own value` : `${label} value`}
        readOnly={driven && !expression.usesValue}
        value={value === null ? null : value * display}
        min={typedRange[0] * display}
        max={typedRange[1] * display}
        step={step * display}
        precision={precision}
        {...(unit ? { unit } : {})}
        onChange={(typed) =>
          onCommit(Math.min(typedRange[1], Math.max(typedRange[0], typed / display)))
        }
      />
      {keyable ? (
        <KeyframeControl
          label={label}
          keyframe={keyframe}
          disabled={disabled}
          expression={expression}
          onSound={
            onSound && (() => onSound({ label, display, precision, unit, range: typedRange }))
          }
        />
      ) : (
        <span className="r-keyframe-control r-keyframe-control--none" aria-hidden="true" />
      )}
      {driven ? (
        <IconButton
          icon="close"
          label={`Remove the expression of ${label}`}
          size="sm"
          disabled={disabled}
          onClick={expression.onRemove}
        />
      ) : (
        <IconButton
          icon="reset"
          label={`Reset ${label}`}
          size="sm"
          disabled={disabled || value === defaultValue}
          onClick={() => onCommit(defaultValue)}
        />
      )}
    </div>
  );
}

/** A driven property's expression, in the slider's place: press it to edit. */
function ExpressionButton({
  label,
  expression,
  disabled,
}: {
  label: string;
  expression: ExpressionState;
  disabled: boolean;
}) {
  const text = expression.source ?? "Mixed expressions";
  return (
    <button
      type="button"
      className="r-property-row__expression"
      aria-label={`Edit the expression of ${label}: ${text}`}
      title={expression.detail ? `${text}\n${expression.detail}` : text}
      disabled={disabled}
      onClick={expression.onEdit}
    >
      <Icon name="expression" />
      <span>{text}</span>
    </button>
  );
}

/**
 * A choice in the inspector (a select field or a small segmented control), in the same label
 * column as the numeric rows. `id` labels a select: give the control that id.
 */
export function PropertyChoice({
  label,
  id,
  children,
}: {
  label: string;
  id?: string;
  children: ReactNode;
}) {
  return (
    <div className="r-property-row r-property-row--choice">
      {id ? (
        <label className="r-property-row__label" htmlFor={id} title={label}>
          {label}
        </label>
      ) : (
        <span className="r-property-row__label" title={label}>
          {label}
        </span>
      )}
      {children}
    </div>
  );
}

/** A titled group of property rows, with a reset for the whole section. */
export function PropertySection({
  title,
  onReset,
  resetDisabled = false,
  keyframe,
  children,
}: {
  title: string;
  onReset?: () => void;
  resetDisabled?: boolean;
  /** A group key: keys every animatable property of the section at once. */
  keyframe?: KeyframeState | undefined;
  children: ReactNode;
}) {
  return (
    <section className="r-property-section" aria-label={title}>
      <div className="r-property-section__header">
        <h3 className="r-property-section__title">{title}</h3>
        <span className="r-toolbar__spacer" />
        {keyframe && <KeyframeControl label={title.toLowerCase()} keyframe={keyframe} />}
        {onReset && (
          <IconButton
            icon="reset"
            label={`Reset ${title.toLowerCase()}`}
            size="sm"
            disabled={resetDisabled}
            onClick={onReset}
          />
        )}
      </div>
      {children}
    </section>
  );
}

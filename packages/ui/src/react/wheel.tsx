// Colour wheel (docs/design-system/components/colour-wheel.md): a point in a disc of hues, for
// the lift, gamma, gain and offset wheels of the inspector. The point's direction is the hue it
// pushes towards (red at the top, hues clockwise), its distance from the centre how far. Dragging
// moves the point by the pointer's movement, not to the pointer, so Shift (fine adjust) can slow
// it down at any moment; double-click puts it back in the centre. A drag is one gesture.

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { colors, type ThemeId } from "../tokens";
import { cssZoom, localPoint } from "./zoom";

export type WheelPoint = readonly [number, number];

/** Share of the pointer's movement the point follows with the fine-adjust modifier (Shift). */
export const WHEEL_FINE = 0.1;
/** Arrow-key steps, plain and with Shift. */
export const WHEEL_STEP = 0.02;
export const WHEEL_FINE_STEP = 0.002;

const round = (v: number) => Math.round(v * 10_000) / 10_000;

/** A point kept inside the unit disc. */
export function clampToDisc(x: number, y: number): [number, number] {
  const r = Math.hypot(x, y);
  return r > 1 ? [round(x / r), round(y / r)] : [round(x), round(y)];
}

/** The point moved by a pointer movement of (dx, dy) CSS pixels (y down) on a wheel of radius r. */
export function moveWheel(
  from: WheelPoint,
  dx: number,
  dy: number,
  radius: number,
  fine: boolean,
): [number, number] {
  const k = (fine ? WHEEL_FINE : 1) / radius;
  return clampToDisc(from[0] + dx * k, from[1] - dy * k);
}

/** The hue (degrees, red 0) and amount (0..1) of a point, for reading out. */
export function wheelReading([x, y]: WheelPoint): { hue: number; amount: number } {
  const amount = Math.min(1, Math.hypot(x, y));
  const hue = amount === 0 ? 0 : (((90 - (Math.atan2(y, x) * 180) / Math.PI) % 360) + 360) % 360;
  return { hue: Math.round(hue), amount };
}

const withAlpha = (hex: string, alpha: number) => {
  const n = (i: number) => parseInt(hex.slice(i, i + 2), 16);
  return `rgba(${n(1)}, ${n(3)}, ${n(5)}, ${alpha})`;
};

export interface ColourWheelProps {
  /** What the wheel sets ("Lift"); also its accessible name. */
  label: string;
  value: WheelPoint;
  theme: ThemeId;
  /** Diameter in CSS pixels. */
  size: number;
  disabled?: boolean;
  /** How the point reads out to assistive technology ("hue 30°, 40%"). */
  valueText: (hue: number, amount: number) => string;
  onBegin: () => void;
  onPreview: (value: [number, number]) => void;
  onCommit: (value: [number, number]) => void;
  onCancel: () => void;
}

export function ColourWheel({
  label,
  value,
  theme,
  size,
  disabled = false,
  valueText,
  onBegin,
  onPreview,
  onCommit,
  onCancel,
}: ColourWheelProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number; point: [number, number] } | null>(null);
  const [shown, setShown] = useState<WheelPoint>(value);
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (!drag.current) setShown(value);
  }, [value]);
  const radius = size / 2 - 6;

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const ratio = devicePixelRatio * cssZoom(element);
    element.width = Math.round(size * ratio);
    element.height = Math.round(size * ratio);
    const g = element.getContext("2d");
    if (!g) return;
    const c = colors[theme];
    const centre = size / 2;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, size, size);
    // The hues, red at the top and clockwise: what the point pushes towards. These colours are the
    // content the control picks from, not interface colours, so they are not tokens.
    const hues = g.createConicGradient(-Math.PI / 2, centre, centre);
    for (let h = 0; h <= 360; h += 30) hues.addColorStop(h / 360, `hsl(${h} 70% 50%)`);
    g.beginPath();
    g.arc(centre, centre, radius, 0, 2 * Math.PI);
    g.fillStyle = hues;
    g.fill();
    // Fading to the field's colour in the middle, where the push is small.
    const fade = g.createRadialGradient(centre, centre, 0, centre, centre, radius);
    fade.addColorStop(0, withAlpha(c.field, 1));
    fade.addColorStop(0.25, withAlpha(c.field, 0.85));
    fade.addColorStop(1, withAlpha(c.field, 0.15));
    g.fillStyle = fade;
    g.fill();
    g.lineWidth = 1;
    g.strokeStyle = c.borderStrong;
    g.stroke();
    // Cross hairs through the centre.
    g.strokeStyle = c.border;
    g.beginPath();
    g.moveTo(centre - radius, Math.round(centre) + 0.5);
    g.lineTo(centre + radius, Math.round(centre) + 0.5);
    g.moveTo(Math.round(centre) + 0.5, centre - radius);
    g.lineTo(Math.round(centre) + 0.5, centre + radius);
    g.stroke();
    // The point, and a line to it from the centre.
    const px = centre + shown[0] * radius;
    const py = centre - shown[1] * radius;
    const on = shown[0] !== 0 || shown[1] !== 0;
    if (on) {
      g.strokeStyle = c.accent;
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(centre, centre);
      g.lineTo(px, py);
      g.stroke();
    }
    g.beginPath();
    g.arc(px, py, active ? 6 : 5, 0, 2 * Math.PI);
    g.fillStyle = active || on ? c.accent : c.thumb;
    g.fill();
    g.lineWidth = 1.5;
    g.strokeStyle = active || on ? c.onAccent : c.borderStrong;
    g.stroke();
  }, [shown, theme, size, radius, active]);

  const commitNow = (next: [number, number]) => {
    onBegin();
    onCommit(next);
  };
  const reading = wheelReading(shown);
  const onKeyDown = (event: KeyboardEvent<HTMLCanvasElement>) => {
    if (disabled) return;
    const step = event.shiftKey ? WHEEL_FINE_STEP : WHEEL_STEP;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
    };
    const move = moves[event.key];
    if (move) {
      event.preventDefault();
      event.stopPropagation();
      commitNow(clampToDisc(shown[0] + move[0], shown[1] + move[1]));
    } else if (event.key === "Home" || event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      event.stopPropagation();
      commitNow([0, 0]);
    } else if (event.key === "Escape" && drag.current) {
      event.preventDefault();
      event.stopPropagation();
      drag.current = null;
      setActive(false);
      setShown(value);
      onCancel();
    }
  };

  return (
    <canvas
      ref={canvas}
      className="r-colour-wheel"
      style={{ width: size, height: size }}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-disabled={disabled || undefined}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(reading.amount * 100)}
      aria-valuetext={valueText(reading.hue, reading.amount)}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        if (disabled || event.button !== 0) return;
        const at = localPoint(event.currentTarget, event);
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.focus();
        drag.current = { x: at.x, y: at.y, point: [shown[0], shown[1]] };
        setActive(true);
        onBegin();
      }}
      onPointerMove={(event) => {
        const current = drag.current;
        if (!current) return;
        const at = localPoint(event.currentTarget, event);
        // Movement since the last event, so pressing or letting go of Shift mid-drag only changes
        // the speed from then on.
        const next = moveWheel(
          current.point,
          at.x - current.x,
          at.y - current.y,
          radius,
          event.shiftKey,
        );
        drag.current = { x: at.x, y: at.y, point: next };
        setShown(next);
        onPreview(next);
      }}
      onPointerUp={() => {
        const current = drag.current;
        drag.current = null;
        setActive(false);
        if (current) onCommit(current.point);
      }}
      onPointerCancel={() => {
        drag.current = null;
        setActive(false);
        setShown(value);
        onCancel();
      }}
      onDoubleClick={() => {
        if (!disabled) commitNow([0, 0]);
      }}
    />
  );
}

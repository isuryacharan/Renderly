// The properties the graph editor and the curve lane show for a clip (S5.3): every key list on
// its components, with how its values read (pixels, percent, degrees). Pure.

import { axisOf, FLICKS_PER_SECOND, ITEM_COMPONENTS, type Clip, type Key } from "@renderly/core";
import { t } from "../i18n";

export interface GraphProperty {
  /** `component|effect|field`: stable while the clip keeps the key list. */
  id: string;
  component: string;
  effect?: string;
  /** The key list's name: "opacity", "position", "position.x". */
  field: string;
  label: string;
  keys: Key[];
  /** Values per key: 1, or 2 for a pair keyed as one list. */
  dims: number;
  /** Display units per stored unit, per element (pixels per share of the frame, percent). */
  scale: number[];
  unit: string;
  /** The unit of its speed, when it is not `unit` a second (a time remap's is ×). */
  speedUnit?: string;
  /** The stored values a key may take. */
  limits?: readonly [number, number];
}

type Component = { type: string; id?: unknown; keys?: Record<string, Key[]> };

/** How a transform field reads: its label, units per element and unit. */
function transformField(
  field: string,
  size: { width: number; height: number },
): { label: string; scale: number[]; unit: string } | null {
  const axis = axisOf(field);
  const pair = axis?.pair ?? field;
  const pick = (both: number[]) => (axis ? [both[axis.index] as number] : both);
  switch (pair) {
    case "position":
      return {
        label: axis
          ? axis.index === 0
            ? t("inspector.positionX")
            : t("inspector.positionY")
          : t("graph.position"),
        scale: pick([size.width, size.height]),
        unit: "px",
      };
    case "scale":
      return {
        label: axis
          ? axis.index === 0
            ? t("inspector.scaleX")
            : t("inspector.scaleY")
          : t("inspector.scale"),
        scale: pick([100, 100]),
        unit: "%",
      };
    case "anchor":
      return {
        label: axis
          ? axis.index === 0
            ? t("inspector.anchorX")
            : t("inspector.anchorY")
          : t("graph.anchor"),
        scale: pick([100, 100]),
        unit: "%",
      };
    case "rotation":
      return { label: t("inspector.rotation"), scale: [1], unit: "°" };
    case "opacity":
      return { label: t("inspector.opacity"), scale: [100], unit: "%" };
    default:
      return null;
  }
}

/** Components placed like a transform: a clip's own, and a camera's viewfinder (S7.4). */
const placed = (type: string) => type === "transform" || type === "camera";

/** The graph's property of a time remap (S9.6). */
export const REMAP_PROPERTY = "remap||time";

/** A property's id. */
export const propertyId = (component: string, effect: string | undefined, field: string) =>
  `${component}|${effect ?? ""}|${field}`;

/** Every key list of a clip, transform first, in the order its components hold them. */
const TRANSFORM_ORDER = ["position", "scale", "rotation", "anchor", "opacity"];

export function graphProperties(
  clip: Clip,
  size: { width: number; height: number },
  /** How long the clip's source is, in flicks (a time remap's values end there). */
  sourceLength = Infinity,
): GraphProperty[] {
  const out: GraphProperty[] = [];
  const components = [...(clip.components as readonly Component[])].sort(
    (a, b) => Number(b.type === "transform") - Number(a.type === "transform"),
  );
  for (const c of components) {
    if (!c.keys) continue;
    const effect =
      (ITEM_COMPONENTS as readonly string[]).includes(c.type) && typeof c.id === "string"
        ? c.id
        : undefined;
    // Transform fields in the inspector's order (a pair's axes where the pair sits).
    const rank = (field: string) => {
      const i = TRANSFORM_ORDER.indexOf(axisOf(field)?.pair ?? field);
      return i < 0 ? TRANSFORM_ORDER.length : i;
    };
    const entries = Object.entries(c.keys);
    if (placed(c.type)) entries.sort(([a], [b]) => rank(a) - rank(b) || (a < b ? -1 : 1));
    for (const [field, keys] of entries) {
      // A ducked clip's volume from before (S8.3) is kept, not shown.
      if (keys.length === 0 || field === "unducked") continue;
      if (c.type === "remap") {
        // Source time in seconds; its speed is how fast the source plays.
        out.unshift({
          id: REMAP_PROPERTY,
          component: c.type,
          field,
          label: t("graph.sourceTime"),
          keys,
          dims: 1,
          scale: [1 / FLICKS_PER_SECOND],
          unit: "s",
          speedUnit: "×",
          limits: [0, Math.max(0, sourceLength - 1)],
        });
        continue;
      }
      const dims = Array.isArray(keys[0]?.v) ? (keys[0]?.v as number[]).length : 1;
      const known = placed(c.type) ? transformField(field, size) : null;
      out.push({
        id: propertyId(c.type, effect, field),
        component: c.type,
        ...(effect === undefined ? {} : { effect }),
        field,
        label: known?.label ?? `${c.type} · ${field}`,
        keys,
        dims,
        scale: known?.scale ?? Array.from({ length: dims }, () => 1),
        unit: known?.unit ?? "",
      });
    }
  }
  return out;
}

/** The property `id` among a clip's, else its first (null when it has none). */
export function chosenProperty(
  properties: readonly GraphProperty[],
  id: string | null,
): GraphProperty | null {
  return properties.find((p) => p.id === id) ?? properties[0] ?? null;
}

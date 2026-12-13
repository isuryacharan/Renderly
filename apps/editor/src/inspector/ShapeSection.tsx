// The inspector's Shape tab (S10.3): the shape's parts as a tree, and the fields of the one
// chosen. A part's field is a field of the clip's `shape` component by its path
// ("nodes.<id>.size"), so the rows key, link and drag like any other property's; adding, moving
// and removing parts are the shape commands. Each is one undo step.

import {
  shapeAt,
  shapePath,
  shapeRows,
  ShapeNode,
  type Clip,
  type Gesture,
  type ProjectStore,
  type ShapeNodeKind,
  type ShapePaintNode,
} from "@renderly/core";
import {
  IconButton,
  Icon,
  MenuButton,
  PropertyChoice,
  PropertyRow,
  PropertySection,
} from "@renderly/ui/react";
import { useId, useRef, useState, type CSSProperties } from "react";
import { addPartId } from "../actions/shape-actions";
import { actionItem, useActions } from "../actions/react";
import { t, type MessageKey } from "../i18n";
import { shownClip } from "../links/properties";
import { ADDED_KINDS, NODE_ICONS, nodeName, shapeOf } from "../shapes/shape";
import { useComponentEditor, type Fields } from "./Inspector";
import { GradientEditor } from "./ParamEditors";
import { ChoiceRow, ColourRow } from "./TextSection";

type Editor = ReturnType<typeof useComponentEditor<Fields>>;

export function ShapeSection({
  store,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  clips: Clip[];
  readOnly: boolean;
}) {
  const clip = clips[0];
  if (clips.length !== 1 || !clip)
    return <p className="inspector__note text-small">{t("shape.many")}</p>;
  // Keyed by the clip, so choosing a part in one shape chooses nothing in the next.
  return <ShapeEditor key={clip.id} store={store} clip={clip} readOnly={readOnly} />;
}

function ShapeEditor({
  store,
  clip,
  readOnly,
}: {
  store: ProjectStore;
  clip: Clip;
  readOnly: boolean;
}) {
  const actions = useActions();
  const editor = useComponentEditor<Fields>(store, [clip], "shape", [], readOnly);
  const [wanted, setWanted] = useState<string | null>(null);
  const stored = shapeOf(clip);
  const sequence = store.project.sequences.find((s) =>
    s.tracks.some((track) => track.clips.some((c) => c.id === clip.id)),
  );
  // The values on screen: keys and expressions at the playhead (the editor above follows it).
  const driven = shapeOf(shownClip(sequence, clip));
  if (!stored || !driven) return null;
  const local = actions.ctx.view.get().playhead - clip.start;
  const shown = shapeAt(driven, local);
  const rows = shapeRows(shown);
  const row = rows.find((r) => r.id === wanted) ?? rows[0];
  const command = (type: string, payload: Record<string, unknown>) =>
    editor.report(store.dispatch({ type, payload: { clip: clip.id, ...payload } } as never));

  const siblings = rows.filter((r) => r.parent === (row?.parent ?? null));
  // The group next to the chosen part, under it or else over it, and the end it goes in at.
  const below = row && siblings[row.index + 1];
  const above = row && siblings[row.index - 1];
  const into =
    below?.node.kind === "group"
      ? { parent: below.id, index: 0 }
      : above?.node.kind === "group"
        ? { parent: above.id, index: above.node.children.length }
        : null;
  const outer = row?.parent ? rows.find((r) => r.id === row.parent) : undefined;
  const name = row ? nodeName(row.node) : "";

  return (
    <>
      <PropertySection title={t("shape.parts")}>
        {rows.length === 0 && <p className="inspector__note text-small">{t("shape.empty")}</p>}
        <ul className="inspector__shape-tree" aria-label={t("shape.parts")}>
          {rows.map(({ id, node, depth }) => (
            <li
              key={id}
              className="inspector__effect-header"
              style={{ "--depth": Math.min(depth, 6) } as CSSProperties}
            >
              <button
                type="button"
                className="r-button r-button--sm r-button--ghost inspector__mask-choose"
                aria-pressed={row?.id === id}
                onClick={() => setWanted(id)}
              >
                <Icon name={NODE_ICONS[node.kind]} />
                <span>{nodeName(node)}</span>
              </button>
              <IconButton
                icon={node.enabled ? "visible" : "hidden"}
                label={t(node.enabled ? "shape.part.hide" : "shape.part.show", {
                  name: nodeName(node),
                })}
                size="sm"
                disabled={readOnly}
                onClick={() => editor.setNow(shapePath(id, "enabled"), !node.enabled)}
              />
            </li>
          ))}
        </ul>
        <div className="inspector__toggles">
          <MenuButton
            label={
              <>
                <Icon name="add" />
                {t("shape.part.add")}
              </>
            }
            aria-label={t("shape.part.addMenu")}
            className="r-button r-button--sm"
            disabled={readOnly || !actions.isEnabled(addPartId("fill"))}
            items={ADDED_KINDS.map((kind) =>
              actionItem(actions, addPartId(kind), { near: row?.id, onAdded: setWanted }),
            )}
          />
          {row && (
            <>
              <IconButton
                icon="chevron-up"
                label={t("shape.part.up", { name })}
                size="sm"
                disabled={readOnly || row.index === 0}
                onClick={() =>
                  command("shape.moveNode", {
                    node: row.id,
                    parent: row.parent,
                    index: row.index - 1,
                  })
                }
              />
              <IconButton
                icon="chevron-down"
                label={t("shape.part.down", { name })}
                size="sm"
                disabled={readOnly || row.index === siblings.length - 1}
                onClick={() =>
                  command("shape.moveNode", {
                    node: row.id,
                    parent: row.parent,
                    index: row.index + 1,
                  })
                }
              />
              <IconButton
                icon="group-in"
                label={t("shape.part.in", { name })}
                size="sm"
                disabled={readOnly || !into}
                onClick={() => into && command("shape.moveNode", { node: row.id, ...into })}
              />
              <IconButton
                icon="group-out"
                label={t("shape.part.out", { name })}
                size="sm"
                disabled={readOnly || !outer}
                onClick={() =>
                  outer &&
                  command("shape.moveNode", {
                    node: row.id,
                    parent: outer.parent,
                    index: outer.index,
                  })
                }
              />
              <IconButton
                icon="delete"
                label={t("shape.part.remove", { name })}
                size="sm"
                disabled={readOnly}
                onClick={() => command("shape.removeNode", { node: row.id })}
              />
            </>
          )}
        </div>
      </PropertySection>
      {row && (
        <NodeSection
          key={row.id}
          editor={editor}
          store={store}
          id={row.id}
          node={row.node}
          readOnly={readOnly}
        />
      )}
    </>
  );
}

/** Names of rows: this area's messages that take no values. */
type LabelKey = Exclude<
  Extract<MessageKey, `shape.${string}`>,
  `shape.part.${string}` | "shape.vertices"
>;

/** One number of a node as a property row; `index` is an element of a pair. */
interface NumberField {
  field: string;
  index?: 0 | 1;
  label: LabelKey;
  min: number;
  max: number;
  step?: number;
  display?: number;
  precision?: number;
  unit?: string;
}

const length = (field: string, label: LabelKey, max = 2000): NumberField => ({
  field,
  label,
  min: 0,
  max,
  step: 1,
  precision: 1,
});
const place = (field: string, x: LabelKey, y: LabelKey): NumberField[] =>
  ([x, y] as const).map((label, i) => ({
    field,
    index: i as 0 | 1,
    label,
    min: -2000,
    max: 2000,
    step: 1,
    precision: 1,
  }));
const angle = (field: string, label: LabelKey, limit = 360): NumberField => ({
  field,
  label,
  min: -limit,
  max: limit,
  step: 0.1,
  precision: 1,
  unit: "°",
});
const share = (field: string, label: LabelKey, min = 0, max = 1): NumberField => ({
  field,
  label,
  min,
  max,
  step: 0.01,
  display: 100,
  unit: "%",
});
const size = (): NumberField[] =>
  (["shape.width", "shape.height"] as const).map((label, i) => ({
    ...length("size", label),
    index: i as 0 | 1,
  }));
const position = () => place("position", "shape.positionX", "shape.positionY");

/** A node kind's numbers, in order (a polygon has fewer, a paint's depend on its kind). */
function numbersOf(node: ShapeNode): NumberField[] {
  switch (node.kind) {
    case "group":
      return [
        ...position(),
        ...place("anchor", "shape.anchorX", "shape.anchorY"),
        ...(["shape.scaleX", "shape.scaleY"] as const).map((label, i) => ({
          ...share("scale", label, -4, 4),
          index: i as 0 | 1,
        })),
        angle("rotation", "shape.rotation"),
        angle("skew", "shape.skew", 89),
        angle("skewAxis", "shape.skewAxis"),
        share("opacity", "shape.opacity"),
      ];
    case "rectangle":
      return [...position(), ...size(), length("radius", "shape.radius", 1000)];
    case "ellipse":
      return [...position(), ...size()];
    case "polystar": {
      const star = node.shape === "star";
      return [
        ...position(),
        { field: "points", label: "shape.points", min: 3, max: 40, step: 1 },
        angle("rotation", "shape.rotation"),
        length("outerRadius", star ? "shape.outerRadius" : "shape.sides.radius", 1000),
        ...(star ? [length("innerRadius", "shape.innerRadius", 1000)] : []),
        share("outerRoundness", star ? "shape.outerRoundness" : "shape.sides.roundness", -5, 5),
        ...(star ? [share("innerRoundness", "shape.innerRoundness", -5, 5)] : []),
      ];
    }
    case "path":
      return [];
    case "fill":
      return [share("opacity", "shape.opacity")];
    case "stroke":
      return [length("width", "shape.strokeWidth", 200), share("opacity", "shape.opacity")];
  }
}

const defaultsOf = (kind: ShapeNodeKind) => ShapeNode.parse({ kind }) as Record<string, unknown>;

function NodeSection({
  editor,
  store,
  id,
  node,
  readOnly,
}: {
  editor: Editor;
  store: ProjectStore;
  id: string;
  node: ShapeNode;
  readOnly: boolean;
}) {
  const nameId = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const defaults = defaultsOf(node.kind);
  const path = (field: string) => shapePath(id, field);
  const set = (field: string, value: unknown) => editor.setNow(path(field), value);
  const value = (from: unknown, { field, index }: NumberField) => {
    const held = (from as Record<string, unknown>)[field];
    return Number(index === undefined ? held : (held as number[])[index]);
  };
  const number = (f: NumberField) => {
    const { field, index, label, ...row } = f;
    return (
      <PropertyRow
        key={`${field}.${index ?? ""}`}
        label={t(label)}
        {...row}
        value={value(node, f)}
        defaultValue={value(defaults, f)}
        keyframe={editor.keyframe([path(field)])}
        {...editor.handlers(path(field), index)}
      />
    );
  };
  const commitName = () => {
    const next = (draft ?? "").trim().slice(0, 128);
    setDraft(null);
    // An emptied name goes back to what the part is.
    if (draft !== null && next !== node.name) set("name", next);
  };
  const numbers = numbersOf(node);
  return (
    <PropertySection
      title={nodeName(node)}
      keyframe={
        numbers.length > 0
          ? editor.keyframe([...new Set(numbers.map((f) => path(f.field)))])
          : undefined
      }
    >
      <PropertyChoice label={t("shape.part.name")} id={nameId}>
        <div className={`r-field r-field--sm${readOnly ? " r-field--disabled" : ""}`}>
          <input
            id={nameId}
            type="text"
            maxLength={128}
            value={draft ?? node.name}
            placeholder={nodeName({ ...node, name: "" })}
            disabled={readOnly}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commitName}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setDraft(null);
              }
              if (event.key === "Enter") commitName();
            }}
          />
        </div>
      </PropertyChoice>
      {node.kind === "polystar" && (
        <Segments
          label={t("shape.star")}
          value={node.shape}
          options={[
            ["star", t("shape.kind.star")],
            ["polygon", t("shape.kind.polygon")],
          ]}
          onChange={(next) => set("shape", next)}
          readOnly={readOnly}
        />
      )}
      {node.kind === "path" && (
        <>
          <p className="inspector__note text-small">
            {t("shape.vertices", { count: node.vertices.length })}
          </p>
          <Segments
            label={t("shape.ends")}
            value={node.closed ? "closed" : "open"}
            options={[
              ["open", t("shape.ends.open")],
              ["closed", t("shape.ends.closed")],
            ]}
            onChange={(next) => set("closed", next === "closed")}
            readOnly={readOnly}
          />
        </>
      )}
      {(node.kind === "fill" || node.kind === "stroke") && (
        <PaintRows
          editor={editor}
          store={store}
          id={id}
          node={node}
          number={number}
          readOnly={readOnly}
        />
      )}
      {numbers.map(number)}
      {node.kind === "fill" && (
        <Segments
          label={t("shape.rule")}
          value={node.rule}
          options={[
            ["nonzero", t("shape.rule.nonzero")],
            ["evenodd", t("shape.rule.evenodd")],
          ]}
          onChange={(next) => set("rule", next)}
          readOnly={readOnly}
        />
      )}
      {node.kind === "stroke" && (
        <>
          <ChoiceRow
            label={t("shape.cap")}
            value={node.cap}
            options={(["butt", "round", "square"] as const).map((cap) => ({
              value: cap,
              label: t(`shape.cap.${cap}`),
            }))}
            onChange={(next) => set("cap", next)}
            readOnly={readOnly}
          />
          <ChoiceRow
            label={t("shape.join")}
            value={node.join}
            options={(["miter", "round", "bevel"] as const).map((join) => ({
              value: join,
              label: t(`shape.join.${join}`),
            }))}
            onChange={(next) => set("join", next)}
            readOnly={readOnly}
          />
          {node.join === "miter" &&
            number({ field: "miterLimit", label: "shape.miterLimit", min: 1, max: 20, step: 0.1 })}
          <Segments
            label={t("shape.dashes")}
            value={node.dashes.length > 0 ? "dashed" : "solid"}
            options={[
              ["solid", t("shape.dashes.solid")],
              ["dashed", t("shape.dashes.dashed")],
            ]}
            onChange={(next) => set("dashes", next === "dashed" ? [40, 24] : [])}
            readOnly={readOnly}
          />
          {node.dashes.map((dash, i) => (
            <PropertyRow
              key={i}
              label={t(i % 2 === 0 ? "shape.dash" : "shape.gap")}
              min={0}
              max={400}
              step={1}
              precision={1}
              value={dash}
              defaultValue={i % 2 === 0 ? 40 : 24}
              {...editor.handlers(path(`dashes.${i}`))}
            />
          ))}
          {node.dashes.length > 0 &&
            number({
              field: "dashOffset",
              label: "shape.dashOffset",
              min: -2000,
              max: 2000,
              step: 1,
              precision: 1,
            })}
        </>
      )}
    </PropertySection>
  );
}

/** What a fill or a stroke is painted with: a colour, or a gradient and where it runs. */
function PaintRows({
  editor,
  store,
  id,
  node,
  number,
  readOnly,
}: {
  editor: Editor;
  store: ProjectStore;
  id: string;
  node: ShapePaintNode;
  number: (field: NumberField) => React.ReactNode;
  readOnly: boolean;
}) {
  const gesture = useRef<Gesture | null>(null);
  const path = (field: string) => shapePath(id, field);
  const stops = (next: unknown) => ({
    clips: editor.ids,
    component: "shape",
    field: path("stops"),
    value: next,
  });
  return (
    <>
      <Segments
        label={t("shape.paint")}
        value={node.paint}
        options={(["solid", "linear", "radial"] as const).map((kind) => [
          kind,
          t(`shape.paint.${kind}`),
        ])}
        onChange={(next) => editor.setNow(path("paint"), next)}
        readOnly={readOnly}
      />
      {node.paint === "solid" ? (
        <ColourRow
          label={t("shape.colour")}
          value={node.color}
          onChange={(hex) => editor.setNow(path("color"), hex)}
          keyframe={editor.keyframe([path("color")])}
          readOnly={readOnly}
        />
      ) : (
        <>
          <GradientEditor
            label={t("shape.gradient")}
            id={`inspector-shape-gradient-${id}`}
            stops={node.stops}
            defaultStops={[
              { at: 0, color: "#ffffff" },
              { at: 1, color: "#808080" },
            ]}
            readOnly={readOnly}
            gesture={{
              begin: () => {
                try {
                  gesture.current = store.beginGesture(
                    "inspector:shape.stops",
                    "component.setMany",
                  );
                } catch (error) {
                  editor.report({ ok: false, error: { message: String(error) } });
                }
              },
              preview: (next) => void gesture.current?.preview(stops(next)),
              commit: (next) => {
                const running = gesture.current;
                gesture.current = null;
                editor.report(
                  running
                    ? running.commit(stops(next))
                    : store.dispatch({ type: "component.setMany", payload: stops(next) }),
                );
              },
              cancel: () => {
                gesture.current?.cancel();
                gesture.current = null;
              },
            }}
          />
          {place("start", "shape.startX", "shape.startY").map(number)}
          {place("end", "shape.endX", "shape.endY").map(number)}
          {node.paint === "radial" && (
            <>
              {number(share("highlight", "shape.highlight", -1, 1))}
              {number(angle("highlightAngle", "shape.highlightAngle"))}
            </>
          )}
        </>
      )}
    </>
  );
}

function Segments<T extends string>({
  label,
  value,
  options,
  onChange,
  readOnly,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
  readOnly: boolean;
}) {
  return (
    <PropertyChoice label={label}>
      <div className="r-segmented r-segmented--sm" role="group" aria-label={label}>
        {options.map(([option, text]) => (
          <button
            key={option}
            type="button"
            aria-pressed={value === option}
            disabled={readOnly}
            onClick={() => option !== value && onChange(option)}
          >
            {text}
          </button>
        ))}
      </div>
    </PropertyChoice>
  );
}

// The graph editor's actions (S5.3): show it, choose the value or speed graph, show curves on
// clips, and key a pair's X and Y separately (or together again) on the selected clips.

import { hasCurvedPath, isSeparated, type Clip, type Key } from "@renderly/core";
import type { IconName } from "@renderly/ui/react";
import { graphState } from "../graph/state";
import type { Action, ActionContext } from "./registry";

/** Selected clips on picture tracks the person can edit (video and text). */
function pictureSelection(ctx: ActionContext): Clip[] {
  const selected = new Set(ctx.view.get().selection);
  const sequence =
    ctx.store.project.sequences.find((s) => s.id === ctx.view.get().sequence) ??
    ctx.store.project.sequences[0];
  return (
    sequence?.tracks
      .filter((track) => track.kind !== "audio" && !track.locked)
      .flatMap((track) => track.clips)
      .filter((clip) => selected.has(clip.id)) ?? []
  );
}

const transformOf = (clip: Clip) =>
  (clip.components.find((c) => (c as { type: string }).type === "transform") ?? {}) as {
    separated?: string[];
    autoOrient?: boolean;
    keys?: Record<string, Key[]>;
  };

/** Selected picture clips whose position is keyed as a pair at two or more times (S5.4). */
const pathClips = (ctx: ActionContext): Clip[] =>
  pictureSelection(ctx).filter((clip) => {
    const transform = transformOf(clip);
    return !isSeparated(transform, "position") && (transform.keys?.["position"]?.length ?? 0) > 1;
  });

const shapePath = (shape: "smooth" | "straight", label: string, icon: IconName): Action => ({
  id: shape === "smooth" ? "keyframes.smoothPath" : "keyframes.straightPath",
  label,
  group: "Edit",
  icon,
  enabled: (ctx) =>
    !ctx.readOnly &&
    (shape === "smooth"
      ? pathClips(ctx).length > 0
      : pathClips(ctx).some((clip) => hasCurvedPath(transformOf(clip).keys?.["position"] ?? []))),
  run: (ctx) => {
    const clips = pathClips(ctx).map((c) => c.id);
    if (clips.length === 0) return;
    const result = ctx.store.dispatch({
      type: "keyframe.path",
      payload: { clips, component: "transform", field: "position", shape },
    });
    if (!result.ok) ctx.notify?.(result.error.message, "danger");
  },
});

/** Whether every selected picture clip keys `pair` per axis. */
export const pairSeparated = (ctx: ActionContext, pair: string): boolean => {
  const clips = pictureSelection(ctx);
  return clips.length > 0 && clips.every((clip) => isSeparated(transformOf(clip), pair));
};

/** A selected clip's pair follows a curved motion path, so it cannot be separated (S5.4). */
const onCurvedPath = (ctx: ActionContext, pair: string) =>
  pictureSelection(ctx).some((clip) => hasCurvedPath(transformOf(clip).keys?.[pair] ?? []));

const separation = (pair: "position" | "scale" | "anchor", label: string): Action => ({
  id: `keyframes.separate${pair[0]?.toUpperCase()}${pair.slice(1)}`,
  label,
  group: "Edit",
  icon: "separate",
  enabled: (ctx) => !ctx.readOnly && pictureSelection(ctx).length > 0 && !onCurvedPath(ctx, pair),
  reason: (ctx) =>
    onCurvedPath(ctx, pair) ? "Its motion path is curved: make the path straight first" : null,
  pressed: (ctx) => pairSeparated(ctx, pair),
  run: (ctx) => {
    const clips = pictureSelection(ctx).map((c) => c.id);
    if (clips.length === 0) return;
    const result = ctx.store.dispatch({
      type: "keyframe.separate",
      payload: {
        clips,
        component: "transform",
        field: pair,
        separated: !pairSeparated(ctx, pair),
      },
    });
    if (!result.ok) ctx.notify?.(result.error.message, "danger");
  },
});

export const GRAPH_ACTIONS: readonly Action[] = [
  {
    id: "graph.toggle",
    label: "Graph editor",
    group: "Layout",
    icon: "graph-editor",
    keys: ["Shift+G"],
    pressed: () => graphState.get().open,
    run: () => graphState.set({ open: !graphState.get().open }),
  },
  {
    id: "graph.valueGraph",
    label: "Value graph",
    group: "Layout",
    icon: "value-graph",
    pressed: () => graphState.get().mode === "value",
    run: () => graphState.set({ mode: "value", open: true }),
  },
  {
    id: "graph.speedGraph",
    label: "Speed graph",
    group: "Layout",
    icon: "speed-graph",
    pressed: () => graphState.get().mode === "speed",
    run: () => graphState.set({ mode: "speed", open: true }),
  },
  {
    id: "graph.lane",
    label: "Show the animation curve on selected clips",
    group: "Timeline",
    icon: "curve-lane",
    pressed: () => graphState.get().lane,
    run: (ctx) => {
      graphState.set({ lane: !graphState.get().lane });
      ctx.timeline?.invalidate();
    },
  },
  shapePath("smooth", "Make the motion path smooth", "smooth-path"),
  shapePath("straight", "Make the motion path straight", "straight-path"),
  {
    id: "transform.autoOrient",
    label: "Orient along the motion path",
    group: "Edit",
    icon: "auto-orient",
    enabled: (ctx) => !ctx.readOnly && pictureSelection(ctx).length > 0,
    pressed: (ctx) => {
      const clips = pictureSelection(ctx);
      return clips.length > 0 && clips.every((clip) => transformOf(clip).autoOrient === true);
    },
    run: (ctx) => {
      const clips = pictureSelection(ctx);
      if (clips.length === 0) return;
      const on = !clips.every((clip) => transformOf(clip).autoOrient === true);
      const result = ctx.store.dispatch({
        type: "transform.autoOrient",
        payload: { clips: clips.map((c) => c.id), on },
      });
      if (!result.ok) ctx.notify?.(result.error.message, "danger");
    },
  },
  separation("position", "Key position X and Y separately"),
  separation("scale", "Key scale X and Y separately"),
  separation("anchor", "Key anchor X and Y separately"),
];

// Layout tools (S5.5): align and distribute the selected clips in the picture, rulers and guides
// over it, and clip markers. Each edit is one command, so one undo step.
//
// Align and distribute work on the selected clips that have a place in the picture (pictures,
// texts and stickers; not sound, adjustment layers or captions), at the playhead: to each other
// when two or more are selected (three for spacing), else to the frame, or always to the frame
// while "Align to the frame" is on.

import {
  clipEnd,
  clipMarkerTimes,
  createId,
  flicksPerFrame,
  isCaptionTrack,
  type AlignEdge,
  type Sequence,
} from "@renderly/core";
import type { IconName } from "@renderly/ui/react";
import { elsewhere } from "../viewer/elsewhere";
import type { Action, ActionContext } from "./registry";

function sequenceOf(ctx: ActionContext): Sequence | undefined {
  const id = ctx.view.get().sequence;
  const project = ctx.store.project;
  return project.sequences.find((s) => s.id === id) ?? project.sequences[0];
}

/** The selected clips with a place in the picture, in track order. */
export function pictureSelection(ctx: ActionContext): string[] {
  const sequence = sequenceOf(ctx);
  if (!sequence || elsewhere(ctx.view)) return [];
  const selected = new Set(ctx.view.get().selection);
  const out: string[] = [];
  for (const track of sequence.tracks) {
    if (track.kind === "audio" || track.kind === "effect" || isCaptionTrack(track)) continue;
    for (const clip of track.clips) if (selected.has(clip.id)) out.push(clip.id);
  }
  return out;
}

const canEdit = (ctx: ActionContext) => !ctx.readOnly && !elsewhere(ctx.view);

function layoutCommand(
  ctx: ActionContext,
  type: "layout.align" | "layout.distribute",
  fields: Record<string, unknown>,
  toSelection: (count: number) => boolean,
): void {
  const sequence = sequenceOf(ctx);
  const clips = pictureSelection(ctx);
  if (!sequence || clips.length === 0) return;
  const shares = ctx.layoutTools?.shares(clips) ?? {};
  const to = !ctx.layoutTools?.toFrame && toSelection(clips.length) ? "selection" : "frame";
  const result = ctx.store.dispatch({
    type,
    payload: {
      sequence: sequence.id,
      clips,
      ...fields,
      to,
      time: ctx.view.get().playhead,
      ...(Object.keys(shares).length ? { shares } : {}),
    },
  });
  if (!result.ok) ctx.notify?.(result.error.message);
}

const ALIGN: [AlignEdge, string, IconName, string][] = [
  ["left", "Align left edges", "align-left", "layout.alignLeft"],
  ["centerX", "Align centres across", "align-centre-x", "layout.alignCentreX"],
  ["right", "Align right edges", "align-right", "layout.alignRight"],
  ["top", "Align top edges", "align-top", "layout.alignTop"],
  ["centerY", "Align centres down", "align-centre-y", "layout.alignCentreY"],
  ["bottom", "Align bottom edges", "align-bottom", "layout.alignBottom"],
];

/** The ids of the align actions, in menu order. */
export const ALIGN_ACTIONS = ALIGN.map(([, , , id]) => id);

/** Selected clips under the playhead (on its frame), for clip markers. */
function clipsAtPlayhead(ctx: ActionContext): { clip: string; time: number }[] {
  const sequence = sequenceOf(ctx);
  if (!sequence) return [];
  const frame = flicksPerFrame(sequence.fps);
  const time = Math.round(ctx.view.get().playhead / frame) * frame;
  const selected = new Set(ctx.view.get().selection);
  const out: { clip: string; time: number }[] = [];
  for (const track of sequence.tracks)
    for (const clip of track.clips)
      if (selected.has(clip.id) && clip.start <= time && time < clipEnd(clip))
        out.push({ clip: clip.id, time });
  return out;
}

/** Markers of the selected clips on the playhead's frame. */
function markersAtPlayhead(ctx: ActionContext): { clip: string; ids: string[] }[] {
  const sequence = sequenceOf(ctx);
  if (!sequence) return [];
  const half = flicksPerFrame(sequence.fps) / 2;
  const playhead = ctx.view.get().playhead;
  const selected = new Set(ctx.view.get().selection);
  const out: { clip: string; ids: string[] }[] = [];
  for (const track of sequence.tracks)
    for (const clip of track.clips) {
      if (!selected.has(clip.id)) continue;
      const ids = clipMarkerTimes(clip)
        .filter((m) => Math.abs(m.time - playhead) < half)
        .map((m) => m.marker.id);
      if (ids.length) out.push({ clip: clip.id, ids });
    }
  return out;
}

export const LAYOUT_TOOL_ACTIONS: Action[] = [
  ...ALIGN.map(([edge, label, icon, id]): Action => ({
    id,
    label,
    group: "Viewer",
    icon,
    enabled: (ctx) => canEdit(ctx) && pictureSelection(ctx).length > 0,
    reason: (ctx) =>
      pictureSelection(ctx).length === 0 ? "Select a picture, text or sticker clip" : null,
    run: (ctx) => layoutCommand(ctx, "layout.align", { edge }, (n) => n >= 2),
  })),
  ...(
    [
      ["x", "Space evenly across", "distribute-x", "layout.distributeX"],
      ["y", "Space evenly down", "distribute-y", "layout.distributeY"],
    ] as const
  ).map(([axis, label, icon, id]): Action => ({
    id,
    label,
    group: "Viewer",
    icon,
    enabled: (ctx) => canEdit(ctx) && pictureSelection(ctx).length >= 2,
    reason: (ctx) =>
      pictureSelection(ctx).length < 2 ? "Select two or more picture, text or sticker clips" : null,
    // Three or more space between the outer two; two spread over the frame.
    run: (ctx) => layoutCommand(ctx, "layout.distribute", { axis }, (n) => n >= 3),
  })),
  {
    id: "layout.alignToFrame",
    label: "Align to the frame",
    group: "Viewer",
    enabled: (ctx) => ctx.layoutTools != null,
    pressed: (ctx) => ctx.layoutTools?.toFrame ?? false,
    run: (ctx) => ctx.layoutTools?.setToFrame(!ctx.layoutTools.toFrame),
  },
  {
    id: "viewer.rulers",
    label: "Show rulers and guides",
    group: "Viewer",
    icon: "rulers",
    keys: ["Alt+Shift+R"],
    enabled: (ctx) => ctx.layoutTools != null,
    pressed: (ctx) => ctx.layoutTools?.rulers ?? false,
    run: (ctx) => ctx.layoutTools?.setRulers(!ctx.layoutTools.rulers),
  },
  {
    id: "viewer.clearGuides",
    label: "Remove all guides",
    group: "Viewer",
    enabled: (ctx) => !ctx.readOnly && (sequenceOf(ctx)?.guides.length ?? 0) > 0,
    run: (ctx) => {
      const sequence = sequenceOf(ctx);
      if (!sequence?.guides.length) return;
      const result = ctx.store.dispatch({
        type: "guide.remove",
        payload: { sequence: sequence.id, ids: sequence.guides.map((g) => g.id) },
      });
      if (!result.ok) ctx.notify?.(result.error.message);
    },
  },
  {
    id: "timeline.addClipMarker",
    label: "Add a clip marker",
    group: "Timeline",
    icon: "clip-marker",
    keys: ["Alt+Shift+M"],
    enabled: (ctx) => !ctx.readOnly && clipsAtPlayhead(ctx).length > 0,
    reason: (ctx) =>
      clipsAtPlayhead(ctx).length === 0 ? "Select a clip under the playhead" : null,
    run: (ctx) => {
      const targets = clipsAtPlayhead(ctx);
      if (!targets.length) return;
      let error: string | null = null;
      ctx.store.transaction("Add clip marker", () => {
        for (const { clip, time } of targets) {
          const result = ctx.store.dispatch({
            type: "clipMarker.add",
            payload: { clip, id: createId(), time },
          });
          if (!result.ok) return ((error = result.error.message), false);
        }
        return true;
      });
      if (error) ctx.notify?.(error);
    },
  },
  {
    id: "timeline.removeClipMarker",
    label: "Remove clip markers at the playhead",
    group: "Timeline",
    enabled: (ctx) => !ctx.readOnly && markersAtPlayhead(ctx).length > 0,
    run: (ctx) => {
      const targets = markersAtPlayhead(ctx);
      if (!targets.length) return;
      let error: string | null = null;
      ctx.store.transaction("Remove clip markers", () => {
        for (const { clip, ids } of targets) {
          const result = ctx.store.dispatch({ type: "clipMarker.remove", payload: { clip, ids } });
          if (!result.ok) return ((error = result.error.message), false);
        }
        return true;
      });
      if (error) ctx.notify?.(error);
    },
  },
];

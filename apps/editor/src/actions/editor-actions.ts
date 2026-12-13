// Every editor action and its default keys. Buttons and menus show these labels and shortcuts;
// the shortcuts list (?) shows this whole table.

import {
  imageOf,
  isStill,
  canMatte,
  createId,
  cutPoints,
  newMaskId,
  referenceRole,
  evaluateSequence,
  flicksPerFrame,
  FLICKS_PER_SECOND,
  sequenceDuration,
  valueAt,
  type Clip,
  type Key,
  type Track,
  isRemapped,
  isReversed,
} from "@renderly/core";
import { EDITING_ACTIONS } from "./editing-actions";
import { KEYFRAME_ACTIONS } from "./keyframe-actions";
import { EFFECT_ACTIONS } from "./effect-actions";
import { LAYOUT_ACTIONS } from "./layout-actions";
import { LIBRARY_ACTIONS } from "./library-actions";
import { STORE_ACTIONS } from "./store-actions";
import { ITEM_ACTIONS } from "./item-actions";
import { TRANSITION_ACTIONS } from "./transition-actions";
import { CAPTION_ACTIONS } from "./caption-actions";
import { TEXT_ACTIONS } from "./text-actions";
import { TEXT_EDIT_ACTIONS } from "./text-edit-actions";
import type { Action, ActionContext } from "./registry";
import { t } from "../i18n";

const writable = (ctx: ActionContext) => !ctx.readOnly;
const sequenceOf = (ctx: ActionContext) => {
  const id = ctx.view.get().sequence;
  return ctx.store.project.sequences.find((s) => s.id === id) ?? ctx.store.project.sequences[0];
};
const hasClips = (ctx: ActionContext) =>
  sequenceOf(ctx)?.tracks.some((track) => track.clips.length > 0) ?? false;
const editSelection = (ctx: ActionContext) =>
  writable(ctx) && (ctx.timeline?.canEditSelection ?? false);
const playable = (ctx: ActionContext) => ctx.link !== null && hasClips(ctx);

/** Selected clips on unlocked video tracks: what mirror and rotate change. */
function pictureSelection(ctx: ActionContext): Clip[] {
  const selected = new Set(ctx.view.get().selection);
  return (
    sequenceOf(ctx)
      ?.tracks.filter((track) => track.kind === "video" && !track.locked)
      .flatMap((track) => track.clips)
      .filter((clip) => selected.has(clip.id)) ?? []
  );
}
/** The selected clips that can play backwards (S9.5): video or sound that plays. */
function reversible(ctx: ActionContext): Clip[] {
  const selected = new Set(ctx.view.get().selection);
  return (
    sequenceOf(ctx)
      ?.tracks.filter((track) => !track.locked)
      .flatMap((track) => track.clips)
      .filter(
        (clip) =>
          selected.has(clip.id) &&
          clip.media !== undefined &&
          !imageOf(ctx.store.project, clip) &&
          clip.speed > 0 &&
          !isRemapped(clip),
      ) ?? []
  );
}
const canTransform = (ctx: ActionContext) => writable(ctx) && pictureSelection(ctx).length > 0;

interface TransformFields {
  rotation?: number;
  flipX?: boolean;
  keys?: Record<string, Key[]>;
}
const transformOf = (clip: Clip) =>
  (clip.components.find((c) => (c as { type: string }).type === "transform") ??
    {}) as TransformFields;

/** The video clip a freeze frame comes from: a selected one under the playhead, else the top one. */
function freezeSource(ctx: ActionContext): Clip | null {
  const t = ctx.view.get().playhead;
  const selected = new Set(ctx.view.get().selection);
  const under = (sequenceOf(ctx)?.tracks ?? [])
    .filter((track) => track.kind === "video" && !track.locked && !track.hidden)
    .flatMap((track) =>
      track.clips.filter(
        (clip) =>
          clip.media !== undefined &&
          !isStill(ctx.store.project, clip) &&
          clip.start <= t &&
          t < clip.start + clip.duration,
      ),
    );
  return under.find((clip) => selected.has(clip.id)) ?? under[under.length - 1] ?? null;
}

/** How long a new freeze frame holds. */
const FREEZE_SECONDS = 2;

/** Selected clips in the current sequence, with their tracks. */
function selectedClips(ctx: ActionContext): { clip: Clip; track: Track }[] {
  const selected = new Set(ctx.view.get().selection);
  return (
    sequenceOf(ctx)?.tracks.flatMap((track) =>
      track.clips.filter((clip) => selected.has(clip.id)).map((clip) => ({ clip, track })),
    ) ?? []
  );
}

const isLinked = (clip: Clip) =>
  clip.components.some((c) => (c as { type: string }).type === "link");

/** Selected video clips whose own sound can be detached. */
function detachable(ctx: ActionContext): Clip[] {
  const media = new Map(ctx.store.project.media.map((m) => [m.id, m]));
  return selectedClips(ctx)
    .filter(({ clip, track }) => {
      if (track.kind !== "video" || track.locked || clip.media === undefined) return false;
      const sound = clip.components.find((c) => (c as { type: string }).type === "audio") as
        { enabled?: boolean } | undefined;
      return media.get(clip.media)?.audio !== undefined && sound?.enabled !== false;
    })
    .map(({ clip }) => clip);
}

/** Two selected clips that overlap in time, earlier first: what a crossfade needs. */
function crossfadePair(ctx: ActionContext): [Clip, Clip] | null {
  const chosen = selectedClips(ctx).map(({ clip }) => clip);
  if (chosen.length !== 2) return null;
  const [a, b] = [...chosen].sort((x, y) => x.start - y.start) as [Clip, Clip];
  const overlap = Math.min(a.start + a.duration, b.start + b.duration) - b.start;
  return overlap > 0 && b.start + b.duration > a.start + a.duration ? [a, b] : null;
}

/** Moves the playhead (pausing first), by frames or to a time. */
/**
 * Moving the playhead needs only the timeline, not the engine: these keys work while the engine is
 * still loading (on a slow machine that takes a while), and pause playback first when it plays.
 */
const canMove = (ctx: ActionContext) => ctx.timeline !== null;
function seekTo(ctx: ActionContext, t: number) {
  void (ctx.link?.pause() ?? Promise.resolve()).then(() => ctx.timeline?.movePlayhead(t));
}
function seekBy(ctx: ActionContext, frames: number) {
  const sequence = sequenceOf(ctx);
  if (!sequence) return;
  const frame = flicksPerFrame(sequence.fps);
  void (ctx.link?.pause() ?? Promise.resolve()).then(() => {
    const at = Math.round(ctx.view.get().playhead / frame) * frame;
    ctx.timeline?.movePlayhead(at + frames * frame);
  });
}
/** The previous or next cut on any drawing layer, from the project itself. */
function jump(ctx: ActionContext, direction: -1 | 1) {
  const sequence = sequenceOf(ctx);
  if (!sequence) return;
  const graph = evaluateSequence(ctx.store.project, sequence.id);
  const points = [...cutPoints(graph), graph.duration];
  const t = ctx.view.get().playhead;
  const target =
    direction > 0 ? points.find((p) => p > t) : [...points].reverse().find((p) => p < t);
  if (target !== undefined) seekTo(ctx, target);
}

export const EDITOR_ACTIONS: Action[] = [
  // --- project ---
  {
    id: "app.home",
    label: "Home",
    group: "Project",
    icon: "home",
    run: (ctx) => ctx.navigateHome(),
  },
  {
    id: "export.open",
    label: "Export…",
    group: "Project",
    icon: "export",
    keys: ["Mod+E"],
    // With a compound clip open the whole project is offered first (S7.2): it is not empty.
    enabled: (ctx) =>
      (ctx.exports ?? null) !== null && (hasClips(ctx) || ctx.view.get().nest.length > 0),
    // The dialog offers the timeline's in and out marks (S2.9) first when they are set.
    run: (ctx) => ctx.exports?.open(),
  },
  {
    id: "export.frame",
    label: "Export the frame at the playhead as an image…",
    group: "Project",
    icon: "image",
    keys: ["Mod+Shift+E"],
    enabled: (ctx) => (ctx.exports ?? null) !== null && hasClips(ctx),
    run: (ctx) => ctx.exports?.exportFrame(),
  },
  {
    id: "jobs.show",
    label: "Jobs",
    group: "Project",
    icon: "jobs",
    enabled: (ctx) => (ctx.exports ?? null) !== null,
    run: (ctx) => ctx.exports?.toggleJobs(),
  },
  {
    id: "jobs.pause",
    needsArgs: true,
    label: "Pause",
    group: "Project",
    icon: "pause",
    run: (ctx, args) => ctx.exports?.jobs.pause(jobArg(args)),
  },
  {
    id: "jobs.resume",
    needsArgs: true,
    label: "Resume",
    group: "Project",
    icon: "play",
    run: (ctx, args) => ctx.exports?.jobs.resume(jobArg(args)),
  },
  {
    id: "jobs.cancel",
    needsArgs: true,
    label: "Cancel",
    group: "Project",
    icon: "close",
    run: (ctx, args) => ctx.exports?.jobs.cancel(jobArg(args)),
  },
  {
    id: "jobs.retry",
    needsArgs: true,
    label: "Try again",
    group: "Project",
    icon: "refresh",
    run: (ctx, args) => ctx.exports?.retry(jobArg(args)),
  },
  {
    id: "jobs.clearFinished",
    label: "Clear finished",
    group: "Project",
    icon: "delete",
    enabled: (ctx) => (ctx.exports?.jobs.list().length ?? 0) > (ctx.exports?.jobs.active ?? 0),
    run: (ctx) => ctx.exports?.jobs.clearFinished(),
  },
  {
    id: "help.shortcuts",
    label: "Keyboard shortcuts",
    group: "Help",
    icon: "info",
    keys: ["Shift+/", "F1"],
    run: (ctx) => ctx.showShortcuts(),
  },

  // --- edit ---
  {
    id: "edit.undo",
    label: "Undo",
    group: "Edit",
    icon: "undo",
    keys: ["Mod+Z"],
    repeat: true,
    enabled: (ctx) => writable(ctx) && ctx.store.canUndo,
    run: (ctx) => ctx.store.undo(),
  },
  {
    id: "edit.redo",
    label: "Redo",
    group: "Edit",
    icon: "redo",
    keys: ["Mod+Shift+Z", "Mod+Y"],
    repeat: true,
    enabled: (ctx) => writable(ctx) && ctx.store.canRedo,
    run: (ctx) => ctx.store.redo(),
  },

  // --- playback ---
  {
    id: "playback.toggle",
    label: "Play or pause",
    group: "Playback",
    keys: ["Space"],
    enabled: playable,
    run: (ctx) => ctx.link?.toggle(),
  },
  {
    id: "playback.play",
    label: "Play",
    group: "Playback",
    icon: "play",
    keys: ["L"],
    enabled: playable,
    run: (ctx) => {
      if (!ctx.view.get().playing) ctx.link?.play();
    },
  },
  {
    id: "playback.pause",
    label: "Pause",
    group: "Playback",
    icon: "pause",
    keys: ["K"],
    enabled: (ctx) => ctx.link !== null,
    run: (ctx) => ctx.link?.pause(),
  },
  {
    id: "playback.back",
    label: "Back one second (paused; reverse play is not supported yet)",
    group: "Playback",
    keys: ["J"],
    repeat: true,
    enabled: playable,
    run: (ctx) => {
      const sequence = sequenceOf(ctx);
      if (sequence) seekBy(ctx, -Math.round(FLICKS_PER_SECOND / flicksPerFrame(sequence.fps)));
    },
  },
  {
    id: "playback.start",
    label: "Go to the start",
    group: "Playback",
    icon: "to-start",
    keys: ["Home"],
    enabled: canMove,
    run: (ctx) => seekTo(ctx, 0),
  },
  {
    id: "playback.end",
    label: "Go to the end",
    group: "Playback",
    icon: "to-end",
    keys: ["End"],
    enabled: canMove,
    run: (ctx) => {
      const sequence = sequenceOf(ctx);
      if (sequence) seekTo(ctx, sequenceDuration(sequence));
    },
  },
  {
    id: "playback.frameBack",
    label: "Step back one frame",
    group: "Playback",
    icon: "frame-back",
    keys: ["ArrowLeft"],
    repeat: true,
    enabled: canMove,
    run: (ctx) => seekBy(ctx, -1),
  },
  {
    id: "playback.frameForward",
    label: "Step forward one frame",
    group: "Playback",
    icon: "frame-forward",
    keys: ["ArrowRight"],
    repeat: true,
    enabled: canMove,
    run: (ctx) => seekBy(ctx, 1),
  },
  {
    id: "playback.tenBack",
    label: "Step back ten frames",
    group: "Playback",
    keys: ["Shift+ArrowLeft"],
    repeat: true,
    enabled: canMove,
    run: (ctx) => seekBy(ctx, -10),
  },
  {
    id: "playback.tenForward",
    label: "Step forward ten frames",
    group: "Playback",
    keys: ["Shift+ArrowRight"],
    repeat: true,
    enabled: canMove,
    run: (ctx) => seekBy(ctx, 10),
  },
  {
    id: "playback.previousCut",
    label: "Go to the previous cut",
    group: "Playback",
    icon: "previous-cut",
    keys: ["ArrowUp"],
    repeat: true,
    enabled: canMove,
    run: (ctx) => jump(ctx, -1),
  },
  {
    id: "playback.nextCut",
    label: "Go to the next cut",
    group: "Playback",
    icon: "next-cut",
    keys: ["ArrowDown"],
    repeat: true,
    enabled: canMove,
    run: (ctx) => jump(ctx, 1),
  },
  {
    id: "playback.loop",
    label: "Loop the selection, or the whole sequence",
    group: "Playback",
    icon: "loop",
    keys: ["Shift+L"],
    enabled: (ctx) => ctx.link !== null,
    pressed: (ctx) => ctx.view.get().loop,
    run: (ctx) => ctx.view.set({ loop: !ctx.view.get().loop }),
  },

  // --- viewer ---
  ...(
    [
      ["viewer.fit", "Fit the picture to the viewer", null, ["Shift+F"]],
      ["viewer.zoom25", "Show the picture at 25%", 0.25, []],
      ["viewer.zoom50", "Show the picture at 50%", 0.5, []],
      ["viewer.zoom100", "Show the picture at 100%", 1, []],
      ["viewer.zoom200", "Show the picture at 200%", 2, []],
    ] as const
  ).map(([id, label, zoom, keys]): Action => ({
    id,
    label,
    group: "Viewer",
    keys,
    enabled: (ctx) => ctx.viewer !== null,
    pressed: (ctx) => ctx.viewer?.zoom === zoom,
    run: (ctx) => ctx.viewer?.setZoom(zoom),
  })),

  {
    id: "viewer.safeArea",
    label: "Show the safe areas",
    group: "Viewer",
    icon: "safe-area",
    keys: ["'"],
    enabled: (ctx) => ctx.viewer !== null,
    pressed: (ctx) => ctx.viewer?.safeArea ?? false,
    run: (ctx) => ctx.viewer?.setOverlay({ safeArea: !ctx.viewer.safeArea }),
  },
  {
    id: "viewer.thirds",
    label: "Show a rule-of-thirds grid",
    group: "Viewer",
    icon: "thirds",
    keys: ["Shift+'"],
    enabled: (ctx) => ctx.viewer !== null,
    pressed: (ctx) => ctx.viewer?.thirds ?? false,
    run: (ctx) => ctx.viewer?.setOverlay({ thirds: !ctx.viewer.thirds }),
  },
  {
    id: "viewer.matte",
    label: "Show the selected clip's matte",
    group: "Viewer",
    icon: "matte",
    // Shift+M edits a marker (M adds one); decided while the owner was away (2026-11-29).
    keys: ["Alt+M"],
    enabled: (ctx) => ctx.viewer !== null && ctx.link !== null,
    pressed: (ctx) => ctx.viewer?.matte ?? false,
    run: (ctx) => ctx.viewer?.setMatte(!ctx.viewer.matte),
  },
  {
    id: "viewer.fullscreen",
    label: "Full screen viewer",
    group: "Viewer",
    icon: "fullscreen",
    // Escape leaves too: the browser keeps that key while a page is full screen.
    keys: ["F"],
    enabled: (ctx) => ctx.viewer !== null && ctx.viewer.fullscreenUnavailable === null,
    reason: (ctx) =>
      ctx.viewer?.fullscreenUnavailable ?? (ctx.viewer ? null : t("editor.viewer.notReady")),
    pressed: (ctx) => ctx.viewer?.fullscreen ?? false,
    run: (ctx) => ctx.viewer?.setFullscreen(!ctx.viewer.fullscreen),
  },
  {
    id: "viewer.exitFullscreen",
    label: "Leave full screen",
    group: "Viewer",
    icon: "fullscreen-exit",
    enabled: (ctx) => ctx.viewer?.fullscreen ?? false,
    run: (ctx) => ctx.viewer?.setFullscreen(false),
  },
  {
    id: "viewer.pickKeyColour",
    label: "Pick the key colour from the viewer",
    group: "Viewer",
    icon: "eyedropper",
    // One picture clip: the eyedropper samples its own picture.
    enabled: (ctx) =>
      writable(ctx) &&
      ctx.viewer !== null &&
      ctx.link !== null &&
      pictureSelection(ctx).length === 1,
    pressed: (ctx) => ctx.viewer?.picking ?? false,
    run: (ctx) => ctx.viewer?.setPicking(!ctx.viewer.picking),
  },

  // --- timeline ---
  {
    id: "timeline.selectTool",
    label: "Selection tool",
    group: "Timeline",
    icon: "select-tool",
    keys: ["V"],
    pressed: (ctx) => ctx.timeline?.tool === "select",
    run: (ctx) => ctx.timeline?.setTool("select"),
  },
  {
    id: "timeline.bladeTool",
    label: "Blade tool",
    group: "Timeline",
    icon: "blade-tool",
    keys: ["B"],
    pressed: (ctx) => ctx.timeline?.tool === "blade",
    run: (ctx) => ctx.timeline?.setTool("blade"),
  },
  {
    id: "timeline.split",
    label: "Split at the playhead",
    group: "Timeline",
    icon: "split",
    keys: ["S"],
    enabled: (ctx) => writable(ctx) && hasClips(ctx),
    run: (ctx) => ctx.timeline?.splitAtPlayhead(),
  },
  {
    id: "clip.freeze",
    label: "Freeze frame: hold the frame at the playhead for 2 seconds",
    group: "Timeline",
    icon: "freeze",
    enabled: (ctx) => writable(ctx) && freezeSource(ctx) !== null,
    run: (ctx) => {
      const clip = freezeSource(ctx);
      if (!clip) return;
      void (ctx.link?.pause() ?? Promise.resolve()).then(() => {
        const id = createId();
        const result = ctx.store.dispatch({
          type: "clip.freeze",
          payload: {
            clip: clip.id,
            t: ctx.view.get().playhead,
            duration: FREEZE_SECONDS * FLICKS_PER_SECOND,
            id,
          },
        });
        if (result.ok) ctx.view.set({ selection: [id] });
      });
    },
  },
  {
    id: "clip.reverse",
    label: "Play the selected clips backwards",
    group: "Timeline",
    icon: "reverse",
    enabled: (ctx) => writable(ctx) && reversible(ctx).length > 0,
    reason: (ctx) => {
      const selected = new Set(ctx.view.get().selection);
      const clips = sequenceOf(ctx)?.tracks.flatMap((track) => track.clips) ?? [];
      return reversible(ctx).length === 0 && clips.some((c) => selected.has(c.id) && isRemapped(c))
        ? t("inspector.speed.remapWhy.reverse")
        : null;
    },
    pressed: (ctx) => reversible(ctx).length > 0 && reversible(ctx).every(isReversed),
    run: (ctx) => {
      const clips = reversible(ctx);
      const result = ctx.store.dispatch({
        type: "clip.reverse",
        payload: { clips: clips.map((c) => c.id), reversed: !clips.every(isReversed) },
      });
      if (!result.ok) ctx.notify?.(result.error.message);
    },
  },
  {
    id: "clip.mirror",
    label: "Mirror the selected clips left to right",
    group: "Timeline",
    icon: "flip-x",
    enabled: canTransform,
    run: (ctx) => {
      const clips = pictureSelection(ctx);
      const all = clips.every((clip) => transformOf(clip).flipX === true);
      ctx.store.dispatch({
        type: "component.setMany",
        payload: {
          clips: clips.map((c) => c.id),
          component: "transform",
          field: "flipX",
          value: !all,
        },
      });
    },
  },
  {
    id: "clip.rotate",
    label: "Turn the selected clips a quarter clockwise",
    group: "Timeline",
    icon: "rotate",
    enabled: canTransform,
    run: (ctx) => {
      const clips = pictureSelection(ctx);
      const t = ctx.view.get().playhead;
      // An animated rotation turns at its key at the playhead, like an inspector edit.
      const values = clips.map((clip) => {
        const transform = transformOf(clip);
        const keys = transform.keys?.["rotation"];
        const now = keys?.length
          ? (valueAt(keys, t - clip.start) as number)
          : (transform.rotation ?? 0);
        return (((now + 90) % 360) + 360) % 360;
      });
      ctx.store.dispatch({
        type: "component.setMany",
        payload: {
          clips: clips.map((c) => c.id),
          component: "transform",
          field: "rotation",
          values,
          time: t,
          ...(ctx.view.get().record ? { record: true } : {}),
        },
      });
    },
  },
  {
    id: "clip.detachAudio",
    label: "Detach audio: move the selected clips' sound to an audio track",
    group: "Timeline",
    icon: "detach-audio",
    enabled: (ctx) => writable(ctx) && detachable(ctx).length > 0,
    run: (ctx) => {
      const clips = detachable(ctx);
      const sequence = sequenceOf(ctx);
      if (!sequence || clips.length === 0) return;
      // The first unlocked audio track free where every clip is; a new one when there is none.
      const free = sequence.tracks.find(
        (track) =>
          track.kind === "audio" &&
          !track.locked &&
          clips.every((clip) =>
            track.clips.every(
              (c) => c.start + c.duration <= clip.start || c.start >= clip.start + clip.duration,
            ),
          ),
      );
      const track = free?.id ?? createId();
      ctx.store.transaction("Detach audio", () => {
        if (!free)
          ctx.store.dispatch({
            type: "track.add",
            payload: { sequence: sequence.id, id: track, kind: "audio" },
          });
        return ctx.store.dispatch({
          type: "audio.detach",
          payload: {
            clips: clips.map((c) => c.id),
            track,
            ids: clips.map(() => createId()),
            groups: clips.map(() => createId()),
          },
        }).ok;
      });
    },
  },
  {
    id: "clip.link",
    label: "Link or unlink the selected clips",
    group: "Timeline",
    icon: "link-clips",
    enabled: (ctx) => {
      const chosen = selectedClips(ctx);
      return writable(ctx) && (chosen.some(({ clip }) => isLinked(clip)) || chosen.length >= 2);
    },
    pressed: (ctx) => {
      const chosen = selectedClips(ctx);
      return chosen.length > 0 && chosen.every(({ clip }) => isLinked(clip));
    },
    run: (ctx) => {
      const clips = selectedClips(ctx).map(({ clip }) => clip);
      if (clips.some(isLinked))
        ctx.store.dispatch({
          type: "clip.unlink",
          payload: { clips: clips.filter(isLinked).map((c) => c.id) },
        });
      else if (clips.length >= 2)
        ctx.store.dispatch({
          type: "clip.link",
          payload: { clips: clips.map((c) => c.id), group: createId() },
        });
    },
  },
  {
    id: "audio.crossfade",
    label: "Crossfade the two selected clips over their overlap",
    group: "Timeline",
    icon: "crossfade",
    enabled: (ctx) => writable(ctx) && crossfadePair(ctx) !== null,
    run: (ctx) => {
      const pair = crossfadePair(ctx);
      if (pair)
        ctx.store.dispatch({
          type: "audio.crossfade",
          payload: { clips: [pair[0].id, pair[1].id] },
        });
    },
  },
  {
    id: "timeline.delete",
    label: "Delete the selected clips or markers",
    group: "Timeline",
    icon: "delete",
    keys: ["Delete", "Backspace"],
    enabled: (ctx) => writable(ctx) && (ctx.timeline?.canDeleteSelection ?? false),
    run: (ctx) => ctx.timeline?.deleteSelected(false),
  },
  {
    id: "timeline.rippleDelete",
    label: "Ripple delete: delete and close the gap",
    group: "Timeline",
    keys: ["Shift+Delete", "Shift+Backspace"],
    enabled: editSelection,
    run: (ctx) => ctx.timeline?.deleteSelected(true),
  },
  {
    id: "timeline.selectAll",
    label: "Select all clips",
    group: "Timeline",
    keys: ["Mod+A"],
    enabled: hasClips,
    run: (ctx) => ctx.timeline?.selectAll(),
  },
  {
    id: "timeline.selectAtPlayhead",
    label: "Select the clips under the playhead",
    group: "Timeline",
    keys: ["D"],
    enabled: hasClips,
    run: (ctx) => ctx.timeline?.selectAtPlayhead(),
  },
  // Select forward and backward (spec §9.1): every clip from the playhead to the end, or from
  // the start to the playhead, on unlocked tracks; the variants keep to the tracks that hold a
  // selected clip. Selection is view state: no command, no undo step.
  {
    id: "timeline.selectForward",
    label: "Select the clips from the playhead to the end",
    group: "Timeline",
    icon: "select-forward",
    keys: ["Mod+Shift+ArrowRight"],
    enabled: hasClips,
    run: (ctx) => ctx.timeline?.selectFromPlayhead("forward"),
  },
  {
    id: "timeline.selectBackward",
    label: "Select the clips from the start to the playhead",
    group: "Timeline",
    icon: "select-backward",
    keys: ["Mod+Shift+ArrowLeft"],
    enabled: hasClips,
    run: (ctx) => ctx.timeline?.selectFromPlayhead("backward"),
  },
  {
    id: "timeline.selectForwardOnTracks",
    label: "Select the clips from the playhead to the end on the selected clips' tracks",
    group: "Timeline",
    icon: "select-forward",
    enabled: (ctx) => hasClips(ctx) && (ctx.timeline?.hasSelection ?? false),
    run: (ctx) => ctx.timeline?.selectFromPlayhead("forward", true),
  },
  {
    id: "timeline.selectBackwardOnTracks",
    label: "Select the clips from the start to the playhead on the selected clips' tracks",
    group: "Timeline",
    icon: "select-backward",
    enabled: (ctx) => hasClips(ctx) && (ctx.timeline?.hasSelection ?? false),
    run: (ctx) => ctx.timeline?.selectFromPlayhead("backward", true),
  },
  {
    id: "timeline.deselect",
    label: "Clear the selection",
    group: "Timeline",
    keys: ["Escape"],
    enabled: (ctx) => ctx.timeline?.hasSelection ?? false,
    run: (ctx) => ctx.timeline?.deselect(),
  },
  {
    id: "timeline.nudgeBack",
    label: "Move the selected clips one frame earlier",
    group: "Timeline",
    keys: [","],
    repeat: true,
    enabled: editSelection,
    run: (ctx) => ctx.timeline?.nudge(-1),
  },
  {
    id: "timeline.nudgeForward",
    label: "Move the selected clips one frame later",
    group: "Timeline",
    keys: ["."],
    repeat: true,
    enabled: editSelection,
    run: (ctx) => ctx.timeline?.nudge(1),
  },
  {
    id: "timeline.nudgeBackTen",
    label: "Move the selected clips ten frames earlier",
    group: "Timeline",
    keys: ["Shift+,"],
    repeat: true,
    enabled: editSelection,
    run: (ctx) => ctx.timeline?.nudge(-10),
  },
  {
    id: "timeline.nudgeForwardTen",
    label: "Move the selected clips ten frames later",
    group: "Timeline",
    keys: ["Shift+."],
    repeat: true,
    enabled: editSelection,
    run: (ctx) => ctx.timeline?.nudge(10),
  },
  {
    id: "timeline.trackUp",
    label: "Move the selected clips to the track above",
    group: "Timeline",
    keys: ["Alt+ArrowUp"],
    enabled: editSelection,
    run: (ctx) => ctx.timeline?.moveToTrack(1),
  },
  {
    id: "timeline.trackDown",
    label: "Move the selected clips to the track below",
    group: "Timeline",
    keys: ["Alt+ArrowDown"],
    enabled: editSelection,
    run: (ctx) => ctx.timeline?.moveToTrack(-1),
  },
  {
    id: "timeline.trimStart",
    label: "Trim the start of the selected clips to the playhead",
    group: "Timeline",
    keys: ["["],
    enabled: editSelection,
    run: (ctx) => ctx.timeline?.trimToPlayhead("start"),
  },
  {
    id: "timeline.trimEnd",
    label: "Trim the end of the selected clips to the playhead",
    group: "Timeline",
    keys: ["]"],
    enabled: editSelection,
    run: (ctx) => ctx.timeline?.trimToPlayhead("end"),
  },
  {
    id: "timeline.snapping",
    label: "Snapping",
    group: "Timeline",
    icon: "magnetic",
    keys: ["N"],
    pressed: (ctx) => ctx.timeline?.snapping ?? true,
    run: (ctx) => ctx.timeline?.setSnapping(!ctx.timeline.snapping),
  },
  {
    id: "timeline.zoomIn",
    label: "Zoom in",
    group: "Timeline",
    icon: "zoom-in",
    keys: ["=", "Shift+="],
    repeat: true,
    run: (ctx) => ctx.timeline?.zoomBy(1 / 1.5),
  },
  {
    id: "timeline.zoomOut",
    label: "Zoom out",
    group: "Timeline",
    icon: "zoom-out",
    keys: ["-"],
    repeat: true,
    run: (ctx) => ctx.timeline?.zoomBy(1.5),
  },
  {
    id: "timeline.fit",
    label: "Zoom to fit",
    group: "Timeline",
    icon: "zoom-fit",
    keys: ["Shift+Z", "\\"],
    run: (ctx) => ctx.timeline?.fit(),
  },
  {
    id: "timeline.addVideoTrack",
    label: "Add a video track",
    group: "Timeline",
    icon: "video",
    enabled: writable,
    run: (ctx) => ctx.timeline?.addTrack("video"),
  },
  {
    id: "timeline.addAdjustmentLayer",
    label: "Add an adjustment layer: grades everything below it",
    group: "Timeline",
    icon: "effect",
    enabled: writable,
    run: (ctx) => {
      const sequence = sequenceOf(ctx);
      if (!sequence) return;
      const frame = flicksPerFrame(sequence.fps);
      // Over the selected clips, else five seconds from the playhead.
      const picked = selectedClips(ctx).map(({ clip }) => clip);
      const start = picked.length
        ? Math.min(...picked.map((c) => c.start))
        : Math.round(ctx.view.get().playhead / frame) * frame;
      const end = picked.length
        ? Math.max(...picked.map((c) => c.start + c.duration))
        : start + 5 * FLICKS_PER_SECOND;
      const duration = Math.max(frame, Math.round((end - start) / frame) * frame);
      // The top effect track if it is free there, else a new one above everything.
      const top = [...sequence.tracks].reverse().find((t) => t.kind === "effect" && !t.locked);
      const free =
        top && top.clips.every((c) => c.start + c.duration <= start || c.start >= start + duration)
          ? top
          : undefined;
      const track = free?.id ?? createId();
      const id = createId();
      const ok = ctx.store.transaction("Add adjustment layer", () => {
        if (!free)
          ctx.store.dispatch({
            type: "track.add",
            payload: { sequence: sequence.id, id: track, kind: "effect" },
          });
        return ctx.store.dispatch({
          type: "clip.add",
          payload: { track, clips: [{ id, start, duration }] },
        }).ok;
      });
      if (ok) ctx.view.set({ selection: [id] });
    },
  },
  {
    id: "timeline.addNull",
    label: "Add a null: a handle other clips can follow",
    group: "Timeline",
    icon: "null",
    enabled: writable,
    run: (ctx) => {
      const sequence = sequenceOf(ctx);
      if (!sequence) return;
      const frame = flicksPerFrame(sequence.fps);
      // Over the selected clips (which then follow it), else five seconds from the playhead.
      const picked = selectedClips(ctx).map(({ clip }) => clip);
      const start = picked.length
        ? Math.min(...picked.map((c) => c.start))
        : Math.round(ctx.view.get().playhead / frame) * frame;
      const end = picked.length
        ? Math.max(...picked.map((c) => c.start + c.duration))
        : start + 5 * FLICKS_PER_SECOND;
      const id = createId();
      const result = ctx.store.dispatch({
        type: "null.add",
        payload: {
          sequence: sequence.id,
          id,
          track: createId(),
          start,
          duration: Math.max(frame, end - start),
        },
      });
      if (result.ok) ctx.view.set({ selection: [id] });
      else ctx.notify?.(result.error.message);
    },
  },
  {
    id: "timeline.addCamera",
    label: "Add a camera that films the tracks below it",
    group: "Timeline",
    icon: "camera",
    enabled: (ctx) => {
      const sequence = sequenceOf(ctx);
      return writable(ctx) && sequence !== undefined && sequenceDuration(sequence) > 0;
    },
    run: (ctx) => {
      const sequence = sequenceOf(ctx);
      if (!sequence) return;
      const frame = flicksPerFrame(sequence.fps);
      // Over the selected clips, else the whole sequence.
      const picked = selectedClips(ctx).map(({ clip }) => clip);
      const start = picked.length ? Math.min(...picked.map((c) => c.start)) : 0;
      const end = picked.length
        ? Math.max(...picked.map((c) => c.start + c.duration))
        : sequenceDuration(sequence);
      const id = createId();
      const result = ctx.store.dispatch({
        type: "camera.add",
        payload: {
          sequence: sequence.id,
          id,
          track: createId(),
          start,
          duration: Math.max(frame, end - start),
        },
      });
      if (result.ok) ctx.view.set({ selection: [id] });
      else ctx.notify?.(result.error.message);
    },
  },
  {
    id: "masks.add",
    label: "Add a mask to the selected clip",
    group: "Edit",
    icon: "add",
    enabled: (ctx) => {
      const picked = selectedClips(ctx);
      const only = picked.length === 1 ? picked[0] : undefined;
      return (
        writable(ctx) &&
        only !== undefined &&
        !only.track.locked &&
        canMatte(referenceRole(only.track, only.clip))
      );
    },
    run: (ctx) => {
      const picked = selectedClips(ctx)[0];
      if (!picked) return;
      // A second mask joins the first by adding to it; the first keeps its place.
      const result = ctx.store.dispatch({
        type: "mask.add",
        payload: { clip: picked.clip.id, id: newMaskId(picked.clip), shape: "rectangle" },
      });
      if (!result.ok) ctx.notify?.(result.error.message);
    },
  },
  {
    id: "timeline.deleteTrack",
    needsArgs: true,
    label: "Delete track and its clips",
    group: "Timeline",
    icon: "delete",
    enabled: writable,
    run: (ctx, args) => {
      const track = args?.["track"];
      if (typeof track === "string") ctx.timeline?.removeTrack(track);
    },
  },
  // Track order (owner, 2026-12-11). From the palette: the tracks holding the selected clips. In
  // a header's menu: that header's track (`needsArgs`, like deleting it). No keys: Alt+Up/Down
  // already move clips between tracks.
  ...(["up", "down"] as const).flatMap((direction): Action[] => {
    const label = direction === "up" ? "Move track up" : "Move track down";
    const icon = direction === "up" ? "chevron-up" : "chevron-down";
    const word = direction === "up" ? "Up" : "Down";
    return [
      {
        id: `timeline.moveTrack${word}`,
        label,
        group: "Timeline",
        icon,
        enabled: (ctx) =>
          writable(ctx) &&
          (ctx.timeline?.canStepTracks(ctx.timeline.selectedTracks, direction) ?? false),
        reason: (ctx) =>
          writable(ctx) && ctx.timeline && ctx.timeline.selectedTracks.length === 0
            ? "Select a clip on the track to move"
            : null,
        run: (ctx) => ctx.timeline?.stepTracks(ctx.timeline.selectedTracks, direction),
      },
      {
        id: `timeline.moveThisTrack${word}`,
        needsArgs: true,
        label,
        group: "Timeline",
        icon,
        enabled: writable,
        run: (ctx, args) => {
          const track = args?.["track"];
          if (typeof track === "string") ctx.timeline?.stepTracks([track], direction);
        },
      },
    ];
  }),
  {
    id: "timeline.addAudioTrack",
    label: "Add an audio track",
    group: "Timeline",
    icon: "audio",
    enabled: writable,
    run: (ctx) => ctx.timeline?.addTrack("audio"),
  },

  // --- media ---
  {
    id: "media.import",
    label: "Import",
    group: "Media",
    icon: "import",
    keys: ["Mod+I"],
    enabled: (ctx) => writable(ctx) && ctx.bin !== null,
    run: (ctx) => ctx.bin?.importFiles(),
  },
  {
    id: "media.importFolder",
    label: "Import a folder",
    group: "Media",
    icon: "folder",
    enabled: (ctx) => writable(ctx) && (ctx.bin?.canImportFolder ?? false),
    run: (ctx) => ctx.bin?.importFolder(),
  },
  {
    id: "media.append",
    label: "Add to the timeline at the playhead",
    group: "Media",
    icon: "add",
    keys: ["Enter", "E"],
    scope: "[data-media-id]",
    enabled: writable,
    run: (ctx, args) => {
      const media = mediaArg(ctx, args);
      if (media) ctx.timeline?.appendMedia(media);
    },
  },
  {
    id: "media.showGrid",
    label: "Grid",
    group: "Media",
    icon: "grid",
    enabled: (ctx) => ctx.bin !== null,
    pressed: (ctx) => ctx.bin?.view === "grid",
    run: (ctx) => ctx.bin?.setView("grid"),
  },
  {
    id: "media.showList",
    label: "List",
    group: "Media",
    icon: "list",
    enabled: (ctx) => ctx.bin !== null,
    pressed: (ctx) => ctx.bin?.view === "list",
    run: (ctx) => ctx.bin?.setView("list"),
  },
  {
    id: "media.relink",
    label: "Relink…",
    group: "Media",
    icon: "relink",
    enabled: writable,
    run: (ctx, args) => {
      const media = mediaArg(ctx, args);
      if (media) ctx.bin?.relink(media);
    },
  },
  {
    id: "media.reconnect",
    label: "Reconnect",
    group: "Media",
    icon: "reconnect",
    run: (ctx) => ctx.bin?.reconnect(),
  },
  {
    id: "media.remove",
    label: "Remove from project",
    group: "Media",
    icon: "delete",
    keys: ["Delete", "Backspace"],
    scope: "[data-media-id]",
    enabled: writable,
    run: (ctx, args) => {
      const media = mediaArg(ctx, args);
      if (media) ctx.bin?.remove(media);
    },
  },

  // --- pack effects (S3.5) ---
  {
    id: "effects.redownload",
    label: "Download missing effects again",
    group: "Project",
    icon: "import",
    enabled: (ctx) => (ctx.packs?.missing().length ?? 0) > 0,
    run: async (ctx) => {
      for (const message of (await ctx.packs?.retry()) ?? []) ctx.notify?.(message);
    },
  },
  {
    id: "effects.updateClip",
    needsArgs: true,
    label: "Update this clip to the newer version",
    group: "Edit",
    icon: "refresh",
    enabled: writable,
    run: (ctx, args) => {
      const clip = args?.["clip"];
      const effect = args?.["effect"];
      if (typeof clip !== "string" || typeof effect !== "string") return;
      const problem = ctx.packs?.updateClip(clip, effect);
      if (problem) ctx.notify?.(problem);
    },
  },

  ...EDITING_ACTIONS,
  ...KEYFRAME_ACTIONS,
  ...EFFECT_ACTIONS,
  ...LAYOUT_ACTIONS,
  ...LIBRARY_ACTIONS,
  ...ITEM_ACTIONS,
  ...TRANSITION_ACTIONS,
  ...CAPTION_ACTIONS,
  ...TEXT_ACTIONS,
  ...TEXT_EDIT_ACTIONS,
  ...STORE_ACTIONS,
];

/** The job a jobs action is for (its id, given by the jobs list). */
function jobArg(args?: Record<string, unknown>): number {
  return Number(args?.["job"] ?? -1);
}

/** The media item an action is for: given, or the focused bin item. */
function mediaArg(ctx: ActionContext, args?: Record<string, unknown>): string | null {
  return (args?.["media"] as string | undefined) ?? ctx.bin?.focused() ?? null;
}

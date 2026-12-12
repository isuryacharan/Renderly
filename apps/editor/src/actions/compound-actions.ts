// Compound clips (S7.2, decision 0041): make one from the selected clips, open it to edit the
// clips inside, go back, and expand it. Opening and leaving only change the view
// (compound/navigation.ts); make and expand are core commands, one undo step each.

import {
  clipEnd,
  createId,
  withLinked,
  type Clip,
  type Project,
  type Sequence,
  type ViewState,
} from "@renderly/core";
import { findClip, leaveTo, openCompound, trackOf } from "../compound/navigation";
import { t } from "../i18n";
import type { Action, ActionContext } from "./registry";

const openSequence = (ctx: ActionContext): Sequence | undefined => {
  const id = ctx.view.get().sequence;
  return ctx.store.project.sequences.find((s) => s.id === id) ?? ctx.store.project.sequences[0];
};

/** The selected clips of `sequence`, in track order. */
const selectedClips = (sequence: Sequence, selection: readonly string[]): Clip[] => {
  const chosen = new Set(selection);
  return sequence.tracks.flatMap((track) => track.clips.filter((c) => chosen.has(c.id)));
};

/** Why the selected clips cannot become a compound, or null. Core checks again. */
export function makeBlocker(
  project: Project,
  sequence: Sequence,
  selection: readonly string[],
): string | null {
  const selected = selectedClips(sequence, selection);
  if (selected.length === 0) return t("compound.why.selectClips");
  const ids = new Set(
    withLinked(
      project,
      selected.map((c) => c.id),
    ),
  );
  let start = Infinity;
  let end = -Infinity;
  let home: Sequence["tracks"][number] | undefined;
  for (const track of sequence.tracks)
    for (const clip of track.clips) {
      if (!ids.has(clip.id)) continue;
      if (track.locked) return t("compound.why.locked");
      if (track.kind === "video") home ??= track;
      start = Math.min(start, clip.start);
      end = Math.max(end, clipEnd(clip));
    }
  if (!home) return t("compound.why.noPicture");
  if (home.clips.some((c) => !ids.has(c.id) && c.start < end && clipEnd(c) > start))
    return t("compound.why.covers");
  return null;
}

/** The one selected compound clip, or null. */
export function selectedCompound(
  sequence: Sequence | undefined,
  selection: readonly string[],
): Clip | null {
  if (!sequence) return null;
  const compounds = selectedClips(sequence, selection).filter((c) => c.sequence);
  return compounds.length === 1 ? (compounds[0] as Clip) : null;
}

/** Why the selected compound cannot be expanded, or null. Core checks again. */
export function expandBlocker(
  project: Project,
  sequence: Sequence,
  selection: readonly string[],
): string | null {
  const clip = selectedCompound(sequence, selection);
  const nested = project.sequences.find((s) => s.id === clip?.sequence);
  if (!clip || !nested) return t("compound.why.selectOne");
  if (trackOf(sequence, clip.id)?.locked) return t("compound.why.locked");
  if (clip.speed !== 1 || clip.components.length > 0) return t("compound.why.changed");
  if (nested.fps[0] * sequence.fps[1] !== sequence.fps[0] * nested.fps[1])
    return t("compound.why.rate");
  const to = clip.in + clip.duration;
  if (nested.tracks.some((n) => n.clips.some((c) => c.start < clip.in || clipEnd(c) > to)))
    return t("compound.why.trimmed");
  return null;
}

/** The first "Compound n" no sequence has. */
export function nextCompoundName(project: Project): string {
  const taken = new Set(project.sequences.map((s) => s.name));
  let n = 1;
  while (taken.has(t("compound.name", { n }))) n++;
  return t("compound.name", { n });
}

/** Ends what belongs to the sequence on screen (typing, playback), then changes the view. */
async function go(
  ctx: ActionContext,
  change: () => Partial<ViewState> | null,
  after?: () => void,
): Promise<void> {
  if (ctx.textEditing?.active) ctx.textEditing.commit();
  await ctx.link?.pause();
  const next = change();
  if (!next) return;
  ctx.view.set(next);
  after?.();
}

const blocker = (
  ctx: ActionContext,
  why: (project: Project, sequence: Sequence, selection: readonly string[]) => string | null,
) => {
  const sequence = openSequence(ctx);
  return sequence ? why(ctx.store.project, sequence, ctx.view.get().selection) : "";
};

export const COMPOUND_ACTIONS: Action[] = [
  {
    id: "compound.make",
    label: "Make a compound clip of the selected clips",
    group: "Timeline",
    icon: "compound",
    keys: ["Alt+G"],
    enabled: (ctx) => !ctx.readOnly && blocker(ctx, makeBlocker) === null,
    reason: (ctx) => (ctx.readOnly ? null : blocker(ctx, makeBlocker)),
    run: (ctx) => {
      const sequence = openSequence(ctx);
      if (!sequence) return;
      const clip = createId();
      const result = ctx.store.dispatch({
        type: "compound.make",
        payload: {
          clips: selectedClips(sequence, ctx.view.get().selection).map((c) => c.id),
          sequence: createId(),
          clip,
          name: nextCompoundName(ctx.store.project),
        },
      });
      if (result.ok) ctx.view.set({ selection: [clip] });
      else ctx.notify?.(result.error.message);
    },
  },
  {
    id: "compound.open",
    label: "Open the compound clip to edit the clips inside it",
    group: "Timeline",
    icon: "compound-open",
    keys: ["Alt+Enter"],
    enabled: (ctx) => selectedCompound(openSequence(ctx), ctx.view.get().selection) !== null,
    reason: (ctx) =>
      selectedCompound(openSequence(ctx), ctx.view.get().selection)
        ? null
        : t("compound.why.selectOne"),
    run: (ctx) => {
      const clip = selectedCompound(openSequence(ctx), ctx.view.get().selection);
      if (clip)
        return go(
          ctx,
          () => openCompound(ctx.store.project, ctx.view.get(), clip.id),
          () => ctx.timeline?.fit(),
        );
    },
  },
  {
    id: "compound.leave",
    label: "Go back to the sequence the compound clip is in",
    group: "Timeline",
    icon: "compound-leave",
    keys: ["Alt+Shift+Enter"],
    enabled: (ctx) => ctx.view.get().nest.length > 0,
    reason: (ctx) => (ctx.view.get().nest.length > 0 ? null : t("compound.why.notOpen")),
    run: (ctx) =>
      go(ctx, () => leaveTo(ctx.store.project, ctx.view.get(), ctx.view.get().nest.length - 1)),
  },
  {
    id: "compound.goTo",
    needsArgs: true,
    label: "Go back to a sequence on the way to the open compound clip",
    group: "Timeline",
    enabled: (ctx) => ctx.view.get().nest.length > 0,
    run: (ctx, args) => {
      const level = args?.["level"];
      if (typeof level === "number")
        return go(ctx, () => leaveTo(ctx.store.project, ctx.view.get(), level));
    },
  },
  {
    id: "compound.expand",
    label: "Expand the compound clip back into its clips",
    group: "Timeline",
    icon: "compound-expand",
    keys: ["Alt+Shift+G"],
    enabled: (ctx) => !ctx.readOnly && blocker(ctx, expandBlocker) === null,
    reason: (ctx) => (ctx.readOnly ? null : blocker(ctx, expandBlocker)),
    run: (ctx) => {
      const sequence = openSequence(ctx);
      const clip = selectedCompound(sequence, ctx.view.get().selection);
      if (!sequence || !clip) return;
      const inside = ctx.store.project.sequences
        .find((s) => s.id === clip.sequence)
        ?.tracks.flatMap((track) => track.clips.map((c) => c.id));
      const result = ctx.store.dispatch({ type: "compound.expand", payload: { clip: clip.id } });
      if (!result.ok) return ctx.notify?.(result.error.message);
      const now = ctx.store.project.sequences.find((s) => s.id === sequence.id);
      ctx.view.set({ selection: (inside ?? []).filter((id) => findClip(now, id)) });
    },
  },
];

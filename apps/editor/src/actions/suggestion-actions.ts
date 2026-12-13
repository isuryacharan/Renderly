// Actions for a suggestion (S16.2, decision 0062): looking at it in the viewer, accepting it in the
// sequence's place or as a compound clip, and discarding it. Only the person has these; a script
// can make a suggestion but not accept one.

import type { Action, ActionContext } from "./registry";

const waiting = (ctx: ActionContext) => ctx.suggestions?.current?.proposed === true;
const outdated = (ctx: ActionContext) =>
  ctx.suggestions?.current?.draft.stale(ctx.store.committed) === true;

/** Puts the viewer back on the project. */
const showProject = (ctx: ActionContext) => ctx.view.set({ suggestion: null });
const paused = (ctx: ActionContext) => ctx.link?.pause() ?? Promise.resolve();

export const SUGGESTION_ACTIONS: Action[] = [
  {
    id: "suggestion.show",
    label: "Show the suggestion",
    group: "Project",
    icon: "source-preview",
    enabled: waiting,
    reason: (ctx) => (waiting(ctx) ? null : "No suggestion is waiting."),
    pressed: (ctx) => ctx.view.get().suggestion !== null,
    run: async (ctx) => {
      const draft = ctx.suggestions?.current?.draft;
      if (!draft) return;
      await paused(ctx);
      const { source, suggestion } = ctx.view.get();
      if (suggestion) return showProject(ctx);
      ctx.view.set({
        suggestion: { project: draft.project, sequence: draft.sequence },
        selection: [],
        ...(source ? { source: null, playhead: source.resume } : {}),
      });
    },
  },
  {
    id: "suggestion.replace",
    label: "Use the suggestion",
    group: "Project",
    icon: "check",
    enabled: (ctx) => waiting(ctx) && !ctx.readOnly && !outdated(ctx),
    reason: (ctx) =>
      !waiting(ctx)
        ? "No suggestion is waiting."
        : outdated(ctx)
          ? "The sequence has changed since the suggestion was started. Insert it instead."
          : null,
    run: async (ctx) => {
      await paused(ctx);
      showProject(ctx);
      const result = ctx.suggestions?.replace();
      if (result && !result.ok) ctx.notify?.(result.error.message);
    },
  },
  {
    id: "suggestion.insert",
    label: "Insert the suggestion at the playhead",
    group: "Project",
    icon: "compound",
    enabled: (ctx) => waiting(ctx) && !ctx.readOnly,
    reason: (ctx) => (waiting(ctx) ? null : "No suggestion is waiting."),
    run: async (ctx) => {
      await paused(ctx);
      showProject(ctx);
      const { sequence, playhead } = ctx.view.get();
      const into = sequence ?? ctx.store.project.sequences[0]?.id;
      if (!into) return;
      const result = ctx.suggestions?.insert(into, playhead, "Suggestion");
      if (result && !result.ok) ctx.notify?.(result.error.message);
      else if (result?.clip) ctx.view.set({ selection: [result.clip] });
    },
  },
  {
    id: "suggestion.discard",
    label: "Discard the suggestion",
    group: "Project",
    icon: "delete",
    enabled: (ctx) => Boolean(ctx.suggestions?.current),
    reason: (ctx) => (ctx.suggestions?.current ? null : "There is no suggestion."),
    run: async (ctx) => {
      await paused(ctx);
      showProject(ctx);
      ctx.suggestions?.drop("discarded");
    },
  },
];

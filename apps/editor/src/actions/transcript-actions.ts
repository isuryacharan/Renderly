// Transcript actions (S11.5): deleting and restoring the selected words, and reviewing filler
// words and silences. The panel (transcript/TranscriptPanel.tsx) attaches its selection as
// `ctx.transcript` while it shows; each edit is one command, so one undo step.

import type { Action, ActionContext } from "./registry";

const writable = (ctx: ActionContext) => !ctx.readOnly;

export const TRANSCRIPT_ACTIONS: readonly Action[] = [
  {
    id: "transcript.show",
    label: "Edit by the transcript",
    group: "Timeline",
    icon: "transcript",
    enabled: (ctx) => Boolean(ctx.libraryTab),
    run: (ctx) => {
      if (ctx.layout && !ctx.layout.shown("library")) ctx.layout.toggle("library");
      ctx.libraryTab?.("transcript");
    },
  },
  {
    id: "transcript.delete",
    label: "Delete the selected words",
    group: "Edit",
    icon: "delete",
    keys: ["Delete", "Backspace"],
    scope: ".transcript__list",
    enabled: (ctx) => writable(ctx) && (ctx.transcript?.selected().playing ?? 0) > 0,
    run: (ctx) => ctx.transcript?.remove(),
  },
  {
    id: "transcript.restore",
    label: "Restore the selected removed words",
    group: "Edit",
    icon: "restore",
    enabled: (ctx) => writable(ctx) && (ctx.transcript?.selected().removed ?? 0) > 0,
    run: (ctx) => ctx.transcript?.restore(),
  },
  {
    id: "transcript.review",
    label: "Review filler words and silences",
    group: "Edit",
    icon: "list",
    enabled: (ctx) => Boolean(ctx.transcript?.hasWords),
    pressed: (ctx) => ctx.transcript?.reviewing ?? false,
    run: (ctx) => ctx.transcript?.setReviewing(!ctx.transcript.reviewing),
  },
  {
    id: "transcript.removeTicked",
    label: "Remove the ticked filler words and silences",
    group: "Edit",
    icon: "delete",
    enabled: (ctx) => writable(ctx) && (ctx.transcript?.ticked() ?? 0) > 0,
    run: (ctx) => ctx.transcript?.removeTicked(),
  },
  {
    // From the panel for one recording (`media`); from the palette for the first without words.
    id: "transcript.transcribe",
    label: "Transcribe the sequence's speech",
    group: "Media",
    icon: "captions",
    enabled: (ctx) => Boolean(ctx.speech && ctx.transcript?.missing()),
    run: (ctx, args) => {
      const media = (args?.["media"] as string | undefined) ?? ctx.transcript?.missing();
      if (media) ctx.speech?.transcribe(media);
    },
  },
];

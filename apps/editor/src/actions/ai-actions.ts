// Speech recognition's actions (S4.7): the speech models list, a download (after consent), its
// cancel, removing a model, and transcribing a media item's speech. The per-model actions run
// with the model's id from their button (`needsArgs`). None has a default key.

import type { Action, ActionContext } from "./registry";

const modelArg = (args?: Record<string, unknown>) =>
  typeof args?.["model"] === "string" ? args["model"] : null;

/** The media item an action is for: given, or the focused bin item. */
const mediaArg = (ctx: ActionContext, args?: Record<string, unknown>) =>
  (args?.["media"] as string | undefined) ?? ctx.bin?.focused() ?? null;

export const AI_ACTIONS: readonly Action[] = [
  {
    id: "ai.models",
    label: "Speech models",
    group: "Media",
    icon: "captions",
    enabled: (ctx) => !!ctx.speech,
    run: (ctx) => ctx.speech?.openModels(),
  },
  {
    id: "ai.download",
    needsArgs: true,
    label: "Download",
    group: "Media",
    icon: "download",
    enabled: (ctx) => !!ctx.speech,
    run: (ctx, args) => {
      const model = modelArg(args);
      if (model) ctx.speech?.askDownload(model);
    },
  },
  {
    id: "ai.confirmDownload",
    needsArgs: true,
    label: "Download",
    group: "Media",
    icon: "download",
    enabled: (ctx) => !!ctx.speech,
    run: (ctx, args) => {
      const model = modelArg(args);
      if (model) ctx.speech?.download(model);
    },
  },
  {
    id: "ai.cancelDownload",
    needsArgs: true,
    label: "Cancel download",
    group: "Media",
    icon: "close",
    enabled: (ctx) => !!ctx.speech,
    run: (ctx, args) => {
      const model = modelArg(args);
      if (model) ctx.speech?.cancelDownload(model);
    },
  },
  {
    id: "ai.removeModel",
    needsArgs: true,
    label: "Remove",
    group: "Media",
    icon: "delete",
    enabled: (ctx) => !!ctx.speech,
    run: async (ctx, args) => {
      const model = modelArg(args);
      if (!model) return;
      try {
        await ctx.speech?.removeModel(model);
      } catch (error) {
        ctx.notify?.(error instanceof Error ? error.message : String(error));
      }
    },
  },
  {
    id: "ai.transcribe",
    label: "Transcribe speech",
    group: "Media",
    icon: "captions",
    enabled: (ctx) => !!ctx.speech && mediaArg(ctx) !== null,
    run: (ctx, args) => {
      const media = mediaArg(ctx, args);
      if (media) ctx.speech?.transcribe(media);
    },
  },
  {
    // The Captions tab and the palette open it for the selected clips, else the in/out range,
    // else the whole sequence; a bin item's menu (`media`) for that item's clips in the sequence.
    id: "ai.generateCaptions",
    label: "Generate captions",
    group: "Timeline",
    icon: "captions",
    enabled: (ctx) => !!ctx.speech && !ctx.readOnly,
    run: (ctx, args) => {
      const media = typeof args?.["media"] === "string" ? args["media"] : undefined;
      ctx.speech?.generateCaptions(media ? { media } : {});
    },
  },
];

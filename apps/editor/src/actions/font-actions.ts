// Font actions (S4.2): open the font picker, add the chosen catalogue font (or one given as
// `choice`) or a font file to the project, remove one, mark a favourite, look for missing fonts
// again. Removing and favourites run with their arguments from the picker's buttons
// (`needsArgs`). None has a default key.

import { fontSettings } from "../fonts/settings";
import type { Action, ActionContext, FontChoice } from "./registry";

const writable = (ctx: ActionContext) => Boolean(ctx.fonts) && !ctx.readOnly;
const text = (args: Record<string, unknown> | undefined, name: string) =>
  typeof args?.[name] === "string" ? args[name] : null;

function choiceArg(args?: Record<string, unknown>): FontChoice | null {
  const choice = args?.["choice"] as Partial<FontChoice> | undefined;
  if (!choice || typeof choice.family !== "string" || typeof choice.weight !== "number")
    return null;
  return {
    family: choice.family,
    weight: choice.weight,
    italic: Boolean(choice.italic),
    axes: choice.axes ?? {},
  };
}

export const FONT_ACTIONS: readonly Action[] = [
  {
    id: "fonts.open",
    label: "Fonts",
    group: "Project",
    icon: "text",
    enabled: (ctx) => Boolean(ctx.fonts),
    run: (ctx) => ctx.fonts?.open(),
  },
  {
    id: "fonts.add",
    label: "Add to the project",
    group: "Project",
    icon: "add",
    enabled: (ctx) => writable(ctx) && Boolean(ctx.fonts?.chosen),
    run: async (ctx, args) => {
      const choice = choiceArg(args) ?? ctx.fonts?.chosen ?? null;
      if (!choice || !ctx.fonts) return;
      const problem = await ctx.fonts.add(choice);
      if (problem) ctx.notify?.(problem);
    },
  },
  {
    id: "fonts.addLocal",
    label: "Add a font file",
    group: "Project",
    icon: "import",
    enabled: writable,
    run: (ctx) => ctx.fonts?.addLocal(),
  },
  {
    id: "fonts.remove",
    label: "Remove the font",
    group: "Project",
    icon: "delete",
    needsArgs: true,
    enabled: writable,
    run: (ctx, args) => {
      const id = text(args, "id");
      const problem = id ? ctx.fonts?.remove(id) : null;
      if (problem) ctx.notify?.(problem);
    },
  },
  {
    id: "fonts.favourite",
    label: "Favourite font",
    group: "Project",
    icon: "favourite",
    needsArgs: true,
    run: (_ctx, args) => {
      const family = text(args, "family");
      if (family) fontSettings.toggleFavourite(family);
    },
  },
  {
    id: "fonts.retry",
    label: "Look for missing fonts again",
    group: "Project",
    icon: "refresh",
    enabled: (ctx) => Boolean(ctx.fonts),
    run: (ctx) => ctx.fonts?.retry(),
  },
];

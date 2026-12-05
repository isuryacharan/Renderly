// Typing on a text clip in the viewer (S4.4). `text.edit` starts it (Enter with one text clip
// selected, or a double-click on the text); the others work while it runs and, for their keys,
// only from the text tool's field (`TEXT_EDITOR` scope): the editor's own Ctrl+Z, Ctrl+A or
// Ctrl+I do not fire while typing.

import { TEXT_EDITOR, type Action, type ActionContext } from "./registry";

const editing = (ctx: ActionContext) => ctx.textEditing?.active ?? false;
const hasSelection = (ctx: ActionContext) =>
  editing(ctx) && (ctx.textEditing?.selection() ?? null) !== null;

/** Tells the person why, when an action could not do its work. */
const report = (ctx: ActionContext, problem: string | null | undefined) => {
  if (problem) ctx.notify?.(problem);
};

export const TEXT_EDIT_ACTIONS: readonly Action[] = [
  {
    id: "text.edit",
    label: "Edit the text on the viewer",
    group: "Edit",
    icon: "text",
    keys: ["Enter"],
    enabled: (ctx) =>
      !ctx.readOnly && !editing(ctx) && !!ctx.textEditing && ctx.textEditing.whyNot() === null,
    run: (ctx) => report(ctx, ctx.textEditing?.start()),
  },
  {
    id: "text.commitEdit",
    label: "Finish editing the text",
    group: "Edit",
    icon: "check",
    keys: ["Mod+Enter"],
    scope: TEXT_EDITOR,
    enabled: editing,
    run: (ctx) => ctx.textEditing?.commit(),
  },
  {
    id: "text.cancelEdit",
    label: "Cancel editing the text",
    group: "Edit",
    icon: "close",
    enabled: editing,
    run: (ctx) => ctx.textEditing?.cancel(),
  },
  {
    id: "text.bold",
    label: "Bold (selected text)",
    group: "Edit",
    keys: ["Mod+B"],
    scope: TEXT_EDITOR,
    enabled: hasSelection,
    run: (ctx) => report(ctx, ctx.textEditing?.toggle("bold")),
  },
  {
    id: "text.italic",
    label: "Italic (selected text)",
    group: "Edit",
    keys: ["Mod+I"],
    scope: TEXT_EDITOR,
    enabled: hasSelection,
    run: (ctx) => report(ctx, ctx.textEditing?.toggle("italic")),
  },
  {
    id: "text.undoTyping",
    label: "Undo typing",
    group: "Edit",
    icon: "undo",
    keys: ["Mod+Z"],
    scope: TEXT_EDITOR,
    enabled: (ctx) => ctx.textEditing?.canUndo() ?? false,
    run: (ctx) => ctx.textEditing?.undo(),
  },
  {
    id: "text.redoTyping",
    label: "Redo typing",
    group: "Edit",
    icon: "redo",
    keys: ["Mod+Shift+Z"],
    scope: TEXT_EDITOR,
    enabled: (ctx) => ctx.textEditing?.canRedo() ?? false,
    run: (ctx) => ctx.textEditing?.redo(),
  },
  {
    id: "text.selectAllText",
    label: "Select all the text",
    group: "Edit",
    keys: ["Mod+A"],
    scope: TEXT_EDITOR,
    enabled: editing,
    run: (ctx) => ctx.textEditing?.selectAll(),
  },
];

// The keyboard shortcuts page of the user guide (`docs/guide/shortcuts.md`), generated from the
// actions registry and the keymap presets, so the guide cannot drift from the app. The test next
// to this file fails when the committed page is stale; `pnpm docs:shortcuts` rewrites it.

import { KEYMAP_PRESETS } from "./keymap";
import { ACTION_GROUPS, TEXT_EDITOR, type Action } from "./registry";

/** Where a scoped key works, in words for the guide. Every scope in the registry must be here. */
export const SCOPE_WORDS: Readonly<Record<string, string>> = {
  "[data-media-id]": "on a focused library item",
  [TEXT_EDITOR]: "while typing a text in the viewer",
  ".captions__list": "in the caption list",
  ".transcript__list": "in the transcript",
};

const KEY_NAMES: Record<string, string> = {
  Mod: "Ctrl",
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  Escape: "Esc",
};

/** A key as the guide writes it: "Ctrl+Shift+Z", "Shift+←". Ctrl is Cmd on a Mac (said once). */
export function docKey(key: string): string {
  return key
    .split("+")
    .map((part) => KEY_NAMES[part] ?? part)
    .join("+");
}

const cell = (text: string) => text.replace(/\|/g, "\\|");
const keyCell = (keys: readonly string[]) =>
  keys.map((key) => `<kbd>${cell(docKey(key))}</kbd>`).join(" or ");

/** The page, from every registered action (the editor's lists, in registration order). */
export function shortcutDocs(actions: readonly Action[]): string {
  const byId = new Map(actions.map((action) => [action.id, action]));
  const keyed = actions.filter((action) => !action.needsArgs && (action.keys?.length ?? 0) > 0);
  const out: string[] = [
    "<!-- Generated from apps/editor/src/actions by `pnpm docs:shortcuts`; do not edit. -->",
    "",
    "# Keyboard shortcuts",
    "",
    "These are the default keys. Ctrl means Cmd on a Mac, and Alt is Option. Shortcuts do not",
    "fire while you type in a field, while a dialog or menu is open, or (for Space and Enter) on a",
    "focused button.",
    "",
    "Every action, with or without a key, is in the command palette (<kbd>Ctrl+K</kbd>). In the",
    "app, the **Keyboard shortcuts** button in the editor's toolbar (<kbd>?</kbd>) lists the keys",
    "you use now, and its **Print the shortcuts** button prints them. To change a key, open",
    "**Change keyboard shortcuts…** from the same list: see [Changing keys](#changing-keys).",
    "",
  ];
  for (const group of ACTION_GROUPS) {
    const rows = keyed.filter((action) => action.group === group);
    if (rows.length === 0) continue;
    out.push(`## ${group}`, "", "| Action | Keys |", "|---|---|");
    for (const action of rows) {
      const where = action.scope ? SCOPE_WORDS[action.scope] : undefined;
      if (action.scope && !where) throw new Error(`No words for the scope ${action.scope}`);
      const label = where ? `${action.label} (${where})` : action.label;
      out.push(`| ${cell(label)} | ${keyCell(action.keys ?? [])} |`);
    }
    out.push("");
  }
  out.push(
    "## Changing keys",
    "",
    "**Change keyboard shortcuts…** opens the keymap editor. Choose a preset, then change any",
    "action's keys; a key used twice in the same place is shown on both rows and must be fixed",
    "before you can save. Tab, Shift+Tab, Esc and the browser's own keys (Ctrl+W, Ctrl+T, Ctrl+N,",
    "Ctrl+Q and their Shift forms) cannot be chosen. The keymap is kept in this browser, not in",
    "the project. The same dialog chooses which modifier zooms the timeline with the mouse wheel",
    "and which scrolls its tracks.",
    "",
  );
  for (const preset of KEYMAP_PRESETS) {
    const changed = Object.entries(preset.keys);
    if (changed.length === 0) continue;
    out.push(
      `### ${preset.name} preset`,
      "",
      preset.description,
      "",
      "| Action | Keys |",
      "|---|---|",
    );
    for (const [id, keys] of changed) {
      const action = byId.get(id);
      if (!action) throw new Error(`The ${preset.name} preset names no action ${id}`);
      out.push(`| ${cell(action.label)} | ${keyCell(keys)} |`);
    }
    out.push("");
  }
  return `${out.join("\n").trimEnd()}\n`;
}

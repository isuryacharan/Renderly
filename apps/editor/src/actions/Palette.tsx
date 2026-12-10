// The command palette (S2.10): every action in the registry, found by typing part of its name or
// its group, run with Enter. It shows each action's current shortcut; actions that cannot run now
// are listed dimmed and do nothing.

import { Icon } from "@renderly/ui/react";
import { useEffect, useId, useRef, useState } from "react";
import { wordsScore } from "./fuzzy";
import { useActions } from "./react";
import type { Action } from "./registry";

interface Entry {
  action: Action;
  enabled: boolean;
  shortcut: string | undefined;
}

/** Actions matching a query, best first; with no query, those that can run first. */
export function rankActions(
  list: readonly Action[],
  query: string,
  isEnabled: (id: string) => boolean,
): Action[] {
  const shown = list.filter((a) => !a.needsArgs && a.id !== "help.palette");
  if (!query.trim()) {
    const enabled = shown.filter((a) => isEnabled(a.id));
    return [...enabled, ...shown.filter((a) => !enabled.includes(a))];
  }
  return shown
    .map((action) => {
      const label = wordsScore(query, action.label);
      const both = wordsScore(query, `${action.group} ${action.label}`);
      // The name counts more than the group.
      const score = Math.max(label === null ? -Infinity : label + 2, both ?? -Infinity);
      return { action, score: score + (isEnabled(action.id) ? 1 : 0) };
    })
    .filter((s) => s.score > -Infinity)
    .sort((a, b) => b.score - a.score)
    .map((s) => s.action);
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="r-dialog r-palette"
      aria-label="Find an action"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        // A click on the scrim (the dialog element itself, outside its content) closes it.
        if (event.target === ref.current) onClose();
      }}
    >
      {/* Mounted only while open, so every opening starts with an empty search. */}
      {open && (
        <PaletteBody
          onRun={(run) => {
            // Close first, so focus is back where it was and the action's own dialogs can open.
            ref.current?.close();
            onClose();
            run();
          }}
        />
      )}
    </dialog>
  );
}

function PaletteBody({ onRun }: { onRun: (run: () => void) => void }) {
  const actions = useActions();
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  // Re-read on every render: useActions re-renders whenever an enabled state may have changed.
  const entries: Entry[] = rankActions(actions.list(), query, (a) => actions.isEnabled(a)).map(
    (action) => ({
      action,
      enabled: actions.isEnabled(action.id),
      shortcut: actions.shortcut(action.id),
    }),
  );
  const current = entries[Math.min(active, entries.length - 1)];

  useEffect(() => {
    list.current
      ?.querySelector("[data-highlighted]")
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active, query]);

  const runEntry = (entry: Entry | undefined) => {
    if (!entry?.enabled) return;
    onRun(() => actions.run(entry.action.id));
  };

  return (
    <>
      <label className="r-field r-palette__search">
        <Icon name="search" />
        <input
          autoFocus
          type="text"
          role="combobox"
          aria-label="Action name"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          {...(current ? { "aria-activedescendant": `${id}-${current.action.id}` } : {})}
          placeholder="Type to find an action"
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            const n = entries.length;
            if (n === 0) return;
            const moves: Record<string, number> = {
              ArrowDown: 1,
              ArrowUp: -1,
              PageDown: 8,
              PageUp: -8,
            };
            const by = moves[event.key];
            if (by !== undefined) {
              event.preventDefault();
              const from = Math.min(active, n - 1);
              const next = Math.abs(by) === 1 ? (from + by + n) % n : from + by;
              setActive(Math.max(0, Math.min(n - 1, next)));
            } else if (event.key === "Enter") {
              event.preventDefault();
              runEntry(current);
            }
          }}
        />
      </label>
      <ul
        ref={list}
        id={`${id}-list`}
        role="listbox"
        aria-label="Actions"
        className="r-palette__list"
      >
        {entries.map((entry, i) => (
          <li
            key={entry.action.id}
            id={`${id}-${entry.action.id}`}
            role="option"
            aria-selected={entry === current}
            aria-disabled={!entry.enabled}
            className="r-menu__item"
            data-highlighted={entry === current ? "" : undefined}
            onMouseMove={() => setActive(i)}
            onClick={() => runEntry(entry)}
          >
            <span className="r-palette__label">{entry.action.label}</span>
            <span className="r-palette__group">{entry.action.group}</span>
            {entry.shortcut && <span className="r-menu__shortcut">{entry.shortcut}</span>}
          </li>
        ))}
      </ul>
      <p className="r-palette__hint" aria-live="polite">
        {entries.length === 0
          ? "No action matches."
          : current && !current.enabled
            ? `${current.action.label} cannot run now.${
                actions.whyDisabled(current.action.id)
                  ? ` ${actions.whyDisabled(current.action.id)}`
                  : ""
              }`
            : `${entries.length} actions · Enter runs the highlighted one · Esc closes`}
      </p>
    </>
  );
}

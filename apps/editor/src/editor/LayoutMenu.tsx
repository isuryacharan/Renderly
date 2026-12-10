// The toolbar's layout menu and the dialog that saves a layout by name (S2.10). Every item runs an
// action: the presets, the saved layouts (by name), showing the side panels, saving, and the
// interface size.

import { Button, Dialog, IconButton, Icon, MenuButton, type MenuEntry } from "@renderly/ui/react";
import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { actionItem, useActions } from "../actions/react";
import { SCALES } from "../scale";
import type { LayoutStore } from "./layouts";

export function LayoutMenu({ layouts }: { layouts: LayoutStore }) {
  const actions = useActions();
  const saved = useSyncExternalStore(
    (listener) => layouts.subscribe(listener),
    () => layouts.saved,
  );
  const toggle = (id: string): MenuEntry => ({
    ...actionItem(actions, id),
    checked: actions.isPressed(id) ?? false,
  });
  const items: MenuEntry[] = [
    toggle("layout.edit"),
    toggle("layout.colour"),
    toggle("layout.vertical"),
    toggle("layout.captions"),
    ...(saved.length
      ? [
          "separator" as const,
          ...saved.map((entry): MenuEntry => ({
            label: entry.name,
            onSelect: () => actions.run("layout.apply", { name: entry.name }),
          })),
        ]
      : []),
    "separator",
    toggle("layout.library"),
    toggle("layout.inspector"),
    "separator",
    actionItem(actions, "layout.save"),
    // The interface size, with the panels it scales (decision 0025).
    "separator",
    ...SCALES.map((scale) => toggle(`interface.scale${Math.round(scale * 100)}`)),
  ];
  return (
    <MenuButton
      className="r-button r-button--sm r-button--icon"
      label={<Icon name="layout" />}
      aria-label="Layout"
      tooltip="Layout"
      items={items}
    />
  );
}

/** Names the current layout and saves it; lists the saved ones with a way to delete each. */
export function SaveLayoutDialog({
  open,
  onClose,
  layouts,
}: {
  open: boolean;
  onClose: () => void;
  layouts: LayoutStore;
}) {
  const actions = useActions();
  const saved = useSyncExternalStore(
    (listener) => layouts.subscribe(listener),
    () => layouts.saved,
  );
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const field = useId();
  useEffect(() => {
    if (open) {
      setName("");
      setError(null);
    }
  }, [open]);
  const replaces = saved.some((s) => s.name === name.trim().replace(/\s+/g, " "));
  const save = () => {
    const result = layouts.save(name);
    if (!result.ok) return setError(result.reason);
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Save the layout"
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={save}>
            {replaces ? "Replace" : "Save"}
          </Button>
        </>
      }
    >
      <p className="r-dialog__text">
        Saves the panel sizes and which panels show, for every project in this browser.
      </p>
      <label htmlFor={field} className="text-small">
        Name
      </label>
      <div className={`r-field${error ? " r-field--invalid" : ""}`}>
        <input
          id={field}
          autoFocus
          type="text"
          maxLength={40}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              save();
            }
          }}
        />
      </div>
      {error && (
        <p className="layouts__error" role="alert">
          <Icon name="error" />
          {error}
        </p>
      )}
      {replaces && <p className="r-dialog__text">A layout with this name is replaced.</p>}
      {saved.length > 0 && (
        <ul className="layouts__saved" aria-label="Saved layouts">
          {saved.map((entry) => (
            <li key={entry.name} className="layouts__row">
              <span>{entry.name}</span>
              <IconButton
                icon="delete"
                size="sm"
                label={`Delete the layout ${entry.name}`}
                onClick={() => actions.run("layout.remove", { name: entry.name })}
              />
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

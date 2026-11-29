// The keymap editor (S2.10): choose a preset keymap, then add or remove keys per action. Changes
// are a draft until Save; a key that runs two actions in the same place is shown on both and Save
// stays off until one of them changes, so a clash never reaches the stored keymap.

import { Button, Dialog, Icon, IconButton, useToast } from "@renderly/ui/react";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { wordsScore } from "./fuzzy";
import {
  findConflicts,
  isModifierPress,
  KEYMAP_PRESETS,
  overridesFor,
  presetById,
  presetKeys,
  refusedKey,
  resolveKeymap,
  sameKeys,
  type KeyBindings,
  type KeymapStore,
} from "./keymap";
import { ACTION_GROUPS, useActions } from "./react";
import { eventKey, formatKey, type Action } from "./registry";

export function KeymapDialog({
  open,
  onClose,
  keymap,
}: {
  open: boolean;
  onClose: () => void;
  keymap: KeymapStore;
}) {
  const actions = useActions();
  const toast = useToast();
  const list = actions.list().filter((a) => !a.needsArgs);
  const [preset, setPreset] = useState(keymap.get().preset);
  const [draft, setDraft] = useState<KeyBindings>(() => resolveKeymap(list, keymap.get()));
  const [capturing, setCapturing] = useState<string | null>(null);
  const [note, setNote] = useState<{ id: string; text: string } | null>(null);
  const [filter, setFilter] = useState("");
  const capturingRef = useRef(capturing);
  capturingRef.current = capturing;

  // Each opening starts from what is saved.
  useEffect(() => {
    if (!open) return;
    const settings = keymap.get();
    setPreset(settings.preset);
    setDraft(resolveKeymap(actions.list(), settings));
    setCapturing(null);
    setNote(null);
    setFilter("");
  }, [open, keymap, actions]);

  const conflicts = findConflicts(list, draft);
  const clashes = new Map<string, { key: string; others: string[] }[]>();
  for (const c of conflicts)
    for (const id of c.ids)
      clashes.set(id, [
        ...(clashes.get(id) ?? []),
        { key: c.key, others: c.ids.filter((other) => other !== id) },
      ]);

  const setKeys = (id: string, keys: readonly string[]) => setDraft((d) => ({ ...d, [id]: keys }));
  const label = (id: string) => actions.get(id).label;

  const choosePreset = (id: string) => {
    setPreset(id);
    setDraft(resolveKeymap(list, { version: 1, preset: id, overrides: {} }));
    setNote(null);
  };

  const capture = (action: Action, event: ReactKeyboardEvent) => {
    if (capturing !== action.id) return;
    if (event.key === "Tab") return setCapturing(null); // focus moves on, nothing is bound
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") return setCapturing(null);
    if (isModifierPress(event.key)) return; // wait for the key that goes with it
    const key = eventKey(event.nativeEvent);
    const refused = refusedKey(key);
    if (refused)
      return setNote({ id: action.id, text: `${formatKey(key)} cannot be used. ${refused}` });
    const keys = draft[action.id] ?? [];
    if (!keys.includes(key)) setKeys(action.id, [...keys, key]);
    setNote(null);
    setCapturing(null);
  };

  const save = () => {
    if (conflicts.length > 0) return;
    const stored = keymap.set({ version: 1, preset, overrides: overridesFor(list, preset, draft) });
    onClose();
    toast(
      stored
        ? "Shortcuts saved"
        : "Shortcuts changed for this page only: the browser would not store them",
    );
  };

  const matches = (action: Action) =>
    !filter.trim() ||
    wordsScore(filter, `${action.group} ${action.label}`) !== null ||
    (draft[action.id] ?? []).some((k) =>
      formatKey(k).toLowerCase().includes(filter.trim().toLowerCase()),
    );

  return (
    <Dialog
      open={open}
      wide
      onClose={() => (capturingRef.current ? setCapturing(null) : onClose())}
      title="Change keyboard shortcuts"
      actions={
        <>
          <Button className="keymap__reset-all" onClick={() => choosePreset("default")}>
            Reset all
          </Button>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={conflicts.length > 0} onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <div className="keymap__top">
        <label className="keymap__preset">
          <span className="text-small">Keymap</span>
          <span className="r-field">
            <select value={preset} onChange={(event) => choosePreset(event.target.value)}>
              {KEYMAP_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </span>
        </label>
        <label className="r-field keymap__filter">
          <Icon name="search" />
          <input
            type="search"
            aria-label="Find a shortcut"
            placeholder="Find an action or a key"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </label>
      </div>
      <p className="r-dialog__text">
        {presetById(preset).description} Choosing a keymap replaces your own changes.
      </p>
      {conflicts.length > 0 && (
        <p className="keymap__summary" role="alert">
          <Icon name="warning" />
          <span>
            <strong>Clash.</strong>{" "}
            {conflicts.length === 1
              ? `${formatKey(conflicts[0]?.key ?? "")} runs more than one action.`
              : `${conflicts.length} keys run more than one action.`}{" "}
            Remove or change one of each to save.
          </span>
        </p>
      )}
      <div className="keymap" tabIndex={-1}>
        {ACTION_GROUPS.map((group) => {
          const rows = list.filter((a) => a.group === group && matches(a));
          if (rows.length === 0) return null;
          return (
            <section key={group} className="keymap__group" aria-label={group}>
              <h3 className="text-body-strong keymap__title">{group}</h3>
              {rows.map((action) => {
                const keys = draft[action.id] ?? [];
                const changed = !sameKeys(keys, presetKeys(action, preset));
                const clash = clashes.get(action.id);
                return (
                  <div
                    key={action.id}
                    className="keymap__row"
                    data-action={action.id}
                    {...(clash ? { "data-clash": "" } : {})}
                  >
                    <span className="keymap__label">{action.label}</span>
                    <span className="keymap__keys">
                      {keys.map((key) => (
                        <span key={key} className="keymap__key">
                          <kbd className="shortcuts__key">{formatKey(key)}</kbd>
                          <IconButton
                            icon="close"
                            size="sm"
                            label={`Remove ${formatKey(key)} from ${action.label}`}
                            onClick={() =>
                              setKeys(
                                action.id,
                                keys.filter((k) => k !== key),
                              )
                            }
                          />
                        </span>
                      ))}
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={
                          capturing === action.id
                            ? `Press the new key for ${action.label}`
                            : `Add a key to ${action.label}`
                        }
                        {...(capturing === action.id ? { "data-capturing": "" } : {})}
                        onClick={() => {
                          setNote(null);
                          setCapturing(capturing === action.id ? null : action.id);
                        }}
                        onKeyDown={(event) => capture(action, event)}
                        onBlur={() => capturing === action.id && setCapturing(null)}
                      >
                        {capturing === action.id ? "Press a key…" : "Add key"}
                      </Button>
                      {changed ? (
                        <IconButton
                          icon="reset"
                          size="sm"
                          label={`Reset ${action.label} to the keymap's keys`}
                          onClick={() => setKeys(action.id, presetKeys(action, preset))}
                        />
                      ) : (
                        <span className="keymap__spacer" />
                      )}
                    </span>
                    {clash?.map(({ key, others }) => (
                      <p key={key} className="keymap__clash">
                        <Icon name="warning" />
                        <span>
                          <strong>Clash.</strong> {formatKey(key)} also runs{" "}
                          {others.map(label).join(" and ")}.
                        </span>
                      </p>
                    ))}
                    {note?.id === action.id && <p className="keymap__note">{note.text}</p>}
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
    </Dialog>
  );
}

// Dialogs and the panel of the editing actions (S2.9): the paste attributes chooser, the marker
// editor and the undo history. The actions open them through `ctx.dialogs`.

import {
  MARKER_COLORS,
  type MarkerColor,
  type Project,
  type ProjectStore,
  type ViewStore,
} from "@renderly/core";
import { Button, Dialog, useToast } from "@renderly/ui/react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ActionButton, useActions } from "../actions/react";
import { t } from "../i18n";
import {
  ATTRIBUTE_NAMES,
  clipboard,
  pastableAttributes,
  pasteAttributesCommand,
} from "../timeline/clipboard";

const COLOR_WORDS: Record<MarkerColor, string> = {
  accent: t("dialogs.color.accent"),
  red: t("dialogs.color.red"),
  orange: t("dialogs.color.orange"),
  yellow: t("dialogs.color.yellow"),
  green: t("dialogs.color.green"),
  teal: t("dialogs.color.teal"),
  blue: t("dialogs.color.blue"),
  purple: t("dialogs.color.purple"),
  pink: t("dialogs.color.pink"),
};

export function EditingDialogs({
  store,
  project,
  view,
}: {
  store: ProjectStore;
  project: Project;
  view: ViewStore;
}) {
  const actions = useActions();
  const toast = useToast();
  const [pasting, setPasting] = useState<string[] | null>(null);
  const [marker, setMarker] = useState<string | null>(null);
  const [history, setHistory] = useState(false);

  useEffect(() => {
    actions.attach({
      notify: (message, kind = "danger") => toast(message, { kind }),
      inform: (message) => toast(message),
      dialogs: {
        pasteAttributes: () => setPasting(pastableAttributes(clipboard.get())),
        editMarker: (id) => setMarker(id),
        historyOpen: history,
        toggleHistory: () => setHistory((open) => !open),
      },
    });
  }, [actions, toast, history]);
  useEffect(
    () => () => actions.attach({ dialogs: null, notify: undefined, inform: undefined }),
    [actions],
  );
  // The clipboard is not project state: buttons re-read paste's enabled state when it changes.
  useEffect(() => clipboard.subscribe(() => actions.changed()), [actions]);

  const sequence =
    project.sequences.find((s) => s.id === view.get().sequence) ?? project.sequences[0];

  return (
    <>
      <PasteAttributesDialog
        key={pasting === null ? "closed" : `open:${pasting.join()}`}
        types={pasting}
        onClose={() => setPasting(null)}
        onPaste={(types) => {
          const data = clipboard.get();
          const selected = new Set(view.get().selection);
          const targets =
            sequence?.tracks
              .filter((t) => !t.locked)
              .flatMap((t) => t.clips.filter((c) => selected.has(c.id)).map((c) => c.id)) ?? [];
          const command = data ? pasteAttributesCommand(data, targets, types) : null;
          setPasting(null);
          if (!command) return;
          const result = store.dispatch(command);
          if (!result.ok) toast(result.error.message, { kind: "danger" });
        }}
      />
      {sequence && marker && (
        <MarkerDialog
          key={marker}
          store={store}
          sequence={sequence.id}
          marker={sequence.markers.find((m) => m.id === marker) ?? null}
          onClose={() => setMarker(null)}
        />
      )}
      {history && <HistoryPanel store={store} />}
    </>
  );
}

function PasteAttributesDialog({
  types,
  onClose,
  onPaste,
}: {
  types: string[] | null;
  onClose: () => void;
  onPaste: (types: string[]) => void;
}) {
  // Every attribute is ticked when it opens (it remounts each time: see its key).
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(types ?? []));
  return (
    <Dialog
      open={types !== null}
      onClose={onClose}
      title={t("dialogs.paste.title")}
      actions={
        <>
          <Button onClick={onClose}>{t("dialogs.cancel")}</Button>
          <Button
            variant="primary"
            disabled={chosen.size === 0}
            onClick={() => onPaste([...chosen])}
          >
            {t("dialogs.paste.confirm")}
          </Button>
        </>
      }
    >
      <p className="paste-attributes__hint">{t("dialogs.paste.hint")}</p>
      <fieldset className="paste-attributes">
        <legend className="r-label">{t("dialogs.paste.legend")}</legend>
        {(types ?? []).map((type) => (
          <label key={type} className="r-choice">
            <input
              type="checkbox"
              className="r-checkbox"
              checked={chosen.has(type)}
              onChange={(event) => {
                const next = new Set(chosen);
                if (event.target.checked) next.add(type);
                else next.delete(type);
                setChosen(next);
              }}
            />
            {ATTRIBUTE_NAMES[type] ?? type}
          </label>
        ))}
      </fieldset>
    </Dialog>
  );
}

function MarkerDialog({
  store,
  sequence,
  marker,
  onClose,
}: {
  store: ProjectStore;
  sequence: string;
  marker: { id: string; name: string; note: string; color: MarkerColor } | null;
  onClose: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState(marker?.name ?? "");
  const [note, setNote] = useState(marker?.note ?? "");
  const [color, setColor] = useState<MarkerColor>(marker?.color ?? "accent");
  if (!marker) return null;
  const save = () => {
    const result = store.dispatch({
      type: "marker.set",
      payload: { sequence, id: marker.id, name, note, color },
    });
    if (!result.ok) toast(result.error.message, { kind: "danger" });
    onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={t("dialogs.marker.title")}
      actions={
        <>
          <Button
            variant="danger"
            onClick={() => {
              store.dispatch({ type: "marker.remove", payload: { sequence, id: marker.id } });
              onClose();
            }}
          >
            {t("dialogs.marker.remove")}
          </Button>
          <span className="r-toolbar__spacer" />
          <Button onClick={onClose}>{t("dialogs.cancel")}</Button>
          <Button variant="primary" onClick={save}>
            {t("dialogs.marker.save")}
          </Button>
        </>
      }
    >
      <form
        className="r-form marker-form"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <label htmlFor="marker-name">{t("dialogs.marker.name")}</label>
        <div className="r-field">
          <input
            id="marker-name"
            value={name}
            autoFocus
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <label htmlFor="marker-note">{t("dialogs.marker.note")}</label>
        <div className="r-field">
          <input id="marker-note" value={note} onChange={(event) => setNote(event.target.value)} />
        </div>
        <span className="r-label" id="marker-colour">
          {t("dialogs.marker.colour", { colour: COLOR_WORDS[color] })}
        </span>
        <div className="label-swatches" role="radiogroup" aria-labelledby="marker-colour">
          {MARKER_COLORS.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={option === color}
              aria-label={COLOR_WORDS[option]}
              title={COLOR_WORDS[option]}
              className={`label-swatch label-swatch--${option}`}
              onClick={() => setColor(option)}
            />
          ))}
        </div>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

/** The undo history: every step from the project's opening, the current one marked. */
function HistoryPanel({ store }: { store: ProjectStore }) {
  const actions = useActions();
  useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.revision,
  );
  const done = [...store.undoLabels].reverse();
  const undone = store.redoLabels;
  const steps = [t("dialogs.history.opened"), ...done, ...undone];
  const current = done.length;
  return (
    <aside className="r-popover history-panel" aria-label={t("dialogs.history.label")}>
      <div className="history-panel__header">
        <h2 className="text-body-strong">{t("dialogs.history.title")}</h2>
        <ActionButton id="edit.history" />
      </div>
      <ol className="history-panel__list">
        {steps.map((label, i) => (
          <li key={i}>
            <button
              type="button"
              className={`history-panel__step${i === current ? " history-panel__step--current" : ""}${
                i > current ? " history-panel__step--undone" : ""
              }`}
              aria-current={i === current ? "step" : undefined}
              disabled={i === current || !actions.isEnabled("edit.historyGo")}
              onClick={() => actions.run("edit.historyGo", { steps: i - current })}
            >
              {label}
            </button>
          </li>
        ))}
      </ol>
    </aside>
  );
}

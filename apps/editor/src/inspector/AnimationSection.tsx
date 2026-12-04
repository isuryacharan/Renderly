// The inspector's Animation tab (S3.10): animation presets from packs, by kind (in, out, over the
// whole clip), each applied to the selected clips as ordinary keyframes in one undo step
// (`presets.apply`), and "Save as pack item" for the clip's own transform animation. Also holds
// the shared "Save as pack item" button, used by the Colour and Speed tabs too.

import type { Clip } from "@renderly/core";
import { Button, Dialog, PropertySection } from "@renderly/ui/react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ActionTextButton, useActions } from "../actions/react";
import { t } from "../i18n";
import { itemLibrary } from "../items/library";
import type { SavedKind } from "../items/personal-pack";

const KINDS = [
  ["animation-in", "inspector.animation.in"],
  ["animation-out", "inspector.animation.out"],
  ["animation-combo", "inspector.animation.combo"],
] as const;

export function AnimationSection({ clips, readOnly }: { clips: Clip[]; readOnly: boolean }) {
  useSyncExternalStore(
    (listener) => itemLibrary.subscribe(listener),
    () => itemLibrary.revision,
  );
  // The app's presets are small: fetch their packs as soon as the tab shows.
  useEffect(() => void itemLibrary.loadKinds(["animation", "curve", "adjustment"]), []);
  const presets = itemLibrary.entries("presets");
  return (
    <PropertySection title={t("inspector.animation.section")}>
      <p className="text-small inspector__hint">{t("inspector.animation.hint")}</p>
      {presets.every((p) => !p.category.startsWith("animation-")) && (
        <p className="text-small">{t("inspector.animation.none")}</p>
      )}
      {KINDS.map(([category, label]) => {
        const list = presets.filter((p) => p.category === category);
        if (list.length === 0) return null;
        return (
          <div key={category} className="inspector__group" role="group" aria-label={t(label)}>
            <h4 className="text-caption">{t(label)}</h4>
            <div className="inspector__toggles">
              {list.map((preset) => (
                <span key={preset.key} title={preset.description}>
                  <ActionTextButton id="presets.apply" args={{ key: preset.key }}>
                    {preset.name}
                  </ActionTextButton>
                </span>
              ))}
            </div>
          </div>
        );
      })}
      <div className="inspector__toggles">
        <SaveAsPackItem kind="animation" disabled={readOnly || clips.length !== 1} />
      </div>
    </PropertySection>
  );
}

/** "Save as pack item": asks for a name, then saves the selected clip's settings of `kind`. */
export function SaveAsPackItem({ kind, disabled }: { kind: SavedKind; disabled: boolean }) {
  const actions = useActions();
  const [naming, setNaming] = useState<string | null>(null);
  const save = () => {
    const name = naming?.trim() ?? "";
    if (!name) return;
    setNaming(null);
    void actions.run("items.save", { kind, name });
  };
  return (
    <>
      <Button size="sm" disabled={disabled} onClick={() => setNaming("")}>
        {t("inspector.saveItem")}
      </Button>
      <Dialog
        open={naming !== null}
        onClose={() => setNaming(null)}
        title={t("inspector.saveItem.title")}
        actions={
          <>
            <Button onClick={() => setNaming(null)}>{t("inspector.cancel")}</Button>
            <Button variant="primary" disabled={!naming?.trim()} onClick={save}>
              {t("inspector.adjust.save")}
            </Button>
          </>
        }
      >
        <p className="text-small">{t("inspector.saveItem.hint")}</p>
        <label className="r-field" htmlFor={`save-item-${kind}`}>
          <input
            id={`save-item-${kind}`}
            aria-label={t("inspector.saveItem.name")}
            value={naming ?? ""}
            autoFocus
            onChange={(event) => setNaming(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") save();
            }}
          />
        </label>
      </Dialog>
    </>
  );
}

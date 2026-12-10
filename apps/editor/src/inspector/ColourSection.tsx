// The inspector's colour (S2.6): the LUT (filter slot) with its intensity, then the `adjust`
// component's fourteen controls in three groups, every one keyframable. Presets keep a set of
// adjust values for reuse (in this browser); "Apply to all" copies the selected clip's adjust
// values to every picture clip of the sequence in one undo step. Then colour depth (S6.1-S6.3,
// ColourDepthSection.tsx): wheels, curves and HSL.

import {
  ADJUST_FIELDS,
  ADJUST_POSITIVE,
  type AdjustField,
  type Clip,
  type Project,
  type ProjectStore,
  type Sequence,
} from "@renderly/core";
import {
  Button,
  Dialog,
  Icon,
  PropertyChoice,
  PropertyRow,
  PropertySection,
  Select,
  useToast,
} from "@renderly/ui/react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useActions } from "../actions/react";
import { itemLibrary } from "../items/library";
import { SaveAsPackItem } from "./AnimationSection";
import type { ProjectLuts } from "../colour/luts";
import { t } from "../i18n";
import { useComponentEditor, type Fields } from "./Inspector";
import { ColourDepthSection } from "./ColourDepthSection";

type AdjustFields = Record<AdjustField, number> & Fields;
interface LutFields extends Fields {
  lut: string;
  intensity: number;
}

const LABELS: Record<AdjustField, string> = {
  temperature: t("inspector.adjust.temperature"),
  tint: t("inspector.adjust.tint"),
  exposure: t("inspector.adjust.exposure"),
  contrast: t("inspector.adjust.contrast"),
  highlights: t("inspector.adjust.highlights"),
  shadows: t("inspector.adjust.shadows"),
  whites: t("inspector.adjust.whites"),
  blacks: t("inspector.adjust.blacks"),
  saturation: t("inspector.adjust.saturation"),
  vibrance: t("inspector.adjust.vibrance"),
  sharpen: t("inspector.adjust.sharpen"),
  vignette: t("inspector.adjust.vignette"),
  fade: t("inspector.adjust.fade"),
  grain: t("inspector.adjust.grain"),
};

const GROUPS: { title: string; fields: AdjustField[] }[] = [
  {
    title: t("inspector.adjust.group.light"),
    fields: ["exposure", "contrast", "highlights", "shadows", "whites", "blacks"],
  },
  {
    title: t("inspector.adjust.group.colour"),
    fields: ["temperature", "tint", "saturation", "vibrance"],
  },
  { title: t("inspector.adjust.group.effects"), fields: ["sharpen", "vignette", "fade", "grain"] },
];

// --- presets (kept in this browser, for every project) ---

const PRESETS_KEY = "renderly:adjust-presets";
type Preset = { name: string; values: Partial<Record<AdjustField, number>> };

function loadPresets(): Preset[] {
  try {
    const raw = JSON.parse(localStorage.getItem(PRESETS_KEY) ?? "[]") as unknown;
    return Array.isArray(raw) ? (raw as Preset[]) : [];
  } catch {
    return [];
  }
}

function savePresets(presets: Preset[]): void {
  try {
    localStorage.setItem(PRESETS_KEY, JSON.stringify(presets));
  } catch {
    // private mode: presets last for this page only
  }
}

/** Sets several adjust fields on `clips` as one undo step. */
function applyValues(
  store: ProjectStore,
  clips: string[],
  values: Partial<Record<AdjustField, number>>,
  label: string,
) {
  return store.transaction(label, () =>
    ADJUST_FIELDS.every(
      (field) =>
        store.dispatch({
          type: "component.setMany",
          payload: { clips, component: "adjust", field, value: values[field] ?? 0 },
        }).ok,
    ),
  );
}

export function ColourSection({
  store,
  project,
  sequence,
  clips,
  readOnly,
  luts,
}: {
  store: ProjectStore;
  project: Project;
  sequence: Sequence;
  clips: Clip[];
  readOnly: boolean;
  luts: ProjectLuts;
}) {
  const toast = useToast();
  const adjust = useComponentEditor<AdjustFields>(store, clips, "adjust", ADJUST_FIELDS, readOnly);
  const lut = useComponentEditor<LutFields>(store, clips, "lut", ["intensity"], readOnly);
  // Re-render when a LUT has been read (its problem, if any, shows).
  useSyncExternalStore(
    (listener) => luts.subscribe(listener),
    () => luts.all().size,
  );
  const picker = useRef<HTMLInputElement>(null);
  const [presets, setPresets] = useState(loadPresets);
  const actions = useActions();
  useSyncExternalStore(
    (listener) => itemLibrary.subscribe(listener),
    () => itemLibrary.revision,
  );
  useEffect(() => void itemLibrary.loadKinds(["adjustment"]), []);
  const packPresets = itemLibrary.presets("adjustment");
  const [naming, setNaming] = useState<string | null>(null);
  const chosen = lut.pick((l) => l.lut);
  const problem = chosen ? luts.problem(chosen) : undefined;

  const importLut = async (file: File) => {
    const result = await luts.import(file);
    if (!result.ok) {
      toast(result.reason, { kind: "danger" });
      return;
    }
    lut.setNow("lut", result.id);
  };
  const current = (): Partial<Record<AdjustField, number>> =>
    Object.fromEntries(ADJUST_FIELDS.map((f) => [f, adjust.pick((a) => a[f]) ?? 0]));
  const allPictures = sequence.tracks
    .filter((t) => (t.kind === "video" || t.kind === "effect") && !t.locked)
    .flatMap((t) => t.clips.map((c) => c.id));

  return (
    <>
      <PropertySection
        title={t("inspector.lut")}
        keyframe={lut.keyframe(["intensity"])}
        resetDisabled={readOnly || lut.isDefault}
        onReset={lut.reset}
      >
        <PropertyChoice label={t("inspector.lut")} id="inspector-lut">
          <Select
            id="inspector-lut"
            size="sm"
            value={chosen}
            placeholder={t("inspector.mixed")}
            disabled={readOnly}
            options={[
              { value: "", label: t("inspector.none") },
              ...project.luts.map((l) => ({ value: l.id, label: l.name })),
            ]}
            onChange={(id) => lut.setNow("lut", id)}
          />
        </PropertyChoice>
        <div className="inspector__toggles">
          <Button size="sm" disabled={readOnly} onClick={() => picker.current?.click()}>
            {t("inspector.lut.import")}
          </Button>
          <input
            ref={picker}
            type="file"
            accept=".cube"
            hidden
            aria-label={t("inspector.lut.importLabel")}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void importLut(file);
            }}
          />
        </div>
        {problem && (
          <p className="inspector__note text-small" role="status">
            <Icon name="warning" /> {t("inspector.lut.problem", { reason: problem })}
          </p>
        )}
        <PropertyRow
          label={t("inspector.lut.intensity")}
          keyframe={lut.keyframe(["intensity"])}
          value={lut.pick((l) => l.intensity)}
          min={0}
          max={1}
          step={0.01}
          display={100}
          unit="%"
          defaultValue={1}
          {...lut.handlers("intensity")}
          disabled={readOnly || !chosen}
        />
      </PropertySection>
      <PropertySection
        title={t("inspector.adjust")}
        keyframe={adjust.keyframe(ADJUST_FIELDS)}
        resetDisabled={readOnly || adjust.isDefault}
        onReset={adjust.reset}
      >
        {GROUPS.map(({ title, fields }) => (
          <div key={title} className="inspector__group" role="group" aria-label={title}>
            <p className="inspector__group-title text-caption">{title}</p>
            {fields.map((field) => (
              <PropertyRow
                key={field}
                label={LABELS[field]}
                keyframe={adjust.keyframe([field])}
                value={adjust.pick((a) => a[field])}
                min={(ADJUST_POSITIVE as readonly string[]).includes(field) ? 0 : -1}
                max={1}
                step={0.01}
                display={100}
                precision={0}
                defaultValue={0}
                {...adjust.handlers(field)}
              />
            ))}
          </div>
        ))}
        <PropertyChoice label={t("inspector.preset")} id="inspector-adjust-preset">
          <Select
            id="inspector-adjust-preset"
            size="sm"
            value={null}
            placeholder={
              presets.length ? t("inspector.adjust.applyPreset") : t("inspector.adjust.noPresets")
            }
            disabled={readOnly || presets.length + packPresets.length === 0}
            options={[
              ...presets.map((p) => ({ value: p.name, label: p.name })),
              // Adjustment presets from packs (S3.10).
              ...packPresets.map((p) => ({ value: `pack:${p.key}`, label: p.def.name })),
            ]}
            onChange={(name) => {
              if (name.startsWith("pack:")) {
                void actions.run("presets.apply", { key: name.slice("pack:".length) });
                return;
              }
              const preset = presets.find((p) => p.name === name);
              if (preset)
                applyValues(
                  store,
                  adjust.ids,
                  preset.values,
                  t("inspector.adjust.applyPresetStep", { name: preset.name }),
                );
            }}
          />
        </PropertyChoice>
        <div className="inspector__toggles">
          <Button size="sm" disabled={readOnly || clips.length !== 1} onClick={() => setNaming("")}>
            {t("inspector.adjust.savePreset")}
          </Button>
          <Button
            size="sm"
            disabled={readOnly || clips.length !== 1}
            title={t("inspector.adjust.applyAllHint")}
            onClick={() => {
              if (applyValues(store, allPictures, current(), t("inspector.adjust.applyAllStep")))
                toast(t("inspector.adjust.appliedTo", { count: allPictures.length }));
            }}
          >
            {t("inspector.adjust.applyAll")}
          </Button>
          <SaveAsPackItem kind="adjustment" disabled={readOnly || clips.length !== 1} />
        </div>
      </PropertySection>
      <ColourDepthSection store={store} clips={clips} readOnly={readOnly} />
      <Dialog
        open={naming !== null}
        onClose={() => setNaming(null)}
        title={t("inspector.adjust.saveTitle")}
        actions={
          <>
            <Button onClick={() => setNaming(null)}>{t("inspector.cancel")}</Button>
            <Button
              variant="primary"
              disabled={!naming?.trim()}
              onClick={() => {
                const name = naming?.trim() ?? "";
                const next = [
                  ...presets.filter((p) => p.name !== name),
                  { name, values: current() },
                ];
                setPresets(next);
                savePresets(next);
                setNaming(null);
                toast(t("inspector.adjust.saved", { name }));
              }}
            >
              {t("inspector.adjust.save")}
            </Button>
          </>
        }
      >
        <label className="r-field" htmlFor="preset-name">
          <input
            id="preset-name"
            aria-label={t("inspector.adjust.presetName")}
            value={naming ?? ""}
            autoFocus
            onChange={(event) => setNaming(event.target.value)}
          />
        </label>
      </Dialog>
    </>
  );
}

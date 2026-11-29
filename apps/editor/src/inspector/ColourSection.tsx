// The inspector's colour (S2.6): the LUT (filter slot) with its intensity, then the `adjust`
// component's fourteen controls in three groups, every one keyframable. Presets keep a set of
// adjust values for reuse (in this browser); "Apply to all" copies the selected clip's adjust
// values to every picture clip of the sequence in one undo step.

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
  useToast,
} from "@renderly/ui/react";
import { useRef, useState, useSyncExternalStore } from "react";
import type { ProjectLuts } from "../colour/luts";
import { useComponentEditor, type Fields } from "./Inspector";

type AdjustFields = Record<AdjustField, number> & Fields;
interface LutFields extends Fields {
  lut: string;
  intensity: number;
}

const LABELS: Record<AdjustField, string> = {
  temperature: "Temperature",
  tint: "Tint",
  exposure: "Exposure",
  contrast: "Contrast",
  highlights: "Highlights",
  shadows: "Shadows",
  whites: "Whites",
  blacks: "Blacks",
  saturation: "Saturation",
  vibrance: "Vibrance",
  sharpen: "Sharpen",
  vignette: "Vignette",
  fade: "Fade",
  grain: "Grain",
};

const GROUPS: { title: string; fields: AdjustField[] }[] = [
  { title: "Light", fields: ["exposure", "contrast", "highlights", "shadows", "whites", "blacks"] },
  { title: "Colour", fields: ["temperature", "tint", "saturation", "vibrance"] },
  { title: "Effects", fields: ["sharpen", "vignette", "fade", "grain"] },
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
        title="LUT"
        keyframe={lut.keyframe(["intensity"])}
        resetDisabled={readOnly || lut.isDefault}
        onReset={lut.reset}
      >
        <PropertyChoice label="LUT" id="inspector-lut">
          <div className={`r-field r-field--sm${readOnly ? " r-field--disabled" : ""}`}>
            <select
              id="inspector-lut"
              value={chosen ?? ""}
              disabled={readOnly}
              onChange={(event) => lut.setNow("lut", event.target.value)}
            >
              {chosen === null && <option value="">Mixed</option>}
              <option value="">None</option>
              {project.luts.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
            <Icon name="chevron-down" />
          </div>
        </PropertyChoice>
        <div className="inspector__toggles">
          <Button size="sm" disabled={readOnly} onClick={() => picker.current?.click()}>
            Import .cube…
          </Button>
          <input
            ref={picker}
            type="file"
            accept=".cube"
            hidden
            aria-label="Import a .cube LUT"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void importLut(file);
            }}
          />
        </div>
        {problem && (
          <p className="inspector__note text-small" role="status">
            <Icon name="warning" /> This LUT cannot be used: {problem}
          </p>
        )}
        <PropertyRow
          label="Intensity"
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
        title="Adjust"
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
        <PropertyChoice label="Preset" id="inspector-adjust-preset">
          <div className={`r-field r-field--sm${readOnly ? " r-field--disabled" : ""}`}>
            <select
              id="inspector-adjust-preset"
              value=""
              disabled={readOnly || presets.length === 0}
              onChange={(event) => {
                const preset = presets.find((p) => p.name === event.target.value);
                if (preset)
                  applyValues(store, adjust.ids, preset.values, `Apply preset ${preset.name}`);
              }}
            >
              <option value="">{presets.length ? "Apply a preset…" : "No presets yet"}</option>
              {presets.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                </option>
              ))}
            </select>
            <Icon name="chevron-down" />
          </div>
        </PropertyChoice>
        <div className="inspector__toggles">
          <Button size="sm" disabled={readOnly || clips.length !== 1} onClick={() => setNaming("")}>
            Save as preset…
          </Button>
          <Button
            size="sm"
            disabled={readOnly || clips.length !== 1}
            title="Give every picture clip of the sequence these adjust values"
            onClick={() => {
              if (applyValues(store, allPictures, current(), "Apply adjust to all clips"))
                toast(`Applied to ${allPictures.length} clips.`);
            }}
          >
            Apply to all
          </Button>
        </div>
      </PropertySection>
      <Dialog
        open={naming !== null}
        onClose={() => setNaming(null)}
        title="Save adjust preset"
        actions={
          <>
            <Button onClick={() => setNaming(null)}>Cancel</Button>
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
                toast(`Saved preset ${name}.`);
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <label className="r-field" htmlFor="preset-name">
          <input
            id="preset-name"
            aria-label="Preset name"
            value={naming ?? ""}
            autoFocus
            onChange={(event) => setNaming(event.target.value)}
          />
        </label>
      </Dialog>
    </>
  );
}

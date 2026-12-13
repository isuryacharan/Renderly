// The inspector's cut-out (S11.1, decision 0059): keeps the people in the footage and takes its
// background away, blurs it, or puts a colour there, with the edge moved in or out and an outline.
// People are found on this device by a model the person downloads once; without it the section
// says so and the clip is drawn as it is.

import {
  CUTOUT_ANIMATABLE,
  CUTOUT_BACKGROUNDS,
  type Clip,
  type CutoutBackground,
  type ProjectStore,
} from "@renderly/core";
import { PERSON_MODEL } from "@renderly/ai";
import { Icon, PropertyChoice, PropertyRow, PropertySection } from "@renderly/ui/react";
import { ActionTextButton } from "../actions/react";
import { usePersonModel } from "../ai/inputs";
import { t } from "../i18n";
import { useComponentEditor, type Fields } from "./Inspector";

interface CutoutFields extends Fields {
  enabled: boolean;
  background: CutoutBackground;
  color: string;
  blur: number;
  edge: number;
  outlineWidth: number;
  outlineColor: string;
}

const percent = { step: 0.001, display: 100, precision: 1, unit: "%" } as const;
/** The outline is a share of the picture's shorter side, up to a twentieth. */
const outline = { step: 0.0005, display: 100, precision: 2, unit: "%" } as const;

export function CutoutSection({
  store,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  clips: Clip[];
  readOnly: boolean;
}) {
  const { pick, handlers, keyframe, setNow, reset, isDefault } = useComponentEditor<CutoutFields>(
    store,
    clips,
    "cutout",
    CUTOUT_ANIMATABLE,
    readOnly,
  );
  const model = usePersonModel();
  const enabled = pick((c) => c.enabled);
  const background = pick((c) => c.background);
  const on = enabled === true;
  const colour = (field: "color" | "outlineColor", label: string, id: string) => {
    const value = pick((c) => c[field]);
    return (
      <PropertyChoice label={label} id={id}>
        <div
          className={`r-field r-field--sm inspector__colour${readOnly || !on ? " r-field--disabled" : ""}`}
        >
          <input
            id={id}
            type="color"
            value={value ?? "#000000"}
            disabled={readOnly || !on}
            onChange={(event) => setNow(field, event.target.value.toLowerCase())}
          />
          <span className="r-tabular">{value ?? "–"}</span>
        </div>
      </PropertyChoice>
    );
  };
  return (
    <PropertySection
      title={t("inspector.cutout")}
      keyframe={on ? keyframe(CUTOUT_ANIMATABLE) : undefined}
      resetDisabled={readOnly || isDefault}
      onReset={reset}
    >
      <PropertyChoice label={t("inspector.cutout.people")}>
        <div
          className="r-segmented r-segmented--sm"
          role="group"
          aria-label={t("inspector.cutout")}
        >
          {[false, true].map((value) => (
            <button
              key={String(value)}
              type="button"
              aria-pressed={enabled === value}
              disabled={readOnly}
              onClick={() => setNow("enabled", value)}
            >
              {t(value ? "inspector.key.on" : "inspector.key.off")}
            </button>
          ))}
        </div>
      </PropertyChoice>
      {on && model !== "installed" && (
        <div className="inspector__model" data-model-state={model}>
          <p className="r-field-message" role="status">
            <Icon name={model === "downloading" ? "download" : "warning"} />
            {t(model === "downloading" ? "ai.person.downloading" : "ai.person.needed")}
          </p>
          {model === "absent" && (
            <ActionTextButton id="ai.download" args={{ model: PERSON_MODEL }} />
          )}
        </div>
      )}
      <PropertyChoice label={t("inspector.cutout.background")}>
        <div
          className="r-segmented r-segmented--sm"
          role="group"
          aria-label={t("inspector.cutout.background")}
        >
          {CUTOUT_BACKGROUNDS.map((kind) => (
            <button
              key={kind}
              type="button"
              aria-pressed={background === kind}
              disabled={readOnly || !on}
              onClick={() => background !== kind && setNow("background", kind)}
            >
              {t(`inspector.cutout.background.${kind}`)}
            </button>
          ))}
        </div>
      </PropertyChoice>
      {background === "color" &&
        colour("color", t("inspector.cutout.color"), "inspector-cutout-colour")}
      {background === "blur" && (
        <PropertyRow
          label={t("inspector.cutout.blur")}
          keyframe={keyframe(["blur"])}
          value={pick((c) => c.blur)}
          min={0}
          max={1}
          defaultValue={0.5}
          {...percent}
          {...handlers("blur")}
          disabled={readOnly || !on}
        />
      )}
      <PropertyRow
        label={t("inspector.cutout.edge")}
        keyframe={keyframe(["edge"])}
        value={pick((c) => c.edge)}
        min={-1}
        max={1}
        defaultValue={0}
        {...percent}
        {...handlers("edge")}
        disabled={readOnly || !on}
      />
      <PropertyRow
        label={t("inspector.cutout.outline")}
        keyframe={keyframe(["outlineWidth"])}
        value={pick((c) => c.outlineWidth)}
        min={0}
        max={0.05}
        defaultValue={0}
        {...outline}
        {...handlers("outlineWidth")}
        disabled={readOnly || !on}
      />
      {(pick((c) => c.outlineWidth) ?? 0) > 0 &&
        colour("outlineColor", t("inspector.cutout.outlineColor"), "inspector-cutout-outline")}
      {on && model === "installed" && (
        <div className="inspector__model">
          <p className="inspector__note text-small">{t("inspector.cutout.prepare")}</p>
          <ActionTextButton id="persons.prepare" />
        </div>
      )}
    </PropertySection>
  );
}

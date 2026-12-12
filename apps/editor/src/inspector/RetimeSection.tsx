// The footage's own motion (S9.5, decision 0052), in the Speed tab: how the picture between two
// source frames is made when a clip plays slowly, and a blur along the movement seen in the
// footage. The transform's motion blur (S5.6) is another thing: it follows the clip's keyframes.

import { INTERPOLATIONS, type Clip, type Interpolation, type ProjectStore } from "@renderly/core";
import { PropertyChoice, PropertyRow, PropertySection } from "@renderly/ui/react";
import { t } from "../i18n";
import { useComponentEditor, type Fields } from "./Inspector";

interface RetimeFields extends Fields {
  interpolation: Interpolation;
  shutter: number;
}

export function RetimeSection({
  store,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  clips: Clip[];
  readOnly: boolean;
}) {
  const { pick, handlers, setNow, reset, isDefault } = useComponentEditor<RetimeFields>(
    store,
    clips,
    "retime",
    [],
    readOnly,
  );
  const interpolation = pick((r) => r.interpolation);
  return (
    <PropertySection
      title={t("inspector.retime")}
      resetDisabled={readOnly || isDefault}
      onReset={reset}
    >
      <PropertyChoice label={t("inspector.retime.between")}>
        <div
          className="r-segmented r-segmented--sm"
          role="group"
          aria-label={t("inspector.retime.between")}
        >
          {INTERPOLATIONS.map((mode) => (
            <button
              key={mode}
              type="button"
              title={t(`inspector.retime.${mode}.note`)}
              aria-pressed={interpolation === mode}
              disabled={readOnly}
              onClick={() => interpolation !== mode && setNow("interpolation", mode)}
            >
              {t(`inspector.retime.${mode}`)}
            </button>
          ))}
        </div>
      </PropertyChoice>
      <PropertyRow
        label={t("inspector.retime.blur")}
        value={pick((r) => r.shutter)}
        min={0}
        max={720}
        step={1}
        unit="°"
        defaultValue={0}
        {...handlers("shutter")}
      />
      <p className="inspector__note text-small">{t("inspector.retime.note")}</p>
    </PropertySection>
  );
}

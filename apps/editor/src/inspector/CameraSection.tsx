// A camera's own section (S7.4, decision 0043): where its viewfinder is, how close it is (Zoom is
// 100% over the stored scale), its turn and its motion blur. Everything on the tracks below the
// camera is seen through it while its clip covers the time.

import type { Clip, Key, Project, ProjectStore, Sequence } from "@renderly/core";
import { PropertyChoice, PropertyRow, PropertySection } from "@renderly/ui/react";
import { t } from "../i18n";
import { clipName, useComponentEditor } from "./Inspector";
import { ParentRow } from "./ParentRow";

interface Camera {
  keys?: Record<string, Key[]>;
  position: [number, number];
  scale: [number, number];
  rotation: number;
  anchor: [number, number];
  motionBlur: boolean;
  [field: string]: unknown;
}

const ANIMATABLE = ["position", "scale", "rotation", "anchor"];

export function CameraSection({
  store,
  project,
  sequence,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  project: Project;
  sequence: Sequence;
  clips: Clip[];
  readOnly: boolean;
}) {
  const {
    pick,
    handlers,
    keyframe,
    setNow,
    reset,
    defaults: d,
    isDefault,
  } = useComponentEditor<Camera>(store, clips, "camera", ANIMATABLE, readOnly);
  const scaleX = pick((c) => c.scale[0]);
  const scaleY = pick((c) => c.scale[1]);
  const scale = handlers("scale", undefined, true);
  const motionBlur = pick((c) => c.motionBlur);
  return (
    <PropertySection
      title={t("inspector.camera")}
      keyframe={keyframe(ANIMATABLE)}
      resetDisabled={readOnly || isDefault}
      onReset={reset}
    >
      <p className="inspector__note text-small">{t("inspector.camera.note")}</p>
      <ParentRow
        store={store}
        project={project}
        sequence={sequence}
        clips={clips}
        readOnly={readOnly}
        name={clipName}
      />
      <PropertyRow
        label={t("inspector.camera.zoom")}
        keyframe={keyframe(["scale"])}
        value={scaleX !== null && scaleX === scaleY ? 1 / scaleX : null}
        min={0.25}
        max={10}
        step={0.001}
        display={100}
        precision={1}
        unit="%"
        defaultValue={1}
        {...scale}
        // The viewfinder is as small as the picture is close.
        onPreview={(zoom: number) => scale.onPreview(1 / zoom)}
        onCommit={(zoom: number) => scale.onCommit(1 / zoom)}
      />
      {(["X", "Y"] as const).map((axis, i) => {
        const size = i === 0 ? sequence.width : sequence.height;
        return (
          <PropertyRow
            key={axis}
            label={t(`inspector.position${axis}`)}
            keyframe={keyframe(["position"])}
            value={pick((c) => c.position[i] as number)}
            min={-2}
            max={2}
            step={1 / size}
            display={size}
            unit="px"
            defaultValue={d.position[i] as number}
            {...handlers("position", i)}
          />
        );
      })}
      <PropertyRow
        label={t("inspector.rotation")}
        keyframe={keyframe(["rotation"])}
        value={pick((c) => c.rotation)}
        min={-360}
        max={360}
        step={0.1}
        precision={1}
        unit="°"
        defaultValue={0}
        {...handlers("rotation")}
      />
      {(["X", "Y"] as const).map((axis, i) => (
        <PropertyRow
          key={axis}
          label={t(`inspector.anchor${axis}`)}
          keyframe={keyframe(["anchor"])}
          value={pick((c) => c.anchor[i] as number)}
          min={-1}
          max={1}
          step={0.001}
          display={100}
          precision={1}
          unit="%"
          defaultValue={0}
          {...handlers("anchor", i)}
        />
      ))}
      <PropertyChoice label={t("inspector.motionBlur")}>
        <div
          className="r-segmented r-segmented--sm"
          role="group"
          aria-label={t("inspector.motionBlur")}
          title={t("inspector.camera.motionBlur.note")}
        >
          {([false, true] as const).map((on) => (
            <button
              key={String(on)}
              type="button"
              aria-pressed={motionBlur === on}
              disabled={readOnly}
              onClick={() => setNow("motionBlur", on)}
            >
              {on ? t("inspector.motionBlur.on") : t("inspector.motionBlur.off")}
            </button>
          ))}
        </div>
      </PropertyChoice>
    </PropertySection>
  );
}

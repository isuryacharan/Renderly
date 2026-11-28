// The inspector's sound (S2.4): volume and pan, both keyframable, the channel mapping and, for
// files with several audio streams, which stream; then the fades with their shapes. Fields of the
// `audio` and `audioFade` components, edited like any other component.

import {
  CHANNEL_MAPS,
  FADE_CURVES,
  FLICKS_PER_SECOND,
  type ChannelMap,
  type Clip,
  type FadeCurve,
  type Project,
  type ProjectStore,
} from "@renderly/core";
import { Icon, PropertyChoice, PropertyRow, PropertySection } from "@renderly/ui/react";
import { useComponentEditor, type Fields } from "./Inspector";

const CHANNEL_LABELS: Record<ChannelMap, string> = {
  stereo: "Stereo",
  left: "Left only",
  right: "Right only",
  mono: "Mono (both mixed)",
  swap: "Swap left and right",
};

const CURVE_LABELS: Record<FadeCurve, string> = {
  linear: "Linear",
  equalPower: "Equal power",
  slow: "Slow start",
  fast: "Fast start",
  sCurve: "S-curve",
};

interface AudioFields extends Fields {
  enabled: boolean;
  gain: number;
  pan: number;
  channels: ChannelMap;
  stream: number;
}

interface FadeFields extends Fields {
  in: number;
  out: number;
  inCurve: FadeCurve;
  outCurve: FadeCurve;
}

/** A select field in a choice row. */
function Select<T extends string | number>({
  id,
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: T | null;
  options: readonly { value: T; label: string }[];
  disabled: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <PropertyChoice label={label} id={id}>
      <div className={`r-field r-field--sm${disabled ? " r-field--disabled" : ""}`}>
        <select
          id={id}
          value={value === null ? "" : String(value)}
          disabled={disabled}
          onChange={(event) => {
            const chosen = options.find((o) => String(o.value) === event.target.value);
            if (chosen) onChange(chosen.value);
          }}
        >
          {value === null && <option value="">Mixed</option>}
          {options.map((o) => (
            <option key={String(o.value)} value={String(o.value)}>
              {o.label}
            </option>
          ))}
        </select>
        <Icon name="chevron-down" />
      </div>
    </PropertyChoice>
  );
}

export function AudioSection({
  store,
  project,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  project: Project;
  clips: Clip[];
  readOnly: boolean;
}) {
  const audio = useComponentEditor<AudioFields>(store, clips, "audio", ["gain", "pan"], readOnly);
  const fade = useComponentEditor<FadeFields>(store, clips, "audioFade", [], readOnly);
  const streams = Math.max(
    1,
    ...clips.map((c) => project.media.find((m) => m.id === c.media)?.audio?.streams ?? 1),
  );
  const detached = audio.pick((a) => a.enabled) === false;
  const shortest = Math.min(...clips.map((c) => c.duration));
  /** Fade lengths are whole flicks, shown in seconds. */
  const flicks = (field: "in" | "out") => {
    const h = fade.handlers(field);
    return {
      ...h,
      onPreview: (v: number) => h.onPreview(Math.round(v)),
      onCommit: (v: number) => h.onCommit(Math.round(v)),
    };
  };
  return (
    <>
      <PropertySection
        title="Audio"
        keyframe={audio.keyframe(["gain", "pan"])}
        resetDisabled={readOnly || audio.isDefault}
        onReset={audio.reset}
      >
        {detached && (
          <p className="inspector__note text-small">
            The sound of this clip was detached to an audio clip.
          </p>
        )}
        <PropertyRow
          label="Volume"
          keyframe={audio.keyframe(["gain"])}
          value={audio.pick((a) => a.gain)}
          min={-60}
          max={24}
          step={0.1}
          precision={1}
          unit="dB"
          defaultValue={0}
          {...audio.handlers("gain")}
        />
        <PropertyRow
          label="Pan"
          keyframe={audio.keyframe(["pan"])}
          value={audio.pick((a) => a.pan)}
          min={-1}
          max={1}
          step={0.01}
          display={100}
          unit="%"
          defaultValue={0}
          {...audio.handlers("pan")}
        />
        <Select
          id="inspector-channels"
          label="Channels"
          value={audio.pick((a) => a.channels)}
          options={CHANNEL_MAPS.map((value) => ({ value, label: CHANNEL_LABELS[value] }))}
          disabled={readOnly}
          onChange={(value) => audio.setNow("channels", value)}
        />
        {streams > 1 && (
          <Select
            id="inspector-stream"
            label="Stream"
            value={audio.pick((a) => a.stream)}
            options={Array.from({ length: streams }, (_, i) => ({
              value: i,
              label: `Stream ${i + 1}`,
            }))}
            disabled={readOnly}
            onChange={(value) => audio.setNow("stream", value)}
          />
        )}
      </PropertySection>
      <PropertySection
        title="Fades"
        resetDisabled={readOnly || fade.isDefault}
        onReset={fade.reset}
      >
        <PropertyRow
          label="Fade in"
          value={fade.pick((f) => f.in)}
          min={0}
          max={shortest}
          step={FLICKS_PER_SECOND / 100}
          display={1 / FLICKS_PER_SECOND}
          precision={2}
          unit="s"
          defaultValue={0}
          {...flicks("in")}
        />
        <Select
          id="inspector-fade-in"
          label="Shape"
          value={fade.pick((f) => f.inCurve)}
          options={FADE_CURVES.map((value) => ({ value, label: CURVE_LABELS[value] }))}
          disabled={readOnly}
          onChange={(value) => fade.setNow("inCurve", value)}
        />
        <PropertyRow
          label="Fade out"
          value={fade.pick((f) => f.out)}
          min={0}
          max={shortest}
          step={FLICKS_PER_SECOND / 100}
          display={1 / FLICKS_PER_SECOND}
          precision={2}
          unit="s"
          defaultValue={0}
          {...flicks("out")}
        />
        <Select
          id="inspector-fade-out"
          label="Shape"
          value={fade.pick((f) => f.outCurve)}
          options={FADE_CURVES.map((value) => ({ value, label: CURVE_LABELS[value] }))}
          disabled={readOnly}
          onChange={(value) => fade.setNow("outCurve", value)}
        />
      </PropertySection>
    </>
  );
}

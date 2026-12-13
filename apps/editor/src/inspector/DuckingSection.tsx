// The inspector's ducking (S8.3, decision 0053): whose speech turns the selected clips down, by
// how much and how fast, and the actions that do and undo it. These are settings of the tool, kept
// in this browser, not values of the clips: what they make is ordinary volume keyframes.

import {
  FLICKS_PER_SECOND,
  isDucked,
  type Clip,
  type DuckShape,
  type Sequence,
} from "@renderly/core";
import {
  PropertyChoice,
  PropertyRow,
  PropertySection,
  Select as ChoiceSelect,
} from "@renderly/ui/react";
import { ActionTextButton, useActions } from "../actions/react";
import { DUCK_DEFAULTS, DUCK_RANGES } from "../audio/ducking";
import { t } from "../i18n";

const TIMES = [
  ["fadeDown", t("ducking.fadeDown")],
  ["fadeUp", t("ducking.fadeUp")],
  ["hold", t("ducking.hold")],
] as const;

export function DuckingSection({
  sequence,
  clips,
  readOnly,
}: {
  sequence: Sequence;
  clips: Clip[];
  readOnly: boolean;
}) {
  const service = useActions().ctx.ducking;
  if (!service) return null;
  const { shape } = service;
  const voice = service.currentVoice();
  const selected = new Set(clips.map((c) => c.id));

  // Tracks that can hold a voice, named as their headers are.
  const counts = new Map<string, number>();
  const tracks = sequence.tracks.flatMap((track) => {
    const n = (counts.get(track.kind) ?? 0) + 1;
    counts.set(track.kind, n);
    if (track.kind !== "audio" && track.kind !== "video") return [];
    if (track.clips.length === 0 || track.clips.some((c) => selected.has(c.id))) return [];
    const label = t(`timeline.trackName.${track.kind}`, { n });
    return [{ value: track.id, label: track.name ? `${label} ${track.name}` : label }];
  });
  const options = [
    { value: "others", label: t("ducking.voice.others") },
    ...tracks,
    ...("clips" in voice
      ? [{ value: "clips", label: t("ducking.voice.clips", { count: voice.clips.length }) }]
      : []),
  ];
  const chosen = "clips" in voice ? "clips" : "track" in voice ? voice.track : "others";

  const row = (key: keyof DuckShape) => ({
    value: shape[key],
    min: DUCK_RANGES[key][0],
    max: DUCK_RANGES[key][1],
    defaultValue: DUCK_DEFAULTS[key],
    keyable: false,
    disabled: readOnly,
  });
  const set = (key: keyof DuckShape) => (value: number) =>
    service.setShape({ [key]: key === "amount" ? value : Math.round(value) });

  return (
    <PropertySection title={t("ducking.title")}>
      <p className="inspector__note text-small">
        {clips.some(isDucked) ? t("ducking.ducked") : t("ducking.note")}
      </p>
      <PropertyChoice label={t("ducking.voice")} id="inspector-duck-voice">
        <ChoiceSelect
          id="inspector-duck-voice"
          size="sm"
          value={chosen}
          disabled={readOnly}
          options={options}
          onChange={(value) => {
            if (value === "others") service.setVoice({ others: true });
            else if (value !== "clips") service.setVoice({ track: value });
          }}
        />
      </PropertyChoice>
      <PropertyRow
        label={t("ducking.amount")}
        step={0.5}
        precision={1}
        unit="dB"
        {...row("amount")}
        onPreview={set("amount")}
        onCommit={set("amount")}
      />
      {TIMES.map(([key, label]) => (
        <PropertyRow
          key={key}
          label={label}
          step={FLICKS_PER_SECOND / 100}
          display={1 / FLICKS_PER_SECOND}
          precision={2}
          unit="s"
          {...row(key)}
          onPreview={set(key)}
          onCommit={set(key)}
        />
      ))}
      {!readOnly && (
        <div className="inspector__audio-add" role="group" aria-label={t("ducking.title")}>
          <ActionTextButton id="ducking.run">
            {clips.some(isDucked) ? t("ducking.again") : t("ducking.run")}
          </ActionTextButton>
          {clips.some(isDucked) && (
            <ActionTextButton id="ducking.remove">{t("ducking.remove")}</ActionTextButton>
          )}
          <ActionTextButton id="ducking.voiceFromSelection">
            {t("ducking.useClips")}
          </ActionTextButton>
        </div>
      )}
    </PropertySection>
  );
}

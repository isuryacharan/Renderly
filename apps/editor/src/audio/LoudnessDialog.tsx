// The Loudness dialog (S8.1): the target and true-peak ceiling, the mix's last measurement and
// normalisation, and the selected clips'. Its buttons are actions (loudness-actions.ts), so the
// palette and the keymap offer the same things. Attaches `ctx.loudness` for the actions.

import {
  clipLoudness,
  LOUDNESS_PRESETS,
  type Clip,
  type ProjectStore,
  type ViewStore,
} from "@renderly/core";
import { Button, Dialog, NumericField, Select } from "@renderly/ui/react";
import { useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";
import { ActionTextButton, useActions } from "../actions/react";
import type { Exports } from "../export/exports";
import { t } from "../i18n";
import { decibels, gainWords, Loudness, presetOf } from "./loudness";

declare global {
  interface Window {
    /** Dev builds only: the session's loudness, for the end-to-end checks. */
    renderlyLoudness?: Loudness;
  }
}

const PRESET_WORDS = {
  streaming: t("loudness.preset.streaming"),
  podcast: t("loudness.preset.podcast"),
  broadcast: t("loudness.preset.broadcast"),
} as const;

export function LoudnessCentre({
  exports,
  store,
  view,
}: {
  exports: Exports;
  store: ProjectStore;
  view: ViewStore;
}) {
  const actions = useActions();
  const service = useMemo(() => new Loudness(store, view, exports), [store, view, exports]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    actions.attach({ loudness: { open: () => setOpen(true), service } });
    const stop = service.subscribe(() => actions.changed());
    if (import.meta.env.DEV) window.renderlyLoudness = service;
    return () => {
      stop();
      actions.attach({ loudness: null });
      if (window.renderlyLoudness === service) delete window.renderlyLoudness;
    };
  }, [actions, service]);
  return open ? (
    <LoudnessDialog service={service} store={store} view={view} onClose={() => setOpen(false)} />
  ) : null;
}

function LoudnessDialog({
  service,
  store,
  view,
  onClose,
}: {
  service: Loudness;
  store: ProjectStore;
  view: ViewStore;
  onClose: () => void;
}) {
  const id = useId();
  // Redraw on edits, selection changes and when a measurement ends.
  const subscribe = useMemo(
    () => (listener: () => void) => {
      const stops = [
        service.subscribe(listener),
        store.subscribe(listener),
        view.subscribe(listener),
      ];
      return () => stops.forEach((stop) => stop());
    },
    [service, store, view],
  );
  const revision = useSyncExternalStore(
    subscribe,
    () =>
      `${store.project.revision}:${view.get().selection.join()}:${service.busy}:${service.choice.target}:${service.choice.ceiling}`,
  );
  const choice = service.choice;
  const preset = presetOf(choice);
  const sequence = service.sequence();
  const reading = useMemo(() => service.mixReading(), [service, revision]);
  const selected = useMemo(() => service.selectedSubjects(), [service, revision]);
  const normalised = selected.filter(({ clip }) => clipLoudness(clip) !== null);
  const master = sequence?.loudness;

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("loudness.title")}
      actions={<Button onClick={onClose}>{t("loudness.close")}</Button>}
    >
      <div className="r-form loudness__form">
        <label className="r-label" htmlFor={`${id}-preset`}>
          {t("loudness.target")}
        </label>
        <Select
          id={`${id}-preset`}
          value={preset?.id ?? "custom"}
          options={[
            ...LOUDNESS_PRESETS.map((p) => ({ value: p.id as string, label: PRESET_WORDS[p.id] })),
            { value: "custom", label: t("loudness.preset.custom") },
          ]}
          onChange={(value) => {
            const chosen = LOUDNESS_PRESETS.find((p) => p.id === value);
            if (chosen) service.setChoice({ target: chosen.target, ceiling: chosen.ceiling });
          }}
        />
        <span className="r-label">{t("loudness.targetCustom")}</span>
        <NumericField
          label={t("loudness.targetCustom")}
          value={choice.target}
          min={-50}
          max={0}
          step={0.5}
          precision={1}
          unit={t("loudness.unit.lufs")}
          onChange={(target) => service.setChoice({ ...choice, target })}
        />
        <span className="r-label">{t("loudness.ceiling")}</span>
        <NumericField
          label={t("loudness.ceiling")}
          value={choice.ceiling}
          min={-20}
          max={0}
          step={0.5}
          precision={1}
          unit={t("loudness.unit.dbtp")}
          onChange={(ceiling) => service.setChoice({ ...choice, ceiling })}
        />
      </div>

      <section className="loudness__section" aria-labelledby={`${id}-mix`}>
        <h3 id={`${id}-mix`} className="text-body-strong">
          {t("loudness.mix")}
        </h3>
        {reading ? (
          <dl className="r-form loudness__readings" data-loudness="mix">
            <dt className="r-label">{t("loudness.integrated")}</dt>
            <dd data-value="integrated">
              {decibels(reading.integrated)} {t("loudness.unit.lufs")}
            </dd>
            <dt className="r-label">{t("loudness.shortTermMax")}</dt>
            <dd>
              {decibels(reading.shortTermMax)} {t("loudness.unit.lufs")}
            </dd>
            <dt className="r-label">{t("loudness.range")}</dt>
            <dd>
              {decibels(reading.range)} {t("loudness.unit.lu")}
            </dd>
            <dt className="r-label">{t("loudness.truePeak")}</dt>
            <dd>
              {decibels(reading.truePeak)} {t("loudness.unit.dbtp")}
            </dd>
          </dl>
        ) : (
          <p className="r-dialog__text">{t("loudness.notMeasured")}</p>
        )}
        {reading && master && (
          <p className="r-dialog__text loudness__hint">{t("loudness.measuredBefore")}</p>
        )}
        <p className="r-dialog__text" data-loudness="master">
          {master
            ? t("loudness.normalised", {
                target: decibels(master.target),
                gain: gainWords(master.gain),
                measured: decibels(master.measured),
                peak: decibels(master.truePeak),
              })
            : t("loudness.notNormalised")}
        </p>
        {master && master.gain < master.target - master.measured - 0.05 && (
          <p className="r-dialog__text loudness__hint">{t("loudness.normalisedCeiling")}</p>
        )}
        <div className="loudness__buttons">
          <ActionTextButton id="loudness.measureMix" />
          <ActionTextButton id="loudness.normalizeMix" />
          <ActionTextButton id="loudness.clearMix" />
        </div>
      </section>

      <section className="loudness__section" aria-labelledby={`${id}-clips`}>
        <h3 id={`${id}-clips`} className="text-body-strong">
          {t("loudness.clips")}
        </h3>
        <p className="r-dialog__text">
          {selected.length === 0
            ? t("loudness.clipsNone")
            : `${t("loudness.clipsCount", { count: selected.length })}${
                normalised.length > 0
                  ? ` ${t("loudness.clipsNormalised", { count: normalised.length })}`
                  : ""
              }`}
        </p>
        <ul className="loudness__clips">
          {normalised.map(({ clip }) => (
            <ClipLine key={clip.id} clip={clip} name={clipName(store, clip)} />
          ))}
        </ul>
        <div className="loudness__buttons">
          <ActionTextButton id="loudness.normalizeClips" />
          <ActionTextButton id="loudness.clearClips" />
        </div>
      </section>
    </Dialog>
  );
}

function clipName(store: ProjectStore, clip: Clip): string {
  return store.project.media.find((m) => m.id === clip.media)?.name ?? clip.id;
}

function ClipLine({ clip, name }: { clip: Clip; name: string }) {
  const stored = clipLoudness(clip);
  if (!stored) return null;
  return (
    <li>
      <span className="loudness__clip-name">{name}</span>{" "}
      <span>
        {decibels(stored.measured)} {t("loudness.unit.lufs")} → {gainWords(stored.gain)} dB
      </span>
    </li>
  );
}

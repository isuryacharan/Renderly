// The voice-over bar over the timeline (S8.4): the microphone, its level, the count-in, the timing
// adjustment and Record or Stop; the count-in and the recording sign over the viewer's picture;
// and RecordingCentre, which owns the services behind them and the beats actions.

import type { Jobs, Project, ViewStore } from "@renderly/core";
import { Icon, IconButton, NumericField, Select, useToast } from "@renderly/ui/react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ProjectSession } from "@renderly/storage";
import { ActionTextButton, useActions, useActionsRegistry } from "../actions/react";
import { analysisCacheFor } from "../editor/analysis";
import type { MediaStatus } from "../editor/media-status";
import { t } from "../i18n";
import { resolvedTheme } from "../theme";
import { attachMeter, MeterState } from "../viewer/meters";
import { Beats } from "./beats";
import { SoundKeysCentre } from "./SoundKeysWindow";
import { COUNT_INS, MAX_TRIM_MS, recoverTakes, VoiceOver } from "./voice-over";

declare global {
  interface Window {
    /** Dev builds only: the session's beats and voice-over, for the end-to-end checks. */
    renderlyBeats?: Beats;
    renderlyVoiceOver?: VoiceOver;
  }
}

/** Makes the services, attaches them to the actions, and puts back takes a crash cut short. */
export function RecordingCentre({
  session,
  project,
  view,
  status,
  jobs,
  writer,
}: {
  session: ProjectSession;
  project: Project;
  view: ViewStore;
  status: MediaStatus;
  jobs: Jobs;
  writer: boolean;
}) {
  const actions = useActionsRegistry();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const beats = useMemo(
    () => new Beats(session.store, view, status, jobs, analysisCacheFor(session)),
    [session, view, status, jobs],
  );
  // Made in an effect's lifetime, so a project left and opened again gets a fresh one.
  const [voiceOver, setVoiceOver] = useState<VoiceOver | null>(null);
  useEffect(() => {
    const made = new VoiceOver(
      session,
      view,
      () => actions.ctx.link,
      (message, kind = "info") => toast(message, { kind }),
    );
    setVoiceOver(made);
    if (import.meta.env.DEV) window.renderlyVoiceOver = made;
    const stop = made.subscribe(() => actions.changed());
    return () => {
      stop();
      made.dispose();
      if (window.renderlyVoiceOver === made) delete window.renderlyVoiceOver;
    };
  }, [session, view, actions, toast]);
  useEffect(() => {
    actions.attach({ beats });
    if (import.meta.env.DEV) window.renderlyBeats = beats;
    // Which clips can be marked follows their files coming online.
    const stops = [
      beats.subscribe(() => actions.changed()),
      status.subscribe(() => actions.changed()),
    ];
    return () => {
      for (const stop of stops) stop();
      beats.close();
      actions.attach({ beats: null });
      if (window.renderlyBeats === beats) delete window.renderlyBeats;
    };
  }, [actions, beats, status]);
  useEffect(() => {
    if (!voiceOver) return;
    actions.attach({
      voiceOver: {
        open,
        setOpen: (on) => {
          setOpen(on);
          if (!on) void voiceOver.turnOff();
        },
        service: voiceOver,
      },
    });
    return () => actions.attach({ voiceOver: null });
  }, [actions, voiceOver, open]);
  useEffect(() => {
    // Another tab took the project over: what was recorded so far is kept on disk, and that tab
    // puts it on the timeline once this one lets go.
    if (!writer) {
      if (voiceOver?.busy) void voiceOver.stop();
      return;
    }
    void recoverTakes(session).then(
      (count) => {
        if (count > 0) toast(t("voiceOver.recovered", { count }));
      },
      (error: unknown) => console.warn("Takes could not be put back:", error),
    );
  }, [session, writer, toast, voiceOver]);
  return (
    <SoundKeysCentre
      session={session}
      project={project}
      view={view}
      status={status}
      jobs={jobs}
      beats={beats}
    />
  );
}

/** The voice-over service, re-rendering on its changes; null until the editor attached it. */
function useVoiceOver(): VoiceOver | null {
  // The service's changes come through the actions registry.
  return useActions().ctx.voiceOver?.service ?? null;
}

/** The microphone's level: the same meter as the mix's, fed from the capture node. */
function InputMeter({ service }: { service: VoiceOver }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!canvas.current) return;
    const state = new MeterState();
    const levels = new Float32Array(1);
    let last = performance.now();
    let frame = requestAnimationFrame(function read(now) {
      frame = requestAnimationFrame(read);
      levels[0] = service.takeLevel();
      state.update(levels, [], Math.max(0, now - last) / 1000);
      last = now;
    });
    const stop = attachMeter(
      canvas.current,
      () => state,
      (s) => [s.master[0]],
      resolvedTheme,
    );
    return () => {
      cancelAnimationFrame(frame);
      stop();
    };
  }, [service]);
  return (
    <canvas
      ref={canvas}
      className="voice-over__meter"
      role="img"
      aria-label={t("voiceOver.level")}
    />
  );
}

export function VoiceOverBar() {
  const actions = useActions();
  const id = useId();
  const api = actions.ctx.voiceOver;
  if (!api?.open) return null;
  const { service } = api;
  const { state, settings } = service;
  const on = state !== "off" && state !== "asking";
  return (
    <section className="voice-over" aria-label={t("voiceOver.title")} data-state={state}>
      {on ? (
        <>
          <label className="r-label" htmlFor={`${id}-device`}>
            {t("voiceOver.microphone")}
          </label>
          <Select
            id={`${id}-device`}
            size="sm"
            className="voice-over__device"
            value={service.devices.some((d) => d.id === settings.device) ? settings.device : ""}
            options={service.devices.map((d) => ({ value: d.id, label: d.label }))}
            disabled={service.busy}
            onChange={(device) => service.setSettings({ device })}
          />
          <InputMeter service={service} />
          <label className="r-label" htmlFor={`${id}-count`}>
            {t("voiceOver.countIn")}
          </label>
          <Select
            id={`${id}-count`}
            size="sm"
            value={settings.countIn}
            options={COUNT_INS.map((seconds) => ({
              value: seconds as number,
              label:
                seconds === 0
                  ? t("voiceOver.countIn.off")
                  : t("voiceOver.countIn.seconds", { seconds }),
            }))}
            disabled={service.busy}
            onChange={(countIn) => service.setSettings({ countIn })}
          />
          <span className="r-label" title={t("voiceOver.trim.hint")}>
            {t("voiceOver.trim")}
          </span>
          <NumericField
            label={t("voiceOver.trim")}
            size="sm"
            value={settings.trimMs}
            min={-MAX_TRIM_MS}
            max={MAX_TRIM_MS}
            step={5}
            unit="ms"
            onChange={(trimMs) => service.setSettings({ trimMs })}
          />
          <p className="voice-over__note text-caption">
            {state === "saving" ? t("voiceOver.saving") : t("voiceOver.headphones")}
          </p>
          {state === "counting" || state === "recording" ? (
            <ActionTextButton id="voiceOver.stop" />
          ) : (
            <ActionTextButton id="voiceOver.record" />
          )}
        </>
      ) : (
        <>
          {service.problem ? (
            <p className="voice-over__note voice-over__note--problem" role="alert">
              <Icon name="warning" />
              {service.problem}
            </p>
          ) : (
            <p className="voice-over__note" role="status">
              {state === "asking" ? t("voiceOver.asking") : t("voiceOver.intro")}
            </p>
          )}
          <ActionTextButton id="voiceOver.microphone" />
        </>
      )}
      <IconButton
        icon="close"
        size="sm"
        label={t("voiceOver.close")}
        onClick={() => actions.run("voiceOver.open")}
      />
    </section>
  );
}

/** Over the picture: the count-in's number, then the recording sign. */
export function VoiceOverNotice() {
  const service = useVoiceOver();
  if (service?.state === "counting")
    return (
      <p className="viewer__count text-display" role="status">
        <span className="r-visually-hidden">
          {t("voiceOver.counting", { seconds: service.count })}
        </span>
        <span aria-hidden="true">{service.count}</span>
      </p>
    );
  if (service?.state === "recording")
    return (
      <span className="viewer__record viewer__record--voice text-caption" role="status">
        <Icon name="record" />
        {t("voiceOver.recording")}
      </span>
    );
  return null;
}

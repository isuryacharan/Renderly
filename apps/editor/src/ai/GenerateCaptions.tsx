// The "Generate captions" window (S4.7): language, scope (the selected clips, the in/out range or
// the whole sequence) and model, what will be heard and what is left out, then progress and
// cancel. The work is one job (generate-captions.ts); its words become captions through one
// command when every clip is heard, and the Captions tab then shows them.

import { DEFAULT_SPEECH_MODEL, WHISPER_LANGUAGES, type ModelInfo } from "@renderly/ai";
import {
  FLICKS_PER_SECOND,
  captionSources,
  markedRange,
  type CaptionScope,
  type CaptionSkipReason,
  type JobInfo,
  type Jobs,
  type ProjectStore,
  type ViewStore,
} from "@renderly/core";
import type { AnalysisCache } from "@renderly/storage";
import { Button, Dialog, Icon, Select, useToast } from "@renderly/ui/react";
import { useId, useMemo, useState, useSyncExternalStore } from "react";
import { useActions } from "../actions/react";
import { useMediaStates, type MediaStatus } from "../editor/media-status";
import { t } from "../i18n";
import { generateCommand, transcribeSources, type PlannedSource } from "./generate-captions";
import { failureText, startingModel, tooBigText } from "./memory";
import { speech, useMemoryMb } from "./speech";

/** What the window was opened for: a scope to start with, or a media item's clips (the bin). */
export interface GenerateRequest {
  scope?: "selection" | "range" | "sequence";
  media?: string;
}

type ScopeChoice = "selection" | "range" | "sequence";

type Run =
  | { state: "idle" }
  | { state: "running"; job: number }
  | { state: "failed"; message: string }
  | { state: "cancelled" };

const SKIP_ORDER: CaptionSkipReason[] = [
  "captioned",
  "muted",
  "locked",
  "disabled",
  "silent",
  "freeze",
  "reversed",
  "remapped",
  "offline",
];

const minutes = (flicks: number) => {
  const total = Math.round(flicks / FLICKS_PER_SECOND);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

const languageNames = (() => {
  try {
    return new Intl.DisplayNames(undefined, { type: "language" });
  } catch {
    return null;
  }
})();
const languageName = (code: string) => {
  try {
    return languageNames?.of(code) ?? code;
  } catch {
    return code;
  }
};

function useModels(): readonly ModelInfo[] {
  return useSyncExternalStore(
    (listener) => speech.subscribe(listener),
    () => speech.models(),
  );
}

function useJobs(jobs: Jobs): readonly JobInfo[] {
  return useSyncExternalStore(
    (listener) => jobs.subscribe(listener),
    () => jobs.list(),
  );
}

export function GenerateCaptionsDialog({
  request,
  onClose,
  store,
  view,
  status,
  jobs,
  cache,
}: {
  request: GenerateRequest;
  onClose: () => void;
  store: ProjectStore;
  view: ViewStore;
  status: MediaStatus;
  jobs: Jobs;
  cache: AnalysisCache | null;
}) {
  const actions = useActions();
  const toast = useToast();
  const models = useModels();
  const list = useJobs(jobs);
  const languageId = useId();
  const scopeId = useId();
  const modelId = useId();
  const mediaStates = useMediaStates(status);
  const installed = models.filter((m) => m.state === "installed");
  const [language, setLanguage] = useState("auto");
  const [model, setModel] = useState<string | null>(null);
  const [run, setRun] = useState<Run>({ state: "idle" });
  const projectNow = useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.project,
  );
  const viewNow = useSyncExternalStore(
    (listener) => view.subscribe(listener),
    () => view.get(),
  );
  const sequence =
    projectNow.sequences.find((s) => s.id === viewNow.sequence) ?? projectNow.sequences[0];
  const media = request.media ? projectNow.media.find((m) => m.id === request.media) : undefined;
  // The bin's request: the clips of that media item in the sequence.
  const selected = media
    ? (sequence?.tracks.flatMap((tr) => tr.clips.filter((c) => c.media === media.id)) ?? []).map(
        (c) => c.id,
      )
    : viewNow.selection;
  const hasRange = sequence?.range?.in !== undefined || sequence?.range?.out !== undefined;
  const [scope, setScope] = useState<ScopeChoice>(
    request.scope ??
      (media || viewNow.selection.length > 0 ? "selection" : hasRange ? "range" : "sequence"),
  );
  const available = useMemoryMb();
  const catalogue = models.map((m) => m.model);
  const chosenModel =
    model ??
    startingModel(
      installed.map((m) => m.model),
      DEFAULT_SPEECH_MODEL,
      available,
    );
  const chosenInfo = chosenModel ? speech.model(chosenModel) : undefined;
  // A model this browser cannot hold is not run: loading it can take the whole tab down.
  const tooBig = chosenInfo ? tooBigText(chosenInfo, catalogue, available) : null;

  const scopeValue: CaptionScope | null = !sequence
    ? null
    : scope === "selection"
      ? { kind: "selection", clips: selected }
      : scope === "range"
        ? { kind: "range", ...markedRange(sequence) }
        : { kind: "sequence" };
  // Cheap (a walk over the sequence's clips), so worked out on every render.
  const plan =
    sequence && scopeValue
      ? captionSources(projectNow, sequence.id, scopeValue, {
          available: (id) => mediaStates.get(id)?.status === "online",
        })
      : { sources: [], skipped: [] };
  const sound = plan.sources.reduce((n, s) => n + s.range.end - s.range.start, 0);
  const skippedText = SKIP_ORDER.map((reason) => {
    const count = plan.skipped.filter((s) => s.reason === reason).length;
    return count > 0 ? t(`ai.generate.skip.${reason}`, { count }) : null;
  })
    .filter((x): x is string => x !== null)
    .join(", ");

  const scopes = [
    {
      value: "selection" as const,
      label: media
        ? t("ai.generate.scope.media", { name: media.name })
        : t("ai.generate.scope.selection", { count: selected.length }),
      disabled: selected.length === 0,
    },
    { value: "range" as const, label: t("ai.generate.scope.range"), disabled: !hasRange },
    { value: "sequence" as const, label: t("ai.generate.scope.sequence") },
  ];
  const languages = useMemo(
    () => [
      { value: "auto", label: t("ai.transcribe.auto") },
      ...WHISPER_LANGUAGES.map((code) => ({ value: code, label: languageName(code) })).sort(
        (a, b) => a.label.localeCompare(b.label),
      ),
    ],
    [],
  );
  const job = run.state === "running" ? list.find((j) => j.id === run.job) : undefined;
  const percent =
    job?.progress && job.progress.total > 0
      ? Math.floor((100 * job.progress.done) / job.progress.total)
      : 0;
  // The model offered for download: the default, or the largest this browser can hold.
  const defaultModel = speech.model(
    startingModel(catalogue, DEFAULT_SPEECH_MODEL, available) ?? DEFAULT_SPEECH_MODEL,
  );

  const start = () => {
    if (!sequence || !chosenModel || plan.sources.length === 0) return;
    const planned: PlannedSource[] = [];
    for (const source of plan.sources) {
      const state = status.get(source.media);
      const item = projectNow.media.find((m) => m.id === source.media);
      if (state?.status !== "online" || !item) {
        setRun({ state: "failed", message: t("ai.transcribe.noFile") });
        return;
      }
      planned.push({ ...source, file: state.file, fingerprint: item.fingerprint });
    }
    const sequenceId = sequence.id;
    const { id, done } = jobs.start(
      "ai-captions",
      t("ai.generate.job"),
      transcribeSources(planned, {
        language,
        model: chosenModel,
        ...(cache ? { cache } : {}),
        transcribe: (options) => speech.transcribe(options),
      }),
    );
    setRun({ state: "running", job: id });
    void done.then((result) => {
      if (!result.ok) {
        setRun(
          result.reason === "cancelled"
            ? { state: "cancelled" }
            : {
                state: "failed",
                message: failureText(result.message, chosenInfo, catalogue, available),
              },
        );
        return;
      }
      const command = generateCommand(sequenceId, result.value);
      if (!command) {
        setRun({ state: "failed", message: t("ai.generate.noSpeech") });
        return;
      }
      const dispatched = store.dispatch(command);
      if (!dispatched.ok) {
        setRun({ state: "failed", message: dispatched.error.message });
        return;
      }
      const count = (command.payload as { clips: unknown[] }).clips.length;
      const cached = result.value.every((h) => h.result.cached);
      toast(cached ? t("ai.generate.doneCached", { count }) : t("ai.generate.done", { count }));
      actions.ctx.libraryTab?.("captions");
      onClose();
    });
  };

  const running = run.state === "running";
  return (
    <Dialog
      open
      onClose={onClose}
      title={t("ai.generate.title")}
      wide
      actions={
        <>
          <Button onClick={onClose}>{t("ai.close")}</Button>
          {running ? (
            <Button onClick={() => jobs.cancel(run.job)}>
              <Icon name="close" />
              {t("ai.transcribe.cancel")}
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={
                !chosenModel || tooBig !== null || plan.sources.length === 0 || actions.ctx.readOnly
              }
              onClick={start}
            >
              <Icon name="captions" />
              {t("ai.generate.run")}
            </Button>
          )}
        </>
      }
    >
      <div className="r-form">
        <label htmlFor={scopeId}>{t("ai.generate.scope")}</label>
        <Select
          id={scopeId}
          value={scope}
          options={scopes}
          onChange={setScope}
          disabled={running}
        />
        <label htmlFor={languageId}>{t("ai.transcribe.language")}</label>
        <Select
          id={languageId}
          value={language}
          options={languages}
          onChange={setLanguage}
          disabled={running}
        />
        <label htmlFor={modelId}>{t("ai.transcribe.model")}</label>
        <Select
          id={modelId}
          value={chosenModel}
          options={installed.map((m) => ({ value: m.model.id, label: m.model.name }))}
          onChange={setModel}
          disabled={running || installed.length === 0}
        />
      </div>
      {installed.length === 0 && (
        <p className="r-models__note">
          {t("ai.generate.noModel")}{" "}
          {defaultModel && (
            <Button
              size="sm"
              onClick={() => void actions.run("ai.download", { model: defaultModel.id })}
            >
              <Icon name="download" />
              {t("ai.generate.downloadDefault", { name: defaultModel.name })}
            </Button>
          )}
        </p>
      )}
      {tooBig && !running && (
        <p className="r-field-message" role="status" data-too-big>
          <Icon name="warning" />
          {tooBig}
        </p>
      )}
      <p className="r-models__note" data-sources={plan.sources.length}>
        {plan.sources.length > 0
          ? t("ai.generate.summary", { count: plan.sources.length, duration: minutes(sound) })
          : t("ai.generate.nothing")}
        {skippedText && <> {t("ai.generate.skipped", { list: skippedText })}</>}
      </p>
      {running && (
        <div className="r-job" role="status">
          <span className="r-job__detail">
            {job?.progress && job.progress.total > 0
              ? t("ai.generate.progress", {
                  clip: job.progress.detail ?? "",
                  done: minutes(job.progress.done * FLICKS_PER_SECOND),
                  total: minutes(job.progress.total * FLICKS_PER_SECOND),
                  percent,
                })
              : t("ai.transcribe.loading")}
          </span>
          <div
            className="r-progress"
            role="progressbar"
            aria-label={t("ai.generate.job")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <div className="r-progress__fill" style={{ width: `${percent}%` }} />
          </div>
        </div>
      )}
      {run.state === "failed" && (
        <p className="r-field-message" role="alert">
          <Icon name="error" />
          {t("ai.generate.failed", { reason: run.message })}
        </p>
      )}
      {run.state === "cancelled" && <p role="status">{t("ai.generate.cancelled")}</p>}
    </Dialog>
  );
}

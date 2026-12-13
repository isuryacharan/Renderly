// Speech recognition's windows (S4.7, docs/design-system/components/models.md): the speech models
// list, the consent asked before every download, and a transcription of one media item (a check
// of the recogniser), and the "Generate captions" window (GenerateCaptions.tsx).
//
// Every button that does something is an action (actions/ai-actions.ts); this file attaches
// `ctx.speech` for them and draws what the service and the jobs say.

import {
  DEFAULT_SPEECH_MODEL,
  modelSize,
  PERSON_MODEL,
  WHISPER_LANGUAGES,
  type ModelInfo,
  type TranscribeResult,
} from "@renderly/ai";
import {
  FLICKS_PER_SECOND,
  type JobInfo,
  type Jobs,
  type ProjectStore,
  type ViewStore,
} from "@renderly/core";
import type { AnalysisCache } from "@renderly/storage";
import { Button, Dialog, Icon, Select, useToast, type IconName } from "@renderly/ui/react";
import { useEffect, useId, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { useActions } from "../actions/react";
import type { MediaStatus } from "../editor/media-status";
import { formatBytes } from "../format";
import { GenerateCaptionsDialog, type GenerateRequest } from "./GenerateCaptions";
import { t } from "../i18n";
import { usePersonModel } from "./inputs";
import { failureText, startingModel, tooBigText } from "./memory";
import {
  cancelDownload,
  downloadJob,
  modelSource,
  setModelSource,
  speech,
  startDownload,
  useMemoryMb,
} from "./speech";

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

const percent = (job: JobInfo | undefined) =>
  job?.progress && job.progress.total > 0
    ? Math.floor((100 * job.progress.done) / job.progress.total)
    : 0;

/** A small text button for an action, with its icon (the store's pattern). */
function AiButton({
  id,
  args,
  variant,
  label,
  children,
}: {
  id: string;
  args?: Record<string, unknown>;
  variant?: "primary" | "danger";
  /** An accessible name that says more than the words shown (which model). */
  label?: string;
  children?: ReactNode;
}) {
  const actions = useActions();
  const action = actions.get(id);
  return (
    <Button
      size="sm"
      {...(variant ? { variant } : {})}
      disabled={!actions.isEnabled(id)}
      {...(label ? { "aria-label": label } : {})}
      onClick={() => void actions.run(id, args)}
    >
      {action.icon && <Icon name={action.icon} />}
      {children ?? action.label}
    </Button>
  );
}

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

/** m:ss.cc of a flick time. */
function wordTime(flicks: number): string {
  const seconds = flicks / FLICKS_PER_SECOND;
  const m = Math.floor(seconds / 60);
  const s = (seconds - m * 60).toFixed(2).padStart(5, "0");
  return `${m}:${s}`;
}

export function SpeechWindows({
  store,
  view,
  status,
  jobs,
  cache,
}: {
  store: ProjectStore;
  view: ViewStore;
  status: MediaStatus;
  jobs: Jobs;
  /** The project's analysis cache (decision 0049); it writes only in the writer tab. */
  cache: AnalysisCache | null;
}) {
  const actions = useActions();
  const toast = useToast();
  const [modelsOpen, setModelsOpen] = useState(false);
  const [consent, setConsent] = useState<string | null>(null);
  const [media, setMedia] = useState<string | null>(null);
  const [generate, setGenerate] = useState<GenerateRequest | null>(null);

  useEffect(() => {
    speech.refresh().catch(() => undefined);
  }, []);

  useEffect(() => {
    actions.attach({
      speech: {
        openModels: () => setModelsOpen(true),
        askDownload: (model) => setConsent(model),
        download: (model) => {
          setConsent(null);
          const info = speech.model(model);
          if (!info) return;
          const done = startDownload(model, jobs, t("ai.download.job", { name: info.name }));
          void done?.then((result) => {
            if (result.ok) toast(t("ai.download.done", { name: info.name }));
            else if (result.reason === "failed")
              toast(t("ai.download.failed", { name: info.name, reason: result.message }), {
                kind: "danger",
              });
          });
        },
        cancelDownload: (model) => cancelDownload(model, jobs),
        removeModel: async (model) => {
          await speech.remove(model);
          toast(t("ai.removed", { name: speech.model(model)?.name ?? model }));
        },
        transcribe: (id) => setMedia(id),
        generateCaptions: (request = {}) => setGenerate(request),
      },
    });
    return () => actions.attach({ speech: null });
  }, [actions, jobs, toast]);

  return (
    <>
      <SpeechModelsDialog open={modelsOpen} onClose={() => setModelsOpen(false)} jobs={jobs} />
      <DownloadConsentDialog model={consent} onClose={() => setConsent(null)} />
      {media && (
        <TranscribeDialog
          media={media}
          onClose={() => setMedia(null)}
          store={store}
          status={status}
          jobs={jobs}
          cache={cache}
        />
      )}
      {generate && (
        <GenerateCaptionsDialog
          request={generate}
          onClose={() => setGenerate(null)}
          store={store}
          view={view}
          status={status}
          jobs={jobs}
          cache={cache}
        />
      )}
    </>
  );
}

function stateOf(info: ModelInfo, job: JobInfo | undefined): { icon: IconName; text: string } {
  if (info.state === "downloading")
    return { icon: "download", text: t("ai.state.downloading", { percent: percent(job) }) };
  if (info.inUse > 0) return { icon: "locked", text: t("ai.state.inUse") };
  if (info.state === "installed") return { icon: "check", text: t("ai.state.installed") };
  return { icon: "download", text: t("ai.state.absent") };
}

export function SpeechModelsDialog({
  open,
  onClose,
  jobs,
}: {
  open: boolean;
  onClose: () => void;
  jobs: Jobs;
}) {
  // The person model is downloaded and removed here too (S11.1); it is no speech model, so the
  // transcription windows never list it.
  const person = usePersonModel();
  const personModel = speech.model(PERSON_MODEL);
  const models = [
    ...useModels(),
    ...(personModel ? [{ model: personModel, state: person, inUse: 0 }] : []),
  ];
  const list = useJobs(jobs);
  const sourceId = useId();
  const [source, setSource] = useState(modelSource());
  useEffect(() => {
    if (open) setSource(modelSource());
  }, [open]);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("ai.models.title")}
      wide
      actions={<Button onClick={onClose}>{t("ai.close")}</Button>}
    >
      <p className="r-models__note">{t("ai.models.intro")}</p>
      <ul className="r-models" aria-label={t("ai.models.title")}>
        {models.map((info) => {
          const { model } = info;
          const jobId = downloadJob(model.id);
          const job = jobId === undefined ? undefined : list.find((j) => j.id === jobId);
          const state = stateOf(info, job);
          return (
            <li key={model.id} className="r-model" data-model={model.id}>
              <div className="r-model__row">
                <span className="r-model__name">{model.name}</span>
                <span
                  className={`r-model__state${info.state === "installed" ? " r-model__state--ready" : ""}`}
                  data-state={info.state}
                >
                  <Icon name={state.icon} />
                  {state.text}
                </span>
                {info.state === "absent" && (
                  <AiButton id="ai.download" args={{ model: model.id }} />
                )}
                {info.state === "downloading" && (
                  <AiButton id="ai.cancelDownload" args={{ model: model.id }} />
                )}
                {info.state === "installed" && info.inUse === 0 && (
                  <AiButton id="ai.removeModel" args={{ model: model.id }} variant="danger" />
                )}
              </div>
              <span className="r-model__facts">
                {model.id === PERSON_MODEL
                  ? t("ai.person.facts", {
                      size: formatBytes(modelSize(model)),
                      licence: model.licence,
                    })
                  : t("ai.models.facts", {
                      languages: WHISPER_LANGUAGES.length,
                      size: formatBytes(modelSize(model)),
                      licence: model.licence,
                    })}
              </span>
              {info.state === "downloading" && (
                <div
                  className="r-progress"
                  role="progressbar"
                  aria-label={state.text}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent(job)}
                >
                  <div className="r-progress__fill" style={{ width: `${percent(job)}%` }} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <div className="r-form">
        <label htmlFor={sourceId}>{t("ai.models.source")}</label>
        <div className="r-field">
          <input
            id={sourceId}
            type="url"
            value={source}
            onChange={(event) => setSource(event.target.value)}
            onBlur={() => {
              setModelSource(source);
              setSource(modelSource());
            }}
          />
        </div>
      </div>
      <p className="r-models__note">{t("ai.models.sourceNote")}</p>
    </Dialog>
  );
}

export function DownloadConsentDialog({
  model,
  onClose,
}: {
  model: string | null;
  onClose: () => void;
}) {
  const info = model ? speech.model(model) : undefined;
  const available = useMemoryMb();
  const models = useModels();
  const tooBig = info
    ? tooBigText(
        info,
        models.map((m) => m.model),
        available,
      )
    : null;
  let host = modelSource();
  try {
    host = new URL(modelSource()).host || host;
  } catch {
    // Not a URL: shown as it is.
  }
  return (
    <Dialog
      open={!!info}
      onClose={onClose}
      title={info ? t("ai.consent.title", { name: info.name }) : ""}
      actions={
        <>
          <Button onClick={onClose}>{t("ai.consent.notNow")}</Button>
          {info && <AiButton id="ai.confirmDownload" args={{ model: info.id }} variant="primary" />}
        </>
      }
    >
      {info && (
        <>
          <p>{t("ai.consent.body", { size: formatBytes(modelSize(info)), host })}</p>
          {tooBig && (
            <p className="r-field-message" role="status" data-too-big>
              <Icon name="warning" />
              {tooBig}
            </p>
          )}
          <p>
            {t("ai.consent.licence", { licence: info.licence })}{" "}
            <a className="r-models__link" href={info.licenceUrl} target="_blank" rel="noreferrer">
              {t("ai.consent.licenceLink")}
            </a>
          </p>
          <p className="r-models__note">
            {t(info.id === PERSON_MODEL ? "ai.person.privacy" : "ai.consent.privacy")}
          </p>
        </>
      )}
    </Dialog>
  );
}

type Run =
  | { state: "idle" }
  | { state: "running"; job: number }
  | { state: "done"; result: TranscribeResult }
  | { state: "failed"; message: string }
  | { state: "cancelled" };

export function TranscribeDialog({
  media,
  onClose,
  store,
  status,
  jobs,
  cache,
}: {
  media: string;
  onClose: () => void;
  store: ProjectStore;
  status: MediaStatus;
  jobs: Jobs;
  cache: AnalysisCache | null;
}) {
  const models = useModels();
  const list = useJobs(jobs);
  const languageId = useId();
  const modelId = useId();
  const item = store.project.media.find((m) => m.id === media);
  const installed = models.filter((m) => m.state === "installed");
  const [language, setLanguage] = useState("auto");
  const [model, setModel] = useState<string | null>(null);
  const [run, setRun] = useState<Run>({ state: "idle" });
  const available = useMemoryMb();
  const catalogue = models.map((m) => m.model);
  const chosen =
    model ??
    startingModel(
      installed.map((m) => m.model),
      DEFAULT_SPEECH_MODEL,
      available,
    );
  const chosenInfo = chosen ? speech.model(chosen) : undefined;
  // A model this browser cannot hold is not run: loading it can take the whole tab down.
  const tooBig = chosenInfo ? tooBigText(chosenInfo, catalogue, available) : null;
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

  const start = () => {
    const state = status.get(media);
    if (!item || state?.status !== "online") {
      setRun({ state: "failed", message: t("ai.transcribe.noFile") });
      return;
    }
    if (!chosen) return;
    const { id, done } = jobs.start(
      "ai-transcribe",
      t("ai.transcribe.job", { name: item.name }),
      speech.transcribe({
        media: state.file,
        fingerprint: item.fingerprint,
        language,
        model: chosen,
        ...(cache ? { cache } : {}),
      }),
    );
    setRun({ state: "running", job: id });
    void done.then((result) => {
      if (result.ok) setRun({ state: "done", result: result.value });
      else if (result.reason === "cancelled") setRun({ state: "cancelled" });
      else
        setRun({
          state: "failed",
          message: failureText(result.message, chosenInfo, catalogue, available),
        });
    });
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("ai.transcribe.title")}
      wide
      actions={
        <>
          <Button onClick={onClose}>{t("ai.close")}</Button>
          {run.state === "running" ? (
            <Button onClick={() => jobs.cancel(run.job)}>
              <Icon name="close" />
              {t("ai.transcribe.cancel")}
            </Button>
          ) : (
            <Button variant="primary" disabled={!chosen || tooBig !== null} onClick={start}>
              <Icon name="captions" />
              {t("ai.transcribe.run")}
            </Button>
          )}
        </>
      }
    >
      <div className="r-form">
        <span className="r-label">{t("ai.transcribe.media")}</span>
        <span>{item?.name ?? media}</span>
        <label htmlFor={languageId}>{t("ai.transcribe.language")}</label>
        <Select id={languageId} value={language} options={languages} onChange={setLanguage} />
        <label htmlFor={modelId}>{t("ai.transcribe.model")}</label>
        <Select
          id={modelId}
          value={chosen}
          options={installed.map((m) => ({ value: m.model.id, label: m.model.name }))}
          onChange={setModel}
          disabled={installed.length === 0}
        />
      </div>
      {installed.length === 0 && (
        <p className="r-models__note">
          {t("ai.transcribe.noModel")} <AiButton id="ai.models" />
        </p>
      )}
      {tooBig && (
        <p className="r-field-message" role="status" data-too-big>
          <Icon name="warning" />
          {tooBig}
        </p>
      )}
      {run.state === "running" && (
        <div className="r-job" role="status">
          <span className="r-job__detail">
            {job?.progress && job.progress.total > 0 && job.progress.detail !== "loading"
              ? t("ai.transcribe.progress", {
                  done: wordTime(job.progress.done * FLICKS_PER_SECOND),
                  total: wordTime(job.progress.total * FLICKS_PER_SECOND),
                  percent: percent(job),
                })
              : t("ai.transcribe.loading")}
          </span>
          <div className="r-progress">
            <div className="r-progress__fill" style={{ width: `${percent(job)}%` }} />
          </div>
        </div>
      )}
      {run.state === "failed" && (
        <p className="r-field-message" role="alert">
          <Icon name="error" />
          {t("ai.transcribe.failed", { reason: run.message })}
        </p>
      )}
      {run.state === "cancelled" && <p role="status">{t("ai.transcribe.cancelled")}</p>}
      {run.state === "done" && <TranscriptView result={run.result} />}
    </Dialog>
  );
}

function TranscriptView({ result }: { result: TranscribeResult }) {
  return (
    <>
      <p role="status" data-words={result.words.length} data-language={result.language}>
        {t("ai.transcribe.result", {
          count: result.words.length,
          language: languageName(result.language),
        })}
        {result.cached && <> · {t("ai.transcribe.fromCache")}</>}
      </p>
      <ol className="r-transcript" aria-label={t("ai.transcribe.words")}>
        {result.words.map((word, i) => {
          const unsure = word.confidence < 0.5;
          return (
            <li
              key={i}
              className={`r-transcript__word${unsure ? " r-transcript__word--unsure" : ""}`}
            >
              <span className="r-transcript__time">{wordTime(word.start)}</span>
              <span
                className="r-transcript__text"
                {...(unsure
                  ? { "aria-label": t("ai.transcribe.unsure", { word: word.text }) }
                  : {})}
              >
                {word.text}
              </span>
              <span className="r-transcript__confidence">
                {t("ai.transcribe.confidence", { percent: Math.round(word.confidence * 100) })}
              </span>
            </li>
          );
        })}
      </ol>
    </>
  );
}

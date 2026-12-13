// Saving a project as one file, and opening such a file as a new project (S15.2, decision 0063).
// Both run as jobs of the home screen: a progress bar and Cancel, and nothing left behind when
// they do not finish. While one runs no tab restarts into a new version of the app.

import { Jobs, type JobInfo, type JobStart } from "@renderly/core";
import {
  ARCHIVE_EXTENSION,
  importArchive,
  loadFrom,
  planArchive,
  readQuota,
  reconnectMedia,
  subdir,
  writeArchive,
  type ArchivePlan,
  type Dir,
  type ImportedArchive,
  type MissingFile,
  type ProjectEntry,
} from "@renderly/storage";
import { Button, Dialog, Icon } from "@renderly/ui/react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { deliver, isDownload, safeName, saveTarget } from "../export/save";
import { formatBytes } from "../format";
import { t } from "../i18n";
import { updates } from "../update/updates";
import type { Place } from "../places";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** One job at a time, and its state for the dialog. */
function useJob(): { job: JobInfo | null; jobs: Jobs } {
  const [jobs] = useState(() => new Jobs());
  const list = useSyncExternalStore(
    (listener) => jobs.subscribe(listener),
    () => jobs.list(),
  );
  // Leaving the home screen stops it: nothing would show how it ends.
  useEffect(
    () => () => {
      for (const { id } of jobs.list()) jobs.cancel(id);
    },
    [jobs],
  );
  return { job: list[0] ?? null, jobs };
}

async function runJob<R>(jobs: Jobs, kind: string, label: string, begin: JobStart<R>) {
  const release = updates.projectOpen();
  try {
    return await jobs.start(kind, label, begin).done;
  } finally {
    release();
  }
}

function Progress({ label, job }: { label: string; job: JobInfo }) {
  const { done, total } = job.progress ?? { done: 0, total: 0 };
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  return (
    <>
      <div
        className="r-progress"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div className="r-progress__fill" style={{ width: `${percent}%` }} />
      </div>
      <p className="r-dialog__text">
        {total > 0
          ? t("home.archive.progress", { done: formatBytes(done), total: formatBytes(total) })
          : t("home.archive.starting")}
      </p>
    </>
  );
}

/** What is not in the file, by name and kind. */
function Missing({ text, missing }: { text: string; missing: readonly MissingFile[] }) {
  if (missing.length === 0) return null;
  return (
    <>
      <p className="r-dialog__text home__archive-warning">
        <Icon name="warning" />
        <span>{text}</span>
      </p>
      <ul className="home__bin home__archive-missing" aria-label={text}>
        {missing.map((file, i) => (
          <li key={i} className="home__bin-row">
            <span className="home__bin-name">{file.name}</span>
            <span>{t(`home.archive.kind.${file.kind}`)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

const Failure = ({ text }: { text: string }) => (
  <p className="r-dialog__text home__archive-warning" role="alert">
    <Icon name="warning" />
    <span>{text}</span>
  </p>
);

/** "Save as one file…": what it will hold, then the file being written. */
export function SaveArchiveDialog(props: {
  root: Dir;
  entry: ProjectEntry;
  onClose: () => void;
  onSaved: (name: string, size: number) => void;
}) {
  const { root, entry, onClose, onSaved } = props;
  const { job, jobs } = useJob();
  const [plan, setPlan] = useState<ArchivePlan | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const running = job?.state === "running";

  const look = useCallback(async () => {
    try {
      const { dir, result } = await loadFrom(await subdir(root, entry.folder, false));
      if (!result.ok) throw new Error(t("home.archive.invalid"));
      setPlan(await planArchive(dir, result.project));
    } catch (error) {
      setProblem(message(error));
    }
  }, [root, entry.folder]);
  useEffect(() => void look(), [look]);

  const save = async () => {
    if (!plan) return;
    setProblem(null);
    let target: FileSystemFileHandle;
    try {
      target = await saveTarget({
        suggestedName: `${safeName(entry.meta.name)}${ARCHIVE_EXTENSION}`,
        types: [
          { description: t("home.archive.fileType"), accept: { "application/zip": [".zip"] } },
        ],
      });
    } catch (error) {
      // Closing the browser's own window changes nothing.
      if ((error as Error).name !== "AbortError") setProblem(message(error));
      return;
    }
    const result = await runJob(jobs, "archive", entry.meta.name, (report) =>
      writeArchive(plan, target, report),
    );
    if (result.ok) {
      if (isDownload(target)) await deliver(target);
      onSaved(target.name, result.value.bytes);
    } else if (result.reason === "cancelled") onClose();
    else setProblem(t("home.archive.saveFailed", { reason: result.message }));
  };

  return (
    <Dialog
      open
      title={t("home.archive.saveTitle", { name: entry.meta.name })}
      onClose={() => !running && onClose()}
      actions={
        <>
          <Button onClick={() => (running ? jobs.cancel(job.id) : onClose())}>
            {t("home.cancel")}
          </Button>
          <Button variant="primary" disabled={!plan || running} onClick={() => void save()}>
            {t("home.archive.save")}
          </Button>
        </>
      }
    >
      {running ? (
        <Progress label={t("home.archive.saving")} job={job} />
      ) : (
        <>
          <p className="r-dialog__text">{t("home.archive.saveText")}</p>
          {plan ? (
            <p className="r-dialog__text">
              {t("home.archive.size", { size: formatBytes(plan.size) })}
            </p>
          ) : (
            !problem && <p className="r-dialog__text">{t("home.archive.looking")}</p>
          )}
          {plan && <Missing text={t("home.archive.missing")} missing={plan.missing} />}
          {plan && plan.reconnect.length > 0 && (
            <div>
              <Button
                size="sm"
                onClick={() =>
                  void reconnectMedia(plan.project.id, plan.reconnect).then(look, look)
                }
              >
                <Icon name="reconnect" />
                {t("home.archive.reconnect")}
              </Button>
            </div>
          )}
        </>
      )}
      {problem && !running && <Failure text={problem} />}
    </Dialog>
  );
}

/** A chosen project file being unpacked, and what it said is missing from it. */
export function OpenArchiveDialog(props: {
  root: Dir;
  place: Place;
  file: File;
  onClose: () => void;
  onOpen: (folder: string) => void;
}) {
  const { root, place, file, onClose, onOpen } = props;
  const { job, jobs } = useJob();
  const [done, setDone] = useState<ImportedArchive | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const started = useRef(false);
  const ends = useRef({ onClose });
  ends.current = { onClose };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void runJob(jobs, "import-project", file.name, (report) =>
      importArchive(root, file, report, {
        free: async () => {
          if (place !== "browser") return null;
          const { usage, quota } = await readQuota();
          return quota - usage;
        },
        copyName: (name) => t("home.copyName", { name }),
      }),
    ).then((result) => {
      if (result.ok) setDone(result.value);
      else if (result.reason === "cancelled") ends.current.onClose();
      else setProblem(result.message);
    });
  }, [jobs, root, place, file]);

  const running = !done && !problem;
  return (
    <Dialog
      open
      title={
        done
          ? t("home.archive.opened", { name: done.name })
          : t("home.archive.openTitle", { name: file.name })
      }
      onClose={() => !running && onClose()}
      actions={
        running ? (
          <Button onClick={() => job && jobs.cancel(job.id)}>{t("home.cancel")}</Button>
        ) : (
          <>
            <Button onClick={onClose}>{t("home.archive.close")}</Button>
            {done && (
              <Button variant="primary" onClick={() => onOpen(done.folder)}>
                <Icon name="folder-open" />
                {t("home.archive.openProject")}
              </Button>
            )}
          </>
        )
      }
    >
      {running && job && <Progress label={t("home.archive.opening")} job={job} />}
      {done && <p className="r-dialog__text">{t("home.archive.openedText")}</p>}
      {done && <Missing text={t("home.archive.missingInside")} missing={done.missing} />}
      {problem && <Failure text={t("home.archive.openFailed", { reason: problem })} />}
    </Dialog>
  );
}

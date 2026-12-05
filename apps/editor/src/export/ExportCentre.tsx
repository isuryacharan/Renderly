// Exporting in the editor frame: attaches the export actions to the registry, holds the export
// dialog and the jobs list, and says when an export ends.

import { isCaptionTrack, type ProjectStore, type Sequence, type ViewStore } from "@renderly/core";
import { sidecarSubtitles } from "../captions/io";
import { useToast } from "@renderly/ui/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useActions } from "../actions/react";
import { t } from "../i18n";
import type { ExportApi } from "../actions/registry";
import { ExportDialog, type DialogSequence } from "./ExportDialog";
import { selectionRange, type ExportOutcome, type Exports } from "./exports";
import { lastChoice } from "./memory";
import { fileName, fileType, type ExportKind, type ExportRange } from "./options";
import { JobsButton, type JobsPopoverHandle } from "./JobsList";
import type { JobResult } from "@renderly/core";

/** The sequence an export renders (the view's, else the first). */
function exportedSequence(store: ProjectStore, view: ViewStore): Sequence | undefined {
  const project = store.project;
  const id = view.get().sequence;
  return project.sequences.find((s) => s.id === id) ?? project.sequences[0];
}

/** Writes `text` (UTF-8) into `file`. */
async function writeText(file: FileSystemFileHandle, text: string): Promise<void> {
  const writable = await file.createWritable();
  await writable.write(new Blob([text], { type: "text/plain;charset=utf-8" }));
  await writable.close();
}

interface SavePicker {
  showSaveFilePicker?(options: object): Promise<FileSystemFileHandle>;
}

export function ExportCentre({
  exports,
  store,
  view,
  projectName,
}: {
  exports: Exports;
  store: ProjectStore;
  view: ViewStore;
  projectName: string;
}) {
  const actions = useActions();
  const toast = useToast();
  const jobsList = useRef<JobsPopoverHandle>(null);
  const [dialog, setDialog] = useState<{
    open: boolean;
    kind?: ExportKind;
    range?: ExportRange;
    sequence: DialogSequence | null;
  }>({ open: false, sequence: null });
  const latest = useRef({ toast, projectName });
  latest.current = { toast, projectName };

  /** Says how an export ended. */
  const ended = useMemo(
    () => (done: Promise<JobResult<ExportOutcome>>) =>
      void done.then((result) => {
        const say = latest.current.toast;
        if (result.ok) say(t("export.toast.exported", { file: result.value.file }));
        else if (result.reason === "failed")
          say(t("export.toast.failed", { reason: result.message }), { kind: "danger" });
      }),
    [],
  );

  const api = useMemo<ExportApi>(() => {
    const sequenceNow = (): DialogSequence | null => {
      const snap = exports.snapshot();
      if (!snap) return null;
      return {
        width: snap.width,
        height: snap.height,
        fps: snap.fps,
        duration: snap.duration,
        playhead: view.get().playhead,
        selection: selectionRange(store, view),
        captions: (exportedSequence(store, view)?.tracks ?? []).some(
          (t) => isCaptionTrack(t) && t.clips.length > 0,
        ),
      };
    };
    return {
      jobs: exports.jobs,
      open: (options) =>
        setDialog({
          open: true,
          ...(options?.kind ? { kind: options.kind } : {}),
          ...(options?.range ? { range: options.range } : {}),
          sequence: sequenceNow(),
        }),
      exportFrame: () => {
        const picker = window as unknown as SavePicker;
        if (!picker.showSaveFilePicker) {
          latest.current.toast(t("export.error.cannotSaveShort"), { kind: "danger" });
          return;
        }
        const choice = { ...lastChoice(), kind: "frame" as const };
        const type = fileType(choice);
        void picker
          .showSaveFilePicker({
            id: "renderly-export",
            suggestedName: fileName(latest.current.projectName, choice),
            types: [{ description: type.description, accept: { [type.mime]: [".png"] } }],
          })
          .then(
            (file) => {
              ended(exports.startFrame(file).done);
              jobsList.current?.show();
            },
            (error: unknown) => {
              if (!(error instanceof DOMException && error.name === "AbortError"))
                latest.current.toast(t("export.error.saveThere", { reason: String(error) }), {
                  kind: "danger",
                });
            },
          );
      },
      toggleJobs: () => jobsList.current?.toggle(),
      retry: (job) => {
        const started = exports.retry(job);
        if (!started) return;
        ended(started.done);
        jobsList.current?.show();
      },
      canRetry: (job) => exports.canRetry(job),
    };
  }, [exports, store, view, ended]);

  useEffect(() => {
    actions.attach({ exports: api });
    const stop = exports.jobs.subscribe(() => actions.changed());
    return () => {
      stop();
      actions.attach({ exports: null });
    };
  }, [actions, api, exports]);

  return (
    <>
      <JobsButton ref={jobsList} jobs={exports.jobs} />
      <ExportDialog
        open={dialog.open}
        onClose={() => setDialog((d) => ({ ...d, open: false }))}
        projectName={projectName}
        sequence={dialog.sequence}
        {...(dialog.kind ? { kind: dialog.kind } : {})}
        {...(dialog.range ? { range: dialog.range } : {})}
        onStart={(choice, range, file, sidecars) => {
          const job =
            choice.kind === "frame" ? exports.startFrame(file) : exports.start(choice, range, file);
          // Subtitle files next to the video (S4.8): the caption pages of what is exported.
          const sequence = exportedSequence(store, view);
          for (const { format, file: target } of sidecars ?? []) {
            const text = sequence ? sidecarSubtitles(sequence, format, range) : null;
            if (!text) continue;
            void writeText(target, text).then(
              () => toast(t("captions.sidecarSaved", { name: target.name })),
              (error: unknown) =>
                toast(
                  t("captions.sidecarFailed", {
                    reason: error instanceof Error ? error.message : String(error),
                  }),
                  { kind: "danger" },
                ),
            );
          }
          ended(job.done);
          jobsList.current?.show();
        }}
        onError={(message) => toast(message, { kind: "danger" })}
      />
    </>
  );
}

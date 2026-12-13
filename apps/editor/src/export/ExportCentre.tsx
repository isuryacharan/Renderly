// Exporting in the editor frame: attaches the export actions to the registry, holds the export
// dialog and the jobs list, and says when an export ends.

import { sequenceReadsPersons } from "../ai/inputs";
import { isCaptionTrack, markedRange, type ProjectStore, type ViewStore } from "@renderly/core";
import { mainSequenceId, playheadAt } from "../compound/navigation";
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
import { deliver, isDownload, saveTarget } from "./save";
import type { JobResult } from "@renderly/core";

/** Writes `text` (UTF-8) into `file`, then downloads it if it is a download target. */
async function writeText(file: FileSystemFileHandle, text: string): Promise<void> {
  const writable = await file.createWritable();
  await writable.write(new Blob([text], { type: "text/plain;charset=utf-8" }));
  await writable.close();
  if (isDownload(file)) await deliver(file);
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
    /** What can be exported: the main sequence, then an open compound clip's (S7.2). */
    sequences: readonly DialogSequence[];
    chosen: number;
  }>({ open: false, sequences: [], chosen: 0 });
  const latest = useRef({ toast, projectName });
  latest.current = { toast, projectName };

  /** Says how an export ended. */
  const ended = useMemo(
    () => (done: Promise<JobResult<ExportOutcome>>) =>
      void done.then((result) => {
        const say = latest.current.toast;
        if (result.ok)
          say(
            result.value.downloaded
              ? t("browser.download.started", { file: result.value.file })
              : t("export.toast.exported", { file: result.value.file }),
          );
        else if (result.reason === "failed")
          say(t("export.toast.failed", { reason: result.message }), { kind: "danger" });
      }),
    [],
  );

  const api = useMemo<ExportApi>(() => {
    // Exporting is of the whole project also while a compound clip is open (S7.2); the compound
    // on screen is offered second.
    const sequencesNow = (): DialogSequence[] => {
      const now = view.get();
      const main = mainSequenceId(store.project, now);
      const ids = now.nest.length > 0 ? [main, now.sequence] : [main];
      return ids.flatMap((id) => {
        const sequence = store.project.sequences.find((s) => s.id === id);
        const snap = sequence ? exports.snapshot({}, sequence.id) : null;
        if (!sequence || !snap) return [];
        const open = sequence.id === now.sequence;
        const marked = sequence.range?.in !== undefined || sequence.range?.out !== undefined;
        return [
          {
            id: sequence.id,
            width: snap.width,
            height: snap.height,
            fps: snap.fps,
            duration: snap.duration,
            playhead: open ? now.playhead : playheadAt(store.project, now, 0),
            selection: open ? selectionRange(store, view) : null,
            marked: marked ? markedRange(sequence) : undefined,
            captions: sequence.tracks.some((t) => isCaptionTrack(t) && t.clips.length > 0),
            persons: sequenceReadsPersons(store.project, sequence.id),
          },
        ];
      });
    };
    return {
      jobs: exports.jobs,
      open: (options) =>
        setDialog({
          open: true,
          ...(options?.kind ? { kind: options.kind } : {}),
          ...(options?.range ? { range: options.range } : {}),
          sequences: sequencesNow(),
          chosen: 0,
        }),
      exportFrame: () => {
        const choice = { ...lastChoice(), kind: "frame" as const };
        const type = fileType(choice);
        void saveTarget({
          id: "renderly-export",
          suggestedName: fileName(latest.current.projectName, choice),
          types: [{ description: type.description, accept: { [type.mime]: [".png"] } }],
        }).then(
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

  const chosen = dialog.sequences[dialog.chosen] ?? null;
  const range = (dialog.chosen === 0 ? dialog.range : undefined) ?? chosen?.marked;
  const nameOf = (id: string) => store.project.sequences.find((s) => s.id === id)?.name ?? "";
  return (
    <>
      <JobsButton ref={jobsList} jobs={exports.jobs} />
      <ExportDialog
        open={dialog.open}
        onClose={() => setDialog((d) => ({ ...d, open: false }))}
        projectName={projectName}
        sequence={chosen}
        {...(dialog.sequences.length > 1
          ? {
              sequences: {
                options: dialog.sequences.map(({ id }, i) => ({
                  value: id,
                  label:
                    i === 0
                      ? t("export.sequence.main")
                      : t("export.sequence.open", { name: nameOf(id) }),
                })),
                onChoose: (id) =>
                  setDialog((d) => ({ ...d, chosen: d.sequences.findIndex((s) => s.id === id) })),
              },
            }
          : {})}
        {...(dialog.kind ? { kind: dialog.kind } : {})}
        {...(range ? { range } : {})}
        onStart={(choice, range, file, sidecars) => {
          if (!chosen) return;
          const job =
            choice.kind === "frame"
              ? exports.startFrame(file, { sequence: chosen.id, playhead: chosen.playhead })
              : exports.start(choice, range, file, undefined, chosen.id);
          // Subtitle files next to the video (S4.8): the caption pages of what is exported.
          const sequence = store.project.sequences.find((s) => s.id === chosen.id);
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

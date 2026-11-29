// Exporting in the editor frame: attaches the export actions to the registry, holds the export
// dialog and the jobs list, and says when an export ends.

import type { ProjectStore, ViewStore } from "@renderly/core";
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
        onStart={(choice, range, file) => {
          const job =
            choice.kind === "frame" ? exports.startFrame(file) : exports.start(choice, range, file);
          ended(job.done);
          jobsList.current?.show();
        }}
        onError={(message) => toast(message, { kind: "danger" })}
      />
    </>
  );
}

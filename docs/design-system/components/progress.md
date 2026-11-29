# Progress and the jobs list

Long work (an export, and later transcodes and analysis) runs as a job. The jobs list shows every
job of the session with its progress, and lets you pause, resume or cancel it.

- A progress bar is a 4px `groove` track with `radius-full`, filled with `accent` up to how far
  the work has got. A paused, cancelled or failed job keeps its bar in `text-tertiary`.
- Always say how far in words as well: "120 of 300 frames · 40%". Status is a word with an icon:
  "Done" with `check`, "Failed" with `error` and the reason, "Cancelled", "Paused".
- The list opens from the toolbar's Jobs button, as a popover (no scrim). While work runs the
  button says how many jobs are running.
- Pause, Resume and Cancel are icon buttons with tooltips, from the actions registry
  (`jobs.pause`, `jobs.resume`, `jobs.cancel`, `jobs.clearFinished`).

## In code

- **Styles**: `.r-progress`, `.r-progress__fill`, `.r-progress--idle`, `.r-jobs`, `.r-job` in
  `packages/ui/src/styles/components/progress.css`
- **Protocol**: `Jobs` in `packages/core/src/jobs.ts`
- **React**: `JobsButton` in `apps/editor/src/export/JobsList.tsx`

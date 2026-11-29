// The toolbar's Jobs button and the list it opens: every job of the session with its progress,
// and Pause, Resume and Cancel from the actions registry.

import type { JobInfo, Jobs } from "@renderly/core";
import { Icon, place, Tooltip } from "@renderly/ui/react";
import { forwardRef, useImperativeHandle, useRef, useSyncExternalStore } from "react";
import { ActionButton, ActionTextButton, useActions } from "../actions/react";

export interface JobsPopoverHandle {
  toggle(): void;
  show(): void;
}

function useJobs(jobs: Jobs): readonly JobInfo[] {
  return useSyncExternalStore(
    (listener) => jobs.subscribe(listener),
    () => jobs.list(),
  );
}

/** The Jobs button (action `jobs.show`) and its popover. */
export const JobsButton = forwardRef<JobsPopoverHandle, { jobs: Jobs }>(function JobsButton(
  { jobs },
  handle,
) {
  const actions = useActions();
  const list = useJobs(jobs);
  const anchor = useRef<HTMLSpanElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const show = () => {
    const el = popover.current;
    const at = anchor.current?.querySelector("button") ?? anchor.current;
    if (!el || !at || el.matches(":popover-open")) return;
    el.showPopover();
    place(at, el);
  };
  useImperativeHandle(handle, () => ({
    show,
    toggle: () => {
      if (popover.current?.matches(":popover-open")) popover.current.hidePopover();
      else show();
    },
  }));
  const running = list.filter((job) => job.state === "running" || job.state === "paused").length;
  const action = actions.get("jobs.show");
  return (
    <>
      <span ref={anchor} className="jobs-button">
        <Tooltip label={action.label}>
          <button
            type="button"
            className="r-button r-button--ghost r-button--sm"
            aria-label={running ? `${action.label}: ${running} running` : action.label}
            disabled={!actions.isEnabled("jobs.show")}
            onClick={() => actions.run("jobs.show")}
          >
            <Icon name="jobs" />
            {running > 0 && <span className="r-tabular">{running} running</span>}
          </button>
        </Tooltip>
      </span>
      <div ref={popover} popover="auto" className="r-popover" aria-label="Jobs" role="dialog">
        <div className="r-jobs">
          <div className="r-jobs__header">
            <h2 className="r-jobs__title text-body-strong">Jobs</h2>
            <ActionTextButton id="jobs.clearFinished" />
          </div>
          {list.length === 0 && <p className="r-jobs__empty">No exports yet.</p>}
          {list.map((job) => (
            <JobRow key={job.id} job={job} />
          ))}
        </div>
      </div>
    </>
  );
});

const UNITS: Record<string, string> = {
  export: "frames",
  "export-gif": "frames",
  "export-audio": "seconds",
  "export-frame": "frames",
};

function JobRow({ job }: { job: JobInfo }) {
  const share = job.progress && job.progress.total > 0 ? job.progress.done / job.progress.total : 0;
  const active = job.state === "running" || job.state === "paused";
  const percent = Math.round((job.state === "done" ? 1 : share) * 100);
  const result = job.result;
  return (
    <div className="r-job" data-job={job.id} data-state={job.state}>
      <div className="r-job__row">
        <span className="r-job__name text-body" title={job.label}>
          {job.label}
        </span>
        {job.state === "running" && job.canPause && (
          <ActionButton id="jobs.pause" args={{ job: job.id }} />
        )}
        {job.state === "paused" && <ActionButton id="jobs.resume" args={{ job: job.id }} />}
        {active && <ActionButton id="jobs.cancel" args={{ job: job.id }} />}
      </div>
      <div
        className={`r-progress${job.state === "running" ? "" : " r-progress--idle"}`}
        role="progressbar"
        aria-label={`${job.label} progress`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div className="r-progress__fill" style={{ width: `${percent}%` }} />
      </div>
      <span className="r-job__detail r-status" role="status">
        {job.state === "running" &&
          (job.progress
            ? `${job.progress.done} of ${job.progress.total} ${UNITS[job.kind] ?? ""} · ${percent}%`
            : "Starting…")}
        {job.state === "paused" && (
          <>
            <Icon name="pause" />
            Paused at {percent}%
          </>
        )}
        {job.state === "done" && (
          <>
            <Icon name="check" />
            Done{job.ms !== null ? ` in ${(job.ms / 1000).toFixed(1)} s` : ""}
          </>
        )}
        {job.state === "cancelled" && (
          <>
            <Icon name="close" />
            Cancelled. Nothing was kept.
          </>
        )}
        {result && !result.ok && result.reason === "failed" && (
          <span className="r-status--danger">
            <Icon name="error" />
            Failed: {result.message}
          </span>
        )}
      </span>
    </div>
  );
}

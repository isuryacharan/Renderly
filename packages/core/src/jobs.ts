// The job protocol (AGENTS rule 10): every long piece of work, export first, is started the same
// way, reports progress the same way, can be paused where it supports it and cancelled, and ends
// with one typed result. `Jobs` is the list the jobs panel shows. No DOM: it runs anywhere.

/** How far a job has got: `done` of `total` units (frames, samples, files), and a word on it. */
export interface JobProgress {
  done: number;
  total: number;
  detail?: string;
  /** A paused job says so once it has stopped at `done`: nothing more until it resumes. */
  held?: boolean;
}

/** How a job ended. */
export type JobResult<R> =
  | { ok: true; value: R }
  | { ok: false; reason: "cancelled" }
  | { ok: false; reason: "failed"; message: string };

/** What a running job gives back when started: its end, and its controls. */
export interface JobTask<R> {
  readonly done: Promise<JobResult<R>>;
  /** Stops the job; `done` resolves with "cancelled" once it has cleaned up. */
  cancel(): void;
  /** Holds the job where it is, if it can be held. */
  pause?(): void;
  resume?(): void;
}

/** Starts a job; `report` may be called any number of times while it runs. */
export type JobStart<R> = (report: (progress: JobProgress) => void) => JobTask<R>;

export type JobState = "running" | "paused" | "done" | "failed" | "cancelled";

/** One job as the panel shows it. A new object on every change, so it can be compared. */
export interface JobInfo<R = unknown> {
  readonly id: number;
  /** What kind of work: "export", "export-frame", "export-gif"… */
  readonly kind: string;
  readonly label: string;
  readonly state: JobState;
  readonly progress: JobProgress | null;
  readonly canPause: boolean;
  /** Set once it has ended. */
  readonly result: JobResult<R> | null;
  /** Milliseconds the job ran for, once it has ended. */
  readonly ms: number | null;
}

interface Entry {
  info: JobInfo;
  task: JobTask<unknown>;
  started: number;
}

const finished = (state: JobState) =>
  state === "done" || state === "failed" || state === "cancelled";

/** The jobs of a session, newest first, with a change signal for the panel. */
export class Jobs {
  private readonly entries = new Map<number, Entry>();
  private readonly listeners = new Set<() => void>();
  private nextId = 1;
  private snapshot: readonly JobInfo[] = [];

  constructor(private readonly now: () => number = () => Date.now()) {}

  /**
   * Starts a job and returns its id and its end. `done` never rejects: a start that throws, or a
   * task whose promise rejects, ends as "failed".
   */
  start<R>(
    kind: string,
    label: string,
    begin: JobStart<R>,
  ): { id: number; done: Promise<JobResult<R>> } {
    const id = this.nextId++;
    const started = this.now();
    const update = (change: Partial<JobInfo>) => {
      const entry = this.entries.get(id);
      if (!entry || finished(entry.info.state)) return;
      entry.info = { ...entry.info, ...change };
      this.changed();
    };
    let task: JobTask<R>;
    try {
      task = begin((progress) => update({ progress: { ...progress } }));
    } catch (error) {
      task = {
        done: Promise.resolve({ ok: false, reason: "failed", message: messageOf(error) }),
        cancel: () => {},
      };
    }
    this.entries.set(id, {
      info: {
        id,
        kind,
        label,
        state: "running",
        progress: null,
        canPause: task.pause !== undefined && task.resume !== undefined,
        result: null,
        ms: null,
      },
      task: task as JobTask<unknown>,
      started,
    });
    this.changed();
    const done = task.done
      .catch((error: unknown): JobResult<R> => ({
        ok: false,
        reason: "failed",
        message: messageOf(error),
      }))
      .then((result) => {
        const entry = this.entries.get(id);
        if (entry) {
          entry.info = {
            ...entry.info,
            state: result.ok ? "done" : result.reason,
            result,
            ms: this.now() - started,
          };
          this.changed();
        }
        return result;
      });
    return { id, done };
  }

  get(id: number): JobInfo | undefined {
    return this.entries.get(id)?.info;
  }

  /** Takes one finished job off the list (work nobody asked for need not stay on it). */
  forget(id: number): void {
    const entry = this.entries.get(id);
    if (!entry || !finished(entry.info.state)) return;
    this.entries.delete(id);
    this.changed();
  }

  /** Every job, newest first. The same array until something changes. */
  list(): readonly JobInfo[] {
    return this.snapshot;
  }

  /** Jobs still running or paused. */
  get active(): number {
    return this.snapshot.filter((job) => !finished(job.state)).length;
  }

  cancel(id: number): boolean {
    const entry = this.entries.get(id);
    if (!entry || finished(entry.info.state)) return false;
    entry.task.cancel();
    // A paused job is resumed so it can see the cancel and clean up.
    entry.task.resume?.();
    return true;
  }

  pause(id: number): boolean {
    const entry = this.entries.get(id);
    if (!entry || entry.info.state !== "running" || !entry.task.pause) return false;
    entry.task.pause();
    entry.info = { ...entry.info, state: "paused" };
    this.changed();
    return true;
  }

  resume(id: number): boolean {
    const entry = this.entries.get(id);
    if (!entry || entry.info.state !== "paused" || !entry.task.resume) return false;
    entry.task.resume();
    entry.info = { ...entry.info, state: "running" };
    this.changed();
    return true;
  }

  /** Forgets jobs that have ended. */
  clearFinished(): void {
    for (const [id, entry] of [...this.entries])
      if (finished(entry.info.state)) this.entries.delete(id);
    this.changed();
  }

  /** Cancels everything still running (the session is closing). */
  cancelAll(): void {
    for (const id of [...this.entries.keys()]) this.cancel(id);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    this.snapshot = [...this.entries.values()].map((e) => e.info).reverse();
    for (const listener of this.listeners) listener();
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

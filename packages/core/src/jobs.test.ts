import { describe, expect, it } from "vitest";
import { Jobs, type JobProgress, type JobResult, type JobTask } from "./jobs";

/** A job the test finishes by hand. */
function manual<R>() {
  let finish: (result: JobResult<R>) => void = () => {};
  let report: (progress: JobProgress) => void = () => {};
  const calls: string[] = [];
  const begin = (r: (progress: JobProgress) => void): JobTask<R> => {
    report = r;
    return {
      done: new Promise((resolve) => (finish = resolve)),
      cancel: () => {
        calls.push("cancel");
        finish({ ok: false, reason: "cancelled" });
      },
      pause: () => calls.push("pause"),
      resume: () => calls.push("resume"),
    };
  };
  return {
    begin,
    finish: (r: JobResult<R>) => finish(r),
    report: (p: JobProgress) => report(p),
    calls,
  };
}

describe("Jobs", () => {
  it("runs a job through progress, pause, resume and a result", async () => {
    const jobs = new Jobs();
    let changes = 0;
    jobs.subscribe(() => changes++);
    const job = manual<string>();
    const { id, done } = jobs.start("export", "clip.mp4", job.begin);
    expect(jobs.get(id)).toMatchObject({ state: "running", canPause: true, progress: null });
    expect(jobs.active).toBe(1);

    job.report({ done: 3, total: 10 });
    expect(jobs.get(id)?.progress).toEqual({ done: 3, total: 10 });
    expect(jobs.pause(id)).toBe(true);
    expect(jobs.get(id)?.state).toBe("paused");
    expect(jobs.pause(id)).toBe(false);
    expect(jobs.resume(id)).toBe(true);
    expect(jobs.get(id)?.state).toBe("running");
    expect(job.calls).toEqual(["pause", "resume"]);

    job.finish({ ok: true, value: "written" });
    expect(await done).toEqual({ ok: true, value: "written" });
    expect(jobs.get(id)).toMatchObject({ state: "done", result: { ok: true, value: "written" } });
    expect(jobs.active).toBe(0);
    expect(changes).toBeGreaterThanOrEqual(5);
    // Progress after the end is ignored.
    job.report({ done: 9, total: 10 });
    expect(jobs.get(id)?.progress).toEqual({ done: 3, total: 10 });
  });

  it("cancels a paused job by resuming it to clean up", async () => {
    const jobs = new Jobs();
    const job = manual<undefined>();
    const { id, done } = jobs.start("export", "a", job.begin);
    jobs.pause(id);
    expect(jobs.cancel(id)).toBe(true);
    expect(await done).toEqual({ ok: false, reason: "cancelled" });
    expect(jobs.get(id)?.state).toBe("cancelled");
    expect(job.calls).toEqual(["pause", "cancel", "resume"]);
    expect(jobs.cancel(id)).toBe(false);
  });

  it("turns a throwing start or a rejected task into a failure", async () => {
    const jobs = new Jobs();
    const a = jobs.start("x", "throws", () => {
      throw new Error("no encoder");
    });
    expect(await a.done).toEqual({ ok: false, reason: "failed", message: "no encoder" });
    const b = jobs.start("x", "rejects", () => ({
      done: Promise.reject(new Error("disk full")),
      cancel: () => {},
    }));
    expect(await b.done).toEqual({ ok: false, reason: "failed", message: "disk full" });
    expect(jobs.get(b.id)?.canPause).toBe(false);
    expect(jobs.pause(b.id)).toBe(false);
  });

  it("lists newest first, keeps the same array until a change, and clears finished jobs", async () => {
    const jobs = new Jobs();
    const first = manual<undefined>();
    const second = manual<undefined>();
    const a = jobs.start("x", "first", first.begin);
    const b = jobs.start("x", "second", second.begin);
    expect(jobs.list().map((j) => j.label)).toEqual(["second", "first"]);
    expect(jobs.list()).toBe(jobs.list());
    first.finish({ ok: false, reason: "failed", message: "boom" });
    await a.done;
    jobs.clearFinished();
    expect(jobs.list().map((j) => j.id)).toEqual([b.id]);
    jobs.cancelAll();
    await b.done;
    expect(jobs.get(b.id)?.state).toBe("cancelled");
  });

  it("forgets one finished job, never a running one", async () => {
    const jobs = new Jobs();
    let finish = () => {};
    const { id, done } = jobs.start<null>("a", "A", () => ({
      done: new Promise((resolve) => (finish = () => resolve({ ok: true, value: null }))),
      cancel: () => {},
    }));
    jobs.forget(id);
    expect(jobs.list()).toHaveLength(1);
    finish();
    await done;
    jobs.forget(id);
    expect(jobs.list()).toHaveLength(0);
  });

  it("measures how long a job ran", async () => {
    let now = 1000;
    const jobs = new Jobs(() => now);
    const job = manual<undefined>();
    const { id, done } = jobs.start("x", "timed", job.begin);
    now = 3500;
    job.finish({ ok: true, value: undefined });
    await done;
    expect(jobs.get(id)?.ms).toBe(2500);
  });
});

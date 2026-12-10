// App updates (R.6, docs/decisions/0030-releases-and-updates.md). A new deploy installs a new
// service worker (pwa/sw.js), which waits while any tab of the old version is open. This module
// notices the waiting version and decides when it may take over, so an update never interrupts an
// open project:
//
// - While a project is open in any tab, the update is only offered ("A new version is ready").
//   It is applied when the person chooses to restart, and only when no *other* tab has a project
//   open: taking over deletes the old version's files, which a tab still running it would need.
// - With no project open anywhere, it is applied when the home screen is shown (on load or on
//   leaving a project) or when the page is hidden: nothing is lost, and nobody is looking.
//
// Tabs with a project open hold a shared Web Lock (`PROJECT_LOCK`), so any tab can count them.
// Once the new version takes over, every tab without a project open reloads into it.

/** Held (shared) by every tab while it has a project open. */
export const PROJECT_LOCK = "renderly:project-open";
/** How often a long session asks the server for a new version. */
const CHECK_EVERY_MS = 30 * 60_000;

export interface UpdateSituation {
  /** A new version is installed and waiting. */
  waiting: boolean;
  /** This tab has a project open. */
  projectHere: boolean;
  /** Other tabs with a project open. */
  projectsElsewhere: number;
  /** Why the question is asked: the home screen was just shown, the page was hidden, or the
   *  person chose to restart. */
  moment: "home" | "hidden" | "chosen" | "noticed";
}

export type UpdateStep =
  /** Nothing to do. */
  | "none"
  /** Take the new version now. */
  | "apply"
  /** Say a new version is ready; wait for the person. */
  | "offer"
  /** The person asked, but another tab has a project open: say so, apply nothing. */
  | "blocked";

/** What to do with a waiting version (pure). */
export function updateStep(s: UpdateSituation): UpdateStep {
  if (!s.waiting) return "none";
  if (s.projectsElsewhere > 0) return s.moment === "chosen" ? "blocked" : "offer";
  if (s.moment === "chosen") return "apply";
  if (s.projectHere) return "offer";
  return s.moment === "home" || s.moment === "hidden" ? "apply" : "offer";
}

type Listener = () => void;

class Updates {
  private registration: ServiceWorkerRegistration | null = null;
  private listeners = new Set<Listener>();
  private projectsHere = 0;
  private restarting = false;
  private onHome = false;
  private readonly beforeRestart = new Set<() => Promise<void>>();
  /** A new version is installed and waiting (the notice shows). */
  ready = false;

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  /** Starts watching a registration (pwa.ts, production builds). */
  watch(registration: ServiceWorkerRegistration): void {
    this.registration = registration;
    const container = navigator.serviceWorker;
    // The first install takes the page without a reload (sw.js claims it); only a change from one
    // version to another means new code.
    let hadController = !!container.controller;
    container.addEventListener("controllerchange", () => {
      const replaced = hadController;
      hadController = true;
      if (!replaced) return;
      // The old version's files are gone: a page without a project reloads into the new one, and
      // a page that chose to restart has already saved.
      if (this.restarting || this.projectsHere === 0) location.reload();
    });
    const check = (worker: ServiceWorker | null) => {
      if (worker && container.controller && !this.ready) {
        this.ready = true;
        this.changed();
        void this.consider("noticed");
      }
    };
    if (registration.waiting) check(registration.waiting);
    registration.addEventListener("updatefound", () => {
      const installing = registration.installing;
      installing?.addEventListener("statechange", () => {
        if (installing.state === "installed") check(registration.waiting ?? installing);
      });
    });
    setInterval(() => void registration.update().catch(() => {}), CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") void this.consider("hidden");
      else void registration.update().catch(() => {});
    });
  }

  /** Marks this tab as having a project open until the returned function is called. */
  projectOpen(): () => void {
    this.projectsHere++;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const request = (
      navigator.locks?.request(PROJECT_LOCK, { mode: "shared" }, () => held) ?? Promise.resolve()
    ).catch(() => {});
    return () => {
      release();
      this.projectsHere--;
      // Counting the other tabs waits until this tab's lock is really let go.
      this.settling = request;
    };
  }

  private settling: Promise<unknown> = Promise.resolve();

  /** The home screen is showing (or stopped showing). */
  setHome(home: boolean): void {
    this.onHome = home;
    if (home) void this.consider("home");
  }

  /** Work to finish before this tab restarts into a new version (saving the open project). */
  onBeforeRestart(work: () => Promise<void>): () => void {
    this.beforeRestart.add(work);
    return () => this.beforeRestart.delete(work);
  }

  private async projectsElsewhere(): Promise<number> {
    await this.settling;
    const state = await navigator.locks?.query().catch(() => null);
    const held = (state?.held ?? []).filter((lock) => lock.name === PROJECT_LOCK).length;
    return Math.max(0, held - (this.projectsHere > 0 ? 1 : 0));
  }

  private async consider(moment: UpdateSituation["moment"]): Promise<UpdateStep> {
    if (moment === "home" && !this.onHome) return "none";
    const step = updateStep({
      waiting: this.ready,
      projectHere: this.projectsHere > 0,
      projectsElsewhere: this.ready ? await this.projectsElsewhere() : 0,
      moment,
    });
    if (step === "apply") await this.take();
    return step;
  }

  /** The person chose to restart: saves, then takes the new version, unless another tab has a
   *  project open. */
  async restart(): Promise<"restarting" | "blocked" | "none"> {
    const step = await this.consider("chosen");
    return step === "apply" ? "restarting" : step === "blocked" ? "blocked" : "none";
  }

  private async take(): Promise<void> {
    const waiting = this.registration?.waiting;
    if (!waiting || this.restarting) return;
    this.restarting = true;
    for (const work of this.beforeRestart) await work().catch(() => {});
    waiting.postMessage({ type: "renderly:apply-update" });
  }
}

export const updates = new Updates();

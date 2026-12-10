// Opt-in diagnostics in the page (docs/decisions/0024-diagnostics.md). One session per page load
// records crashes, recoveries, export results and how often each action runs (report.ts). Nothing
// leaves the page unless the person has turned diagnostics on, and a build has no diagnostics at
// all unless it is given an address at build time (`VITE_RENDERLY_DIAGNOSTICS_URL`): without one
// nothing is asked and the setting is not shown.
//
// Reports go to that address with `sendBeacon` (a POST of JSON) once a minute while something is
// new, and when the page is hidden or closed. The address is the hosting's; Renderly's own code
// has none.

import { budgets, device } from "@renderly/media";
import { onStrayError } from "../problems";
import {
  browserOf,
  osOf,
  Session,
  type NewEvent,
  type Report,
  type ReportEvent,
  type ReportEnvironment,
} from "./report";

const KEY = "renderly:diagnostics:v1";
const SEND_EVERY_MS = 60_000;

export type Choice = "on" | "off";

/** The address reports go to, or null when this build has none. */
export function diagnosticsUrl(): string | null {
  // Development builds take `?diagnostics=<url>` so a browser check can catch reports itself.
  const fromPage =
    import.meta.env.DEV && typeof location !== "undefined"
      ? new URLSearchParams(location.search).get("diagnostics")
      : null;
  const configured =
    fromPage || (import.meta.env["VITE_RENDERLY_DIAGNOSTICS_URL"] as string | undefined);
  if (!configured) return null;
  try {
    const url = new URL(configured, typeof location !== "undefined" ? location.href : undefined);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** The person's choice in this browser; null when they have not been asked (or said nothing). */
export function savedChoice(): Choice | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { version?: number; choice?: unknown };
    return parsed.version === 1 && (parsed.choice === "on" || parsed.choice === "off")
      ? parsed.choice
      : null;
  } catch {
    return null;
  }
}

/**
 * Whether to ask. Never without an address, never once answered, and not in an automated browser
 * (`navigator.webdriver`, like the tour) unless a check asks for it with `?diagnostics-ask`.
 */
export function shouldAsk(): boolean {
  if (!diagnosticsUrl() || savedChoice() !== null) return false;
  if (typeof navigator !== "undefined" && navigator.webdriver)
    return import.meta.env.DEV && new URLSearchParams(location.search).has("diagnostics-ask");
  return true;
}

function environment(): ReportEnvironment {
  const info = device();
  const ua = navigator.userAgent;
  return {
    browser: browserOf(ua),
    os: osOf(ua),
    tier: budgets().tier,
    memoryGB: info.memoryGB,
    cores: info.cores,
    bitness: info.bitness,
    softwareGpu: info.softwareGpu,
    hardwareDecode: info.hardwareDecode,
  };
}

/** The version this build was made as (`VITE_RENDERLY_VERSION`, set by vite.config.ts). */
export function appVersion(): string | null {
  return (import.meta.env["VITE_RENDERLY_VERSION"] as string | undefined) || null;
}

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

class Diagnostics {
  private readonly session = new Session(randomId(), appVersion(), environment, () =>
    performance.now(),
  );
  private readonly listeners = new Set<() => void>();
  private timer = 0;
  private started = false;
  /** The last report sent from this tab, for the settings dialog. */
  lastSent: Report | null = null;
  /** When it was sent (`Date.now()`). */
  lastSentAt: number | null = null;

  get available(): boolean {
    return diagnosticsUrl() !== null;
  }

  get enabled(): boolean {
    return this.available && savedChoice() === "on";
  }

  /** Starts listening (once, at start). Recording is harmless: it stays in this tab's memory. */
  start(): void {
    if (this.started || typeof window === "undefined") return;
    this.started = true;
    onStrayError((problem) =>
      this.record({ kind: "error", source: problem.kind, message: problem.message }),
    );
    const flushHidden = () => {
      if (document.visibilityState === "hidden") this.send();
    };
    document.addEventListener("visibilitychange", flushHidden);
    window.addEventListener("pagehide", () => this.send());
    this.schedule();
    if (import.meta.env.DEV) Object.assign(window, { renderlyDiagnostics: this });
  }

  record(event: NewEvent): void {
    this.session.record(event);
  }

  countAction(id: string): void {
    this.session.countAction(id);
  }

  /**
   * What a problem report holds (problem.ts): this build's version, the machine in broad classes,
   * and every event recorded in this tab (scrubbed). Recorded whether or not diagnostics are on;
   * nothing is sent by asking.
   */
  problem(): {
    app: string | null;
    env: ReportEnvironment;
    events: ReportEvent[];
    dropped: number;
  } {
    return { app: appVersion(), env: environment(), ...this.session.history() };
  }

  /** What the next report would hold, without sending it. */
  preview(): Report {
    return this.session.peek();
  }

  choose(choice: Choice): void {
    try {
      localStorage.setItem(KEY, JSON.stringify({ version: 1, choice }));
    } catch {
      // storage refused: the choice lasts for this page only
    }
    this.schedule();
    for (const listener of this.listeners) listener();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Sends what is new, if diagnostics are on. Returns whether a report was sent. */
  send(): boolean {
    const url = diagnosticsUrl();
    if (!url || !this.enabled || !this.session.pending) return false;
    const report = this.session.take();
    const body = new Blob([JSON.stringify(report)], { type: "application/json" });
    let queued: boolean;
    try {
      queued = navigator.sendBeacon(url, body);
    } catch {
      queued = false;
    }
    if (!queued)
      void fetch(url, { method: "POST", body, keepalive: true, credentials: "omit" }).catch(
        () => undefined,
      );
    this.lastSent = report;
    this.lastSentAt = Date.now();
    for (const listener of this.listeners) listener();
    return true;
  }

  private schedule(): void {
    window.clearInterval(this.timer);
    if (this.enabled) this.timer = window.setInterval(() => this.send(), SEND_EVERY_MS);
  }
}

export const diagnostics = new Diagnostics();

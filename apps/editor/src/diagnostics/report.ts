// Opt-in diagnostics (docs/decisions/0024-diagnostics.md): what a report holds and how it is made.
// Pure: no browser, no network. The editor keeps one `Session` per page load, records events and
// action counts into it whether or not reports are sent (they stay in this tab's memory), and,
// only when the person has turned diagnostics on, sends what is new every so often.
//
// A report never holds media, file or project names, text typed by the person, or anything that
// identifies them or their machine beyond its broad class. Messages are scrubbed (`scrub`) before
// they are kept: addresses, paths, quoted text and file names are replaced by placeholders.

/** The report format's version, bumped when a field changes meaning. */
export const REPORT_SCHEMA = 1;

/** At most this many events are kept in one session; later ones are counted only. */
export const MAX_EVENTS = 100;
/** Messages are cut to this many characters after scrubbing. */
export const MAX_MESSAGE = 300;

/** The machine, in broad classes only (decision 0022's device profile, plus the browser). */
export interface ReportEnvironment {
  /** The browser's family and major version, such as "Chrome 158". */
  browser: string;
  /** "Windows", "macOS", "Linux", "ChromeOS", "Android", "iOS" or "other". */
  os: string;
  tier: "low" | "medium" | "high";
  memoryGB: number | null;
  cores: number | null;
  bitness: 32 | 64 | null;
  softwareGpu: boolean | null;
  hardwareDecode: string[] | null;
}

/** What happened. `at` is milliseconds since the session started. */
export type ReportEvent =
  /** The whole interface failed (the error screen) or one panel did. */
  | { kind: "crash"; at: number; where: string; message: string; count: number }
  /** An error no code caught, or a promise rejection no code handled. */
  | { kind: "error"; at: number; source: "error" | "rejection"; message: string; count: number }
  /** The graphics context was lost, or graphics were turned off for the page. */
  | { kind: "gpu"; at: number; state: "lost" | "off"; count: number }
  /** A preview worker failed: started again, or left off after several failures. */
  | { kind: "preview"; at: number; state: "restarted" | "stopped"; message: string; count: number }
  /** An export ended. Codecs are the encoders asked for, such as "video:avc". */
  | {
      kind: "export";
      at: number;
      job: string;
      result: "done" | "failed";
      codecs: string[];
      message: string;
      count: number;
    };

/** Events as recorded, before the session adds the time and the count. */
export type NewEvent = WithoutTimeAndCount<ReportEvent>;
type WithoutTimeAndCount<T> = T extends unknown ? Omit<T, "at" | "count"> : never;

export interface Report {
  schema: number;
  /** The Renderly commit or version the page was built from; null when the build has none. */
  app: string | null;
  /** A random id for this page load only. It is not stored, so two visits cannot be linked. */
  session: string;
  /** Which report of this session this is, from 1. */
  seq: number;
  /** Sent with the first report of a session only. */
  env?: ReportEnvironment;
  /** Events since the last report. */
  events: ReportEvent[];
  /** Events past `MAX_EVENTS`, counted and dropped, since the last report. */
  dropped: number;
  /** How many times each action (by its registry id) ran since the last report. */
  actions: Record<string, number>;
}

const PLACEHOLDER = {
  url: "<url>",
  path: "<path>",
  text: "<text>",
  file: "<file>",
  id: "<id>",
} as const;

/**
 * Takes out of a message what could name the person's files or words: addresses, paths, quoted
 * text, file names and long ids. What is left is the shape of the failure ("Cannot read <file>:
 * NotReadableError"), which is what a crash report needs.
 */
export function scrub(message: string): string {
  let text = message
    .replace(/\b(?:https?|blob|data|file|chrome-extension):[^\s"'`)<>]+/gi, PLACEHOLDER.url)
    .replace(/(?:[A-Za-z]:)?(?:[\\/][^\s\\/:*?"'`<>|]+){2,}[\\/]?/g, PLACEHOLDER.path)
    .replace(/"[^"\n]*"|“[^”\n]*”|'[^'\n]{2,}'|‘[^’\n]*’|`[^`\n]*`/g, PLACEHOLDER.text)
    // A name with spaces and no quotes cannot be told from the words before it: only its last
    // word is replaced. Source file names (Viewer.tsx, a shader) are kept: they locate the bug.
    .replace(/[^\s"'`(<>]+\.[A-Za-z][A-Za-z0-9]{1,4}(?=$|[\s,;:)])/g, (match) =>
      /^[\w-]+\.(?:js|ts|tsx|mjs|glsl|frag|vert)$/.test(match) ? match : PLACEHOLDER.file,
    )
    .replace(/\b[0-9A-Za-z]{16,}\b/g, (match) => (/\d/.test(match) ? PLACEHOLDER.id : match))
    .replace(/\s+/g, " ")
    .trim();
  if (text.length > MAX_MESSAGE) text = `${text.slice(0, MAX_MESSAGE - 1)}…`;
  return text;
}

/** The fields that make two events "the same" (counted together rather than kept twice). */
function identity(event: NewEvent): string {
  const { kind, ...rest } = event;
  return `${kind}\u0000${JSON.stringify(rest)}`;
}

function scrubbed(event: NewEvent): NewEvent {
  if ("message" in event) return { ...event, message: scrub(event.message) } as NewEvent;
  return event;
}

/** One page load's diagnostics: events and action counts, and what has been sent of them. */
export class Session {
  private events: ReportEvent[] = [];
  /** Events of this session by identity, so a repeat counts instead of adding a row. */
  private readonly byIdentity = new Map<string, ReportEvent>();
  /** Events already sent, with the count they were sent with. */
  private readonly sentCounts = new Map<ReportEvent, number>();
  private actions = new Map<string, number>();
  private dropped = 0;
  private droppedTotal = 0;
  private seq = 0;

  constructor(
    readonly id: string,
    private readonly app: string | null,
    private readonly env: () => ReportEnvironment,
    private readonly now: () => number,
  ) {}

  record(event: NewEvent): void {
    const clean = scrubbed(event);
    const key = identity(clean);
    const known = this.byIdentity.get(key);
    if (known) {
      known.count++;
      return;
    }
    if (this.byIdentity.size >= MAX_EVENTS) {
      this.dropped++;
      this.droppedTotal++;
      return;
    }
    const full = { ...clean, at: Math.round(this.now()), count: 1 } as ReportEvent;
    this.byIdentity.set(key, full);
    this.events.push(full);
  }

  countAction(id: string): void {
    this.actions.set(id, (this.actions.get(id) ?? 0) + 1);
  }

  /**
   * Every event of this session, sent or not, and how many were dropped past `MAX_EVENTS`: what a
   * problem report (problem.ts) shows. Nothing is marked sent.
   */
  history(): { events: ReportEvent[]; dropped: number } {
    return {
      events: this.events.map((event) => ({ ...event })),
      dropped: this.droppedTotal,
    };
  }

  /** Whether anything new would be sent. */
  get pending(): boolean {
    return this.peekEvents().length > 0 || this.actions.size > 0 || this.dropped > 0;
  }

  /** The next report, without marking anything sent: what the person is shown. */
  peek(): Report {
    return this.build(this.seq + 1);
  }

  /** The next report; what it holds counts as sent. */
  take(): Report {
    const report = this.build(++this.seq);
    for (const event of this.events) this.sentCounts.set(event, event.count);
    this.actions = new Map();
    this.dropped = 0;
    return report;
  }

  /** Events new since the last report, or seen again (with the count since then). */
  private peekEvents(): ReportEvent[] {
    const out: ReportEvent[] = [];
    for (const event of this.events) {
      const sent = this.sentCounts.get(event) ?? 0;
      if (event.count > sent) out.push({ ...event, count: event.count - sent });
    }
    return out;
  }

  private build(seq: number): Report {
    const report: Report = {
      schema: REPORT_SCHEMA,
      app: this.app,
      session: this.id,
      seq,
      events: this.peekEvents(),
      dropped: this.dropped,
      actions: Object.fromEntries([...this.actions].sort(([a], [b]) => a.localeCompare(b))),
    };
    if (seq === 1) report.env = this.env();
    return report;
  }
}

/** A browser's family and major version from its user-agent string, without anything finer. */
export function browserOf(userAgent: string): string {
  const pick = (name: string, pattern: RegExp) => {
    const match = pattern.exec(userAgent);
    return match ? `${name} ${match[1]}` : null;
  };
  return (
    pick("Edge", /Edg\/(\d+)/) ??
    pick("Opera", /OPR\/(\d+)/) ??
    pick("Firefox", /Firefox\/(\d+)/) ??
    pick("Chrome", /Chrome\/(\d+)/) ??
    pick("Safari", /Version\/(\d+).*Safari/) ??
    "other"
  );
}

/** The operating system's family from a user-agent string. */
export function osOf(userAgent: string): string {
  if (/Windows/.test(userAgent)) return "Windows";
  if (/Android/.test(userAgent)) return "Android";
  if (/iPhone|iPad|iPod/.test(userAgent)) return "iOS";
  if (/CrOS/.test(userAgent)) return "ChromeOS";
  if (/Mac OS X|Macintosh/.test(userAgent)) return "macOS";
  if (/Linux/.test(userAgent)) return "Linux";
  return "other";
}

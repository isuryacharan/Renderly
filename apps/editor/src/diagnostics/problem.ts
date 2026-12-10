// "Report a problem" (R.6, docs/decisions/0030-releases-and-updates.md): a report the person reads
// in full before it goes anywhere, then copies or opens as a prefilled issue. Nothing is sent by
// the app: the person carries it. Pure, so the text is unit-tested.
//
// It holds the person's own words, the app's version, the browser and machine in broad classes
// (the diagnostics environment, decision 0024), which browser features are there, and the events
// this tab recorded (crashes, errors, recoveries, exports), already scrubbed of addresses, paths,
// quoted text and file names (report.ts `scrub`).

import type { ReportEnvironment, ReportEvent } from "./report";

/** The words of the report, from the catalogue (i18n) so the report follows the interface. */
export interface ProblemWords {
  title: string;
  whatHappened: string;
  notWritten: string;
  version: string;
  unknownVersion: string;
  browser: string;
  computer: string;
  features: string;
  yes: string;
  no: string;
  unknown: string;
  events: string;
  noEvents: string;
  dropped: (count: number) => string;
}

export interface ProblemInput {
  description: string;
  app: string | null;
  env: ReportEnvironment;
  /** Features by name (already in the person's language) and whether each is there. */
  features: readonly { name: string; available: boolean | null }[];
  events: readonly ReportEvent[];
  dropped: number;
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

function eventLine(event: ReportEvent): string {
  const times = event.count > 1 ? ` (×${event.count})` : "";
  const at = seconds(event.at);
  switch (event.kind) {
    case "crash":
      return `- ${at} crash in ${event.where}: ${event.message}${times}`;
    case "error":
      return `- ${at} ${event.source}: ${event.message}${times}`;
    case "gpu":
      return `- ${at} graphics ${event.state}${times}`;
    case "preview":
      return `- ${at} preview ${event.state}: ${event.message}${times}`;
    case "export":
      return `- ${at} export ${event.result} (${event.codecs.join(", ") || "no codecs"})${event.message ? `: ${event.message}` : ""}${times}`;
  }
}

function computer(env: ReportEnvironment): string {
  return [
    `${env.tier} tier`,
    env.memoryGB !== null ? `${env.memoryGB} GB` : null,
    env.cores !== null ? `${env.cores} cores` : null,
    env.bitness !== null ? `${env.bitness}-bit browser` : null,
    env.softwareGpu === null ? null : env.softwareGpu ? "software graphics" : "hardware graphics",
    env.hardwareDecode?.length ? `hardware decoding: ${env.hardwareDecode.join(", ")}` : null,
  ]
    .filter(Boolean)
    .join(", ");
}

/** The report as Markdown, in the order a reader needs it. */
export function problemReport(input: ProblemInput, words: ProblemWords): string {
  const said = input.description.trim();
  const lines = [
    `### ${words.whatHappened}`,
    "",
    said || words.notWritten,
    "",
    `### ${words.title}`,
    "",
    `- ${words.version}: ${input.app ?? words.unknownVersion}`,
    `- ${words.browser}: ${input.env.browser}, ${input.env.os}`,
    `- ${words.computer}: ${computer(input.env)}`,
    "",
    `### ${words.features}`,
    "",
    ...input.features.map(
      (f) =>
        `- ${f.name}: ${f.available === null ? words.unknown : f.available ? words.yes : words.no}`,
    ),
    "",
    `### ${words.events}`,
    "",
    ...(input.events.length > 0 ? input.events.map(eventLine) : [words.noEvents]),
  ];
  if (input.dropped > 0) lines.push("", words.dropped(input.dropped));
  return `${lines.join("\n")}\n`;
}

/** The longest issue address offered; longer bodies are cut and the full report copied. */
export const MAX_ISSUE_URL = 7500;

/**
 * The address of a new issue prefilled with the report, at `base` (an issues/new address). When
 * the report does not fit, the body says to paste it (the dialog copies it first) and `cut` is true.
 */
export function issueAddress(
  base: string,
  title: string,
  body: string,
  pasteNote: string,
): { url: string; cut: boolean } {
  const make = (text: string) => {
    const url = new URL(base);
    url.searchParams.set("title", title);
    url.searchParams.set("body", text);
    return url.href;
  };
  const full = make(body);
  if (full.length <= MAX_ISSUE_URL) return { url: full, cut: false };
  return { url: make(pasteNote), cut: true };
}

/** Where issues are opened: a build's `VITE_RENDERLY_ISSUES_URL`, else Renderly's own. */
export const DEFAULT_ISSUES_URL = "https://github.com/isuryacharan/Renderly/issues/new";

export function issuesAddress(configured: string | undefined): string | null {
  if (configured === "") return null;
  if (!configured) return DEFAULT_ISSUES_URL;
  try {
    const url = new URL(configured);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

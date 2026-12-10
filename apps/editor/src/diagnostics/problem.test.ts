import { describe, expect, it } from "vitest";
import {
  DEFAULT_ISSUES_URL,
  issueAddress,
  issuesAddress,
  MAX_ISSUE_URL,
  problemReport,
  type ProblemWords,
} from "./problem";
import { MAX_EVENTS, Session, type ReportEnvironment } from "./report";

const ENV: ReportEnvironment = {
  browser: "Chrome 158",
  os: "Windows",
  tier: "medium",
  memoryGB: 8,
  cores: 4,
  bitness: 64,
  softwareGpu: false,
  hardwareDecode: ["avc", "vp9"],
};

const WORDS: ProblemWords = {
  title: "Renderly",
  whatHappened: "What happened",
  notWritten: "(not written)",
  version: "Version",
  unknownVersion: "unknown",
  browser: "Browser",
  computer: "Computer",
  features: "Browser features",
  yes: "yes",
  no: "no",
  unknown: "not known yet",
  events: "Recorded",
  noEvents: "Nothing recorded.",
  dropped: (n) => `${n} more not kept`,
};

const session = () => {
  let clock = 0;
  return new Session(
    "abc",
    "1.0.0",
    () => ENV,
    () => (clock += 100),
  );
};

describe("problem report", () => {
  it("holds the person's words, version, browser, features and scrubbed events, in that order", () => {
    const s = session();
    s.record({
      kind: "error",
      source: "error",
      message: "Cannot read C:\\Users\\Pat\\holiday.mp4",
    });
    s.record({
      kind: "error",
      source: "error",
      message: "Cannot read C:\\Users\\Pat\\holiday.mp4",
    });
    s.record({ kind: "gpu", state: "lost" });
    const text = problemReport(
      {
        description: "  Export stopped.  ",
        app: "1.0.0",
        env: ENV,
        features: [
          { name: "Projects in a disk folder", available: true },
          { name: "Video export", available: false },
          { name: "Speech on the GPU", available: null },
        ],
        ...s.history(),
      },
      WORDS,
    );
    expect(text).toBe(
      [
        "### What happened",
        "",
        "Export stopped.",
        "",
        "### Renderly",
        "",
        "- Version: 1.0.0",
        "- Browser: Chrome 158, Windows",
        "- Computer: medium tier, 8 GB, 4 cores, 64-bit browser, hardware graphics, hardware decoding: avc, vp9",
        "",
        "### Browser features",
        "",
        "- Projects in a disk folder: yes",
        "- Video export: no",
        "- Speech on the GPU: not known yet",
        "",
        "### Recorded",
        "",
        "- 0.1 s error: Cannot read <path> (×2)",
        "- 0.2 s graphics lost",
        "",
      ].join("\n"),
    );
    expect(text).not.toContain("holiday");
    expect(text).not.toContain("abc"); // the session id is not part of a problem report
  });

  it("says when nothing was written or recorded, and how many events were dropped", () => {
    const s = session();
    for (let i = 0; i < MAX_EVENTS + 3; i++)
      s.record({ kind: "error", source: "error", message: `failure number ${i}` });
    const { events, dropped } = s.history();
    expect(events).toHaveLength(MAX_EVENTS);
    expect(dropped).toBe(3);
    const text = problemReport(
      { description: "", app: null, env: ENV, features: [], events: [], dropped },
      WORDS,
    );
    expect(text).toContain("(not written)");
    expect(text).toContain("- Version: unknown");
    expect(text).toContain("Nothing recorded.");
    expect(text.trimEnd().endsWith("3 more not kept")).toBe(true);
  });

  it("the history keeps events after they were sent, and copies them", () => {
    const s = session();
    s.record({ kind: "gpu", state: "lost" });
    s.take();
    const first = s.history();
    expect(first.events).toHaveLength(1);
    first.events[0]!.count = 99;
    expect(s.history().events[0]!.count).toBe(1);
  });
});

describe("issue address", () => {
  it("prefills the title and body", () => {
    const { url, cut } = issueAddress(
      DEFAULT_ISSUES_URL,
      "Problem report",
      "### Body\n\n- a & b",
      "paste",
    );
    expect(cut).toBe(false);
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe(DEFAULT_ISSUES_URL);
    expect(u.searchParams.get("title")).toBe("Problem report");
    expect(u.searchParams.get("body")).toBe("### Body\n\n- a & b");
  });

  it("a report too long for an address asks for a paste instead", () => {
    const { url, cut } = issueAddress(
      DEFAULT_ISSUES_URL,
      "t",
      "x".repeat(MAX_ISSUE_URL),
      "Paste it",
    );
    expect(cut).toBe(true);
    expect(new URL(url).searchParams.get("body")).toBe("Paste it");
    expect(url.length).toBeLessThanOrEqual(MAX_ISSUE_URL);
  });

  it("only https issue addresses; an empty setting turns the button off", () => {
    expect(issuesAddress(undefined)).toBe(DEFAULT_ISSUES_URL);
    expect(issuesAddress("")).toBeNull();
    expect(issuesAddress("http://example.org/issues/new")).toBeNull();
    expect(issuesAddress("javascript:alert(1)")).toBeNull();
    expect(issuesAddress("https://git.example.org/r/issues/new")).toBe(
      "https://git.example.org/r/issues/new",
    );
  });
});

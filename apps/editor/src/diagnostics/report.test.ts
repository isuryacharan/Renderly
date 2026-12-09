import { describe, expect, it } from "vitest";
import {
  browserOf,
  MAX_EVENTS,
  MAX_MESSAGE,
  osOf,
  REPORT_SCHEMA,
  scrub,
  Session,
  type ReportEnvironment,
} from "./report";

const ENV: ReportEnvironment = {
  browser: "Chrome 158",
  os: "Windows",
  tier: "high",
  memoryGB: 8,
  cores: 16,
  bitness: 64,
  softwareGpu: false,
  hardwareDecode: ["avc"],
};

const session = () => {
  let clock = 0;
  const s = new Session(
    "abc",
    "d01b18f",
    () => ENV,
    () => (clock += 10),
  );
  return s;
};

describe("scrub", () => {
  it.each([
    ["Failed to fetch https://example.org/a/b?x=1", "Failed to fetch <url>"],
    ["Cannot read C:\\Users\\Pat\\Videos\\holiday.mp4", "Cannot read <path>"],
    ["Cannot open /home/pat/clips/beach.mov now", "Cannot open <path> now"],
    ['No font named "Pat\'s Handwriting"', "No font named <text>"],
    ["Cannot read holiday-2026.mp4: NotReadableError", "Cannot read <file>: NotReadableError"],
    // A name with spaces and no quotes cannot be told from the words before it: its last word goes.
    ["Cannot read beach 2026.mp4", "Cannot read beach <file>"],
    ["Project 7K3M9Q2W8X1Z4V5B not found", "Project <id> not found"],
    ["blob:https://renderly-web.netlify.app/1234 failed", "<url> failed"],
  ])("%s", (message, expected) => {
    expect(scrub(message)).toBe(expected);
  });

  it("keeps the shape of an error and source file names", () => {
    expect(scrub("TypeError: Cannot read properties of undefined (reading 'layers')")).toBe(
      "TypeError: Cannot read properties of undefined (reading <text>)",
    );
    expect(scrub("at render (Viewer.tsx)")).toBe("at render (Viewer.tsx)");
    expect(scrub("Took 1.25 s at 0.75x")).toBe("Took 1.25 s at 0.75x");
    expect(scrub("RangeError: Maximum call stack size exceeded")).toBe(
      "RangeError: Maximum call stack size exceeded",
    );
  });

  it("cuts long messages", () => {
    const cut = scrub("x ".repeat(1000));
    expect(cut.length).toBe(MAX_MESSAGE);
    expect(cut.endsWith("…")).toBe(true);
  });
});

describe("Session", () => {
  it("sends the environment with the first report only", () => {
    const s = session();
    s.countAction("timeline.split");
    const first = s.take();
    expect(first).toMatchObject({ schema: REPORT_SCHEMA, app: "d01b18f", session: "abc", seq: 1 });
    expect(first.env).toEqual(ENV);
    s.countAction("timeline.split");
    expect(s.take().env).toBeUndefined();
  });

  it("counts repeated events instead of keeping them twice, and sends only what is new", () => {
    const s = session();
    s.record({ kind: "gpu", state: "lost" });
    s.record({ kind: "gpu", state: "lost" });
    s.record({ kind: "error", source: "error", message: "Boom at C:\\a\\b\\c.mp4" });
    const first = s.take();
    expect(first.events).toEqual([
      { kind: "gpu", state: "lost", at: 10, count: 2 },
      { kind: "error", source: "error", message: "Boom at <path>", at: 20, count: 1 },
    ]);
    expect(s.pending).toBe(false);
    s.record({ kind: "gpu", state: "lost" });
    const second = s.take();
    expect(second.events).toEqual([{ kind: "gpu", state: "lost", at: 10, count: 1 }]);
    expect(s.take().events).toEqual([]);
  });

  it("counts actions per report, sorted by id", () => {
    const s = session();
    s.countAction("export.open");
    s.countAction("timeline.split");
    s.countAction("timeline.split");
    expect(s.peek().actions).toEqual({ "export.open": 1, "timeline.split": 2 });
    expect(Object.keys(s.peek().actions)).toEqual(["export.open", "timeline.split"]);
    s.take();
    expect(s.peek().actions).toEqual({});
  });

  it("peek does not mark anything sent", () => {
    const s = session();
    s.record({ kind: "gpu", state: "off" });
    expect(s.peek().seq).toBe(1);
    expect(s.peek().events).toHaveLength(1);
    expect(s.take().events).toHaveLength(1);
  });

  it("drops events past the limit and says how many", () => {
    const s = session();
    for (let i = 0; i < MAX_EVENTS + 5; i++)
      s.record({ kind: "crash", where: "app", message: `failure ${i}` });
    const report = s.take();
    expect(report.events).toHaveLength(MAX_EVENTS);
    expect(report.dropped).toBe(5);
    expect(s.peek().dropped).toBe(0);
  });
});

describe("environment", () => {
  it.each([
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0",
      "Edge 158",
      "Windows",
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Safari/605.1.15",
      "Safari 19",
      "macOS",
    ],
    [
      "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0",
      "Firefox 140",
      "Linux",
    ],
    [
      "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
      "Chrome 158",
      "ChromeOS",
    ],
  ])("%s", (ua, browser, os) => {
    expect(browserOf(ua)).toBe(browser);
    expect(osOf(ua)).toBe(os);
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AutomationHost, automationCapabilities, MAX_REQUEST_LENGTH } from "./automation";
import {
  commandTypes,
  parseProject,
  ProjectStore,
  serialiseProject,
  Suggestions,
  type AutomationAccess,
  type Project,
} from "./index";

const fixture = readFileSync(
  join(import.meta.dirname, "..", "fixtures", "holiday-edit.project.json"),
  "utf8",
);
const load = (): Project => {
  const result = parseProject(fixture);
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.project;
};
const CLIP = "c0a1b2c3d4e5f6g7";
const MAIN = "s0a1b2c3d4e5f6g7";
const content = (project: Project) => serialiseProject({ ...project, revision: 0 });
const rename = (name: string) => ({ type: "project.rename", payload: { name } });

function host(access: AutomationAccess = "edit") {
  const store = new ProjectStore(load());
  const suggestions = new Suggestions(store);
  const drawn: { times: readonly number[]; width: number }[] = [];
  const automation = new AutomationHost({
    store,
    session: "now",
    access,
    suggestions,
    eyes: {
      picture: async ({ times, width }) => {
        drawn.push({ times, width });
        return { file: "pictures/x.jpg", width, height: 9, columns: 1, rows: 1 };
      },
    },
  });
  let n = 0;
  const send = (method: string, params: unknown = {}, id = `r${n++}`, session = "now") =>
    automation.handle(id, JSON.stringify({ session, method, params }));
  return { store, automation, send, drawn, suggestions };
}

describe("store.batch", () => {
  it("applies all commands as one undo step and one revision", () => {
    const store = new ProjectStore(load());
    const before = content(store.project);
    const { revision } = store;
    let told = 0;
    store.subscribe(() => told++);
    const result = store.batch([rename("A"), rename("B")], { label: "Two names" });
    expect(result).toMatchObject({ ok: true, revision: revision + 1 });
    expect(store.undoLabels).toEqual(["Two names"]);
    expect(told).toBe(1);
    store.undo();
    expect(content(store.project)).toBe(before);
  });

  it("applies nothing, and tells no one, when one command fails or it is a dry run", () => {
    const store = new ProjectStore(load());
    const { project } = store;
    let told = 0;
    store.subscribe(() => told++);
    const failed = store.batch([
      rename("A"),
      { type: "clip.delete", payload: { clips: ["zzzzzzzzzzzzzzzz"] } },
    ]);
    expect(failed).toMatchObject({ ok: false, command: 1, error: { code: "not-found" } });
    expect(store.batch([rename("A")], { dryRun: true })).toMatchObject({ ok: true, dryRun: true });
    expect(store.project).toBe(project);
    expect(store.canUndo).toBe(false);
    expect(told).toBe(0);
  });

  it("gives the first result again for the same request id", () => {
    const store = new ProjectStore(load());
    const first = store.batch([rename("A")], { requestId: "one" });
    expect(store.batch([rename("A")], { requestId: "one" })).toBe(first);
    expect(store.undoLabels).toHaveLength(1);
  });
});

describe("automation", () => {
  it("describes every command it offers with a JSON Schema, and none that needs a file", () => {
    const { commands, methods } = automationCapabilities() as {
      commands: { type: string; payload: object }[];
      methods: { name: string; params: object }[];
    };
    const offered = commands.map((c) => c.type);
    for (const type of commandTypes())
      expect(offered.includes(type), type).toBe(
        ![
          "media.import",
          "font.add",
          "font.addFiles",
          "lut.add",
          "sequence.replace",
          "sequence.insert",
        ].includes(type),
      );
    for (const command of commands)
      expect(Object.keys(command.payload).length, command.type).toBeGreaterThan(1);
    expect(methods.map((m) => m.name)).toContain("write");
    expect(() => JSON.stringify(commands)).not.toThrow();
  });

  it("reads with a revision, and writes one undo step against it", async () => {
    const { store, send } = host();
    const summary = await send("summary");
    expect(summary).toMatchObject({ ok: true, revision: store.revision });
    const clip = await send("read", { id: CLIP });
    expect(clip).toMatchObject({ ok: true, result: { kind: "clip", value: { id: CLIP } } });
    const before = content(store.project);
    const reply = await send("write", {
      expectedRevision: summary.revision,
      label: "From a script",
      commands: [
        rename("Scripted"),
        {
          type: "component.set",
          payload: { clip: CLIP, component: "transform", field: "opacity", value: 0.5 },
        },
      ],
    });
    expect(reply).toMatchObject({ ok: true, revision: summary.revision + 1 });
    expect(store.undoLabels).toEqual(["From a script"]);
    store.undo();
    expect(content(store.project)).toBe(before);
  });

  it("refuses a stale write and changes nothing", async () => {
    const { store, send } = host();
    const { revision } = await send("summary");
    store.dispatch(rename("Meanwhile"));
    const { project } = store;
    const reply = await send("write", {
      expectedRevision: revision,
      commands: [rename("Stale")],
    });
    expect(reply).toMatchObject({
      ok: false,
      revision: revision + 1,
      error: { code: "conflict" },
    });
    expect(store.project).toBe(project);
  });

  it("applies a retried request once", async () => {
    const { store, send } = host();
    const params = { expectedRevision: store.revision, commands: [rename("Once")] };
    const first = await send("write", params, "same");
    expect(await send("write", params, "same")).toEqual(first);
    expect(store.undoLabels).toHaveLength(1);
  });

  it("refuses what the person did not allow and what needs a file", async () => {
    const looking = host("read");
    expect(
      await looking.send("write", { expectedRevision: 0, commands: [rename("No")] }),
    ).toMatchObject({ ok: false, error: { code: "not-allowed" } });
    const { store, send } = host();
    expect(
      await send("write", {
        expectedRevision: store.revision,
        commands: [rename("A"), { type: "lut.add", payload: {} }],
      }),
    ).toMatchObject({ ok: false, error: { code: "not-allowed", command: 1 } });
    expect(store.canUndo).toBe(false);
  });

  it("treats every request as untrusted", async () => {
    const { automation, store, send } = host();
    const bad = async (text: string, code = "invalid-request") =>
      expect(await automation.handle(`bad${Math.random()}`, text)).toMatchObject({
        ok: false,
        error: { code },
      });
    await bad("{");
    await bad("null");
    await bad("[]");
    await bad('"write"');
    await bad(" ".repeat(MAX_REQUEST_LENGTH + 1));
    await bad(JSON.stringify({ session: "now", method: "toString" }));
    await bad(JSON.stringify({ session: "now", method: "summary", extra: 1 }));
    await bad(JSON.stringify({ session: "now", method: "read", params: { id: "../../x" } }));
    await bad(
      '{"session":"now","method":"write","params":{"expectedRevision":0,"commands":[{"type":"project.rename","payload":{"__proto__":{"polluted":1}}}]}}',
    );
    await bad(`{"session":"now","method":"read","params":${"[".repeat(5000)}${"]".repeat(5000)}}`);
    await bad(JSON.stringify({ session: "then", method: "summary" }), "wrong-session");
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    expect(
      await send("write", {
        expectedRevision: store.revision,
        commands: [{ type: "nothing.here", payload: {} }],
      }),
    ).toMatchObject({ ok: false, error: { code: "unknown-command", command: 0 } });
    expect(store.canUndo).toBe(false);
  });

  it("spaces a strip evenly and draws it once", async () => {
    const { send, drawn } = host();
    const reply = await send("strip", { sequence: MAIN, from: 0, to: 400, count: 4 });
    expect(reply).toMatchObject({ ok: true, result: { times: [0, 100, 200, 300] } });
    expect(drawn).toEqual([{ times: [0, 100, 200, 300], width: 240 }]);
    expect(await send("strip", { from: 5, to: 5 })).toMatchObject({ ok: false });
  });

  it("refuses everything once it is closed, the waiting requests too", async () => {
    const { automation, send, store } = host();
    const waiting = send("write", {
      expectedRevision: store.revision,
      commands: [rename("Late")],
    });
    automation.close();
    expect(await waiting).toMatchObject({ ok: false, error: { code: "not-allowed" } });
    expect(store.canUndo).toBe(false);
  });
});

describe("suggestions through automation", () => {
  const remove = { type: "clip.delete", payload: { clips: [CLIP] } };
  const ok = (reply: { ok: boolean }) => {
    expect(reply).toMatchObject({ ok: true });
    return reply as unknown as { revision: number; result: Record<string, unknown> };
  };

  it("lets a script work, look and propose without touching the project", async () => {
    const { store, send, suggestions, drawn } = host("suggest");
    const { project, revision } = store;
    expect(await send("write", { commands: [remove], expectedRevision: revision })).toMatchObject({
      ok: false,
      error: { code: "not-allowed" },
    });
    expect(await send("read", { suggestion: true })).toMatchObject({
      ok: false,
      error: { code: "not-found" },
    });
    ok(await send("suggest"));
    expect(await send("suggest")).toMatchObject({ ok: false, error: { code: "not-allowed" } });
    const write = { suggestion: true, commands: [remove], expectedRevision: revision };
    expect(ok(await send("write", write)).revision).toBe(revision + 1);
    // Its own revisions: a stale write to it is refused too.
    expect(await send("write", write)).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await send("read", { id: CLIP, suggestion: true })).toMatchObject({ ok: false });
    ok(await send("read", { id: CLIP }));
    ok(await send("frame", { time: 0, suggestion: true }));
    expect(drawn).toHaveLength(1);
    expect(await send("propose", { note: " " })).toMatchObject({ ok: false });
    ok(await send("propose", { note: "Cut the opening" }));
    expect(suggestions.current).toMatchObject({ note: "Cut the opening", proposed: true });
    // With the person now: the script can look and withdraw, not change.
    const later = { ...write, expectedRevision: revision + 1 };
    expect(await send("write", later)).toMatchObject({ error: { code: "not-allowed" } });
    expect(ok(await send("summary")).result["suggestion"]).toMatchObject({
      state: "proposed",
      outdated: false,
      changes: { removed: 1 },
    });
    expect(store.project).toBe(project);
    expect(store.canUndo).toBe(false);
    expect(suggestions.replace()).toMatchObject({ ok: true });
    expect(ok(await send("summary")).result).toMatchObject({
      suggestion: null,
      lastSuggestion: "replaced",
    });
  });

  it("refuses to propose nothing, and what only the person may do", async () => {
    const { store, send, suggestions } = host("edit");
    ok(await send("suggest", { sequence: MAIN }));
    expect(await send("propose", { note: "Nothing" })).toMatchObject({ ok: false });
    const accept = { type: "sequence.replace", payload: { sequence: MAIN, value: {} } };
    const write = { commands: [accept], expectedRevision: store.revision };
    expect(await send("write", write)).toMatchObject({ error: { code: "not-allowed" } });
    ok(await send("withdraw"));
    expect([suggestions.current, suggestions.outcome]).toEqual([null, "withdrawn"]);
  });

  it("is not there when the person allowed looking only", async () => {
    const { send } = host("read");
    expect(await send("suggest")).toMatchObject({ error: { code: "not-allowed" } });
  });
});

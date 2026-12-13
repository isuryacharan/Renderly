import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkTimeline,
  createId,
  parseProject,
  ProjectStore,
  SequenceDraft,
  serialiseProject,
  type Clip,
  type Project,
} from "./index";

const text = readFileSync(
  join(import.meta.dirname, "..", "fixtures", "holiday-edit.project.json"),
  "utf8",
);
const load = (): Project => {
  const result = parseProject(text);
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.project;
};
const MAIN = "s0a1b2c3d4e5f6g7";
const TITLES = "s1h2j3k4m5n6p7q8";
const V1 = "t0a1b2c3d4e5f6g7"; // magnetic: A (3 s), B (2 s)
const V2 = "t1h2j3k4m5n6p7q8"; // T, a compound, 1 s to 2 s
const A = "c0a1b2c3d4e5f6g7";
const B = "c1h2j3k4m5n6p7q8";
const T = "c2r3s4t5v6w7x8y9";
const S = 705_600_000;
const content = (p: Project) => serialiseProject({ ...p, revision: 0 });
const main = (p: Project) => p.sequences.find((s) => s.id === MAIN)!;
const track = (p: Project, id: string) => main(p).tracks.find((t) => t.id === id)!;
const clip = (p: Project, id: string) =>
  main(p)
    .tracks.flatMap((t) => t.clips)
    .find((c) => c.id === id) as Clip;
/** The fixture's own titles are off their 29.97 grid; only new problems count. */
const known = new Set(checkTimeline(load()));
const problems = (p: Project) => checkTimeline(p).filter((x) => !known.has(x));
const state = (tracks: unknown, rest = {}) => ({
  type: "sequence.setState",
  payload: { sequence: MAIN, tracks, ...rest },
});

describe("sequence.setState", () => {
  it("applies only the difference, as one undo step", () => {
    const store = new ProjectStore(load());
    const before = store.project;
    const result = store.dispatch(
      state([
        { id: V1, clips: [{ id: B }, { id: A, start: 2 * S }] },
        { id: V2, name: "Titles", clips: [{ id: T, start: 2 * S, label: "green" }] },
      ]),
    );
    expect(result.ok).toBe(true);
    // Magnetic: in the order of the starts, packed. B's start is 3 s, A's 2 s, so A stays first.
    expect(track(store.project, V1)).toBe(track(before, V1));
    expect(clip(store.project, T)).toMatchObject({ start: 2 * S, duration: S, label: "green" });
    expect(clip(store.project, T).components).toBe(clip(before, T).components);
    expect(track(store.project, V2).name).toBe("Titles");
    expect(result.ok && result.changes).toEqual({
      added: [],
      removed: [],
      changed: expect.arrayContaining([V2, T]) as unknown,
    });
    expect(result.ok && result.changes.changed).toHaveLength(2);
    expect(store.undoLabels).toHaveLength(1);
    store.undo();
    expect(content(store.project)).toBe(content(before));
  });

  it("does nothing, with no undo step, when the state is already there", () => {
    const store = new ProjectStore(load());
    const { project } = store;
    const full = track(project, V1);
    const { clips, id } = JSON.parse(JSON.stringify(full)) as typeof full;
    expect(store.dispatch(state([{ id, clips }])).ok).toBe(true);
    expect(store.project).toBe(project);
    expect(store.canUndo).toBe(false);
  });

  it("refuses to delete a clip unless it is told to, and names it", () => {
    const store = new ProjectStore(load());
    const { project } = store;
    const wanted = [{ id: V1, clips: [{ id: B, start: 0 }] }];
    const refused = store.dispatch(state(wanted));
    expect(refused).toMatchObject({ ok: false, error: { code: "rejected", path: "allowDelete" } });
    expect(!refused.ok && refused.error.message).toContain(A);
    expect(store.project).toBe(project);
    expect(store.dispatch(state(wanted, { allowDelete: true })).ok).toBe(true);
    expect(track(store.project, V1).clips).toMatchObject([{ id: B, start: 0 }]);
    // Other tracks are not the state's business.
    expect(clip(store.project, T)).toBeDefined();
  });

  it("moves a clip between tracks, adds a track and a clip, and keeps what is not given", () => {
    const store = new ProjectStore(load());
    const [V3, N] = [createId(), createId()];
    const transform = clip(store.project, A).components;
    const result = store.dispatch(
      state([
        {
          id: V3,
          kind: "video",
          clips: [
            { id: A, start: 4 * S },
            { id: N, media: "m1h2j3k4m5n6p7q8", start: 0, duration: S + 7 },
          ],
        },
      ]),
    );
    expect(result).toMatchObject({ ok: true });
    // V1 is not listed, but it lost a clip: magnetic, so B closes up.
    expect(track(store.project, V1).clips).toMatchObject([{ id: B, start: 0 }]);
    expect(track(store.project, V3).clips).toMatchObject([
      { id: N, start: 0, duration: S, in: 0, speed: 1, enabled: true, components: [] },
      { id: A, start: 4 * S, duration: 3 * S },
    ]);
    expect(clip(store.project, A).components).toEqual(transform);
    expect(problems(store.project)).toEqual([]);
  });

  it.each([
    [
      "an overlap",
      [
        {
          id: V2,
          clips: [{ id: T }, { id: createId(), media: "m1h2j3k4m5n6p7q8", start: S, duration: S }],
        },
      ],
    ],
    ["a read past the source", [{ id: V1, clips: [{ id: A }, { id: B, duration: 60 * S }] }]],
    ["sound on a picture track", [{ id: createId(), clips: [] }]],
    ["an unknown clip without times", [{ id: V2, clips: [{ id: T }, { id: createId() }] }]],
    ["a component that is not one", [{ id: V2, clips: [{ id: T, components: [{ type: "no" }] }] }]],
    ["silent footage on a sound track", [{ id: "t2r3s4t5v6w7x8y9", clips: [{ id: B }] }]],
    ["another kind", [{ id: V2, kind: "audio" }]],
  ])("refuses %s and changes nothing", (_what, tracks) => {
    const store = new ProjectStore(load());
    const { project } = store;
    expect(store.dispatch(state(tracks)).ok).toBe(false);
    expect(store.project).toBe(project);
  });

  it("refuses a locked track", () => {
    const store = new ProjectStore(load());
    store.dispatch({ type: "track.set", payload: { tracks: [V2], locked: true } });
    expect(track(store.project, V2).locked).toBe(true);
    expect(store.dispatch(state([{ id: V2, clips: [{ id: T, start: 0 }] }]))).toMatchObject({
      ok: false,
      error: { code: "rejected" },
    });
  });
});

describe("a suggestion (shadow sequence)", () => {
  const open = () => {
    const store = new ProjectStore(load());
    return { store, draft: new SequenceDraft(store.project, MAIN) };
  };
  const shorten = { type: "clip.delete", payload: { clips: [A] } };

  it("leaves no trace in the project or its history until it is accepted", () => {
    const { store, draft } = open();
    const { project } = store;
    let told = 0;
    store.subscribe(() => told++);
    expect(draft.batch([shorten]).ok).toBe(true);
    expect(draft.changed).toBe(true);
    expect(clip(draft.project, A)).toBeUndefined();
    expect(store.project).toBe(project);
    expect([store.canUndo, store.canRedo, told]).toEqual([false, false, 0]);
    expect(draft.summary()).toMatchObject({ added: 0, removed: 1, changed: 1, tracks: 0 });
  });

  it("replaces the sequence as one undo step that undoes to the same bytes", () => {
    const { store, draft } = open();
    const before = content(store.project);
    draft.batch([shorten]);
    draft.batch([state([{ id: V2, clips: [{ id: T, start: 0 }] }])]);
    const result = draft.replace(store);
    expect(result).toMatchObject({ ok: true, changes: { added: [], removed: [A] } });
    expect(main(store.project)).toEqual(main(draft.project));
    expect(store.undoLabels).toEqual(["Accept a suggestion"]);
    store.undo();
    expect(content(store.project)).toBe(before);
  });

  it("refuses to replace a sequence that changed since, but not for a change elsewhere", () => {
    const { store, draft } = open();
    draft.batch([shorten]);
    store.dispatch({ type: "project.rename", payload: { name: "Other" } });
    expect(draft.stale(store.project)).toBe(false);
    store.dispatch({ type: "clip.delete", payload: { clips: [T] } });
    const { project } = store;
    expect(draft.replace(store)).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(store.project).toBe(project);
    // Taken back, the sequence is the one the suggestion was made from again.
    store.undo();
    expect(draft.replace(store).ok).toBe(true);
    expect(store.project.name).toBe("Other");
  });

  it("is inserted as a compound clip under new ids, in one undo step", () => {
    const { store, draft } = open();
    const before = content(store.project);
    draft.batch([{ type: "clip.link", payload: { clips: [A, T], group: createId() } }]);
    draft.batch([{ type: "clip.delete", payload: { clips: [B] } }]);
    const was = main(store.project);
    const result = draft.insert(store, MAIN, 5 * S + 3, "Shorter");
    expect(result).toMatchObject({ ok: true });
    expect(store.undoLabels).toEqual(["Insert a suggestion"]);
    const now = main(store.project);
    expect(now.tracks.slice(0, -1)).toEqual(was.tracks);
    const placed = now.tracks.at(-1)?.clips[0] as Clip;
    expect(placed).toMatchObject({ id: result.clip, start: 5 * S, duration: 3 * S });
    const copy = store.project.sequences.find((s) => s.id === placed.sequence)!;
    expect(copy.name).toBe("Shorter");
    const shape = (s: typeof copy) => s.tracks.map((t) => t.clips.map((c) => [c.start, c.media]));
    expect(shape(copy)).toEqual(shape(main(draft.project)));
    const groups = copy.tracks
      .flatMap((t) => t.clips.flatMap((c) => c.components as { type: string; group?: string }[]))
      .flatMap((c) => (c.type === "link" ? [c.group] : []));
    expect(groups).toHaveLength(2);
    expect(new Set(groups).size).toBe(1);
    expect(problems(store.project)).toEqual([]);
    store.undo();
    expect(content(store.project)).toBe(before);
  });

  it("brings the compounds made in it along, and takes away one it expanded", () => {
    const { store, draft } = open();
    const nested = createId();
    draft.batch([
      { type: "compound.make", payload: { clips: [B], sequence: nested, clip: createId() } },
      { type: "clip.delete", payload: { clips: [T] } },
    ]);
    expect(draft.replace(store).ok).toBe(true);
    expect(store.project.sequences.map((s) => s.id)).toEqual([MAIN, TITLES, nested]);
    expect(problems(store.project)).toEqual([]);
  });

  it("refuses changes outside its own sequence", () => {
    const { draft } = open();
    const { project } = draft;
    for (const command of [
      { type: "project.rename", payload: { name: "Mine now" } },
      { type: "clip.delete", payload: { clips: ["c3z0a1b2c3d4e5f6"] } },
      { type: "media.remove", payload: { ids: ["m0a1b2c3d4e5f6g7"], withClips: true } },
    ]) {
      const result = draft.batch([command]);
      expect(result).toMatchObject({ ok: false, error: { code: "rejected" } });
      expect(!result.ok && result.error.message).toContain("only its own sequence");
    }
    expect(draft.project).toBe(project);
    expect(draft.changed).toBe(false);
  });

  it("refuses when its media is gone from the project", () => {
    const { store, draft } = open();
    draft.batch([shorten]);
    const media = "m1h2j3k4m5n6p7q8";
    store.dispatch({ type: "media.remove", payload: { ids: [media], withClips: true } });
    const result = draft.insert(store, MAIN, 0);
    expect(result).toMatchObject({ ok: false, error: { code: "rejected" } });
  });
});

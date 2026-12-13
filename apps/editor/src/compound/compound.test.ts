import {
  CURRENT_VERSION,
  flicksPerFrame,
  ProjectStore,
  projectSchema,
  ViewStore,
  type Clip,
  type Project,
  type Sequence,
} from "@renderly/core";
import { beforeEach, describe, expect, it } from "vitest";
import {
  COMPOUND_ACTIONS,
  expandBlocker,
  makeBlocker,
  nextCompoundName,
} from "../actions/compound-actions";
import { Actions, type ActionContext } from "../actions/registry";
import { t } from "../i18n";
import { CompoundContentsCache, pictureAt, soundsBetween } from "./contents";
import {
  crumbs,
  leaveTo,
  mainSequenceId,
  openCompound,
  playheadAt,
  settleNest,
} from "./navigation";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const s = (seconds: number) => Math.round(seconds * SEC);
const MAIN = id("sq");
const A = id("sa");
const B = id("sb");
const AV = id("mav");
const MUTE = id("mqt");

const clip = (name: string, start: number, duration: number, extra: Partial<Clip> = {}) => ({
  id: id(`c${name}`),
  ...(extra.sequence ? {} : { media: AV }),
  start: s(start),
  duration: s(duration),
  in: 0,
  speed: 1,
  enabled: true,
  components: [],
  ...extra,
});
const track = (name: string, kind: string, clips: unknown[], extra: object = {}) => ({
  id: id(`t${name}`),
  kind,
  name: name.toUpperCase(),
  clips,
  ...extra,
});
const sequence = (sid: string, name: string, tracks: unknown[]) => ({
  id: sid,
  name,
  width: 1920,
  height: 1080,
  fps: [30, 1],
  tracks,
});
const media = (mid: string, audio: boolean) => ({
  id: mid,
  name: `${mid}.mp4`,
  link: "handle",
  path: `${mid}.mp4`,
  fingerprint: { size: 1, modified: 1, head: mid },
  duration: s(60),
  video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" },
  ...(audio ? { audio: { sampleRate: 48_000, channels: 2, codec: "aac" } } : {}),
});
const project = (sequences: unknown[]): Project =>
  projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Compounds",
    revision: 0,
    media: [media(AV, true), media(MUTE, false)],
    sequences,
  });

/**
 * Main: compound A at [4, 10) from its 1 s, twice as fast. A: media [0, 2) at 10 s, compound B at
 * [2, 8). B: media without sound [0, 6) over nothing.
 */
const nested = () =>
  project([
    sequence(MAIN, "Main", [
      track("v1", "video", [clip("x", 0, 4), clip("a", 4, 3, { sequence: A, in: s(1), speed: 2 })]),
    ]),
    sequence(A, "Compound 1", [
      track("v2", "video", [clip("m", 0, 2, { in: s(10) }), clip("b", 2, 6, { sequence: B })]),
    ]),
    sequence(B, "Compound 2", [track("v3", "video", [clip("n", 0, 6, { media: MUTE })])]),
  ]);

const viewOf = (extra = {}) => new ViewStore({ sequence: MAIN, ...extra });

describe("opening and leaving a compound", () => {
  it("shows the nested frame under the parent's playhead and comes back to the same place", () => {
    const p = nested();
    const view = viewOf({ playhead: s(5), zoom: 123, scroll: { t: s(3), y: 20 } });
    view.set(openCompound(p, view.get(), id("ca")) ?? {});
    // 1 s into the compound, at double speed, from its 1 s.
    expect(view.get()).toMatchObject({ sequence: A, playhead: s(3), selection: [] });
    expect(crumbs(p, view.get()).map((c) => c.name)).toEqual(["Main", "Compound 1"]);
    expect(mainSequenceId(p, view.get())).toBe(MAIN);
    view.set(leaveTo(p, view.get(), 0) ?? {});
    expect(view.get()).toMatchObject({
      sequence: MAIN,
      nest: [],
      playhead: s(5),
      zoom: 123,
      scroll: { t: s(3), y: 20 },
      selection: [id("ca")],
    });
  });

  it("a playhead moved inside comes out at the moment it shows, kept inside the clip", () => {
    const p = nested();
    const view = viewOf({ playhead: s(5) });
    view.set(openCompound(p, view.get(), id("ca")) ?? {});
    view.set({ playhead: s(4) });
    expect(leaveTo(p, view.get(), 0)?.playhead).toBe(s(5.5));
    view.set({ playhead: 0 }); // before the clip's in point
    expect(leaveTo(p, view.get(), 0)?.playhead).toBe(s(4));
    view.set({ playhead: s(60) });
    expect(leaveTo(p, view.get(), 0)?.playhead).toBe(s(7) - flicksPerFrame([30, 1]));
  });

  it("a playhead away from the clip comes back where it was while it is not moved inside", () => {
    const p = nested();
    const view = viewOf({ playhead: s(2) });
    view.set(openCompound(p, view.get(), id("ca")) ?? {});
    expect(view.get().playhead).toBe(s(1));
    expect(leaveTo(p, view.get(), 0)?.playhead).toBe(s(2));
  });

  it("goes in and out of a remapped compound at the moment it shows (S9.6)", () => {
    const key = (t: number, v: number) => ({ t: s(t), v: s(v), ease: "linear" });
    const remap = { type: "remap", time: 0, keys: { time: [key(0, 0), key(2, 4), key(4, 0)] } };
    const p = project([
      sequence(MAIN, "Main", [
        track("m", "video", [
          clip("a", 1, 4, { sequence: A, components: [remap] as unknown as Clip["components"] }),
        ]),
      ]),
      sequence(A, "A", [track("a", "video", [clip("x", 0, 10)])]),
    ]);
    const view = new ViewStore();
    view.set({ sequence: MAIN, playhead: s(4) });
    view.set(openCompound(p, view.get(), id("ca")) ?? {});
    // 3 s into the clip it is on its way back, at 2 s.
    expect(view.get().playhead).toBe(s(2));
    // 3 s inside shows twice: at 1.5 s and, nearer to where the playhead was, at 2.5 s.
    view.set({ playhead: s(3) });
    expect(playheadAt(p, view.get(), 0)).toBe(s(3.5));
    // A moment it never shows: back where it was.
    view.set({ playhead: s(8) });
    expect(playheadAt(p, view.get(), 0)).toBe(s(4));
  });

  it("goes two levels down and straight back to the main sequence", () => {
    const p = nested();
    const view = viewOf({ playhead: s(5) });
    view.set(openCompound(p, view.get(), id("ca")) ?? {});
    view.set(openCompound(p, view.get(), id("cb")) ?? {});
    expect(view.get()).toMatchObject({ sequence: B, playhead: s(1) });
    expect(view.get().nest).toHaveLength(2);
    view.set({ playhead: s(2) });
    expect(playheadAt(p, view.get(), 1)).toBe(s(4));
    expect(leaveTo(p, view.get(), 0)).toMatchObject({ sequence: MAIN, nest: [], playhead: s(5.5) });
    expect(leaveTo(p, view.get(), 1)).toMatchObject({ sequence: A, selection: [id("cb")] });
    expect(leaveTo(p, view.get(), 2)).toBeNull();
  });

  it("a clip that is no compound does not open", () => {
    expect(openCompound(nested(), viewOf().get(), id("cx"))).toBeNull();
  });

  it("settles on the nearest sequence still there when a compound goes away", () => {
    const p = nested();
    const view = viewOf({ playhead: s(5) });
    view.set(openCompound(p, view.get(), id("ca")) ?? {});
    view.set(openCompound(p, view.get(), id("cb")) ?? {});
    expect(settleNest(p, view.get())).toBeNull();
    const without = (sid: string, cid: string): Project => ({
      ...p,
      sequences: p.sequences.map((q) =>
        q.id === sid
          ? {
              ...q,
              tracks: q.tracks.map((tr) => ({
                ...tr,
                clips: tr.clips.filter((c) => c.id !== cid),
              })),
            }
          : q,
      ),
    });
    expect(settleNest(without(A, id("cb")), view.get())).toMatchObject({ sequence: A });
    expect(settleNest(without(A, id("cb")), view.get())?.nest).toHaveLength(1);
    expect(settleNest(without(MAIN, id("ca")), view.get())).toMatchObject({
      sequence: MAIN,
      nest: [],
      playhead: s(5),
    });
    // Another project from disk, with none of these sequences.
    const other = project([sequence(id("sz"), "Other", [])]);
    expect(settleNest(other, view.get())).toMatchObject({ sequence: id("sz"), nest: [] });
  });
});

describe("what a compound holds", () => {
  it("finds the footage on top and its source time through nested speeds", () => {
    const p = nested();
    const contents = new CompoundContentsCache();
    const a = contents.get(p, A);
    if (!a) throw new Error("no contents");
    const first = pictureAt(a, s(1));
    expect(first?.media.id).toBe(AV);
    expect(first?.source(s(1))).toBe(s(11));
    const second = pictureAt(a, s(5));
    expect(second?.media.id).toBe(MUTE);
    expect(second?.source(s(5))).toBe(s(3));
    expect(pictureAt(a, s(9))).toBeNull();
    // Only the first has sound; a stretch across its end is cut there.
    expect(soundsBetween(a, s(1), s(3)).map(({ from, to }) => [from, to])).toEqual([
      [s(11), s(12)],
    ]);
  });

  it("reads footage played backwards inside from the end of its file (S9.5)", () => {
    const reversed = clip("a", 0, 2, { in: s(3), components: [{ type: "reverse" }] as never });
    const p = project([
      sequence(MAIN, "Main", []),
      sequence(A, "A", [track("v1", "video", [reversed])]),
    ]);
    const length = p.media.find((m) => m.id === AV)?.duration ?? 0;
    const contents = new CompoundContentsCache().get(p, A);
    if (!contents) throw new Error("no contents");
    expect(pictureAt(contents, s(1))?.source(s(1))).toBe(length - s(4));
    expect(soundsBetween(contents, 0, s(1)).map(({ from, to }) => [from, to])).toEqual([
      [length - s(3), length - s(4)],
    ]);
  });

  it("shows a remapped compound's footage each time it passes it (S9.6)", () => {
    // B is remapped in A: nested 0-3 s, back to 1 s, held.
    const key = (t: number, v: number) => ({ t: s(t), v: s(v), ease: "linear" });
    const remap = { type: "remap", time: 0, keys: { time: [key(0, 0), key(3, 3), key(5, 1)] } };
    const p = project([
      sequence(A, "A", [
        track("a", "video", [
          clip("b", 0, 6, { sequence: B, components: [remap] as unknown as Clip["components"] }),
        ]),
      ]),
      sequence(B, "B", [track("b", "video", [clip("x", 1, 1, { in: s(20) })])]),
    ]);
    const contents = new CompoundContentsCache().get(p, A);
    const at = (t: number) => {
      const piece = contents && pictureAt(contents, s(t));
      return piece && Math.round((piece.source(s(t)) / SEC) * 1000) / 1000;
    };
    expect([0.5, 1.5, 2.5, 3.5, 4.5, 5.5].map(at)).toEqual([null, 20.5, null, null, 20.5, 20]);
  });

  it("leaves out hidden, muted and unsoloed tracks, clips turned off, and draws the top track", () => {
    const one = (extra: object, tops: unknown[] = []) => {
      const p = project([
        sequence(MAIN, "Main", []),
        sequence(A, "A", [track("v1", "video", [clip("a", 0, 2)], extra), ...tops]),
      ]);
      const found = new CompoundContentsCache().get(p, A);
      return [found?.pictures.length, found?.sounds.length];
    };
    expect(one({})).toEqual([1, 1]);
    expect(one({ hidden: true })).toEqual([0, 1]);
    expect(one({ muted: true })).toEqual([1, 0]);
    const solo = track("v2", "video", [clip("z", 0, 2, { media: MUTE })], { solo: true });
    expect(one({}, [solo])).toEqual([2, 0]);
    const p = project([
      sequence(MAIN, "Main", []),
      sequence(A, "A", [track("v1", "video", [clip("a", 0, 2)]), solo]),
    ]);
    const contents = new CompoundContentsCache().get(p, A);
    expect(contents && pictureAt(contents, s(1))?.media.id).toBe(MUTE);
    const off = project([
      sequence(MAIN, "Main", []),
      sequence(A, "A", [track("v1", "video", [clip("a", 0, 2, { enabled: false })])]),
    ]);
    expect(new CompoundContentsCache().get(off, A)?.media).toEqual([]);
  });

  it("is worked out again only when something inside changes", () => {
    const store = new ProjectStore(nested());
    const contents = new CompoundContentsCache();
    const before = contents.get(store.project, A);
    store.dispatch({ type: "marker.add", payload: { sequence: MAIN, id: id("mk"), t: 0 } });
    expect(contents.get(store.project, A)).toBe(before);
    const edit = store.dispatch({
      type: "clip.trim",
      payload: { clips: [id("cn")], edge: "end", delta: -s(1) },
    });
    expect(edit.ok).toBe(true);
    expect(contents.get(store.project, A)?.version).not.toBe(before?.version);
  });
});

describe("the compound actions", () => {
  /** V1: a [0, 2) b [2, 4) c [4, 6) · A1: e [0, 2). */
  const flat = () =>
    project([
      sequence(MAIN, "Main", [
        track("v1", "video", [clip("a", 0, 2), clip("b", 2, 2), clip("c", 4, 2)]),
        track("a1", "audio", [clip("e", 0, 2)]),
      ]),
    ]);
  let store: ProjectStore;
  let view: ViewStore;
  let actions: Actions;
  let messages: string[];
  beforeEach(() => {
    store = new ProjectStore(flat());
    view = viewOf();
    messages = [];
    actions = new Actions({
      store,
      view,
      readOnly: false,
      timeline: null,
      link: null,
      bin: null,
      viewer: null,
      showShortcuts: () => {},
      navigateHome: () => {},
      notify: (message: string) => messages.push(message),
    } as ActionContext);
    actions.register(COMPOUND_ACTIONS);
  });
  const main = () => store.project.sequences[0] as Sequence;
  const select = (...names: string[]) => view.set({ selection: names.map((n) => id(`c${n}`)) });

  it("says in plain words why a compound cannot be made", () => {
    const why = (...names: string[]) =>
      makeBlocker(
        store.project,
        main(),
        names.map((n) => id(`c${n}`)),
      );
    expect(why()).toBe(t("compound.why.selectClips"));
    expect(why("e")).toBe(t("compound.why.noPicture"));
    expect(why("a", "c")).toBe(t("compound.why.covers"));
    expect(why("a", "b", "e")).toBeNull();
    store.dispatch({ type: "track.set", payload: { tracks: [id("ta1")], locked: true } });
    expect(why("a", "e")).toBe(t("compound.why.locked"));
    expect(why("a")).toBeNull();
  });

  it("makes, opens, leaves and expands, each edit one undo step", async () => {
    const start = JSON.stringify(store.project.sequences);
    select("a", "b", "e");
    expect(actions.run("compound.make")).toBe(true);
    expect(store.undoLabels).toHaveLength(1);
    const made = main().tracks[0]?.clips[0] as Clip;
    expect(view.get().selection).toEqual([made.id]);
    expect(store.project.sequences[1]?.name).toBe("Compound 1");
    expect(nextCompoundName(store.project)).toBe("Compound 2");

    actions.run("compound.open");
    await Promise.resolve();
    await Promise.resolve();
    expect(view.get().sequence).toBe(made.sequence);
    expect(store.undoLabels).toHaveLength(1);
    expect(actions.isEnabled("compound.expand")).toBe(false);
    actions.run("compound.leave");
    await Promise.resolve();
    await Promise.resolve();
    expect(view.get()).toMatchObject({ sequence: MAIN, selection: [made.id] });
    expect(actions.isEnabled("compound.leave")).toBe(false);

    expect(actions.run("compound.expand")).toBe(true);
    expect(store.undoLabels).toHaveLength(2);
    expect(JSON.stringify(store.project.sequences)).toBe(start);
    expect([...view.get().selection].sort()).toEqual([id("ca"), id("cb"), id("ce")].sort());
    expect(messages).toEqual([]);
  });

  it("says why a compound cannot be expanded", () => {
    select("a", "b");
    actions.run("compound.make");
    const made = view.get().selection[0] as string;
    const why = () => expandBlocker(store.project, main(), [made]);
    expect(why()).toBeNull();
    expect(expandBlocker(store.project, main(), [id("cc")])).toBe(t("compound.why.selectOne"));
    store.dispatch({ type: "clip.speed", payload: { clips: [made], speed: 2 } });
    expect(why()).toBe(t("compound.why.changed"));
    store.undo();
    store.dispatch({
      type: "clip.trim",
      payload: { clips: [made], edge: "end", delta: -s(1) },
    });
    expect(why()).toBe(t("compound.why.trimmed"));
  });
});

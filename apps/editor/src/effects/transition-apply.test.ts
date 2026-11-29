import { newProject, ProjectStore, type Project, type Sequence } from "@renderly/core";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { applyTransition, cutNearest, selectedCutClips } from "./transition-apply";
import { DEFAULT_TRANSITION, transitionLibrary } from "./transitions";

const SEC = 705_600_000;
const id = (prefix: string) => prefix.padEnd(16, "0");

/** V1: a [0, 4) b [4, 8) c [8, 12); V2: d [3, 6) e [6, 9); V3 (locked): f [0, 5) g [5, 10). */
function project(): Project {
  const base = newProject("Cuts");
  const clip = (name: string, start: number, duration: number) => ({
    id: id(`c${name}`),
    media: id("mv"),
    start: start * SEC,
    duration: duration * SEC,
    in: 0,
    speed: 1,
    enabled: true,
    components: [],
  });
  return {
    ...base,
    media: [
      {
        id: id("mv"),
        name: "v.mp4",
        link: "handle",
        path: "v.mp4",
        fingerprint: { size: 1, modified: 1, head: "x" },
        duration: 60 * SEC,
        video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc", rotation: 0 },
      },
    ],
    sequences: [
      {
        ...(base.sequences[0] as Sequence),
        tracks: [
          {
            id: id("t1"),
            kind: "video",
            clips: [clip("a", 0, 4), clip("b", 4, 4), clip("c", 8, 4)],
          },
          { id: id("t2"), kind: "video", clips: [clip("d", 3, 3), clip("e", 6, 3)] },
          {
            id: id("t3"),
            kind: "video",
            locked: true,
            clips: [clip("f", 0, 5), clip("g", 5, 5)],
          },
        ],
      } as unknown as Sequence,
    ],
  } as Project;
}

/** A pack folder's files, by path from its root. */
function folder(root: string): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else out[relative(root, path).replace(/\\/g, "/")] = new Uint8Array(readFileSync(path));
    }
  };
  walk(root);
  return out;
}

// Packs load on demand from the app's catalogue, which tests have no server for: the transition
// packs are installed from disk, as a fetched pack would be.
beforeAll(async () => {
  const repo = join(__dirname, "../../../..");
  await transitionLibrary.install(folder(join(repo, "packs/builtin/transitions")), true);
  await transitionLibrary.install(folder(join(repo, "docs/packs/examples/soft-wipe")));
});

describe("transitions from the library", () => {
  it("aims a click at the selected clips another clip follows", () => {
    const sequence = project().sequences[0];
    expect(selectedCutClips(sequence, [id("ca"), id("cc"), id("ce"), id("cf")])).toEqual([
      id("ca"),
    ]);
    expect(selectedCutClips(sequence, [id("cb"), id("cd")])).toEqual([id("cb"), id("cd")]);
  });

  it('aims "+" at the cut nearest the playhead, on the selected track first', () => {
    const sequence = project().sequences[0];
    // Cuts: V1 at 4 and 8, V2 at 6; the locked V3 (cut at 5) never counts.
    expect(cutNearest(sequence, 4.5 * SEC)).toBe(id("ca"));
    expect(cutNearest(sequence, 5.2 * SEC)).toBe(id("cd"));
    expect(cutNearest(sequence, 7.5 * SEC)).toBe(id("cb"));
    expect(cutNearest(sequence, 100 * SEC)).toBe(id("cb"));
    // A tie between V1 at 4 and V2 at 6 goes to the top track.
    expect(cutNearest(sequence, 5 * SEC)).toBe(id("cd"));
    // With a V1 clip selected, V1's cuts come first.
    expect(cutNearest(sequence, 6 * SEC, [id("ca")])).toBe(id("ca"));
    expect(cutNearest(undefined, 0)).toBeNull();
  });

  it("puts the item on the cuts in one undo step, replacing a transition already there", async () => {
    await transitionLibrary.ready;
    const store = new ProjectStore(project());
    const transitionOf = (clip: string) =>
      store.project.sequences[0]?.tracks
        .flatMap((t) => t.clips)
        .find((c) => c.id === clip)
        ?.components.find((c) => (c as { type: string }).type === "transitionOut") as
        { item: string } | undefined;
    expect(applyTransition(store, DEFAULT_TRANSITION, [id("ca"), id("cd")])).toEqual({ ok: true });
    expect(transitionOf(id("ca"))?.item).toBe("crossfade");
    expect(transitionOf(id("cd"))?.item).toBe("crossfade");
    expect(applyTransition(store, "builtin.transitions/wipe@1.0.0", [id("ca")])).toEqual({
      ok: true,
    });
    expect(transitionOf(id("ca"))?.item).toBe("wipe");
    store.undo();
    expect(transitionOf(id("ca"))?.item).toBe("crossfade");
    store.undo();
    expect(transitionOf(id("ca"))).toBeUndefined();
    expect(transitionOf(id("cd"))).toBeUndefined();
  });

  it("refuses no clips and an item it does not know, changing nothing", async () => {
    await transitionLibrary.ready;
    const store = new ProjectStore(project());
    expect(applyTransition(store, DEFAULT_TRANSITION, []).ok).toBe(false);
    expect(applyTransition(store, "no.such/thing@1.0.0", [id("ca")]).ok).toBe(false);
    expect(applyTransition(store, DEFAULT_TRANSITION, [id("cc")]).ok).toBe(false);
    expect(store.canUndo).toBe(false);
  });

  it("lists every installed transition for the tab, the app's own first", async () => {
    await transitionLibrary.ready;
    const entries = transitionLibrary.entries();
    expect(entries.length).toBeGreaterThanOrEqual(12);
    expect(entries.every((e) => e.kind === "transition")).toBe(true);
    expect(entries[0]?.builtin).toBe(true);
    expect(entries.some((e) => e.key === "example.soft-wipe/soft-wipe@1.0.0")).toBe(true);
  });
});

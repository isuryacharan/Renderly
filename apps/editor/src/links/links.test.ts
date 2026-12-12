import {
  isLive,
  newProject,
  ProjectStore,
  type Clip,
  type Expression,
  type Project,
  type Sequence,
} from "@renderly/core";
import { describe, expect, it } from "vitest";
import { copyClips, planPaste, type ClipboardData } from "../timeline/clipboard";
import {
  followsExpression,
  linkableProperties,
  pathWords,
  shownClip,
  usesValue,
} from "./properties";

const SEC = 705_600_000;
const id = (prefix: string) => prefix.padEnd(16, "0");

type Held = { type: string; rotation?: number; exprs?: Record<string, Expression> };
const transformOf = (clip: Clip | undefined) =>
  clip?.components.find((c) => (c as Held).type === "transform") as unknown as Held;

/** Two nulls on tracks of their own: a turned by 40°, and b. */
function project(): Project {
  const base = newProject("Links");
  const track = (name: string, rotation: number) => ({
    id: id(`t${name}`),
    kind: "effect",
    clips: [
      {
        id: id(`c${name}`),
        start: 0,
        duration: 2 * SEC,
        in: 0,
        speed: 1,
        enabled: true,
        components: [{ type: "null" }, { type: "transform", rotation }],
      },
    ],
  });
  return {
    ...base,
    sequences: [{ ...(base.sequences[0] as Sequence), tracks: [track("a", 40), track("b", 5)] }],
  } as unknown as Project;
}

const here = (store: ProjectStore) => store.project.sequences[0] as Sequence;
const clip = (store: ProjectStore, name: string) =>
  here(store)
    .tracks.flatMap((t) => t.clips)
    .find((c) => c.id === id(`c${name}`)) as Clip;

function linked(source: string): ProjectStore {
  const store = new ProjectStore(project(), { validate: false });
  const result = store.dispatch({
    type: "expr.set",
    payload: {
      clip: id("cb"),
      component: "transform",
      path: "rotation",
      source,
      links: { a: { clip: id("ca"), component: "transform", path: "rotation", delay: 0 } },
    },
  });
  if (!result.ok) throw new Error(result.error.message);
  return store;
}

describe("linkable properties", () => {
  it("names the numbers of a clip's components", () => {
    const p = project();
    const all = linkableProperties(p, p.sequences[0]?.tracks[0]?.clips[0] as Clip);
    expect(all).toContainEqual({
      component: "transform",
      path: "rotation",
      label: "Transform: rotation",
    });
    expect(all.every((x) => x.component === "transform")).toBe(true);
    expect(pathWords("position.x")).toBe("position X");
    expect(pathWords("style.strokes.0.width")).toBe("strokes 1 width");
    expect(usesValue("value + a")).toBe(true);
    expect(usesValue("values + a")).toBe(false);
  });

  it("shows what an expression gives, or the own value it starts from", () => {
    const rotation = (store: ProjectStore) => {
      const t = transformOf(shownClip(here(store), clip(store, "b"))) as unknown as {
        keys?: { rotation?: { v: number; drive?: unknown[] }[] };
      };
      return t.keys?.rotation?.[0];
    };
    expect(rotation(linked("a"))?.drive?.some(Boolean)).toBe(true);
    const own = rotation(linked("value + a"));
    expect(own?.v).toBe(5);
    expect(own?.drive?.some(Boolean)).toBe(false);
    const store = linked("a");
    expect(shownClip(here(store), clip(store, "a"))).toBe(clip(store, "a"));
    expect(followsExpression(clip(store, "b"), "transform", ["rotation"])).toBe(true);
    expect(followsExpression(clip(store, "b"), "transform", ["position"])).toBe(false);
  });
});

describe("pasting linked clips", () => {
  const paste = (store: ProjectStore, names: string[], between?: () => void) => {
    const data = copyClips(
      store.project,
      here(store),
      names.map((n) => id(`c${n}`)),
    ) as ClipboardData;
    between?.();
    let n = 0;
    const plan = planPaste(here(store), data, 4 * SEC, "overwrite", () => id(`n${n++}`));
    const result = store.dispatch(plan.command);
    if (!result.ok) throw new Error(result.error.message);
    const pasted = plan.ids.map(
      (x) =>
        here(store)
          .tracks.flatMap((t) => t.clips)
          .find((c) => c.id === x) as Clip,
    );
    const link = pasted.map((c) => transformOf(c).exprs?.["rotation"]?.links["a"]);
    return { pasted, link: link.find((l) => l !== undefined) };
  };

  it("follows the copy when its source is copied too, else the same source", () => {
    const both = paste(linked("a"), ["a", "b"]);
    expect(both.link && isLive(both.link) && both.link.clip).toBe(both.pasted[0]?.id);
    const one = paste(linked("a"), ["b"]);
    expect(one.link && isLive(one.link) && one.link.clip).toBe(id("ca"));
  });

  it("keeps the motion when the source was deleted since the copy", () => {
    const store = linked("a");
    const { link } = paste(store, ["b"], () =>
      store.dispatch({ type: "clip.delete", payload: { clips: [id("ca")] } }),
    );
    expect(link && isLive(link)).toBe(false);
    expect(link).toMatchObject({ baked: { value: 40 } });
  });
});

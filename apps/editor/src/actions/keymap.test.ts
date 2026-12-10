import { newProject, ProjectStore, ViewStore } from "@renderly/core";
import { describe, expect, it } from "vitest";
import { ALL_ACTION_LISTS } from "./all-actions";
import { EDITOR_ACTIONS } from "./editor-actions";
import { wordsScore } from "./fuzzy";
import {
  DEFAULT_KEYMAP,
  findConflicts,
  isKey,
  KEYMAP_PRESETS,
  KEYMAP_STORAGE_KEY,
  KeymapStore,
  overridesFor,
  parseKeymapSettings,
  refusedKey,
  resolveKeymap,
} from "./keymap";
import { rankActions } from "./Palette";
import { Actions, type Action, type ActionContext } from "./registry";

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, String(v)),
  };
}

function context(): ActionContext {
  return {
    store: new ProjectStore(newProject("Test")),
    view: new ViewStore(),
    readOnly: false,
    timeline: null,
    link: null,
    bin: null,
    viewer: null,
    showShortcuts: () => {},
    navigateHome: () => {},
  };
}

function keydown(code: string, key: string, mods: { shift?: boolean } = {}): KeyboardEvent {
  let prevented = false;
  return {
    code,
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: mods.shift ?? false,
    repeat: false,
    target: null,
    get defaultPrevented() {
      return prevented;
    },
    preventDefault() {
      prevented = true;
    },
  } as unknown as KeyboardEvent;
}

describe("keys", () => {
  it("are written with modifiers in the order Mod, Alt, Shift and one main key", () => {
    for (const ok of ["S", "Mod+Shift+Z", "Alt+ArrowUp", ",", "Shift+,", "Mod+Alt+Shift+V", "F1"])
      expect(isKey(ok), ok).toBe(true);
    for (const bad of ["", "Shift+Mod+Z", "Shift", "Mod+Shift", "Alt+Alt+X", "Ctrl+S", 5, null])
      expect(isKey(bad), String(bad)).toBe(false);
  });

  it("every default and preset key is well formed", () => {
    for (const action of EDITOR_ACTIONS)
      for (const key of action.keys ?? []) expect(isKey(key), `${action.id} ${key}`).toBe(true);
    for (const preset of KEYMAP_PRESETS)
      for (const [id, keys] of Object.entries(preset.keys))
        for (const key of keys) expect(isKey(key), `${preset.id} ${id} ${key}`).toBe(true);
  });

  it("refuses keys the browser keeps or that move focus", () => {
    expect(refusedKey("Tab")).toMatch(/controls/);
    expect(refusedKey("Mod+W")).toMatch(/closes the tab/);
    expect(refusedKey("Shift+Mod+W")).not.toBeNull();
    expect(refusedKey("G")).toBeNull();
  });
});

describe("presets", () => {
  it("name only actions that exist and take keys", () => {
    const ids = new Map(EDITOR_ACTIONS.map((a) => [a.id, a]));
    for (const preset of KEYMAP_PRESETS)
      for (const id of Object.keys(preset.keys)) {
        expect(ids.has(id), `${preset.id}: ${id}`).toBe(true);
        expect(ids.get(id)?.needsArgs, `${preset.id}: ${id}`).toBeFalsy();
      }
  });

  it("have no key that runs two actions in the same place", () => {
    // Every list the editor registers, as it registers them: two lists may each be clash-free
    // and still share a key (record mode and the rulers both took Shift+R).
    const all = ALL_ACTION_LISTS.flat();
    for (const preset of KEYMAP_PRESETS) {
      const bindings = resolveKeymap(all, { ...DEFAULT_KEYMAP, preset: preset.id });
      expect(findConflicts(all, bindings), preset.id).toEqual([]);
    }
  });

  it("the left-hand keymap moves split to C and frees S for pause", () => {
    const bindings = resolveKeymap(EDITOR_ACTIONS, { ...DEFAULT_KEYMAP, preset: "left-hand" });
    expect(bindings["timeline.split"]).toEqual(["C"]);
    expect(bindings["playback.pause"]).toEqual(["S"]);
    // Untouched actions keep their defaults.
    expect(bindings["edit.undo"]).toEqual(["Mod+Z"]);
  });
});

describe("conflicts", () => {
  const list: Action[] = [
    { id: "a", label: "A", group: "Edit", keys: ["S"], run: () => {} },
    { id: "b", label: "B", group: "Edit", keys: ["T"], run: () => {} },
    { id: "c", label: "C", group: "Media", keys: ["S"], scope: "[data-media-id]", run: () => {} },
    { id: "d", label: "D", group: "Media", scope: "[data-media-id]", run: () => {} },
  ];

  it("are keys shared in the same scope only", () => {
    const bindings = resolveKeymap(list, DEFAULT_KEYMAP);
    // A global S and a scoped S do not clash: focus decides.
    expect(findConflicts(list, bindings)).toEqual([]);
    expect(findConflicts(list, { ...bindings, b: ["S"] })).toEqual([
      { key: "S", scope: undefined, ids: ["a", "b"] },
    ]);
    expect(findConflicts(list, { ...bindings, d: ["S"] })).toEqual([
      { key: "S", scope: "[data-media-id]", ids: ["c", "d"] },
    ]);
  });

  it("the editor's own scoped keys do not clash with their global twins", () => {
    // Delete is both timeline.delete (global) and media.remove (in the library).
    const bindings = resolveKeymap(EDITOR_ACTIONS, DEFAULT_KEYMAP);
    expect(findConflicts(EDITOR_ACTIONS, bindings)).toEqual([]);
  });
});

describe("stored settings", () => {
  it("keep only valid parts and fall back to the default", () => {
    expect(parseKeymapSettings(null)).toEqual(DEFAULT_KEYMAP);
    expect(parseKeymapSettings({ version: 2, preset: "left-hand" })).toEqual(DEFAULT_KEYMAP);
    expect(
      parseKeymapSettings({
        version: 1,
        preset: "nonsense",
        overrides: { a: ["G", "G"], b: "S", c: ["Shift+Mod+Z"], d: [] },
      }),
    ).toEqual({ version: 1, preset: "default", overrides: { a: ["G"], d: [] } });
  });

  it("store only what differs from the preset", () => {
    const bindings = {
      ...resolveKeymap(EDITOR_ACTIONS, DEFAULT_KEYMAP),
      "timeline.split": ["S", "G"],
      "marker.add": [],
    };
    expect(overridesFor(EDITOR_ACTIONS, "default", bindings)).toEqual({
      "timeline.split": ["S", "G"],
      "marker.add": [],
    });
  });

  it("survive a new store over the same storage, as after a reload", () => {
    const storage = memoryStorage();
    const first = new KeymapStore(storage);
    first.set({ version: 1, preset: "compact", overrides: { "timeline.split": ["G"] } });
    expect(JSON.parse(storage.getItem(KEYMAP_STORAGE_KEY) ?? "")).toEqual({
      version: 1,
      preset: "compact",
      overrides: { "timeline.split": ["G"] },
    });
    const again = new KeymapStore(storage);
    expect(again.get()).toEqual(first.get());
    storage.setItem(KEYMAP_STORAGE_KEY, "{not json");
    again.reload();
    expect(again.get()).toEqual(DEFAULT_KEYMAP);
  });
});

describe("the registry with a keymap", () => {
  it("runs actions by their new keys and no longer by the old ones", () => {
    const log: string[] = [];
    const a = new Actions(context());
    a.register([
      { id: "x.split", label: "Split", group: "Timeline", keys: ["S"], run: () => log.push("s") },
      { id: "x.job", label: "Job", group: "Project", needsArgs: true, run: () => {} },
    ]);
    a.setBindings({ "x.split": ["G"] });
    expect(a.handleKey(keydown("KeyS", "s"))).toBe(false);
    expect(a.handleKey(keydown("KeyG", "g"))).toBe(true);
    expect(log).toEqual(["s"]);
    expect(a.keysOf("x.split")).toEqual(["G"]);
    expect(a.shortcut("x.split")).toBe("G");
    // An action that needs arguments never takes keys.
    a.setBindings({ "x.job": ["J"] });
    expect(a.keysOf("x.job")).toEqual([]);
    expect(a.handleKey(keydown("KeyJ", "j"))).toBe(false);
    // Without bindings, the defaults are back.
    a.setBindings({});
    expect(a.keysOf("x.split")).toEqual(["S"]);
  });
});

describe("the palette", () => {
  const list: Action[] = [
    { id: "t.split", label: "Split at the playhead", group: "Timeline", run: () => {} },
    { id: "t.select", label: "Select all clips", group: "Timeline", run: () => {} },
    { id: "v.safe", label: "Show the safe areas", group: "Viewer", run: () => {} },
    { id: "j.pause", label: "Pause", group: "Project", needsArgs: true, run: () => {} },
    { id: "help.palette", label: "Find an action", group: "Help", run: () => {} },
  ];
  const all = () => true;

  it("finds actions by fuzzy name, best first, and by group", () => {
    expect(rankActions(list, "split", all).map((a) => a.id)[0]).toBe("t.split");
    expect(rankActions(list, "sel all", all).map((a) => a.id)[0]).toBe("t.select");
    expect(rankActions(list, "viewer", all).map((a) => a.id)).toEqual(["v.safe"]);
    expect(rankActions(list, "zzz", all)).toEqual([]);
  });

  it("leaves out actions that need arguments, and itself", () => {
    const ids = rankActions(list, "", all).map((a) => a.id);
    expect(ids).toEqual(["t.split", "t.select", "v.safe"]);
  });

  it("lists actions that can run first when nothing is typed", () => {
    const ids = rankActions(list, "", (id) => id !== "t.split").map((a) => a.id);
    expect(ids).toEqual(["t.select", "v.safe", "t.split"]);
  });

  it("scores word starts and unbroken runs above scattered letters", () => {
    const start = wordsScore("pl", "Split at the playhead") ?? 0;
    const scattered = wordsScore("pl", "Paste all") ?? 0;
    expect(start).toBeGreaterThan(scattered);
    expect(wordsScore("xq", "Split")).toBeNull();
  });
});

# Adding a command

A new kind of edit means a new command, with tests first, then the interface
([the command rule](README.md#the-command-rule)). This page walks through both halves with an
example: **`marker.clear`, which removes every marker of a sequence**. It does not exist in the
code; it is what you would write.

Before you start, check that you need a command at all. Setting fields of a component on clips is
already `component.setMany`, and resetting one is `component.reset`
(`packages/core/src/basic-commands.ts`).

## 1. Define the command in the core

Commands live in `packages/core/src/`, grouped by subject in files named `*-commands.ts`
(`basic-commands.ts` holds the marker commands). Add yours next to the ones it belongs with, or in
a new file.

```ts
import { z } from "zod";
import { CommandError, defineCommand } from "./commands";
import { Id } from "./schema";

/** Removes every marker of a sequence. */
export const ClearMarkers = defineCommand({
  type: "marker.clear",
  payload: z.strictObject({ sequence: Id }),
  label: () => "Clear markers",
  apply: (project, { sequence }) => {
    const target = project.sequences.find((s) => s.id === sequence);
    if (!target) throw new CommandError("not-found", `No sequence ${sequence}`, "sequence");
    if (target.markers.length === 0)
      throw new CommandError("rejected", "The sequence has no markers", "sequence");
    target.markers.splice(0, target.markers.length);
  },
});
```

What each part does (`CommandDefinition` in `packages/core/src/commands.ts`):

- **`type`** is the command's name, `subject.verb`. It must be unique: `defineCommand` throws when
  a type is registered twice.
- **`payload`** is a Zod schema. Use `z.strictObject`, so a misspelt field is an error, and the
  shared types from `packages/core/src/schema.ts`: `Id` for ids, `Flicks` for times (integers of
  0 or more, rule 6). A signed amount of time, such as an offset, is a plain `z.int()`. The store turns a payload that does not match into an `invalid-payload` failure with
  the path of the problem.
- **`label`** names the step in the undo history. It may use the payload
  (`"Change opacity on 3 clips"`).
- **`apply`** edits an Immer draft of the project in place. Throw `CommandError("not-found", …)`
  when the payload names something that is not there, and `CommandError("rejected", …)` when the
  command does not make sense in the project's state; give the payload path as the third
  argument. Anything else you throw is a bug.

Keep `apply` **deterministic**: no `createId()`, `Date.now()` or `Math.random()` inside it. If the
command creates things, their ids are fields of the payload, made by the caller. Leave the project
valid: after `apply` the store validates the whole project against its schema and refuses the
command (`invalid-result`) if it is not.

A command that edits the timeline keeps the timeline's rules, listed at the top of
`packages/core/src/timeline-commands.ts`: times snap to the sequence's frame grid, clips on a
magnetic track stay packed from 0 (an edit there ripples, or is refused when it cannot), and clips
on a locked track are refused. Put such a command in that file and use its private helpers:
`locateTrack` (find a track and its sequence), `snap` (to the frame grid; the frame length comes
from the sequence's rate, as the other commands there show) and `unlocked` (refuse a locked
track). `unlocked` reports the payload path `"tracks"`; when your payload's field has another name,
throw your own `CommandError` with that path.

## 2. Register it

A command exists once its module has been loaded. Export it from `packages/core/src/index.ts`,
next to the other commands of its file:

```ts
export {
  AddMarker,
  ClearMarkers,
  MoveMarker,
  // …
} from "./basic-commands";
```

If you made a new file, add a new `export { … } from "./your-commands";` line. Without this the
app never loads the module and dispatching the command fails with `unknown-command`.

## 3. Test it

Tests sit beside the code (`*.test.ts`, Vitest): add to the test file of the commands' file if it
has one, or start a new one. A command test builds a project, dispatches
through a `ProjectStore` and checks the result, the refusals and undo:

```ts
import { describe, expect, it } from "vitest";
import "./basic-commands";
import { newProject } from "./new-project";
import { ProjectStore } from "./store";

describe("marker.clear", () => {
  it("removes every marker in one undo step", () => {
    const store = new ProjectStore(newProject("Markers"));
    const sequence = store.project.sequences[0]!.id;
    const add = (id: string, t: number) =>
      store.dispatch({ type: "marker.add", payload: { sequence, id, t } });
    add("mk00000000000001", 0);
    add("mk00000000000002", 705_600_000);
    const before = JSON.stringify({ ...store.project, revision: 0 });

    const result = store.dispatch({ type: "marker.clear", payload: { sequence } });
    expect(result.ok).toBe(true);
    expect(store.project.sequences[0]!.markers).toEqual([]);
    expect(store.undoLabels[0]).toBe("Clear markers");

    store.undo();
    expect(JSON.stringify({ ...store.project, revision: 0 })).toBe(before);
  });

  it("refuses a sequence that is not there, and one without markers", () => {
    const store = new ProjectStore(newProject("Markers"));
    const sequence = store.project.sequences[0]!.id;
    const missing = store.dispatch({
      type: "marker.clear",
      payload: { sequence: "zz00000000000000" },
    });
    expect(!missing.ok && missing.error.code).toBe("not-found");
    const empty = store.dispatch({ type: "marker.clear", payload: { sequence } });
    expect(!empty.ok && empty.error.code).toBe("rejected");
  });
});
```

Notes:

- **Import the command modules the test uses** (`import "./basic-commands"`), so they register.
  `newProject` and `ProjectStore` alone do not load any command.
- **Ids in tests** are 16 characters of lower-case Crockford base 32: digits and letters except
  `i`, `l`, `o` and `u` (`ID_PATTERN` in `packages/core/src/ids.ts`). `"mk".padEnd(16, "0")` is a
  quick way to write one.
- **Times** are integer flicks: 705,600,000 to a second (`packages/core/src/time.ts`).
- `revision` counts every change and is not undone, so compare projects without it, as above.
- A `DispatchResult` is `{ ok: true, … }` or `{ ok: false, error: { code, message, path, hint } }`.
- Run the core's tests with `pnpm vitest run packages/core`.

Commands that touch the timeline should also join the timeline fuzz test in
`packages/core/src/timeline.test.ts`, which runs random edits and checks the timeline's rules after
each one. That takes three edits in that file: a generator for the command in `editArb`, a case in
`toCommand` that turns it into the command, and its type in the list of edits that must succeed
more than 20 times.

## 4. Give it to the interface: an action

The interface never dispatches from a click handler of its own. It runs an **action** from the
actions registry, and the action dispatches the command
([AGENTS.md, Interface work](../../AGENTS.md#interface-work)).

Actions are lists in `apps/editor/src/actions/*-actions.ts` (`editor-actions.ts` is only one of
them). Every list must be registered: the
lists in `apps/editor/src/actions/all-actions.ts` are registered by the editor, and
`EDITOR_ACTIONS` (`editor-actions.ts`) includes the smaller lists of its folder. Add an action to
the list it belongs with (markers are in `editing-actions.ts`; `sequenceOf` below is a small helper of that file, so copy
it if you start a new one):

```ts
{
  id: "marker.clear",
  label: "Clear all markers",
  group: "Timeline",
  icon: "marker",
  enabled: (ctx) => !ctx.readOnly && (sequenceOf(ctx)?.markers.length ?? 0) > 0,
  run: (ctx) => {
    const sequence = sequenceOf(ctx);
    if (!sequence) return;
    const result = ctx.store.dispatch({ type: "marker.clear", payload: { sequence: sequence.id } });
    if (!result.ok) ctx.notify?.(result.error.message);
  },
},
```

The fields are described on `Action` in `apps/editor/src/actions/registry.ts`:

- **`id`** is unique across all actions (registering one twice throws). It need not equal the
  command's type, but often does.
- **`label`** is the English text people read in tooltips, menus, the palette and the shortcuts
  list. A translation goes in a locale under `action.<id>` (`apps/editor/src/i18n/index.ts`);
  English needs nothing more.
- **`group`** is one of Playback, Timeline, Viewer, Edit, Media, Layout, Project and Help: where the
  action is listed.
- **`icon`** is optional and must be a name in `packages/ui/icons/icons.json`. To add an icon, add
  it there with a usage note and run `node packages/ui/scripts/build-icons.mjs`.
- **`keys`** are optional default keys, such as `["Shift+M"]` (`Mod` is Ctrl, or Cmd on a Mac). A
  key must not clash with another global key; `apps/editor/src/actions/keymap.test.ts` fails when
  one does. After adding or changing keys, run `pnpm docs:shortcuts` to regenerate the guide's
  [shortcuts page](../guide/shortcuts.md); its test fails until you do.
- **`enabled`** decides when the action can run; disabled actions are greyed out and refused.
  `reason` can say why. Check `ctx.readOnly` for anything that edits: a project open in another
  tab is read-only here.
- **`run`** gets the `ActionContext`: `ctx.store` (the `ProjectStore`), `ctx.view` (the
  `ViewStore`: selection, playhead, selected sequence), and the panels that attached themselves.
  `ctx.notify` shows a message.

**Actions take no values.** A key, a button or the palette runs an action with nothing but the
context, so an action reads what it needs from it: the selection, the playhead, the sequence. An
action marked `needsArgs` is run only by code that passes arguments (`actions.run(id, args)`) and is
left out of the palette and the keymap. When an edit needs a number the person types, the action
opens a dialog (see `dialogs` on `ActionContext` in `registry.ts`, and
`apps/editor/src/editor/EditingDialogs.tsx`), and the dialog dispatches the command.

An action with no button is already usable: it is in the command palette (<kbd>Ctrl+K</kbd>) and
can have keys. To give it a button, render it with `ActionButton`, `ActionTextButton` or
`ActionSegment` from `apps/editor/src/actions/react.tsx` (`<ActionButton id="marker.clear" />`),
or put it in a menu with `actionItem(actions, "marker.clear")`. Never write a button with its own
`onClick` that dispatches.

An action that dispatches **several commands** wraps them in `ctx.store.transaction(label, () =>
{ … })`, so they make one undo step; return `false` from the function to undo the steps already
taken. `paste()` in `editing-actions.ts` is an example.

Other words the interface shows (messages, dialog text) go in the English catalogue,
`apps/editor/src/i18n/en/<area>.ts`, with keys that start with the area's name, and are read with
`t("area.key")`.

## 5. Test the action

Action tests run without a browser. Importing `@renderly/core` loads every command, so they need no
command imports of their own. Build an `ActionContext` around a store, register the list,
and run the action by its id. `apps/editor/src/actions/text-actions.test.ts` is a complete example
of the setup:

```ts
const store = new ProjectStore(newProject("Markers"));
const ctx: ActionContext = {
  store,
  view: new ViewStore(),
  readOnly: false,
  timeline: null,
  link: null,
  bin: null,
  viewer: null,
  showShortcuts: () => {},
  navigateHome: () => {},
};
const actions = new Actions(ctx);
actions.register(EDITING_ACTIONS);
// … add markers, then:
expect(actions.run("marker.clear")).toBe(true);
```

To check that an action is offered in the command palette, rank the registered actions as the
palette does: `rankActions(list, query, isEnabled)` from `apps/editor/src/actions/Palette.tsx`
returns them for a search, leaving out actions marked `needsArgs`.

## 6. Check and finish

- `pnpm test`, `pnpm typecheck`, `pnpm lint` and `pnpm format:check` pass (`pnpm format` rewrites
  code that is not formatted).
- If people can see the change, update the matching page of the [user guide](../guide/README.md);
  after changing keys, run `pnpm docs:shortcuts`.
- If you added a button, look at it in the running editor (`pnpm dev:editor`) in the dark and the
  light theme.
- A command that settles a design question gets a decision record in `docs/decisions/` and a line
  in `MEMORY.md`.

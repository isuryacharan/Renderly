# Adding a component

A clip's features are **components**: a list of typed objects on the clip (`transform`, `crop`,
`blend`, `audio`, `mask`, `text`…). A new feature adds a component type; the clip type itself
never grows, and clips that do not use the feature are untouched.

This page walks through an example: **`tint`, a component that tints a clip's picture with a
colour by an amount**. It does not exist in the code; it is what you would write. `crop` is the
closest real component to copy from.

The steps: register the type (1), give it a schema version (2), test it (3), edit it from the
inspector (4), and make it do something (5).

## 1. Register the component type

Built-in component types are registered in `packages/core/src/components.ts`, at module load,
with `registerComponent(type, fields)`:

```ts
/** Tints the picture towards a colour (version 19). */
registerComponent("tint", {
  color: z.string().regex(/^#[0-9a-f]{6}$/).default("#ff8800"),
  amount: z.number().min(0).max(1).default(0),
});
```

- `fields` are Zod schemas, one per field. **Give every field a default** that means "no change":
  a clip without the component behaves as one with it at its defaults, and `componentDefaults`
  (used by the inspector and `component.reset`) needs them.
- Do not declare `type` or `keys`; they are added. `keys` holds the component's keyframes: the
  keyframe commands (`packages/core/src/keyframe-commands.ts`) accept any field that holds a number
  or a pair of numbers. Which fields people can animate is decided by the inspector (step 4). A
  field that must not animate (a whole-number count, an on/off number) is simply never offered
  keys there, and the code that uses it reads the stored value. This holds only in the interface:
  `keyframe.add` dispatched directly would still key such a field, so the code that uses it must
  read the stored value and never evaluate keys for it.
- A whole number is `z.int().min(0).max(3)`. In the inspector give its `PropertyRow` `step={1}`
  and `precision={0}` (drags round to the step).
- Each type is registered once; a second registration throws.
- Bigger schemas can live in their own file (as `text-schema.ts` does) and be imported here.

The project schema (`projectSchema()` in `packages/core/src/schema.ts`) accepts any registered
type, so the clip schema needs no change.

You may not need a command. The generic commands already work for any component:
`component.setMany` sets a field on several clips (creating the component with its defaults if a
clip has none), and `component.reset` puts it back to its defaults
(`packages/core/src/basic-commands.ts`). Write a command of your own only when an edit does more
than set fields ([Adding a command](commands.md)).

## 2. Give it a schema version

A new component changes what projects can store, so it needs a new schema version (rule 9 of
AGENTS.md): an older app must refuse a project that uses it instead of dropping the data.

1. **Bump the version.** In `packages/core/src/schema.ts`, raise `CURRENT_VERSION` by one (18 to
   19 in this example).
2. **Write the upgrade.** In `packages/core/src/migrate.ts`, add a pure function from the old
   version to the new one and list it in `UPGRADES`. Adding a component changes nothing already
   stored, so it copies the document; say why in its comment:

   ```ts
   /**
    * 18 → 19 (tint): nothing stored changes. Clips may now carry a `tint` component; older
    * clips have none and draw exactly as before.
    */
   export function upgrade18to19(document: Record<string, unknown>): Record<string, unknown> {
     return { ...document };
   }
   ```

   ```ts
     17: upgrade17to18,
     18: upgrade18to19,
   };
   ```

   An upgrade that does change data (renames a field, converts a value) must never change its
   input, and needs its own test. `mapComponents` in the same file helps with component changes.
3. **Keep the old fixture.** The current fixture `packages/core/fixtures/holiday-edit.project.json`
   is tested byte for byte. Copy it to `holiday-edit.v18.project.json` (the old version, kept as it
   is), then change `"version": 18` to `"version": 19` in `holiday-edit.project.json`. The fixtures
   are excluded from Prettier, so copy them as they are.
4. **Extend the migration test.** In `packages/core/src/migrate.test.ts`, read the new old fixture
   (`const v18 = readFileSync(…"holiday-edit.v18.project.json"…)`, like the others), add `v18` to
   the list in "upgrade version 1 to … projects to exactly the current fixture" (and its title),
   import `upgrade18to19` from `./migrate` (upgrades are not exported from the package), and add a test that it changes nothing and does not touch its input,
   like the one for `upgrade17to18`.
5. **Regenerate the JSON Schema** with `pnpm --filter @renderly/core build:schema` (it runs the
   schema's test in write mode). It writes `docs/schema/project.v19.schema.json`; commit it, and
   keep the older versions' files. Never edit it by hand; its test fails when it is stale.

Tests that build a project with `projectSchema().parse(…)` use `version: CURRENT_VERSION`, so they
follow the bump. A test that writes an older version number must pass the document to `migrate()`,
which upgrades it; `projectSchema()` accepts only the current version. If `pnpm vitest run
packages/core` fails with "expected 19" after the bump, a test parses a literal older version:
make it use `CURRENT_VERSION`.

## 3. Test it

Component tests live beside the code. Check the defaults, the ranges and that the generic commands
work on it:

```ts
import { describe, expect, it } from "vitest";
import "./basic-commands";
import "./timeline-commands";
import { componentDefaults } from "./components";
import { newProject } from "./new-project";
import { ProjectStore } from "./store";

describe("tint", () => {
  it("defaults to no tint", () => {
    expect(componentDefaults("tint")).toEqual({ type: "tint", color: "#ff8800", amount: 0 });
  });

  it("is set on a clip through component.setMany, and refuses an amount past 1", () => {
    const store = new ProjectStore(newProject("Tint"));
    const sequence = store.project.sequences[0]!.id;
    const track = "tr".padEnd(16, "0");
    const clip = "ck".padEnd(16, "0"); // ids leave out i, l, o and u
    const added = store.dispatch({
      type: "track.add",
      payload: { sequence, id: track, kind: "effect" },
    });
    expect(added.ok).toBe(true);
    const placed = store.dispatch({
      type: "clip.add",
      payload: { track, clips: [{ id: clip, start: 0, duration: 705_600_000 }] },
    });
    expect(placed.ok).toBe(true); // a failed setup would show up later as a confusing error
    const set = (value: number) =>
      store.dispatch({
        type: "component.setMany",
        payload: { clips: [clip], component: "tint", field: "amount", value },
      });
    expect(set(0.5).ok).toBe(true);
    expect(store.project.sequences[0]!.tracks[0]!.clips[0]!.components).toContainEqual({
      type: "tint",
      color: "#ff8800",
      amount: 0.5,
    });
    expect(set(2).ok).toBe(false); // the project would not validate
  });
});
```

The clip here is an adjustment layer (a clip with no media, on an effect track), so the test needs
no media. To put a media clip in a test project, see how `packages/core/src/editing-commands.test.ts`
builds one with `projectSchema().parse(…)`. Check the payloads of `track.add` and `clip.add` in
`packages/core/src/timeline-commands.ts`.

## 4. Edit it from the inspector

The inspector (`apps/editor/src/inspector/Inspector.tsx`) has one section per component, inside
tabs (`apps/editor/src/inspector/tabs.ts`). A section reads the selected clips' component and
sends `component.setMany` through `useComponentEditor`, which also handles keyframes, gestures (a
slider drag is one undo step) and reset. `CropSection` in the same file is a complete small
example; a tint section would look like this:

```tsx
function TintSection({ store, clips, readOnly }: { store: ProjectStore; clips: Clip[]; readOnly: boolean }) {
  const { pick, handlers, keyframe, reset, isDefault } = useComponentEditor<Tint & Fields>(
    store,
    clips,
    "tint",
    ["amount"], // the fields keyframes can animate
    readOnly,
  );
  return (
    <PropertySection
      title={t("inspector.tint")}
      keyframe={keyframe(["amount"])}
      resetDisabled={readOnly || isDefault}
      onReset={reset}
    >
      <PropertyRow
        label={t("inspector.tint.amount")}
        keyframe={keyframe(["amount"])}
        value={pick((c) => c.amount)}
        min={0}
        max={1}
        step={0.01}
        display={100}
        unit="%"
        defaultValue={0}
        {...handlers("amount")}
      />
    </PropertySection>
  );
}
```

- Declare the component's shape next to `Crop` near the top of the file, with its keys typed as
  `Crop`'s are:
  `interface Tint { keys?: Partial<Record<"amount", Key[]>>; color: string; amount: number }`.
  `Fields` (used in `Tint & Fields`) is the file's own type for any component's fields.
- The fourth argument of `useComponentEditor` lists the fields the inspector offers keys for. For a
  field that must not animate, leave it out of that list and give its `PropertyRow` no `keyframe`
  prop (pass `[]` when none animates, and leave out the section's `keyframe` too).
- Render the section where it belongs, in the `tab === "colour"` or `tab === "video"` branch of
  `Inspector`, and pass it the clips it applies to. `Inspector` sorts the selection into lists:
  `pictures` (the selected clips on picture tracks other than adjustment layers, texts included),
  `sourced` (those of them that are not texts: crop and key apply to these), `texts`,
  `adjustments` (adjustment layers) and `captions`. The colour tab passes its own list,
  `clips.filter((clip) => !isText(clip))` (pictures and adjustment layers); a section beside
  `ColourSection` takes the same list, and the branch then needs a fragment (`<>…</>`) around the
  two. Render a section only when its list is not empty (`pictures.length > 0 && …`, as the video
  tab does). A new tab also needs an entry in `tabs.ts`.
- Every numeric property uses `PropertyRow` (`@renderly/ui/react`), never a plain input
  ([design system](../design-system/README.md)). A colour uses the colour field the other
  sections use (`ChromaKeySection` has one).
- Words go in the English catalogue `apps/editor/src/i18n/en/inspector.ts`
  (`"inspector.tint": "Tint"`, `"inspector.tint.amount": "Amount"`), read with `t()`.
- If the component should be offered by **Paste attributes**, add it to `ATTRIBUTE_NAMES` in
  `apps/editor/src/timeline/clipboard.ts`.

Look at the section in the running editor (`pnpm dev:editor`) in the dark and the light theme.

## 5. Make it do something

What a component does depends on what it is for:

- **Picture.** `evaluateSequence` in `packages/core/src/evaluate.ts` turns each clip into a layer;
  `transformOf` reads its components (`crop`, `blend`, `mask`…) into a `LayerTransform`, the plain
  data the engine draws. Add your fields there, then draw them in the compositor
  (`packages/engine/src/compositor.ts` and its shaders) **and** in the CPU reference renderer
  (`packages/engine/src/reference.ts`), which golden frames compare against. Add a golden case in
  `apps/spike/src/golden-page.ts` and run `pnpm test:golden`. The preview and the export use the
  same compositor, so there is nothing else to wire (rule 5). Keep it a pure function of time
  (rule 4).
- **Sound.** `audio` and `audioFade` are read into the mix plan in `packages/core/src/evaluate.ts`
  and mixed by `packages/audio/src/mix.ts`.
- **Editing data only** (like `link` or a label) needs no engine change.

If the component changes what is drawn, check that the frame graph's hash changes with it
(`graphHash` in `evaluate.ts`); otherwise the viewer will not redraw when it is edited.

## 6. Check and finish

- `pnpm test`, `pnpm typecheck`, `pnpm lint` and `pnpm format:check` pass (`pnpm format` rewrites
  code that is not formatted).
- If people can see the change, update the matching page of the [user guide](../guide/README.md).
- A component is a design decision: write a record in `docs/decisions/` (copy `template.md`) and a
  line in `MEMORY.md` that names the new schema version.

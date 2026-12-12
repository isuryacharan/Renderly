# 0044. Property links: expressions over bound variables, evaluated in core

- Status: Accepted (owner, 2026-12-11)
- Date: 2026-12-10
- Slice: S7.6 (post-1.0 plan, phase 2, M7 Nesting and rigging)

## Context

S7.6 lets one property follow another: a title's opacity follows a slider on a null, a
shadow's position trails its subject by a few frames, a value wiggles. Every property must stay a
pure function of timeline time (AGENTS.md rule 4), preview must equal export, and every change
must be a command.

The parameter expression language already exists (`packages/packs/src/expr`,
`docs/packs/expressions.md`): numbers in, one number out, a fixed function list, no loops or
I/O, at most 512 characters, 256 nodes and depth 32, non-finite results turned to 0, and fuzz
tests against a separate reference evaluator. Packs use it to shape parameters. Core cannot use
it today: `@renderly/core` depends on neither package.

The plan asks:

1. Are links part of the expression's text, or data beside it?
2. How are cycles found, and where?
3. Does a link read its source at the same time, or can it lag?
4. What happens when a referenced clip is deleted?
5. How do pasted and duplicated clips keep their links?

## Options

**Bindings.**

- *Syntax:* `clip("Null 1").transform.position.x` in the text. Readable, but the expression
  becomes something core must parse to find dependencies, a rename breaks it, and ids in text
  cannot be remapped on paste without rewriting strings.
- *Data:* the expression names plain variables (`slider`, `subject_x`), and a `links` map binds
  each name to a clip id, a component and a field path. Dependencies are read without parsing,
  ids are remapped like any other reference (decision 0042), and the language stays as it is.

**Cycles.**

- *Found while evaluating* (a visited set at run time). A cycle is then a broken frame instead of
  a refused edit, and the check costs every frame.
- *Refused when stored.* Commands check the dependency graph and refuse a cycle naming its path;
  the whole-project check refuses any project holding one, so no command can slip one in.

**Time.**

- *Same time only.* Simple, but trailing motion ("follow three frames behind") needs keys copied
  by hand.
- *Same time plus a fixed delay per link.* Still a pure function of time, still one evaluation
  per source per frame.
- *Delays that allow cycles* (A reads B now, B reads A a frame ago). That is a recurrence: frame
  N depends on every frame before it, which rule 4 forbids without declared re-simulation.

**A deleted source.**

- *Refuse the delete.* Tiresome.
- *Drop the link; the variable reads 0.* The property jumps.
- *Bake:* replace the binding with the values it was reading, in the same undo step. The picture
  does not change.

## Decision

### The language moves

The expression language moves to a new package, `packages/expr` (no dependencies), unchanged:
same grammar, limits, functions and tests, fuzz tests included. `@renderly/packs` re-exports it,
so pack code and documentation are unaffected; `@renderly/core` depends on it.
`docs/packs/expressions.md` keeps describing the language and gains a section on property
expressions.

### Shape

- A component may hold `exprs` beside `keys`: a map from a field path to
  `{ source: string, links: Record<name, Binding> }`. Paths name **one number**: a numeric field
  (`opacity`, `rotation`, `params.intensity` on an effect, by its id as keys are) or one axis of a
  pair (`position.x`, `scale.y`, `anchor.x`, the names the graph editor uses). Colours, booleans,
  choices and text content cannot hold expressions in this version.
- A binding is either live, `{ clip: Id, component: string, effect?: Id, path: string, delay:
  int }` (a clip in the same sequence, a path that exists on it and holds a number, a delay in
  whole flicks, at most one hour either way), or baked, `{ baked: { value: number, keys?: Key[] }
  }`, a curve in the consumer's clip time.
- Variables the expression may use: its link names, `value` (the property's own keyed or static
  value at that time, so an expression can add to its keys), `time` (clip time in seconds),
  `frame` (whole frames of the sequence since the clip started), and the constants. Link names
  follow the language's variable rules and may not shadow these.
- Functions added for property expressions only (packs do not get them): `wiggle(freq, amp)`,
  value noise from the lowbias32 hash the pack prelude uses, seeded by the clip's id and the
  path, a function of `time` only; and `seconds(frames)` and `frames(seconds)` at the sequence's
  rate.
- One schema version (numbered by the lead at integration); the upgrade changes nothing stored.

### Evaluation

- Core evaluates links. A link reads its source's **final** value (keys, then its own expression)
  at timeline time `t − delay`, mapped to the source's clip time and **clamped to the source's
  span**, the rule parents use (decision 0042). Links read fields, never placements or pictures,
  so the link graph is separate from the parent and matte graphs.
- The evaluator orders linked properties topologically once per graph. It then hands the engine
  self-contained data: each linked property carries its parsed expression and, for each binding,
  a copy of the source property (its keys, static value, clip start, span and delay, and, when the
  source is itself linked, its own bundle, recursively). The engine evaluates per refresh without
  looking up another clip, as it does keys now (`runTransformAt`), and the graph hash includes
  the bundles. Runs with expressions are never merged. The audio evaluator does the same for
  `gain` and `pan`.
- Motion blur's sub-frame samples evaluate expressions at the sample times, like keys.

### Commands

- `expr.set { clip, component, effect?, path, source, links }` sets or replaces one property's
  expression; `expr.remove` takes it away (the property returns to its keys). Both one undo step.
  The command parses the source (refusing it with the language's message and offset), checks each
  binding resolves to a number, and refuses a **cycle** with the chain of paths named (A → B → A,
  a property reading itself, and cycles through effects). The same check runs in the
  whole-project validation, so no project holding a cycle or a dangling binding can be stored. A
  chain of more than 32 linked properties is refused.
- **Deleting a referenced clip bakes** every live binding to it in the same undo step. When the
  source property is not itself linked, the bake is exact: its keys are copied and retimed into
  the consumer's clip time (source key time + source start + delay − consumer start), a key is
  inserted at each edge of the source's span and the keys outside are dropped, so holding past
  the ends equals the clamped read (`insertKey` splits exactly). When the source is itself an
  expression, the bake samples it at every frame of the consumer's span as linear keys, exact at
  frame times only.
- **Split** follows decision 0042's rule, with the consumer's split point moved by the delay:
  a consumer reading a split source across `c` is split at `c + delay`.
- **Paste, duplicate and template instantiation** remap bindings through `remapReferences`
  (decision 0042): bindings inside the copied set point at the copies; bindings to clips outside
  it are kept when pasting into the same sequence, and baked otherwise.
- **Helpers.** A `counter` component on text clips (`value`, keyframable and expression-ready,
  `decimals`, `prefix`, `suffix`, `grouping`) that replaces the text's content when present.
  `clip.stagger { clips, step, order }` moves the selected clips so each starts `step` after the
  previous in selection or track order; a plain move, no links. A "link to…" picker in the
  inspector writes `expr.set` with the variable named after the source.

## Consequences

Tests that prove it:

- Core: a linked property equals its source (with and without delay, clamped outside the
  source's span); `value` adds to keys; a self link, a two-clip cycle and a cycle through an
  effect parameter are refused by the command and by the project check; deleting a source keeps
  every frame's value bit for bit when the source is plain, and within the frame samples when it
  is linked; paste and duplicate keep a rig's internal links; the split property test of 0042
  includes delayed links.
- Fuzz: random `expr.set`, moves, trims, splits, deletes and pastes never store a cycle or a
  dangling binding, and undo restores the bytes. The expression fuzz tests pass in their new
  package unchanged.
- Determinism: a wiggled position gives the same frame cold as after playing from 0, in preview
  and export alike (golden frames and the determinism check).
- `pnpm bench`: 300 layers with a linked opacity each holds 60 fps at 1080p (S7.1's scenario with
  links added).

Costs: the engine receives copies of source curves, so a property read by many clips is copied
many times; sizes are small (keys), and the copies keep each run independent. A baked link to an
expression is exact only at frame times. Expressions on colours, choices and text wait for a
later slice.

## As built (S7.6)

Schema version 30 (29 on its branch, renumbered at integration); `upgrade29to30` changes nothing stored. Where the
build is more exact than the text above, or differs from it:

- **Evaluation.** A driven property keeps its key list, and in the graph the list's first key
  carries a `drive` (`packages/core/src/drive.ts`): the parsed expression and the copies of its
  sources. `valueAt` runs it, so everything that reads keys (the compositor, text, masks, effects,
  motion blur, the mix, the inspector) reads driven properties without a case of its own. Drives
  are never stored.
- **What can be driven** is asked of the component registry (`propertyOf`, `drivablePaths`), so a
  new component's keyable numbers can be driven and read with no list to add to. Whole-number
  fields cannot. A source component a clip does not hold reads as its defaults, unless it is one a
  clip can hold several of. An effect parameter is not clamped to its pack's range.
- **Stored expressions** may also hold `offset` (flicks a split or trim cut off) and `seed` (the
  clip a split came from), so `time`, `frame` and `wiggle` go on unchanged across a cut.
- **Cycles.** Besides cycles of properties, a delayed link in a loop of clips (through links,
  parents or mattes) and a delayed link of a clip to itself are refused: splitting such a clip
  would need endless splits. Beside the 32-link chain there is a limit of 256 reads for one
  property, since a source read twice is copied twice.
- **Splits** are exact for delays of whole frames, which is all the editor writes. With a delay off
  the frame grid, a reader's last moment can read up to one frame past its source's cut.
- **Settling.** A command run inside another leaves references alone; the outermost one settles
  them once, so a paste over several tracks never bakes a link whose source lands a step later.
- **Commands added**: `text.setCounter` (the counter's fields, or null to take it away).
  `clip.stagger` refuses magnetic tracks and overlaps on one track. `layout.align` and
  `layout.distribute` refuse a clip whose position is driven, and the viewer's handles do not drag
  a driven field: both would set an own value that is not the one seen. Freeze frames keep the
  value of the moment and drop the expression.
- **Counter**: a counting text draws in the text's base style (runs apply to words, not digits).
- **Names.** Adding a link names it after its clip ("Title 2.mp4" is `title_2`).
- **Text with a changing opacity** keeps its built scene: opacity is applied at the draw
  (`text-layouts.ts`). Found by the bench scenario of 300 linked opacities.
- `packages/packs/src/validate.ts` imports the language by path, because the editor's Vite config
  bundles that file and leaves packages named by name to Node, which cannot load them.

Not done: links across a compound clip's edge (a link reads clips of its own sequence); drawing links between clips on the timeline; colours, choices and text, as above.

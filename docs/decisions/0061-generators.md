# 0061. Generators

- Status: Accepted (by the lead session on the owner's behalf while the owner was away, 2026-12-13)
- Date: 2026-12-13
- Slice: S12.1 (post-1.0 plan, phase 4, M12 Templates and kits)

## Context

Titles and kits need backgrounds and textures that are not files: a gradient, paper, film grain,
moving light. What was open: what a made picture is in the project and the engine, and how its
parameters are edited.

## Decision

**A generator is a pack item type** (`generator`), an effect without a source picture: the same
passes, targets, parameters and shaped uniforms, the same host declarations less `u_source`, and
the same runtime. It draws the whole frame from its parameters, `u_time` and `u_seed`, so it is a
pure function of time like every effect. A shader that reads a source picture is refused by the
validator. The format is in `docs/packs/format.md`.

**A generator clip is a sourceless clip on a video track** holding exactly one `generator`
component: the item and its version, the seed, the parameter values and their keyframes and
expressions. The component is shaped like an effect's and has the clip's own id, so the commands
that reach an effect by its id reach it too (`effect.set`, `effect.update`, the keyframe and
expression commands, keyframes from a sound); there is no second set. What makes no sense for the
one thing a clip is (removing it, moving it in the stack, turning it off) is refused. New are
`generator.add` and `generator.seed`. Project schema version 32 (`upgrade31to32`) changes nothing
stored.

- The **seed is stored**, not derived from the clip's id: a split keeps the same picture on both
  halves, and "Another variation" is one undo step to the next seed.
- A clip made of nothing has no start to go before, so like a sticker it cannot be trimmed to
  before its first frame. Its own time runs faster or slower with the clip's speed. It has no
  transitions or freeze frames.
- It takes effects, masks, blending, a place in compounds and everything else a picture takes.

**In the engine** a generator is a made layer, beside stickers: the item runs into the layer's own
target at the frame's size, and from there the clip is drawn like a decoded picture. A still
generator is drawn once and kept until its values, time or size change. An item that is missing,
does not compile or does not match its pinned hash draws nothing, as an effect passes through.

**Pinning, portability and updates** are those of every item: a pack that is not built in is
pinned with its content hash and copied into the project folder.

**`builtin.generators` 1.0.0**: Solid, Gradient (linear, radial, angular), Noise, Paper, Film and
Light rays, from published methods (value noise, fractal sums, integer hashes).

**Interface**: a Generators tab in the library; a click or "+" adds five seconds at the playhead,
selected, in one undo step, on the top free video track that is not the main one, else a new one. A
Generator tab in the inspector holds the parameters, keyed as everywhere. Pack Studio draws a
generator on its sample view only.

## What was checked

- All six generators: golden frames in eleven variants within 1 step of a CPU version, on the GPU
  and SwiftShader (the angular gradient's hard seam differs on 0.09% of pixels); frame 12 drawn cold
  equals frame 12 after frames 0 to 11.

## Not done

Generators cannot be dragged from the library and have no hover preview over the timeline's
picture. The benchmark's project builder (`apps/spike/src/project-load.ts`) does not build them.

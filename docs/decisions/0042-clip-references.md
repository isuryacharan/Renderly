# 0042. Clip references: parents, nulls and track mattes over clip lifetimes

- Status: Accepted (owner, 2026-12-11)
- Date: 2026-12-10
- Slices: S7.3 (parenting and nulls) and S7.5 (track mattes and several masks), post-1.0 plan,
  phase 2, M7 Nesting and rigging

## Context

Until M7 a clip depends on no other clip, except through link groups (`link`), which only make
edits travel together. S7.3 and S7.5 add clips that read other clips:

- a **child** draws through its **parent's** placement (`transform.parent`);
- a clip with a **matte** multiplies its alpha by another clip's picture (`matte.source`).

Property links (decision 0044) are the third kind of reference and follow the same rules.

Clips live for a span of timeline time, and editing moves, trims, splits, deletes and copies
them. The plan asks what happens when the two clips of a reference do not cover the same time,
when the referenced clip goes away, and what a split does. Two rules from the rest of the app
bind the answer: a stored project never holds a dangling reference or a cycle (the store
validates the whole project after every command and refuses a command that breaks it), and a
split must not change the picture (`clip.split` already splits keys exactly, decision 0034).

## Options

**What a reference names.**

- *A track* ("the clip on track V3 at this time"). It survives every edit without bookkeeping,
  but a parent or matte then changes silently when another clip is dropped on that track, and a
  matte track would hide every clip on it, used or not.
- *A clip id.* Precise, matches how effects name their clip, and works with S11.3's AI mattes
  (a clip's person mask). Edits must keep ids pointing at the right clip; this record says how.

**A parent that does not cover the child's time.**

- *The child loses its parent there.* The child jumps at the parent's edge.
- *The parent at its nearest covered time (clamped).* The child stays where the parent left it.

**A split of a referenced clip.** The right half gets a new id (derived from the old one and
the cut, `deriveId`). Referrers that keep the left half's id follow a clip that has ended.

- *Repoint only referrers that start after the cut* (the plan's first wording). A referrer
  straddling the cut keeps the left half, so after the cut a child freezes at the clamped
  placement and a matte turns empty: the split changes the picture.
- *Also split straddling referrers at the cut*, as linked partners are split together. The left
  half keeps the reference, the right half points at the right half. The picture is unchanged.

**Deleting a referenced clip.**

- *Refuse while it is referenced,* as `media.remove` refuses media in use. Safe but tiresome for
  a null rig.
- *Remove the reference in the same undo step,* keeping the referrer's place where that can be
  done exactly.

## Decision

### Shape

- `transform.parent?: Id`: a clip in the same sequence. Parents and children may be video,
  sticker, text, compound, null and camera clips (decision 0043); adjustment layers and caption
  clips are neither. Only placement is inherited (position, scale, rotation, anchor, flip through
  the parent's matrix), never opacity, effects, visibility or enabled state: a disabled parent, or
  one on a hidden track, still places its children.
- **Nulls**: a sourceless clip on an effect track with a `null` component (no fields) beside its
  transform. It draws nothing, grades nothing, runs no effects (other picture components are
  refused on it) and shows a handle in the viewer. Effect tracks already hold sourceless clips,
  so a null takes no room from footage.
- `matte` component: `source: Id` (a picture clip in the same sequence), `channel: "alpha" |
  "luma"`, `invert: boolean`. A clip that is any clip's matte source is never composited itself,
  over its whole span. It renders into a target of its own (from S7.1's pool, in frame space, at
  the output's resolution), like an intermediate.
- **Several masks**: `mask` components get an `id` (unique on the clip, as effects have) and a
  `mode` (`add`, `subtract`, `intersect`; the first mask's mode is ignored). Coverage starts at 0
  and each mask combines in order: add `max`, subtract `c × (1 − m)`, intersect `min`. Stage
  order: source, key, grade, effects, masks × matte, opacity, blend.
- One schema version for S7.3 (parent, null: version 27, `upgrade26to27` changes nothing stored)
  and one for S7.5 (matte, mask ids: version 28, `upgrade27to28`), numbered after S8.2's 26 at
  integration. S7.5's upgrade gives each existing mask an id derived from its clip's and
  `mode: "add"`, which keeps every fixture's picture (one mask "add" over 0 is that mask).
- The whole-project check refuses: a reference to a clip that does not exist or is in another
  sequence; a cycle in the parent graph or in the matte graph; a parent chain deeper than 16; a
  matte chain deeper than 4. The two graphs are separate: a placement never depends on a picture,
  so a clip may be the matte of its own parent.

### Time

- **Parents are evaluated at clamped time.** The child's matrix at timeline time `t` is
  `P(clamp(t, parent.start, parent.end − one frame)) · L(t)`, where `P` is the parent's own
  world matrix (its parent chain, recursively) and `L` the child's own `layerMatrix`. Before the
  parent starts the child sees the parent's first placement, after it ends its last. Motion blur
  samples the whole chain at each sample time. Cameras apply after the whole chain (decision
  0043); a compound's outer placement is the chain's next link (decision 0041).
- **A matte reads its source at the same time.** At `t` the matte is the source's picture at
  `t`, drawn through the source's own chain, key, grade, effects and masks (not its opacity or
  blend). Where the source does not cover `t`, the matte is empty: alpha and luma 0, so the clip
  is hidden there (shown, when inverted).
- **A missing matte means unmatted.** "Missing" is a source that exists but cannot be drawn now:
  offline or unavailable media, a pack not installed, a font not yet loaded, or a target refused
  by the memory ceiling. The clip draws as if it had no matte, as a missing pack effect passes
  through (decision 0003), and the renderer reports it once. A reference that does not resolve
  cannot be stored.

### Edits

The same rules hold for every reference kind: parent, matte source and link source (0044).

- **Move, trim, speed, track changes**: references are by id and do not change. A trimmed parent
  clamps sooner; a trimmed matte source empties sooner.
- **Split of a referenced clip** at cut `c` (left keeps the id, right gets the derived id):
  referrers that end at or before `c` keep the left half; referrers that start at or after `c`
  point at the right half; referrers that straddle `c` are split at `c` too, the left half
  keeping the left and the right half pointing at the right. (For a link with delay `d` the
  referrer's split falls at `c + d`, decision 0044.) Splitting a referrer that is itself
  referenced cascades by the same rule; the chain limits bound it. A half of a matte source that
  no clip reads as its matte any more is disabled (`enabled: false`) in the same undo step, so it
  is not drawn where the whole source was hidden (owner, 2026-12-11). The picture at every frame
  is unchanged.
- **Split of a referrer**: both halves keep the reference.
- **Delete of a referenced clip** (`clip.delete`, ripple delete, `track.remove`,
  `media.remove withClips`), in the same undo step:
  - children are reparented to the deleted clip's own parent (or none). When the deleted clip
    has no placement keys, the child has none, and the composed placement has no skew, the child
    keeps its place: its own values become the deleted clip's static matrix times its own,
    decomposed. Otherwise the child keeps its own values. The editor says how many clips lost
    their parent.
  - matte users lose their `matte` component (unmatted).
  - link consumers bake the link (decision 0044).
- **Copy, paste, duplicate** (and template instantiation in M12) go through one pure function in
  core, `remapReferences(clips, ids, sequence)`: references to clips inside the copied set take
  the copies' new ids; references to clips outside it are kept when pasting into the same
  sequence and the clip still exists, and are otherwise removed by the delete rules above (parent
  dropped keeping own values, matte removed, link baked). The clipboard calls it before
  `clip.paste`, which stays a command over finished clips.
- **Commands**: `transform.parent { clips, parent | null, keepPlace }`. With `keepPlace` the
  children's own values are solved so their placement at the playhead does not change
  (`P⁻¹ · W`, decomposed); refused, with the reason, when a child has placement keys or the
  result needs a skew. Cycles and depth past 16 are refused with the chain named. `null.add`
  (a null at the playhead on the top free effect track, one undo step). `matte.set { clip,
  source | null, channel, invert }`, refusing cycles and depth past 4. `mask.add`, `mask.remove`
  and `mask.move` by id; `component.setMany` takes a mask id as it takes an effect id.

## Consequences

Tests that prove it:

- Golden frames: a three-deep parent chain (turned, scaled per axis, flipped) against the CPU
  reference; a child outliving its parent shows the clamped placement; alpha, luma and inverted
  mattes; a matte source outside its span hides the clip; an offline matte source leaves it
  unmatted; add, subtract and intersect masks with a matte. Every existing golden frame unchanged
  after the mask upgrade.
- Core property tests: splitting any clip of a random rig (parents, mattes, links) at any frame
  leaves every frame's evaluated layers equal; a fuzz run of moves, trims, splits, deletes,
  pastes and parent, matte and link changes never stores a cycle, a dangling reference or a chain
  past its limit, and undo restores the bytes; `remapReferences` keeps a copied rig's internal
  references and drops outside ones by the rules above; `keepPlace` keeps the placement within
  1e-6 px.
- Interface: parenting from the inspector and the null's handle are one undo step each.

Costs: a split can now split clips the person did not select (straddling children and matte
users). That keeps the picture, and the editor selects the new halves so the change is visible.
A deleted parent with keys leaves its children where their own values put them; baking an
animated parent into its children would need keys at every frame and is not done.

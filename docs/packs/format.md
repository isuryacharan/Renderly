# Pack format, version 1

A **pack** is a versioned folder of items that extend Renderly: effects, transitions and filters
in this version of the format. The packs that ship with the app use the same format under the
reserved `builtin.` namespace.

This page is the reference for pack authors and for the tools that read packs. The rules here are
the rules the validator (`packages/packs`) checks; the app, the command-line tool and the
registry's CI all run that same validator, so a pack that passes one passes them all. To start
writing a pack, read the [authoring guide](authoring.md) first.

- [Layout](#layout)
- [pack.json](#packjson)
- [Items](#items) — [effect](#effects), [transition](#transitions), [filter](#filters)
- [Parameters](#parameters)
- [Uniform expressions](#uniform-expressions)
- [Shaders](#shaders) — [host inputs](#host-inputs), [the prelude](#the-prelude)
- [Passes and render targets](#passes-and-render-targets)
- [Validation and loading](#validation-and-loading)
- [Versions and licences](#versions-and-licences)

Three complete example packs, one per item type, are in [`examples/`](examples/). The validator's
tests load each of them from a folder, from files in memory and from a zip archive, and accept
them with no warnings.

JSON Schemas of the four file kinds are generated into [`schema/`](schema/) (`pack.v1`,
`effect.v1`, `transition.v1`, `filter.v1`). They help editors complete fields. They cannot express
every rule (for example "a pass may only read a target an earlier pass wrote"), so always run the
validator as well.

## Layout

```
retro-vhs/                     the pack's root folder (or the root of a .zip)
  pack.json                    the manifest
  effects/retro-vhs/
    effect.json                an item file
    bleed.frag                 shaders, LUTs and images sit next to the item that uses them
    vhs.frag
```

- Paths in a pack are relative, use forward slashes, and are **case-sensitive** (a pack made on a
  machine that ignores case must still name its files exactly).
- Paths inside an item file are relative to that item file's folder. A path may use `..` but may
  never leave the pack.
- Files and folders whose names start with `.` (`.git`, `.DS_Store`) are ignored.
- URLs are not allowed where a file is expected. Packs never fetch anything.

## pack.json

```json
{
  "format": "renderly-pack",
  "formatVersion": 1,
  "id": "example.retro-vhs",
  "version": "1.0.0",
  "name": "Retro VHS",
  "description": "A worn tape look: colour that bleeds sideways, tracking wobble and line noise.",
  "author": { "name": "Renderly contributors" },
  "license": "Apache-2.0",
  "requires": { "renderly": ">=1.0", "inputs": [] },
  "items": [{ "type": "effect", "path": "effects/retro-vhs/effect.json" }]
}
```

| Field | Required | Meaning |
|---|---|---|
| `format` | yes | Always `"renderly-pack"`. |
| `formatVersion` | yes | Always `1` for this format. |
| `id` | yes | Reverse-dotted lowercase words: `community.vhs`, `studio-name.film-looks`. At most 64 characters. `builtin.*` is reserved for the app. |
| `version` | yes | `MAJOR.MINOR.PATCH`, such as `"1.0.0"`. No pre-release or build part. |
| `name` | yes | Shown in the store and library. 1 to 60 characters. |
| `description` | no | Up to 500 characters. |
| `author` | yes | `{ "name": "…", "url": "https://…" }`; `url` is optional and must be `https://`. |
| `license` | yes | An SPDX identifier from the allow-list (see [licences](#versions-and-licences)). |
| `attribution` | with CC-BY-4.0 | The credit line shown in the app's Attributions panel. |
| `homepage` | no | An `https://` address. |
| `requires.renderly` | no | Versions of Renderly the pack works with, such as `">=1.0"` (see [versions](#versions-and-licences)). |
| `requires.inputs` | no | Every AI input any item reads (`personMask`, `depth`, `face`, `pose`). |
| `items` | yes | 1 to 500 entries of `{ "type", "path": "….json" }`; `type` is one of `effect`, `transition`, `filter`, `animation`, `curve`, `sticker`, `adjustment`, `textAnimation`, `captionStyle`, `generator`. |

Unknown fields are errors in every file of the format, so a misspelt field never goes unnoticed.

## Items

Every item file has these fields:

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Lowercase words joined by dashes, unique within the pack. The app refers to an item as `packId/itemId@version`. |
| `name` | yes | 1 to 60 characters. |
| `description` | no | Up to 500 characters. |
| `category` | no | A lowercase slug for the library: `retro`, `glitch`, `light`, `wipe`, `cinematic` and so on. |
| `tags` | no | Up to 16 slugs, for search. |
| `preview` | no | A short looping `.webm` or `.mp4` of the item. `renderly-pack preview` renders one ([authoring guide](authoring.md#the-command-line-tool)). |
| `thumbnail` | no | A `.png`, `.jpg` or `.webp` still. |
| `license` | no | Overrides the pack's licence for this item. |
| `attribution` | with CC-BY-4.0 | Credit line for this item. |

Effects, transitions and generators are **shader items**. They also have:

| Field | Required | Meaning |
|---|---|---|
| `shader` | yes | Always `"glsl300es"`: fragment shaders in GLSL ES 3.00. |
| `params` | no | Up to 32 [parameters](#parameters). |
| `uniforms` | no | Shaped uniforms: a name such as `u_bleed` to an [expression](#uniform-expressions). |
| `targets` | no | Up to 8 named [render targets](#passes-and-render-targets). |
| `passes` | yes | 1 to 16 fragment passes, run in order. |
| `inputs` | no | AI inputs the item reads. Each must also be in `requires.inputs`. |
| `bloom` | no | Bloom over the result, 0 to 1, or an expression for it. |

### Effects

An effect is shader passes over a clip's picture (or, on an adjustment layer, over everything
below it). It reads the picture as `source`.

`slot` places the effect in a clip's stack, which is always applied in this order:
source → `filter` → `adjust` → `grade` (curves, HSL, wheels) → `stylize` → mask → blend. The
default is `stylize`. Stylize effects keep the order the user adds them in; the other slots fix
the order so that adding things in a different order never changes the picture unexpectedly.

How the app runs them ([decision record 0003](../decisions/0003-pack-runtime.md)): the app's own
colour tools (`builtin.color`: a clip's LUT and adjust values) fill the filter and adjust slots and
always come first, after the chroma key; pack effects follow in slot order, then the clip's mask,
opacity and blend mode. An effect sees the clip as it sits in the frame, at the output's size (so
`source` is transparent where the clip is not, and the result may reach past the clip's edges);
the crop applies before it, the mask after. `u_time` and `u_frame` step by whole frames of the
sequence, so every frame is the same in preview and export.

**Worked example: Retro VHS** ([`examples/retro-vhs/`](examples/retro-vhs/)). The first pass blurs
the picture sideways into a half-size target; the second takes brightness from the sharp picture
and colour from the blurred one, then adds wobble, line noise and a tint.

```json
{
  "id": "retro-vhs",
  "name": "Retro VHS",
  "description": "Colour bleeds sideways, the picture wobbles and lines of noise roll past.",
  "category": "retro",
  "tags": ["vhs", "tape", "noise"],
  "slot": "stylize",
  "shader": "glsl300es",
  "params": [
    { "key": "intensity", "type": "range", "min": 0, "max": 1, "default": 0.6 },
    {
      "key": "tracking",
      "type": "range",
      "min": 0,
      "max": 1,
      "default": 0.3,
      "label": "Tracking noise",
      "labels": { "de": "Spurrauschen" }
    },
    { "key": "tint", "type": "color", "default": "#ffe8d6" }
  ],
  "uniforms": {
    "u_bleed": "mix(1.0, 6.0, pow(intensity, 0.5))",
    "u_wobble": "tracking * 0.006"
  },
  "targets": [{ "name": "blur", "scale": 0.5 }],
  "passes": [
    { "frag": "bleed.frag", "inputs": ["source"], "target": "blur" },
    { "frag": "vhs.frag", "inputs": ["source", "blur"], "target": "out" }
  ]
}
```

- `intensity` is a vocabulary key, so its label ("Intensity") comes translated from the app.
  `tracking` is a custom key, so it brings its own label, with a German translation.
- The slider stores `intensity` from 0 to 1; the shader receives `u_bleed`, shaped from it by an
  expression. Stored values are always what the control shows.
- Each parameter also reaches the shader directly as `p_<key>`: `p_intensity`, `p_tracking`,
  `p_tint`.

`bleed.frag`:

```glsl
// Pass 1: a sideways blur of the picture into the half-size "blur" target.
// u_bleed (from the uniforms) is how many pixels apart the blur's taps are.
void main() {
  vec2 dir = vec2(u_bleed / u_resolution.x, 0.0);
  o_color = rl_blur9(u_source, v_uv, dir);
}
```

`vhs.frag`:

```glsl
void main() {
  float band = smoothstep(0.08, 0.0, abs(fract(v_uv.y * 0.5 + u_time * 0.1) - 0.5));
  float shift = (rl_noise(vec2(v_uv.y * 90.0, u_time * 20.0)) - 0.5) * u_wobble + band * 2.0 * u_wobble;
  vec2 uv = v_uv + vec2(shift, 0.0);

  vec4 sharp = rl_unpremultiply(texture(u_source, uv));
  vec4 soft = rl_unpremultiply(texture(t_blur, uv));
  vec3 luma = rl_rgbToYcbcr(sharp.rgb);
  vec3 chroma = rl_rgbToYcbcr(soft.rgb);
  vec3 ycc = vec3(luma.x, mix(luma.yz, chroma.yz * 1.2, p_intensity));
  vec3 rgb = rl_ycbcrToRgb(ycc);

  rgb += (rl_random(ivec2(gl_FragCoord.xy)) - 0.5) * 0.08 * p_intensity;
  rgb *= 1.0 - 0.06 * p_intensity * (0.5 + 0.5 * sin(gl_FragCoord.y * 1.5));
  rgb *= mix(vec3(1.0), p_tint.rgb, p_intensity);

  o_color = rl_premultiply(vec4(clamp(rgb, 0.0, 1.0), sharp.a));
}
```

Everything moves with `u_time` and `u_frame`, and the noise comes from the prelude's seeded
random, so any frame renders the same every time, in preview and in export.

### Transitions

A transition is shader passes over two pictures, `from` (the outgoing clip) and `to` (the
incoming clip), and a progress value. Extra fields:

| Field | Required | Meaning |
|---|---|---|
| `defaultDuration` | yes | Seconds, 0.05 to 10. The app turns it into whole frames of the sequence. |
| `overlap` | yes | `true`: the two clips overlap for the length of the transition. `false`: the transition sits on the cut and uses the clips' handles. |
| `easing` | no | How progress runs: `"linear"` (default), `"easeIn"`, `"easeOut"`, `"easeInOut"`, or a cubic Bézier `[x1, y1, x2, y2]` with x1 and x2 from 0 to 1. `u_progress` is the eased value. |

A transition **must render exactly the outgoing picture at progress 0 and exactly the incoming
picture at progress 1**. The registry's CI and Pack Studio check this frame by frame.

**Worked example: Soft Wipe** ([`examples/soft-wipe/`](examples/soft-wipe/)):

```json
{
  "id": "soft-wipe",
  "name": "Soft Wipe",
  "description": "The incoming clip sweeps in behind a soft edge, at any angle.",
  "category": "wipe",
  "shader": "glsl300es",
  "defaultDuration": 0.8,
  "overlap": true,
  "easing": "easeInOut",
  "params": [
    { "key": "angle", "type": "angle", "default": 0, "min": -180, "max": 180 },
    { "key": "softness", "type": "range", "min": 0, "max": 1, "default": 0.25 }
  ],
  "uniforms": { "u_soft": "mix(0.002, 0.5, softness)" },
  "passes": [{ "frag": "wipe.frag", "inputs": ["from", "to"], "target": "out" }]
}
```

`wipe.frag`:

```glsl
// A straight edge crosses the frame along p_angle (radians here; degrees in the inspector).
// At progress 0 the result is exactly the outgoing clip and at 1 exactly the incoming one.
void main() {
  vec2 dir = vec2(cos(p_angle), -sin(p_angle));
  vec2 p = (v_uv - 0.5) * vec2(rl_aspect(), 1.0);
  float extent = 0.5 * (abs(dir.x) * rl_aspect() + abs(dir.y));
  float d = dot(p, dir) / extent;                       // -1 to 1 across the frame
  float edge = mix(-1.0 - 2.0 * u_soft, 1.0 + 2.0 * u_soft, u_progress);
  float w = 1.0 - smoothstep(edge - u_soft, edge + u_soft, d);
  if (u_progress <= 0.0) w = 0.0;
  if (u_progress >= 1.0) w = 1.0;
  o_color = mix(texture(u_from, v_uv), texture(u_to, v_uv), w);
}
```

The edge starts and ends beyond the frame, and the last two lines make the end points exact
whatever the arithmetic does in between.

### Filters

A filter is a 3D LUT with an intensity. It has no shader and no parameters; the app gives every
filter an `intensity` control.

| Field | Required | Meaning |
|---|---|---|
| `lut` | yes | A `.cube` file, or a `.png` laid out as `lutLayout` says. |
| `lutLayout` | for PNG | `"hald"`: a Hald image, square, level³ pixels on a side (level 2 to 8, so 8×8 up to 512×512). `"strip"`: n tiles of n×n in a row, n² wide and n high (n from 2 to 65). |
| `intensity` | no | Where a new use of the filter starts, 0 to 1 (default 1). |

`.cube` files must be 3D (`LUT_3D_SIZE` from 2 to 65), with the domain 0 to 1 (`DOMAIN_MIN 0 0 0`
and `DOMAIN_MAX 1 1 1`, or no domain lines), and exactly size³ rows of three numbers, red
changing fastest. 1D LUTs and shaper input ranges are refused with a reason. The LUT maps display
values to display values, like the app's own LUT tool.

**Worked example: Teal and Orange** ([`examples/teal-orange/`](examples/teal-orange/)):

```json
{
  "id": "teal-orange",
  "name": "Teal and Orange",
  "description": "Shadows lean teal, skin and highlights lean warm.",
  "category": "cinematic",
  "lut": "teal-orange.cube",
  "intensity": 0.8
}
```

```
TITLE "Teal and Orange (example)"
LUT_3D_SIZE 9
DOMAIN_MIN 0 0 0
DOMAIN_MAX 1 1 1
0.000000 0.020000 0.060000
0.077665 0.018958 0.056811
…                                   (729 rows in all)
```

The example LUT is made by `packages/packs/scripts/make-example-lut.mjs` from its own simple
formula, and its pack is CC0, so it can be copied freely.

### Animation presets

Item type `animation`. Keyframes for a clip's transform that become ordinary keys when the
preset is applied (one undo step), so the person can edit them afterwards. Values are relative to
how the clip is set, so one preset suits any clip.

| Field | Required | Meaning |
|---|---|---|
| `kind` | yes | `"in"`: runs over the clip's first `duration` seconds. `"out"`: over its last. `"combo"`: over the whole clip. |
| `duration` | no | Seconds, 0.05 to 10, for `in` and `out` (default 0.5); the clip's length when the clip is shorter. Not allowed on `combo`. |
| `keys` | yes | At least one of `opacity`, `scale`, `position`, `rotation`, each a list of 1 to 64 keys. |

A key is `{ "t": 0..1, "v": value, "ease": easing }`. `t` is a share of the preset's span and
must increase from key to key; keys land on whole frames of the sequence. `ease` shapes the move
to the next key: `"linear"` (default), `"easeIn"`, `"easeOut"`, `"easeInOut"`, a cubic Bézier
`[x1, y1, x2, y2]` with x from 0 to 1 (y may overshoot), or `"hold"`.

| Property | Value | Applied as |
|---|---|---|
| `opacity` | 0 to 1 | multiplies the clip's opacity |
| `scale` | a factor, or `[x, y]` factors, 0.001 to 100 | multiplies the clip's scale |
| `position` | `[x, y]`, a share of the frame (x right, y down) | is added to the clip's position |
| `rotation` | degrees clockwise | is added to the clip's rotation |

The clip's own value is read where the preset meets the rest of the clip (at the end of an `in`
span, at the start of an `out` or `combo` span), from its keys if it has some. Keys the clip
already had for the same property inside the span are replaced; the rest stay, so an `in` and an
`out` preset combine. The validator warns when an `in` preset does not end, or an `out` preset
does not start, at the neutral value (opacity 1, scale 1, position `[0, 0]`, rotation 0).

```json
{
  "id": "pop-in",
  "name": "Pop in",
  "kind": "in",
  "duration": 0.5,
  "keys": {
    "scale": [{ "t": 0, "v": 0.2, "ease": [0.34, 1.56, 0.64, 1] }, { "t": 1, "v": 1 }],
    "opacity": [{ "t": 0, "v": 0, "ease": "easeOut" }, { "t": 0.4, "v": 1 }, { "t": 1, "v": 1 }]
  }
}
```

### Curve presets

Item type `curve`, for the clip speed editor and the keyframe easing menu.

| Field | Required | Meaning |
|---|---|---|
| `kind` | yes | `"speed"` or `"easing"`. |
| `points` | for `speed` | 2 to 32 points `{ "x": 0..1, "v": 0.1..10 }` over the clip's source, the first at x 0 and the last at x 1, x increasing by at least 0.000001. Between points the speed changes log-linearly, as in the speed editor. |
| `bezier` | for `easing` | `[x1, y1, x2, y2]`, x from 0 to 1, y from -2 to 3. Applied to the span after a keyframe. |

A speed curve has no `bezier` and an easing has no `points`.

### Stickers

Item type `sticker`: a picture with transparency that the person places on a video track as a
sticker clip. Every frame is a function of the sticker's own time (which runs from the clip's
`in`, like footage), so preview and export agree.

| Field | Required | Meaning |
|---|---|---|
| `kind` | yes | `"image"` (a still), `"animated"` (an animated picture) or `"lottie"`. |
| `file` | yes | `image`: `.png`, `.jpg` or `.webp`. `animated`: an animated `.png` (APNG), `.gif` or animated `.webp`. `lottie`: a `.json` Lottie file in the subset below. At most 8 MB. |
| `duration` | no | Seconds a new sticker clip lasts, 0.05 to 600 (default 3). |
| `loop` | no | Animated pictures and Lottie files loop (default `true`); `false` holds the last frame. |

The validator checks the file's first bytes against its name (a PNG named `.webp` is refused), and
that an `animated` PNG has an animation chunk. Animated pictures are decoded once, every frame,
when the sticker is first used; a frame without a duration lasts 0.1 s. Alpha video is not a
sticker kind in format version 1 (see `docs/decisions/0009-item-types.md`).

#### Lottie subset

Renderly draws Lottie files with its own code, so only this subset is accepted; anything else is
refused with the JSON path of the first unsupported part.

- Top level: `v`, `fr` (1 to 120), `ip`, `op` (after `ip`), `w` and `h` (1 to 4096 pixels),
  `layers`. No `assets` (precompositions, images), `fonts` or `chars`; not 3D (`ddd`).
- Layers: shape layers (`ty` 4) and null layers (`ty` 3), with `ind`, `parent`, `ip`, `op`, `st`
  and a transform `ks`. Not allowed: masks, track mattes, layer effects, time remapping, time
  stretch (`sr` other than 1), auto-orient, 3D. At most 200 layers.
- Transforms: anchor `a`, position `p` (also split into `x` and `y`), scale `s`, rotation `r`,
  opacity `o`. No skew, no 3D rotation.
- Shapes: groups `gr` (with a `tr` transform), rectangles `rc` (with rounded corners `r`),
  ellipses `el`, paths `sh`, solid fills `fl` (non-zero or even-odd), strokes `st` (width, caps,
  joins, miter limit; not dashed). Not allowed: gradients, trim paths, repeaters, stars and
  polygons, merge paths and the other modifiers. A fill or stroke paints every path listed
  before it in its group (nested groups' too); items listed first are on top.
- Any property may be keyframed, with cubic Bézier easing (`o` and `i` handles; the first
  dimension's handle is used for every dimension) and hold keys (`h: 1`). Moving positions go
  in straight lines: spatial tangents are ignored.

The frame shown `t` seconds into a sticker is `ip + (t × fr mod (op − ip))`, or held on the last
frame when it does not loop.

### Adjustment presets

Item type `adjustment`: values for the basic colour tools.

| Field | Required | Meaning |
|---|---|---|
| `values` | yes | At least one of `temperature`, `tint`, `exposure`, `contrast`, `highlights`, `shadows`, `whites`, `blacks`, `saturation`, `vibrance`, `vignette` (each -1 to 1) and `sharpen`, `fade`, `grain` (each 0 to 1). |

Applying one sets every colour field of the clips at once (fields left out to 0) as one undo step.

### Text animations

Item type `textAnimation`: how a text clip's letters, words or lines come in, go out or move in a
loop. A text clip has three slots, `in`, `out` and `loop`; each holds either animators written
into the project or a pinned text animation item. The engine evaluates them as a pure function of
time over the laid-out glyphs, so preview and export agree and frame N is the same however it was
reached.

| Field | Required | Meaning |
|---|---|---|
| `kind` | yes | `"in"`: runs over the clip's first `duration` seconds. `"out"`: over its last. `"loop"`: repeats every `duration` seconds over the whole clip. |
| `duration` | no | Seconds, 0.05 to 30 (default 0.5 for `in` and `out`, 1 for `loop`). The person can change it per clip. When `in` and `out` together are longer than the clip, both shrink in proportion. |
| `animators` | yes | 1 to 16 animators, applied in order. |

An animator cuts the text into units and passes a range over them:

| Field | Default | Meaning |
|---|---|---|
| `unit` | `"character"` | `"character"` (a grapheme cluster), `"word"`, `"line"` or `"all"` (the whole text as one unit). |
| `order` | `"forward"` | The order the range reaches the units in: `"forward"` (reading order, so right to left in Hebrew or Arabic), `"backward"`, `"center"` (middle first), `"edges"` (both ends first) or `"random"`. |
| `seed` | `0` | A whole number that shuffles a `"random"` order. The same seed always gives the same order. |
| `start`, `end` | `0`, `1` | The share of the slot's time the range takes to pass the units; `start` must be before `end`. |
| `spread` | `0` | 0: every unit animates together. 1: one unit after another. Between: they overlap. |
| `properties` | | At least one property (below), each a list of 1 to 64 keys over the unit's own progress. |

Keys are written like an animation preset's: `{ "t": 0..1, "v": value, "ease": easing }`, with
`t` the share of the unit's own progress. Times may repeat (a jump) but not go back.

| Property | Value | Applied as |
|---|---|---|
| `position` | `[x, y]` in em (x right, y down) | moves the unit |
| `scale` | a factor, or `[x, y]` factors, 0 to 100 | scales the unit about its centre |
| `rotation` | degrees clockwise | turns the unit about its centre |
| `opacity` | 0 to 1 | multiplies the unit's opacity |
| `fill`, `stroke`, `shadow`, `box` | `"#rrggbb"` or `"#rrggbbaa"` | mixes the colour over the style's, by its alpha (`00` leaves the style as it is) |
| `blur` | 0 to 10 em | blurs the unit |

Several animators on one unit combine: moves, scales and turns compose, opacities multiply, blurs
add and colours are mixed over one another in order. The validator warns when an `in` animation
does not end, or an `out` animation does not start, as the text was set (position `[0, 0]`,
scale 1, rotation 0, opacity 1, blur 0, colours of alpha `00`), when a `loop` property does not
end where it starts, and about a seed on an order that is not random.

```json
{
  "id": "rise",
  "name": "Rise",
  "kind": "in",
  "duration": 0.8,
  "animators": [
    {
      "unit": "character",
      "spread": 0.7,
      "properties": {
        "opacity": [{ "t": 0, "v": 0, "ease": "easeOut" }, { "t": 1, "v": 1 }],
        "position": [{ "t": 0, "v": [0, 0.4], "ease": [0.34, 1.56, 0.64, 1] }, { "t": 1, "v": [0, 0] }]
      }
    }
  ]
}
```

**Examples.** The app's own `builtin.text` (`packs/builtin/text/text-animations/`) has 20 text
animations to read and copy: fade, slide, pop, blur, bounce and wave as `in`, `out` and `loop`,
and typewriter as `in` and `out` (a typewriter has no loop). Each file is one item; for instance
`typewriter-in.json` shows one character after another with `"spread": 1`, `wave-loop.json` a
`loop` whose properties end where they start, and `slide-in.json` lines sliding in one after
another with an eased position and opacity. `packages/cli/templates/textAnimation/` is the smallest valid pack of this type.

### Caption styles

Item type `captionStyle`: how a caption clip's pages are drawn. A caption clip holds words with
times; at any moment its page on screen is laid out and drawn as text, styled by the clip's
caption style. Everything is a pure function of time and the word timing, so preview and export
agree.

| Field | Default | Meaning |
|---|---|---|
| `base` | the default caption style | A text style patch over the default caption text style: Geist weight 600, 64 units, white, a 5-unit black outline outside the letters and a soft shadow, centred. |
| `emphasis` | none | A style patch over the base for words marked as emphasised. Same fields as `base` without `lineSpacing` and `align`, which shape whole lines. |
| `words` | none | 0 to 16 animators bound to word timing (below). |
| `pageIn`, `pageOut` | none | Text animators over the first (`pageIn`) or last (`pageOut`) `duration` seconds of each page. |
| `placement` | lower centre | Where the block sits in the frame (below). |
| `show` | `"page"` | `"page"` shows the whole page; `"word"` shows only the word being spoken. |

A style patch has any of these fields; objects merge field by field over the style below them,
lists replace. Lengths are style units, 1/1080 of the frame's shorter side (pixels at 1080p).
Colours are lowercase `"#rrggbb"` or `"#rrggbbaa"`.

| Field | Value |
|---|---|
| `font` | `{ "family", "weight" (1 to 1000), "italic", "axes": { "wdth": 100, … } }` |
| `size` | Font size, 0 to 4000 (`base.size` must be more than 0) |
| `letterSpacing` | Extra space after each character, as a share of the font size, -1 to 4 |
| `lineSpacing` | Line height as a multiple of the font size, 0.25 to 8 (`base` only) |
| `align` | `"left"`, `"center"`, `"right"` or `"justify"` (`base` only) |
| `case` | `"none"`, `"upper"`, `"lower"` or `"title"` |
| `fill` | `{ "kind": "solid" \| "linear" \| "radial", "color", "stops": [{ "at", "color" }, …] (2 to 16), "angle" }` |
| `strokes` | Up to 8 of `{ "color", "width", "join": "miter" \| "round" \| "bevel", "position": "outside" \| "center" \| "inside" }`, drawn in order |
| `shadow` | `{ "enabled", "color", "offset": [x, y], "blur" }` |
| `glow` | `{ "enabled", "color", "radius", "strength" (0 to 1) }` |
| `box` | `{ "enabled", "color", "padding": [horizontal, vertical], "radius", "extent": "block" \| "line" }` |

#### Word animators

At any moment the active word is the last word of the page that has started; it stays active
through the pause before the next word. Words before it are spoken, words after it upcoming. A
word animator selects some units and runs its `properties` over each unit's progress, from 0 to 1.

| Field | Default | Meaning |
|---|---|---|
| `unit` | `"word"` | `"word"` or `"character"`. |
| `select` | `"all"` | Which words: `"all"`, `"active"`, `"spoken"`, `"upcoming"` or `"notActive"` (every word but the active one). |
| `emphasis` | `"any"` | `"only"` keeps emphasised words of the selection, `"none"` the others. |
| `drive` | `"word"` | `"word"`: progress runs over the word's own time (0 before it, 1 after it); a character takes its share of its word in reading order, so a highlight sweeps through the word. `"enter"`: progress runs over `duration` seconds from the word's start (0 before it). |
| `duration` | `0.3` | Seconds, 0.02 to 10: how long an `"enter"` drive runs. |
| `properties` | | As a text animator's `properties` (see Text animations): 1 to 64 keys per property over the unit's progress. |

#### Page animations

`pageIn` and `pageOut` each hold `duration` (seconds, 0.02 to 10) and `animators`: 1 to 16 text
animators, written exactly as a text animation's, whose slot is the page's first or last
`duration`.

#### Placement

All in fractions of the frame. The defaults keep the block inside the title-safe area (the middle
90% of the frame).

| Field | Default | Meaning |
|---|---|---|
| `anchor` | `"bottom"` | `"bottom"`, `"middle"` or `"top"`. |
| `margin` | `0.1` | Distance from that edge, as a share of the frame's height, 0 to 0.45. |
| `side` | `"center"` | `"center"`, `"left"` or `"right"`. |
| `sideMargin` | `0.1` | Distance from the left or right edge, as a share of the frame's width, 0 to 0.45. |
| `maxWidth` | `0.9` | The widest the block may be, as a share of the frame's width, 0.1 to 1; a wider block is scaled down to fit. |

The validator refuses keys that go back in time and a `base.size` of 0. It warns about a
`duration` on a word animator whose drive is not `"enter"`, a `pageIn` animator that does not end
(or a `pageOut` animator that does not start) as the text was set, a `"spoken"` or `"upcoming"`
selection when `show` is `"word"` (it selects nothing), an empty `emphasis`, and a style that sets
nothing at all (it is the default caption style).

```json
{
  "id": "highlight",
  "name": "Highlight",
  "description": "Bold captions with a yellow highlight that sweeps through each word as it is spoken.",
  "tags": ["highlight", "bold"],
  "base": {
    "font": { "weight": 800 },
    "size": 72,
    "box": { "enabled": true, "color": "#00000080", "padding": [24, 12], "extent": "line" }
  },
  "emphasis": { "fill": { "color": "#ff7a3c" } },
  "words": [
    {
      "unit": "character",
      "drive": "word",
      "properties": {
        "fill": [{ "t": 0, "v": "#ffd23c00" }, { "t": 1, "v": "#ffd23cff" }]
      }
    },
    {
      "select": "active",
      "drive": "enter",
      "duration": 0.2,
      "properties": {
        "scale": [{ "t": 0, "v": 1, "ease": "easeOut" }, { "t": 0.5, "v": 1.1 }, { "t": 1, "v": 1 }]
      }
    }
  ],
  "pageIn": {
    "duration": 0.2,
    "animators": [
      { "unit": "all", "properties": { "opacity": [{ "t": 0, "v": 0, "ease": "easeOut" }, { "t": 1, "v": 1 }] } }
    ]
  },
  "placement": { "anchor": "bottom", "margin": 0.12, "maxWidth": 0.8 }
}
```

**Examples.** The app's own `builtin.captions` (`packs/builtin/captions/styles/`) has six caption
styles, each showing a different part of this format:

| File | Style | Shows |
|---|---|---|
| `karaoke.json` | Karaoke highlight | a `"character"` animator with `"drive": "word"`: the colour sweeps through each word as it is spoken |
| `word-pop.json` | Word pop-in | `"drive": "enter"`: each word pops in from its start |
| `active-box.json` | Active-word box | `"select": "active"` with a `box` colour: a box behind the word being spoken |
| `one-word.json` | One word at a time | `"show": "word"`: only the word being spoken is on screen |
| `emphasis-bounce.json` | Bounce on emphasis | `"emphasis": "only"`: only words marked as emphasised bounce |
| `lower-third.json` | Clean lower third | a `"block"` box, and `"select": "upcoming"` to dim the words still to come |

`packages/cli/templates/captionStyle/` is the smallest valid pack of this type.

### Generators

Item type `generator`: a picture made by shader passes alone, shown by a generator clip that the
person places on a video track (solids, gradients, textures, light). It is a shader item with no
`slot` and no picture to read: `source`, `from` and `to` do not exist, a pass's `inputs` may name
render targets only, and the item's AI `inputs` must be empty.

| Field | Required | Meaning |
|---|---|---|
| `duration` | no | Seconds a new generator clip lasts, 0.05 to 600 (default 5). |

The passes run at the sequence's frame size and write **premultiplied** colour; what they leave
see-through shows the clips below. The clip then takes a transform, crop, colour, effects, a mask
and a blend mode like any picture. `u_time` and `u_frame` count the generator's own time: from 0 at
the start of a new clip, carried on through splits and trimmed starts, faster or slower with the
clip's speed. `u_seed` is kept with the clip: both halves of a split draw the same picture, and the
person can change it for another variation. How the app stores and draws them:
[decision record 0061](../decisions/0061-generators.md).

`packages/cli/templates/generator/` is the smallest valid pack of this type.

### Templates and built-in examples

`packages/cli/templates/<item-type>/` holds a minimal valid pack with one item of each type; the
app's own `builtin.presets` (animation, curve and adjustment presets), `builtin.stickers` (a
still, an animated PNG and a Lottie file, drawn by `scripts/make-sticker-assets.mjs`),
`builtin.text` (text animations), `builtin.captions` (caption styles) and `builtin.generators` are the built-in
examples. "Save as pack item" in the editor writes presets into a personal pack,
`personal.my-presets`, kept in the browser and exported as a zip from the Presets tab.

## Parameters

Every parameter has a `key` and a `type`. Keys are camelCase: a lowercase letter, then letters and
digits, at most 32 characters, unique within the item.

| Field | Meaning |
|---|---|
| `key` | The parameter's name. Stored in projects, read by expressions, and `p_<key>` in shaders. |
| `type` | One of the types below. |
| `label` | The label in the inspector. Required for a key outside the vocabulary; replaces the vocabulary label otherwise. At most 60 characters. |
| `labels` | Translations of `label` by locale: `{ "de": "…", "pt-BR": "…" }`. |
| `description` | A tooltip, up to 200 characters. |
| `group` | The inspector section the control sits in. |

### Types

| Type | Declaration | Stored value | Expressions see | Shader uniform `p_<key>` |
|---|---|---|---|---|
| `range` | `min`, `max`, `default` (within them), optional `step` and `unit` (`"%"`, `"px"`, …) | the number | the number | `float` |
| `toggle` | `default`: `true` or `false` | `true` / `false` | 1 or 0 | `bool` |
| `select` | `options`: 2 to 64 of `{ "value": "slug", "label": "…" }` (values unique), `default`: one of the values | the value | the option's index, from 0 | `int` (the index) |
| `color` | `default`: `"#rrggbb"`; `"alpha": true` allows `"#rrggbbaa"` | the hex text | — | `vec4`: straight RGBA, 0 to 1, display values (alpha 1 without an alpha part) |
| `point` | `default`: `[x, y]`, fractions of the frame from its top-left corner, -4 to 4 (a point may sit off the frame); `"pickable": false` turns off picking it on the viewer | `[x, y]` | — | `vec2` in texture coordinates: x as stored, y = 1 − y |
| `angle` | `default` in degrees, clockwise; optional `min` and `max` (default ±36000) | degrees | degrees | `float` in **radians** |
| `curve` | `default`: 2 to 32 points `[x, y]`, x from exactly 0 to exactly 1 and strictly increasing, y within `min` and `max` (default 0 and 1); `interpolation`: `"smooth"` (default, monotone cubic: never overshoots its points) or `"linear"` | the points | — | `sampler2D`: 256×1, red is y at x |
| `gradient` | `default`: 2 to 32 stops `{ "at": 0..1, "color": "#rrggbb" }`, `at` never decreasing (two stops at the same place make a hard edge) | the stops | — | `sampler2D`: 256×1 RGBA, stops mixed in display space |
| `image` | optional `default`: a `.png`, `.jpg` or `.webp` in the pack | a reference to the image | — | `sampler2D` |

`range`, `angle`, `color` and `point` values can be keyframed in the app; the others change in
steps. Text and font parameters arrive with text and captions (M4).

### The vocabulary

Parameters whose key is in the shared vocabulary get their label from the app, translated, and
mean the same thing in every pack, which also makes them predictable for tools and the assistant.
Some keys allow only certain types:

| Keys | Types |
|---|---|
| `intensity`, `amount`, `opacity`, `speed`, `size`, `scale`, `radius`, `length`, `thickness`, `blur`, `softness`, `feather`, `sharpness`, `detail`, `threshold`, `brightness`, `contrast`, `saturation`, `glow`, `grain`, `noise`, `distortion`, `frequency`, `amplitude`, `density`, `count`, `spread`, `variation` | range |
| `hue` | range or angle |
| `offset` | range or point |
| `angle`, `rotation` | angle |
| `direction` | angle or select |
| `color`, `secondaryColor` | color |
| `tint` | color or range |
| `center`, `position` | point |
| `mode` | select |
| `invert` | toggle |
| `curve` | curve |
| `gradient` | gradient |
| `image` | image |

Any other key is a **custom key** and must carry a `label` (and may carry `labels`). Choosing a
vocabulary key when one fits is better: the label is translated for free.

Some keys are **reserved** and cannot name a parameter: the host inputs (`source`, `from`, `to`,
`time`, `progress`, `resolution`, `frame`, `seed`, `random`, `targetSize`,
`layerScale`), the AI inputs, `width`,
`height`, `out`, `pi`, `e`, `true`, `false`, and function names of the expression language and
GLSL that read like keys (`pow`, `mix`, `clamp`, `smoothstep`, `step`, `logistic`, `min`, `max`,
`abs`, `sin`, `cos`, …).

## Uniform expressions

The `uniforms` field shapes parameter values into shader values with small, safe expressions:

```json
"uniforms": { "u_bleed": "mix(1.0, 6.0, pow(intensity, 0.5))" }
```

- A uniform's name is `u_` then a letter, then letters and digits, and must not be a host input's
  name. It reaches the shader as a `float`.
- An expression may read the item's `range`, `angle`, `toggle` and `select` parameters (as in the
  types table), and the host values `time` (seconds since the clip, or the transition, started),
  `frame`, `width` and `height` (the output size in pixels), and, in transitions, `progress`.
- Expressions are evaluated by the app's core, not the GPU, once per frame. They have numbers,
  arithmetic, comparisons and `? :`, and a fixed list of functions (`pow`, `mix`, `clamp`,
  `smoothstep`, `logistic` and more). The whole language, its functions and its limits (512
  characters, 256 nodes, nesting 32) are in [expressions.md](expressions.md). There are no
  loops, no assignments, no I/O and no way to keep state, and a value that is not finite
  becomes 0.
- `bloom` can be an expression too, such as `"intensity * 0.3"`.
- A pass can have its own `uniforms`, shaped the same way, for values only that pass needs (for
  example the direction of one half of a two-pass blur). Their names must differ from the item's.

An expression that does not parse is reported with its file, its JSON path, the reason and the
character it went wrong at:

```
e/effect.json  $.uniforms.u_amount  unknown variable "intensty" (at character 1 of "intensty * 2.0")
```

## Shaders

Pack shaders are GLSL ES 3.00 fragment shaders. **The host writes every declaration**; the
author's file holds only functions, constants and `void main()`, which sets `o_color`. The host
puts these lines above the author's file, in this order:

1. `#version 300 es` and `highp` precision for floats, ints and samplers;
2. `in vec2 v_uv;` (texture coordinates, origin bottom-left) and
   `layout(location = 0) out vec4 o_color;`;
3. the host inputs for the item's kind, and its AI inputs;
4. the prelude;
5. the item's parameters (`p_<key>`), render targets (`t_<name>`) and shaped uniforms (`u_<name>`,
   the item's and this pass's).

Names belong to groups by their prefix: `u_` host inputs and shaped uniforms, `p_` parameters,
`t_` render targets, `rl_` the prelude. A shader may not define a name with these prefixes, and
the validator reports every one it reads that does not exist (`p_strength` when there is no
`strength` parameter, `u_progress` in an effect, `rl_glow`).

Pictures are **premultiplied** and **display-referred** (sRGB-encoded values), the same as the
rest of the app's grade. Use `rl_unpremultiply` before colour maths and `rl_premultiply` after.

The validator also refuses a shader that: has a `#version`, `#extension` or `#include` line;
declares uniforms, inputs or outputs; uses GLSL ES 1.00 names (`gl_FragColor`, `texture2D`,
`varying`, `attribute`); has no `void main()`; is over 64 KiB; or samples a picture its pass does
not list in `inputs`. It does not compile GLSL: the runtime (S3.2) compiles it and reports compiler
errors against the author's file and line.

### Determinism

Every item is a pure function of its inputs, its parameters and timeline time (rule 4 of
`AGENTS.md`). In a shader that means: animate only with `u_time`, `u_frame` and `u_progress`; take
randomness only from the prelude (`rl_random`, `rl_noise`, `u_random`), which is seeded by
`u_seed`; and never read a target from a previous frame (there is no way to, and items that need
history are a later, scripted tier). Do not `discard` in a pass that writes `out`: the output
picture is not cleared before the pass, so a discarded pixel keeps whatever was there, often the
previous frame. (A generator's output is cleared first.) The registry's CI renders frame N cold and after playing from frame 0, and the two
must match.

### Host inputs

| Manifest name | GLSL | Type | Effects | Transitions | Generators | Meaning |
|---|---|---|---|---|---|---|
| `source` | `u_source` | `sampler2D` | yes | — | — | The clip's picture (on an adjustment layer, everything below it). |
| `from` | `u_from` | `sampler2D` | — | yes | — | The outgoing clip's picture. |
| `to` | `u_to` | `sampler2D` | — | yes | — | The incoming clip's picture. |
| `time` | `u_time` | `float` | yes | yes | yes | Seconds since the clip (the transition) started. Timeline time, never wall-clock time. |
| `progress` | `u_progress` | `float` | — | yes | — | 0 at the transition's start, 1 at its end, after easing. |
| `resolution` | `u_resolution` | `vec2` | yes | yes | yes | The output size in pixels. |
| `frame` | `u_frame` | `int` | yes | yes | yes | Frames since the clip (the transition) started, at the sequence's rate. |
| `seed` | `u_seed` | `uint` | yes | yes | yes | Fixed for this use of the item (derived from the clip's id): the same on every frame. |
| `random` | `u_random` | `float` | yes | yes | yes | A value in [0, 1) for this frame: `rl_random01(u_seed, uint(u_frame))`. |
| `targetSize` | `u_targetSize` | `vec2` | yes | yes | yes | Size in pixels of the target this pass writes. |
| `layerScale` | `u_layerScale` | `float` | yes | yes | — | How much the finished clip is magnified above its own transform: by cameras, compound clips and parents. 1 without them. |

**Following a zoom.** Effects run over the clip as it already sits in the frame, so a size in
pixels stays that size on screen when a camera zooms in, and the effect seems to shrink against
its clip. Multiply sizes in pixels by `u_layerScale` to keep them in step:
`float radius = p_radius * u_layerScale;`. The clip's own scale is not part of it: a person sets
that while looking at the effect. On an adjustment layer it is always 1, because the layer grades the
finished picture. A transition gets its outgoing clip's value before the cut and its incoming clip's
after. Renderly 1.0 is the first release with this input: an item that reads it needs
`"renderly": ">=1.0"` or later in `requires`.

**AI inputs** are declared, not called: an item lists them in `inputs` (and the pack in
`requires.inputs`), and the engine decides when to run the model, at what size, and caches the
result. Each arrives as a `sampler2D`: `u_personMask`, `u_depth`, `u_face`, `u_pose`. Only
`personMask` is available now: red is how much of the pixel is a person, 0 to 1, placed in the frame
as the clip is and black outside it. It works on clips with footage, not on transitions, texts,
stickers, compound clips or adjustment layers; without a mask the effect is left out. The layout of
the others is defined with their models. A pass that samples one lists it in
its `inputs`.

### The prelude

The prelude's source is exported as `PRELUDE` from `@renderly/packs`. Every name starts with
`rl_`.

| Function | Returns |
|---|---|
| `rl_PI`, `rl_TAU` | π and 2π. |
| `rl_hash(uint)`, `rl_hash(uvec2)`, `rl_hash(uvec3)`, `rl_hash(uvec4)` | A 32-bit integer hash. |
| `rl_unit(uint h)` | The top 24 bits of `h` as a float in [0, 1). |
| `rl_random(ivec2 pixel)` | A random value in [0, 1) for this pixel on this frame. |
| `rl_random(ivec2 pixel, uint stream)` | Further independent values for the same pixel and frame. |
| `rl_random01(uint seed, uint n)` | A random value in [0, 1) for a seed and a number. |
| `rl_noise(vec2 p)`, `rl_noise(vec3 p)` | Value noise in [0, 1): random values on the integer lattice, with a quintic fade between them. Seeded by `u_seed`; animate it by moving `p` with `u_time`. |
| `rl_fbm(vec2 p, int octaves)` | 1 to 8 octaves of noise, each twice the frequency and half the weight, scaled back to [0, 1). |
| `rl_blur5(sampler2D t, vec2 uv, vec2 dir)` | A 5-tap binomial blur (1 4 6 4 1) in 3 fetches. `dir` is one step in texture coordinates, such as `vec2(1.0 / width, 0.0)`. |
| `rl_blur9(sampler2D t, vec2 uv, vec2 dir)` | A 9-tap binomial blur (1 8 28 56 70 56 28 8 1) in 5 fetches. Run it once across and once down for a 2D blur. |
| `rl_box4(sampler2D t, vec2 uv, vec2 texel)` | The mean of the 4×4 texels around `uv` in 4 fetches, for halving a picture's size. |
| `rl_premultiply(vec4)`, `rl_unpremultiply(vec4)` | Between premultiplied and straight colour. |
| `rl_srgbToLinear`, `rl_linearToSrgb` (`float` or `vec3`) | The sRGB transfer function (IEC 61966-2-1) and its inverse. |
| `rl_luma(vec3)` | Rec. 709 luma of display values. |
| `rl_rgbToHsl(vec3)`, `rl_hslToRgb(vec3)` | Hue, saturation and lightness, each 0 to 1. |
| `rl_rgbToYcbcr(vec3)`, `rl_ycbcrToRgb(vec3)` | Rec. 709 Y′CbCr, full range: Y 0 to 1, Cb and Cr −0.5 to 0.5. |
| `rl_aspect()` | Width over height of the output. |

**Seeded random, exactly.** `rl_hash` on one word is the "lowbias32" integer finaliser (public
domain):

```
x ^= x >> 16;  x *= 0x7feb352d;  x ^= x >> 15;  x *= 0x846ca68b;  x ^= x >> 16;   (mod 2³²)
```

A vector is folded from its last word: `hash(a, b) = hash(a ^ hash(b))`,
`hash(a, b, c) = hash(a ^ hash(b ^ hash(c)))`. `rl_random(pixel)` is
`rl_unit(rl_hash(uvec4(pixel.x, pixel.y, frame, seed)))`. Because the hash is integer arithmetic
and `rl_unit` keeps 24 bits, which a 32-bit float holds exactly, every GPU gives the same values,
and `@renderly/packs` has a CPU mirror (`hash32`, `hashWords`, `unit`, `randomAt`, `random01`,
`noise2`, `noise3`, `fbm2`) that gives them bit for bit (noise agrees to float precision). These
are part of the format: changing them would change every pack's look, so it would need a new
format version.

## Passes and render targets

```json
"targets": [{ "name": "blur", "scale": 0.5 }],
"passes": [
  { "frag": "bleed.frag", "inputs": ["source"], "target": "blur" },
  { "frag": "vhs.frag", "inputs": ["source", "blur"], "target": "out" }
]
```

- A **target** has a camelCase `name`, a `scale` from 1/16 to 1 of the output size (default 1),
  and `pingPong`. It is a half-float picture with linear filtering. In the shader it is
  `t_<name>`.
- A **pass** has a `frag` file (ending `.frag`), the pictures it reads (`inputs`: up to 8 of the
  host pictures, the item's AI inputs and its targets), the `target` it writes (a target's name,
  or `out` for the item's result) and optional pass `uniforms`.
- A pass may read a target only after an earlier pass wrote it in the same frame. To read the
  target it writes (an iterative blur, for example), the target needs `"pingPong": true`: it is
  then two pictures, and the pass reads what the previous pass left while it writes the other.
- The last pass writes `out`. Targets are cleared every frame; nothing carries over from one frame
  to the next.
- A target no pass writes is a warning.

## Validation and loading

`@renderly/packs` loads a pack from files in memory (`loadPackFromFiles`), from a folder the user
picked (`loadPackFromDirectory`, a File System Access directory handle) or from a zip archive
(`loadPackFromArchive`, a `File`, `Blob` or bytes). Each validates the pack and returns either the
loaded pack or the problems:

```ts
{ ok: true, pack, issues }      // issues holds only warnings
{ ok: false, issues }
```

Each issue names the **file** (from the pack root), the **JSON path** in it (such as
`$.params[1].default`, or empty for the whole file), the **reason**, its severity, and for shaders
and LUTs the **line**:

```
pack.json           $.license            must be one of MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, CC0-1.0, CC-BY-4.0, OFL-1.1 (SPDX identifiers)
e/effect.json       $.params[0].default  must be within min and max (0 to 1)
e/effect.json       $.passes[0].inputs[1]  reads "half", which this pass writes; set "pingPong": true on the target to do that
e/a.frag  line 2                         "p_strength" is not a parameter of this item (declared: p_intensity, p_spread)
```

The validator reports every problem it finds, not only the first. It reads only small files whole
(manifests, shaders, `.cube` LUTs) and only the header of images; previews are sized, never read.

Limits: 100 MB and 2,000 files per pack; 1 MiB per JSON file; 64 KiB per shader; 8 MiB per
`.cube` file.

**Archives** are ordinary zip files, stored or deflated. The pack root is the archive's root, or
its only top folder when that holds `pack.json` (as most zip tools make it). Refused, with a
reason: ZIP64 and multi-disk archives, encrypted entries, other compression methods, entry names
that are absolute or contain `..`, a backslash or a drive letter, repeated names, and entries that
fail their CRC-32 or inflate past their declared size.

## Versions and licences

- A published version is **never changed**. A fix is a new version. Projects pin
  `packId/itemId@version` together with the pack's content hash, and keep working with the version
  they pinned.
- `requires.renderly` is one or more comparators separated by spaces, all of which must hold:
  `>=1.0`, `>1.2.3`, `<2`, `<=1.4`, `=1.0.0` (or a bare version), `^1.2` (same major version) and
  `~1.2` (same minor version). Missing parts count as 0.
- **Licences** allowed: `MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `CC0-1.0` and
  `CC-BY-4.0`. `CC-BY-4.0` needs an `attribution` line (on the pack or on the item), which the app
  lists in its Attributions panel and can export as credits. `OFL-1.1` is for fonts only; this
  version of the format has no font items, so it is refused for now. An item's own `license`
  overrides the pack's.
- Clean-room rule: implement techniques from public standards and literature. Do not copy,
  convert or import other products' shaders, LUTs, presets or assets into a pack.

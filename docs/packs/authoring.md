# Writing a pack

This guide takes you from an empty folder to a pack you can see in the editor, covers the rules
that keep packs fast and predictable, and ends with a tutorial for every item type. The full
reference for every field is [format.md](format.md); this page links to it rather than repeating
it.

- [Getting started](#getting-started)
- [The command-line tool](#the-command-line-tool)
- [Shader conventions](#shader-conventions)
- [The seek rule](#the-seek-rule)
- [Parameters and the vocabulary](#parameters-and-the-vocabulary)
- [Performance](#performance)
- [Tutorials, one per item type](#tutorials)
- [Publishing](#publishing)

## Getting started

You need a checkout of the repository with `pnpm install` run once, Node 22.13 or later, and
Chrome or Edge.

**1. Make a pack from a template.**

```sh
pnpm pack:cli new effect ../my-glow --id yourname.glow
```

This copies the effect template into `../my-glow`, sets the pack's id to `yourname.glow` and its
name from the folder ("My glow"), and checks the result. You get:

```
my-glow/
  pack.json                       the pack: id, version, licence, the list of items
  effects/my-effect/effect.json   the item: name, parameters, uniforms, passes
  effects/my-effect/my-effect.frag  the shader, with comments on what it can read
```

There is a template per item type: `new effect`, `new transition`, `new filter`, `new animation`,
`new curve`, `new sticker`, `new adjustment`, `new textAnimation`, `new captionStyle` and
`new generator`. Each one is a complete, working pack that passes the validator with no issues; the
[tutorials](#tutorials) below take each type further. Pick an id that is yours:
reverse-dotted lowercase words, such as `yourname.glow`. `builtin.` is reserved for the app.

**2. Open it in the editor.** For an effect, a transition or a generator, open Pack Studio from the toolbar
(or "Pack Studio" in the command palette) and choose the folder. Studio shows the item on a sample picture, or an effect on the
clip you have selected, reloads it whenever you save a file, builds the parameter panel from the
manifest, and runs the determinism and transition checks as you work. A pack open in Studio is
for this session only: it is never saved into a project. Pack Studio shows effects,
transitions and generators only; for the other item types, and to use any pack in a project, install it: open
the **Pack store** from the toolbar and choose **Install a pack from a folder** (or **Install a
pack from a file** for a built `.zip`). A pack installed this way is marked "Unreviewed". After a
change, install it again with a new version number; see [Publishing](#publishing) for why a
version never changes once others have it.

**3. Change it.** Edit the shader and `effect.json`, save, and watch the viewer. When something is
wrong, the problem is shown with its file, line or JSON path. You can check the same thing from
the command line at any time:

```sh
pnpm pack:cli validate ../my-glow
```

**4. Make its previews and its archive** when it looks right:

```sh
pnpm pack:cli preview ../my-glow       # previews/yourname.glow@0.1.0/my-effect.webm and .webp
pnpm pack:cli build ../my-glow         # dist/yourname.glow@0.1.0.zip and .json
```

## The command-line tool

`renderly-pack` lives in `packages/cli`. In the repository run it as `pnpm pack:cli <command>`
(paths are relative to the folder you run it from) or as
`node packages/cli/bin/renderly-pack.mjs <command>`. It runs the TypeScript sources directly with
Node's own type stripping, so there is nothing to build first.

| Command | What it does |
|---|---|
| `new <type> <folder> [--id <id>] [--name <name>]` | Creates a pack from the template for `<type>` (`effect`, `transition`, `filter`, and any other folder in `packages/cli/templates/`). The folder must not exist or must be empty. Without `--id` the id is `local.<folder name>`; change it before you publish. |
| `validate <folder or .zip>... [--json] [--builtin]` | Checks packs with the same validator the app and the registry use, so the three always agree. Each problem is printed as `severity file:line path — message`. Exits with 1 when any pack has an error (warnings alone exit 0). `--json` prints `{ ok, results: [{ target, kind, ok, pack, issues }] }` for tools. `--builtin` allows the reserved `builtin.` ids (the app's own packs only). |
| `preview <folder> [--out <dir>] [--browser msedge\|chrome] [--port <n>]` | Renders every item the way the library shows it: a looping WebM (2.5 s, 320×180, 24 fps, VP9) and a still WebP (192×108), with the app's real compositor over the same footage as the app's own previews, in a headless Edge (default) or Chrome. Files go to `<out>/<id>@<version>/<item>.webm` and `.webp` (default `previews/`), outside the pack, so the pack's content hash does not change. Needs the installed browser and a free port (default 5186, or `PORT`). |
| `build <folder> [--out <dir>] [--builtin]` | Validates, then writes `<id>@<version>.zip` and `<id>@<version>.json` (default `dist/`). The JSON holds the pack's content hash (what a project pins), the archive's size and SHA-256, and every file's size and SHA-256. Building the same files twice gives the same bytes. |
| `check <registry> [--base <ref>] [--published <dir\|url\|none>] [--out <dir>] [--frame-time auto\|skip\|only] [--no-browser]` | The registry's pull-request checks on the pack folders changed since `--base` (all without it). Writes `report.json`, `comment.md` and `previews/` (default `registry-check/`). Exits with 1 when a pack fails. Frame time needs a GPU; without one it reports "skipped: no GPU". |
| `publish <registry> --cdn <dir> [--builtin-packs <dirs>] [--previews-from <dirs>] [--no-previews]` | The registry's publish job: adds every new version to the CDN folder (archive, previews, `index.json`, `search.json`, and `index.json.sig` when `RENDERLY_INDEX_SIGNING_KEY` holds the key). Never rewrites a published file. |
| `keygen --out <dir>` | Makes the Ed25519 key pair that signs the registry's index ([decision 0010](../decisions/0010-registry.md)). |

Files and folders whose names start with a dot (`.git`, `.DS_Store`) are not part of a pack: the
app, the validator and `build` all skip them.

## Shader conventions

Pack shaders are GLSL ES 3.00 fragment shaders. The full rules are in
[format.md, Shaders](format.md#shaders); the ones you meet first:

- **Write only functions and `main()`.** The host writes `#version`, precision, every input,
  output and uniform above your file. Declaring your own is an error.
- **Prefixes tell you where a name comes from:** `u_` host inputs and shaped uniforms (`u_source`,
  `u_time`, `u_progress`, `u_amount`), `p_` parameters (`p_intensity`), `t_` render targets
  (`t_blur`), `rl_` the [prelude](format.md#the-prelude) of helpers. A name with one of these
  prefixes that does not exist is reported by the validator, with its line.
- **Pictures are premultiplied and display-referred** (sRGB-encoded). Call `rl_unpremultiply`
  before colour maths and `rl_premultiply` on the way out, as the templates do.
- **`v_uv` starts at the bottom-left.** Point parameters arrive in texture coordinates already
  (their `y` flipped for you); angles arrive in radians although the inspector shows degrees.
- **An effect sees the clip where it sits in the frame,** at the output's size: `u_source` is
  transparent outside the clip, and your result may reach past its edges. Keep the alpha you read
  unless you mean to change the shape.
- **Do per-frame maths once, not per pixel.** A value that depends only on parameters and time
  belongs in a shaped uniform in the item's JSON (`"u_amount": "pow(intensity, 2.0)"`), computed
  once per frame; see [Uniform expressions](format.md#uniform-expressions) and
  [expressions.md](expressions.md).
- **Comment the shader** for the next author: what each pass does and what its uniforms mean.

## The seek rule

Every item is a **pure function of time**: its output depends only on its input pictures, its
parameters and timeline time. Someone can jump to any frame, render frames out of order, or
export on another machine, and must get the same picture every time.

- Animate only with `u_time` (seconds since the clip or transition started), `u_frame` and
  `u_progress`. There is no wall-clock time.
- Take randomness only from `rl_random`, `rl_noise`, `rl_fbm` and `u_random`. They are seeded by
  the clip (`u_seed`) and the frame, and give the same values on every GPU. Avoid home-made float hashes such
  as `fract(sin(x) * 43758.5)`: they give different values on different GPUs.
- There is no state between frames. Targets are cleared every frame and nothing you write is
  there on the next one. An effect that needs history (trails, simulations) is not a declarative
  item; it belongs to the later, scripted tier.
- A **transition** must give exactly the outgoing picture at progress 0 and exactly the incoming
  picture at 1. Write the ends out explicitly, as the transition template does
  (`if (u_progress <= 0.0) w = 0.0;`).

The **determinism check** proves it: frame N rendered cold must equal, byte for byte, frame N
rendered after playing from frame 0. Pack Studio runs it as you work, and the registry's CI runs
it with the transition endpoint check on every pull request, so a pack that breaks the rule is
rejected.

## Parameters and the vocabulary

Parameters are declared in the item's JSON and become controls in the inspector; their types
(`range`, `toggle`, `select`, `color`, `point`, `angle`, `curve`, `gradient`, `image`) and what
each looks like in the shader are in [format.md, Parameters](format.md#parameters).

**Prefer a vocabulary key.** The app knows about 43 keys, such as `intensity`, `amount`,
`radius`, `softness`, `angle`, `color`, `center` and `invert`
([the full table](format.md#the-vocabulary)). A vocabulary key gets its label from the app,
translated, and means the same thing in every pack, so people
(and tools) know what to expect. Some keys fix the type: `color` is always a colour, `angle` always
an angle. Use your own key only when nothing fits; it then needs a `label`, and may carry
`labels` for other languages.

Good parameters:

- Give `range` parameters a useful span and a default that looks good on most footage. An
  `intensity` from 0 to 1 is easier to use than a raw shader constant.
- Keep the count small. Three or four well-chosen controls beat ten that interact.
- Parameter names are stored in projects. Renaming one later is a breaking change: the app keeps
  values by key when someone updates to your new version, and drops keys that no longer exist.

## Performance

An item has a budget of **4 ms per frame** on the reference GPU. The app times each item while it
plays (with GPU timer queries where the browser has them) and marks one that goes over as slow in
the inspector, with its time. A pack has to play in real time next to other effects, so aim well
below the budget.

- **Shrink before you blur.** Blurs, glows and bloom rarely need full size. Give the target a
  `scale` of 0.5 or 0.25 ([Passes and render targets](format.md#passes-and-render-targets)): a
  half-size target has a quarter of the pixels.
- **Blur in two passes.** `rl_blur9` across, then `rl_blur9` down, is 10 texture reads per pixel
  for a 9×9 blur instead of 81.
- **Every pass costs a full trip over its target.** Merge passes that read the same pictures at
  the same size; split only when a pass needs its neighbours' results.
- **Mind the loops.** A loop of texture reads per pixel is the usual reason for a slow effect.
  Keep the count fixed and small; let a parameter scale the spacing, not the number of reads.
- **Compute per-frame values once** in shaped uniforms, not in the shader for every pixel.
- **Check on ordinary hardware.** Pack Studio's frame time on the sample picture is measured at
  640×360; switch it to a selected 1080p or 4K clip to see the time at the sizes people edit at.

## Tutorials

One short tutorial per item type. Each builds a small, complete pack that lives in
[`tutorials/`](tutorials/) next to this guide, so you can copy the folder instead of typing. A
unit test runs `renderly-pack validate` on every one of them and checks that the files shown here
are the files in the folders, so what you read is what passes.

Every tutorial follows the same steps:

1. **Start from the template:** `pnpm pack:cli new <type> ../my-pack --id yourname.my-pack`. It
   writes `pack.json` and one item; rename the item's folder and file as you like and keep the
   `path` in `pack.json` pointing at it.
2. **Write the item** as shown.
3. **Validate:** `pnpm pack:cli validate ../my-pack` must say `valid (0 errors, 0 warnings)`.
4. **Try it in the editor:** effects, transitions and generators in Pack Studio; everything else by
   installing the folder from the Pack store (**Install a pack from a folder**) and finding the
   item where the tutorial says.

The tutorial packs are under CC0-1.0, so you may copy them freely; put your own licence in
`pack.json` when you make them yours.

- [Effect: Duotone](#effect-duotone)
- [Transition: Iris](#transition-iris)
- [Filter: Cool fade](#filter-cool-fade)
- [Animation preset: Drop in](#animation-preset-drop-in)
- [Curves: Speed up and Snap](#curves-speed-up-and-snap)
- [Sticker: Pulse dot](#sticker-pulse-dot)
- [Adjustment preset: Morning](#adjustment-preset-morning)
- [Text animation: Word drop](#text-animation-word-drop)
- [Caption style: Marker](#caption-style-marker)
- [Generator: Night sky](#generator-night-sky)

### Effect: Duotone

Folder: [`tutorials/duotone/`](tutorials/duotone/). An effect is one or more shader passes over
the clip's picture ([format.md, Effects](format.md#effects)). Duotone maps brightness onto two
colours: dark parts take the first, bright parts the second.

Every pack has a `pack.json`. This one lists a single effect item:

<!-- tutorial-file: duotone/pack.json -->
```json
{
  "format": "renderly-pack",
  "formatVersion": 1,
  "id": "tutorial.duotone",
  "version": "1.0.0",
  "name": "Duotone",
  "description": "Tutorial: an effect with one shader pass.",
  "author": {
    "name": "Renderly contributors"
  },
  "license": "CC0-1.0",
  "requires": {
    "renderly": ">=1.0",
    "inputs": []
  },
  "items": [
    {
      "type": "effect",
      "path": "effects/duotone/effect.json"
    }
  ]
}
```

The item declares three parameters. `color` and `secondaryColor` are vocabulary keys, so the
inspector labels them without a `label` of your own; `intensity` becomes the shaped uniform
`u_amount`, computed once per frame:

<!-- tutorial-file: duotone/effects/duotone/effect.json -->
```json
{
  "id": "duotone",
  "name": "Duotone",
  "description": "Maps the picture's brightness onto two colours: dark parts take one, bright parts the other.",
  "category": "looks",
  "tags": ["duotone", "colour"],
  "slot": "stylize",
  "shader": "glsl300es",
  "params": [
    { "key": "color", "type": "color", "default": "#1b2a6b" },
    { "key": "secondaryColor", "type": "color", "default": "#ffb35c" },
    { "key": "intensity", "type": "range", "min": 0, "max": 1, "default": 1 }
  ],
  "uniforms": { "u_amount": "intensity" },
  "passes": [{ "frag": "duotone.frag", "inputs": ["source"], "target": "out" }]
}
```

The shader holds only `main()`: the host declares `u_source`, `p_color`, `p_secondaryColor`,
`u_amount` and the `rl_` helpers above it. Undo the premultiplication before colour maths and
premultiply again on the way out:

<!-- tutorial-file: duotone/effects/duotone/duotone.frag -->
```glsl
// Duotone: the picture's brightness picks a colour between p_color (dark) and
// p_secondaryColor (bright). u_amount mixes the result over the original picture.
void main() {
  vec4 src = rl_unpremultiply(texture(u_source, v_uv));
  float luma = rl_luma(src.rgb);
  vec3 toned = mix(p_color.rgb, p_secondaryColor.rgb, luma);
  o_color = rl_premultiply(vec4(mix(src.rgb, toned, u_amount), src.a));
}
```

**Try it.** Open Pack Studio and choose the folder: Duotone shows on the sample picture; select a
clip and choose **Show on the selected clip** to see it on your footage. Change the
default colours in `effect.json` and save: Studio reloads it. The determinism check passes because
the output depends only on the picture and the parameters.

**Next steps.** Animate something with `u_time`; add a half-size target and a blur pass as Retro
VHS does ([`examples/retro-vhs/`](examples/retro-vhs/)).

### Transition: Iris

Folder: [`tutorials/iris/`](tutorials/iris/). A transition reads two pictures, `from` and `to`, and
`u_progress` from 0 to 1 ([format.md, Transitions](format.md#transitions)). Iris opens the incoming
clip in a growing circle around a point.

<!-- tutorial-file: iris/pack.json -->
```json
{
  "format": "renderly-pack",
  "formatVersion": 1,
  "id": "tutorial.iris",
  "version": "1.0.0",
  "name": "Iris",
  "description": "Tutorial: a transition with exact ends.",
  "author": {
    "name": "Renderly contributors"
  },
  "license": "CC0-1.0",
  "requires": {
    "renderly": ">=1.0",
    "inputs": []
  },
  "items": [
    {
      "type": "transition",
      "path": "transitions/iris/transition.json"
    }
  ]
}
```

`center` is a `point` parameter: it arrives in the shader in texture coordinates, and the person
can pick it on the viewer. `overlap: true` makes the two clips overlap for the transition's
length; `easing` shapes `u_progress`:

<!-- tutorial-file: iris/transitions/iris/transition.json -->
```json
{
  "id": "iris",
  "name": "Iris",
  "description": "The incoming clip opens out from a point in a growing circle.",
  "category": "wipe",
  "shader": "glsl300es",
  "defaultDuration": 0.8,
  "overlap": true,
  "easing": "easeInOut",
  "params": [
    { "key": "center", "type": "point", "default": [0.5, 0.5] },
    { "key": "softness", "type": "range", "min": 0, "max": 1, "default": 0.2 }
  ],
  "uniforms": { "u_soft": "mix(0.001, 0.2, softness)" },
  "passes": [{ "frag": "iris.frag", "inputs": ["from", "to"], "target": "out" }]
}
```

The circle's radius grows until it passes the farthest corner. The last two `if` lines are the
rule every transition keeps: exactly the outgoing picture at progress 0 and exactly the incoming
one at 1, whatever the arithmetic does in between.

<!-- tutorial-file: iris/transitions/iris/iris.frag -->
```glsl
// Iris: a circle around p_center grows until it covers the frame. Distances are measured in
// frame heights, so the circle stays round on any frame shape.
void main() {
  vec2 scale = vec2(rl_aspect(), 1.0);
  float d = length((v_uv - p_center) * scale);
  // The farthest corner from the centre: the radius the circle must reach to cover the frame.
  vec2 far = max(p_center, 1.0 - p_center) * scale;
  float reach = length(far) + u_soft;
  float radius = u_progress * reach;
  float w = 1.0 - smoothstep(radius - u_soft, radius, d);
  // Exact ends: the outgoing picture at 0, the incoming one at 1.
  if (u_progress <= 0.0) w = 0.0;
  if (u_progress >= 1.0) w = 1.0;
  o_color = mix(texture(u_from, v_uv), texture(u_to, v_uv), w);
}
```

**Try it.** Open the folder in Pack Studio. It plays the transition between two sample pictures and
runs the 0-and-1 check; remove the two `if` lines and watch the check fail.

### Filter: Cool fade

Folder: [`tutorials/cool-fade/`](tutorials/cool-fade/). A filter is a 3D LUT with an intensity; it
has no shader ([format.md, Filters](format.md#filters)).

<!-- tutorial-file: cool-fade/pack.json -->
```json
{
  "format": "renderly-pack",
  "formatVersion": 1,
  "id": "tutorial.cool-fade",
  "version": "1.0.0",
  "name": "Cool fade",
  "description": "Tutorial: a filter from a small 3D LUT.",
  "author": {
    "name": "Renderly contributors"
  },
  "license": "CC0-1.0",
  "requires": {
    "renderly": ">=1.0",
    "inputs": []
  },
  "items": [
    {
      "type": "filter",
      "path": "filters/cool-fade/filter.json"
    }
  ]
}
```

<!-- tutorial-file: cool-fade/filters/cool-fade/filter.json -->
```json
{
  "id": "cool-fade",
  "name": "Cool fade",
  "description": "Lifted blacks, softened whites and a cool cast.",
  "category": "film",
  "lut": "cool-fade.cube",
  "intensity": 0.8
}
```

The LUT is the smallest a `.cube` file may be: 2 points a side, so 2³ = 8 rows, red changing
fastest. Each row is where one corner of the colour cube goes. Here every channel is squeezed into
0.08 to 0.92 (lifted blacks, softer whites), red is pulled down a little and blue pushed up; the
app interpolates between the corners. Real looks use 17 to 65 points, written by a grading tool.

<!-- tutorial-file: cool-fade/filters/cool-fade/cool-fade.cube -->
```
TITLE "Cool fade (tutorial)"
LUT_3D_SIZE 2
DOMAIN_MIN 0 0 0
DOMAIN_MAX 1 1 1
0.060000 0.080000 0.120000
0.900000 0.080000 0.120000
0.060000 0.920000 0.120000
0.900000 0.920000 0.120000
0.060000 0.080000 0.960000
0.900000 0.080000 0.960000
0.060000 0.920000 0.960000
0.900000 0.920000 0.960000
```

**Try it.** Install the folder from the Pack store, then open the library's **LUTs** tab: Cool fade
is listed with the other filters. Click it to apply it to the selected clips; its intensity is in
the inspector's Colour tab.

### Animation preset: Drop in

Folder: [`tutorials/drop-in/`](tutorials/drop-in/). An animation preset is keyframes for a clip's
transform, written into the clip as ordinary keys when it is applied
([format.md, Animation presets](format.md#animation-presets)).

<!-- tutorial-file: drop-in/pack.json -->
```json
{
  "format": "renderly-pack",
  "formatVersion": 1,
  "id": "tutorial.drop-in",
  "version": "1.0.0",
  "name": "Drop in",
  "description": "Tutorial: an animation preset.",
  "author": {
    "name": "Renderly contributors"
  },
  "license": "CC0-1.0",
  "requires": {
    "renderly": ">=1.0",
    "inputs": []
  },
  "items": [
    {
      "type": "animation",
      "path": "animations/drop-in/animation.json"
    }
  ]
}
```

`kind: "in"` runs over the clip's first `duration` seconds. Values are relative to the clip:
`position` is added to where the clip sits, `opacity` multiplies its own. An `in` preset should
end at the neutral value (position `[0, 0]`, opacity 1), or the validator warns. The cubic Bézier
`[0.34, 1.56, 0.64, 1]` overshoots, so the clip drops a little past its place and settles:

<!-- tutorial-file: drop-in/animations/drop-in/animation.json -->
```json
{
  "id": "drop-in",
  "name": "Drop in",
  "description": "The clip drops in from above, overshoots a little and settles.",
  "category": "in",
  "kind": "in",
  "duration": 0.6,
  "keys": {
    "position": [
      { "t": 0, "v": [0, -0.3], "ease": [0.34, 1.56, 0.64, 1] },
      { "t": 1, "v": [0, 0] }
    ],
    "opacity": [
      { "t": 0, "v": 0, "ease": "easeOut" },
      { "t": 0.3, "v": 1 },
      { "t": 1, "v": 1 }
    ]
  }
}
```

**Try it.** Install the folder from the Pack store, open the library's **Presets** tab and find
Drop in under "Animation in". Click it to apply it to the selected clips; the keys it writes show
on the timeline and can be edited like any other.

### Curves: Speed up and Snap

Folder: [`tutorials/ramps/`](tutorials/ramps/). A curve item is either a speed curve for the speed
editor or an easing for keyframes ([format.md, Curve presets](format.md#curve-presets)). One pack
may hold several items; this one has one of each:

<!-- tutorial-file: ramps/pack.json -->
```json
{
  "format": "renderly-pack",
  "formatVersion": 1,
  "id": "tutorial.ramps",
  "version": "1.0.0",
  "name": "Ramps",
  "description": "Tutorial: a speed curve and an easing curve.",
  "author": {
    "name": "Renderly contributors"
  },
  "license": "CC0-1.0",
  "requires": {
    "renderly": ">=1.0",
    "inputs": []
  },
  "items": [
    {
      "type": "curve",
      "path": "curves/speed-up/curve.json"
    },
    {
      "type": "curve",
      "path": "curves/snap/curve.json"
    }
  ]
}
```

A speed curve is points over the clip's source: `x` from 0 to 1, `v` the speed there. Between
points the speed changes smoothly (log-linearly). Speed up plays at normal speed for 60% of the
source, then ramps to 4×:

<!-- tutorial-file: ramps/curves/speed-up/curve.json -->
```json
{
  "id": "speed-up",
  "name": "Speed up",
  "description": "Starts at normal speed and ends four times faster.",
  "category": "speed",
  "kind": "speed",
  "points": [
    { "x": 0, "v": 1 },
    { "x": 0.6, "v": 1 },
    { "x": 1, "v": 4 }
  ]
}
```

An easing is a cubic Bézier applied to the span after a keyframe. Snap leaves the key fast and
eases into the next one:

<!-- tutorial-file: ramps/curves/snap/curve.json -->
```json
{
  "id": "snap",
  "name": "Snap",
  "description": "Leaves a keyframe fast and eases into the next one.",
  "category": "easing",
  "kind": "easing",
  "bezier": [0.1, 0.9, 0.2, 1]
}
```

**Try it.** Install the folder, open the **Presets** tab: Speed up is under "Speed curves" and Snap
under "Easing". A speed curve applies to the selected clips (their length changes with it); an
easing applies at the keyframe under the playhead.

### Sticker: Pulse dot

Folder: [`tutorials/pulse-dot/`](tutorials/pulse-dot/). A sticker is a picture with transparency
placed on a video track: a still, an animated picture or a Lottie file
([format.md, Stickers](format.md#stickers)). This one is a Lottie file written by hand, so it needs
no drawing tool.

<!-- tutorial-file: pulse-dot/pack.json -->
```json
{
  "format": "renderly-pack",
  "formatVersion": 1,
  "id": "tutorial.pulse-dot",
  "version": "1.0.0",
  "name": "Pulse dot",
  "description": "Tutorial: a Lottie sticker written by hand.",
  "author": {
    "name": "Renderly contributors"
  },
  "license": "CC0-1.0",
  "requires": {
    "renderly": ">=1.0",
    "inputs": []
  },
  "items": [
    {
      "type": "sticker",
      "path": "stickers/pulse-dot/sticker.json"
    }
  ]
}
```

<!-- tutorial-file: pulse-dot/stickers/pulse-dot/sticker.json -->
```json
{
  "id": "pulse-dot",
  "name": "Pulse dot",
  "description": "An orange dot that grows and shrinks once a second.",
  "category": "animated",
  "tags": ["dot", "loop", "lottie"],
  "kind": "lottie",
  "file": "pulse-dot.json",
  "duration": 3
}
```

The Lottie file is one shape layer holding a group: an ellipse, a fill and the group's transform.
The layer's scale is keyframed from 70% to 100% and back over 30 frames at 30 fps, so the dot
pulses once a second; the sticker loops. Renderly draws Lottie with its own code and accepts only
the [subset](format.md#lottie-subset) the format lists; anything else is refused with the JSON path
of the first part it cannot draw.

<!-- tutorial-file: pulse-dot/stickers/pulse-dot/pulse-dot.json -->
```json
{
  "v": "5.7.0",
  "nm": "Pulse dot",
  "fr": 30,
  "ip": 0,
  "op": 30,
  "w": 256,
  "h": 256,
  "layers": [
    {
      "ty": 4,
      "nm": "Dot",
      "ind": 1,
      "ip": 0,
      "op": 30,
      "st": 0,
      "ks": {
        "p": { "a": 0, "k": [128, 128] },
        "s": {
          "a": 1,
          "k": [
            {
              "t": 0,
              "s": [70, 70],
              "o": { "x": [0.33], "y": [0] },
              "i": { "x": [0.67], "y": [1] }
            },
            {
              "t": 15,
              "s": [100, 100],
              "o": { "x": [0.33], "y": [0] },
              "i": { "x": [0.67], "y": [1] }
            },
            { "t": 30, "s": [70, 70] }
          ]
        },
        "o": { "a": 0, "k": 100 }
      },
      "shapes": [
        {
          "ty": "gr",
          "it": [
            { "ty": "el", "p": { "a": 0, "k": [0, 0] }, "s": { "a": 0, "k": [200, 200] } },
            { "ty": "fl", "c": { "a": 0, "k": [1, 0.6, 0.2, 1] }, "o": { "a": 0, "k": 100 } },
            { "ty": "tr", "p": { "a": 0, "k": [0, 0] } }
          ]
        }
      ]
    }
  ]
}
```

**Try it.** Install the folder, open the **Stickers** tab and click Pulse dot: a 3-second sticker
clip goes onto a video track at the playhead. Move and scale it in the viewer like any clip.

### Adjustment preset: Morning

Folder: [`tutorials/morning/`](tutorials/morning/). An adjustment preset is values for the basic
colour tools ([format.md, Adjustment presets](format.md#adjustment-presets)): the same sliders as
the inspector's Adjust section.

<!-- tutorial-file: morning/pack.json -->
```json
{
  "format": "renderly-pack",
  "formatVersion": 1,
  "id": "tutorial.morning",
  "version": "1.0.0",
  "name": "Morning",
  "description": "Tutorial: an adjustment preset.",
  "author": {
    "name": "Renderly contributors"
  },
  "license": "CC0-1.0",
  "requires": {
    "renderly": ">=1.0",
    "inputs": []
  },
  "items": [
    {
      "type": "adjustment",
      "path": "adjustments/morning/adjustment.json"
    }
  ]
}
```

Fields left out are set to 0 when the preset is applied, so a preset always gives the same look
whatever the clip had before:

<!-- tutorial-file: morning/adjustments/morning/adjustment.json -->
```json
{
  "id": "morning",
  "name": "Morning",
  "description": "Warm, bright and a little faded, with open shadows.",
  "category": "warm",
  "values": {
    "temperature": 0.15,
    "exposure": 0.1,
    "shadows": 0.2,
    "saturation": -0.1,
    "fade": 0.15
  }
}
```

**Try it.** Install the folder, open the **Presets** tab and find Morning under "Colour". Applying
it sets the selected clips' adjust values in one undo step; they stay editable in the Colour tab.

### Text animation: Word drop

Folder: [`tutorials/word-drop/`](tutorials/word-drop/). A text animation moves a text clip's
letters, words or lines in, out or in a loop ([format.md, Text animations](format.md#text-animations)).

<!-- tutorial-file: word-drop/pack.json -->
```json
{
  "format": "renderly-pack",
  "formatVersion": 1,
  "id": "tutorial.word-drop",
  "version": "1.0.0",
  "name": "Word drop",
  "description": "Tutorial: a text animation.",
  "author": {
    "name": "Renderly contributors"
  },
  "license": "CC0-1.0",
  "requires": {
    "renderly": ">=1.0",
    "inputs": []
  },
  "items": [
    {
      "type": "textAnimation",
      "path": "text-animations/word-drop/text-animation.json"
    }
  ]
}
```

One animator cuts the text into words and passes over them in reading order. `spread: 0.6` makes
the words overlap: each starts before the one before it has landed. Positions are in em (the font
size), so the drop looks the same at any text size, and every property ends as the text was set,
as an `in` animation must:

<!-- tutorial-file: word-drop/text-animations/word-drop/text-animation.json -->
```json
{
  "id": "word-drop",
  "name": "Word drop",
  "description": "Words fall into place one after another, coming into focus.",
  "category": "in",
  "kind": "in",
  "duration": 1,
  "animators": [
    {
      "unit": "word",
      "order": "forward",
      "spread": 0.6,
      "properties": {
        "position": [
          { "t": 0, "v": [0, -0.6], "ease": "easeOut" },
          { "t": 1, "v": [0, 0] }
        ],
        "opacity": [
          { "t": 0, "v": 0, "ease": "easeOut" },
          { "t": 1, "v": 1 }
        ],
        "blur": [
          { "t": 0, "v": 0.3, "ease": "easeOut" },
          { "t": 1, "v": 0 }
        ]
      }
    }
  ]
}
```

**Try it.** Install the folder, add a text (<kbd>T</kbd>), and open the inspector's **Animation**
tab. Choose Word drop in the **In** slot and play.

### Caption style: Marker

Folder: [`tutorials/marker-captions/`](tutorials/marker-captions/). A caption style draws a caption
clip's pages and animates its words by their timing
([format.md, Caption styles](format.md#caption-styles)).

<!-- tutorial-file: marker-captions/pack.json -->
```json
{
  "format": "renderly-pack",
  "formatVersion": 1,
  "id": "tutorial.marker-captions",
  "version": "1.0.0",
  "name": "Marker captions",
  "description": "Tutorial: a caption style.",
  "author": {
    "name": "Renderly contributors"
  },
  "license": "CC0-1.0",
  "requires": {
    "renderly": ">=1.0",
    "inputs": []
  },
  "items": [
    {
      "type": "captionStyle",
      "path": "caption-styles/marker/caption-style.json"
    }
  ]
}
```

`base` patches the default caption style (bolder, a little larger). Two word animators do the
rest: words still to come (`"select": "upcoming"`) get a see-through white, and the word being
spoken (`"select": "active"`) gets a yellow box behind dark letters. A property with a single key
holds that value for as long as the word is selected. `placement` keeps the block near the bottom,
at most 80% of the frame wide:

<!-- tutorial-file: marker-captions/caption-styles/marker/caption-style.json -->
```json
{
  "id": "marker",
  "name": "Marker",
  "description": "Words still to come are dimmed; the word being spoken gets a yellow marker behind it.",
  "category": "highlight",
  "tags": ["marker", "highlight"],
  "base": {
    "font": { "weight": 700 },
    "size": 68
  },
  "words": [
    {
      "select": "upcoming",
      "properties": {
        "fill": [{ "t": 0, "v": "#ffffff99" }]
      }
    },
    {
      "select": "active",
      "properties": {
        "box": [{ "t": 0, "v": "#ffd23cff" }],
        "fill": [{ "t": 0, "v": "#111111ff" }]
      }
    }
  ],
  "placement": { "anchor": "bottom", "margin": 0.12, "maxWidth": 0.8 }
}
```

**Try it.** Install the folder, select a caption clip (or generate captions first; see the user
guide's [captions page](../guide/text-and-captions.md)), open the library's **Captions** tab and
choose Marker in its caption style list.

### Generator: Night sky

Folder: [`tutorials/night-sky/`](tutorials/night-sky/). A generator is shader passes with no source
picture ([format.md, Generators](format.md#generators)): it makes one. It becomes a clip of its own
on a video track. Night sky puts one star in each cell of a grid and lets it twinkle.

<!-- tutorial-file: night-sky/pack.json -->
```json
{
  "format": "renderly-pack",
  "formatVersion": 1,
  "id": "tutorial.night-sky",
  "version": "1.0.0",
  "name": "Night sky",
  "description": "Tutorial: a generator that draws twinkling stars.",
  "author": {
    "name": "Renderly contributors"
  },
  "license": "CC0-1.0",
  "requires": {
    "renderly": ">=1.0",
    "inputs": []
  },
  "items": [
    {
      "type": "generator",
      "path": "generators/night-sky/generator.json"
    }
  ]
}
```

The item looks like an effect's, without a `slot` and without `inputs` on its pass, and with the
`duration` a new clip lasts. The sky's colour has `"alpha": true`, so a person can make the sky
see-through and lay the stars over footage:

<!-- tutorial-file: night-sky/generators/night-sky/generator.json -->
```json
{
  "id": "night-sky",
  "name": "Night sky",
  "description": "Twinkling stars on a night sky, or on nothing.",
  "category": "background",
  "tags": ["stars", "night", "sky"],
  "shader": "glsl300es",
  "duration": 5,
  "params": [
    { "key": "color", "type": "color", "default": "#0b1230", "alpha": true },
    { "key": "density", "type": "range", "min": 2, "max": 40, "default": 16 },
    { "key": "speed", "type": "range", "min": 0, "max": 4, "default": 1 }
  ],
  "uniforms": { "u_beat": "time * speed" },
  "passes": [{ "frag": "night-sky.frag", "target": "out" }]
}
```

Randomness comes from `rl_hash` with `u_seed`, so the stars stay put from frame to frame and in
export, and every new clip gets a sky of its own. Only the brightness moves, with the shaped uniform
`u_beat`. Write the result premultiplied:

<!-- tutorial-file: night-sky/generators/night-sky/night-sky.frag -->
```glsl
// Night sky: one star in each cell of a grid, at a random place in it, that twinkles.

void main() {
  vec2 grid = v_uv * vec2(rl_aspect(), 1.0) * p_density;
  uvec2 cell = uvec2(floor(grid));
  // Three random numbers for this cell, the same on every frame.
  float x = rl_unit(rl_hash(uvec4(cell, 1u, u_seed)));
  float y = rl_unit(rl_hash(uvec4(cell, 2u, u_seed)));
  float size = rl_unit(rl_hash(uvec4(cell, 3u, u_seed)));

  // Kept away from the cell's edges, so no star is cut off.
  vec2 place = mix(vec2(0.2), vec2(0.8), vec2(x, y));
  float radius = mix(0.02, 0.12, size * size * size);
  float star = 1.0 - smoothstep(0.0, radius, length(fract(grid) - place));

  // Each star has its own phase; speed 0 stops the twinkling.
  star *= 0.7 + 0.3 * sin(u_beat * 3.0 + x * rl_TAU);

  // White stars over the sky's colour, premultiplied.
  vec4 sky = rl_premultiply(p_color);
  o_color = vec4(vec3(star), star) + sky * (1.0 - star);
}
```

**Try it.** Open Pack Studio and choose the folder: the stars show by themselves, and the
determinism check passes. Installed, it is in the **Generators** tab: click it and a 5-second clip
goes onto a video track at the playhead, with its parameters in the inspector's **Generator** tab.

**Next steps.** Keep sizes in shares of the frame's height (`v_uv * vec2(rl_aspect(), 1.0)`), as
here, so a clip looks the same at every output size; the app's own generators are in
`packs/builtin/generators/`.

## Publishing

Packs reach the store through the registry repository: you open a pull request that adds your
pack's folder, its checks run, a reviewer looks at it, and merging publishes it. How to submit is
in `registry/CONTRIBUTING.md` (the registry's own copy of these documents lives in `registry/`, and
`registry/README.md` names the live repository). The checks are `renderly-pack check`, which you
can run on a copy of the registry before opening a pull request: the validator, the folder name,
the licence, size limits, no external URLs, the version rules, then shader compile, determinism,
transition endpoints, frame time (on a GPU) and previews, with the bot's comment in
`comment.md`. Before you submit:

- Choose a licence from the allow-list in [format.md, Versions and licences](format.md#versions-and-licences).
  Packs under CC-BY-4.0 need an `attribution`.
- Never change a version once others have it: projects pin `id@version` and the content hash, and
  refuse any other copy. A fix is a new version.
- `renderly-pack build` makes the archive and the hashes the registry will check.

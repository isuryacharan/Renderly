# Writing a pack

This guide takes you from an empty folder to an effect, transition or filter you can see in the
editor, and covers the rules that keep packs fast and predictable. The full reference for every
field is [format.md](format.md); this page links to it rather than repeating it.

- [Getting started](#getting-started)
- [The command-line tool](#the-command-line-tool)
- [Shader conventions](#shader-conventions)
- [The seek rule](#the-seek-rule)
- [Parameters and the vocabulary](#parameters-and-the-vocabulary)
- [Performance](#performance)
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

There is a template per item type: `new effect`, `new transition`, `new filter`. Each one is a
complete, working pack that passes the validator with no issues. Pick an id that is yours:
reverse-dotted lowercase words, such as `yourname.glow`. `builtin.` is reserved for the app.

**2. Open it in the editor.** Open Pack Studio from the toolbar (or "Pack Studio" in the command
palette) and choose the folder. Studio shows the item on a sample picture, or an effect on the
clip you have selected, reloads it whenever you save a file, builds the parameter panel from the
manifest, and runs the determinism and transition checks as you work. A pack open in Studio is
for this session only: it is never saved into a project. To use it in a project, build it
(`renderly-pack build`) and install the archive.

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

## Publishing

The store's registry, where packs are submitted by pull request, is not open yet (its documents
are drafted in `registry/`; see its CONTRIBUTING.md). Its checks are `renderly-pack check`, which
you can run on a copy of the registry before opening a pull request: the validator, the folder
name, the licence, size limits, no external URLs, the version rules, then shader compile,
determinism, transition endpoints, frame time (on a GPU) and previews, with the bot's comment in
`comment.md`. Until the registry is open:

- Choose a licence from the allow-list in [format.md, Versions and licences](format.md#versions-and-licences).
  Packs under CC-BY-4.0 need an `attribution`.
- Never change a version once others have it: projects pin `id@version` and the content hash, and
  refuse any other copy. A fix is a new version.
- `renderly-pack build` makes the archive and the hashes the registry will check.

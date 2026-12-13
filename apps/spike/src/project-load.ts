// S1.8: the benchmark driven from a real project. With `?project` on the preview page, every edit
// list the benchmark loads is first built as a Renderly project through the typed commands
// (tracks, clips, transforms, colour, texts, pack effects), evaluated by core `evaluateSequence`, lowered by engine
// `cutsFromGraph` (as the editor does), and sent through the engine's in-place `update` (as the
// editor does). The lowered list must equal the benchmark's own; `window.projectCheck` says so.

import {
  createId,
  evaluateSequence,
  newProject,
  ProjectStore,
  NO_GRADE_VALUES,
  type Command,
  type EffectUse,
  type Project,
} from "@renderly/core";
import {
  cutsFromGraph,
  IDENTITY,
  toTransform,
  type Cut,
  type LoadedTimeline,
  type Preview,
  type Size,
  type Transform,
} from "@renderly/engine";
import type { MediaInput } from "@renderly/media";

export interface ProjectCheck {
  cuts: number;
  exact: boolean;
  firstDifference: string | null;
}

/** JSON with object keys sorted, so two equal values print the same whatever their key order. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : v,
  );

const normalise = (cuts: readonly Cut[]) =>
  cuts
    .map((cut) => {
      const t = toTransform(cut.transform);
      return {
        // Stickers, texts and adjustment layers read no source (a sticker's is ignored).
        source: cut.adjustment || cut.text || cut.shape || cut.sticker ? -1 : cut.source,
        sticker: cut.sticker ?? null,
        in: cut.in,
        out: cut.out,
        start: cut.start,
        layer: cut.layer ?? 0,
        motionBlur: cut.motionBlur !== undefined,
        adjustment: cut.adjustment === true,
        text: cut.text ?? null,
        shape: cut.shape ?? null,
        transform: {
          ...t,
          grade: { ...NO_GRADE_VALUES, ...t.grade },
          // An effect's seed comes from its clip's and its own ids, which the project makes.
          effects: t.effects.map((effect) => ({ ...effect, seed: 0 })),
        },
      };
    })
    .sort((a, b) => a.layer - b.layer || a.start - b.start);

const ZERO = 1e-12;
const isGraded = (grade: Partial<Record<string, number>>) =>
  Object.values(grade).some((v) => Math.abs(v ?? 0) > ZERO);

/**
 * The transform component for a cut's transform, or null when it is the identity and the cut has
 * no keys or motion blur (S5.6), which go into the transform as the inspector writes them.
 */
function transformComponent(t: Transform, cut: Cut) {
  const fields = {
    position: [t.x, t.y],
    scale: [t.scaleX, t.scaleY],
    rotation: t.rotation,
    anchor: [t.anchorX, t.anchorY],
    flipX: t.flipX,
    flipY: t.flipY,
    opacity: t.opacity,
  };
  const identity = {
    position: [IDENTITY.x, IDENTITY.y],
    scale: [IDENTITY.scaleX, IDENTITY.scaleY],
    rotation: IDENTITY.rotation,
    anchor: [IDENTITY.anchorX, IDENTITY.anchorY],
    flipX: IDENTITY.flipX,
    flipY: IDENTITY.flipY,
    opacity: IDENTITY.opacity,
  };
  const extra = {
    ...(cut.keys ? { keys: cut.keys } : {}),
    ...(cut.motionBlur ? { motionBlur: true } : {}),
  };
  return canonical(fields) === canonical(identity) && !cut.keys && !cut.motionBlur
    ? null
    : { type: "transform", ...fields, ...extra };
}

/**
 * The colour components for a cut's grade and LUT: `adjust` (S2.6), and the curves, HSL bands
 * and colour wheels (S6.1-S6.3), each its own component as the inspector writes them.
 */
function colourComponents(t: Transform) {
  const { curves, hsl, wheels, ...adjust } = t.grade;
  return [
    ...(isGraded(adjust) ? [{ type: "adjust", ...adjust }] : []),
    ...(curves ? [{ type: "curves", ...curves }] : []),
    ...(hsl ? [{ type: "hsl", ...hsl }] : []),
    ...(wheels ? [{ type: "wheels", ...wheels }] : []),
    ...(t.lut ? [{ type: "lut", lut: t.lut, intensity: t.lutIntensity }] : []),
  ];
}

/**
 * Builds the project for `cuts` over `sources` (with their opened sizes and durations), as the
 * editor would: footage on video tracks, adjustment layers on effect tracks, shapes on video tracks, texts on text tracks
 * (`text.add`, then their animations), LUTs added to the project (`lut.add`) and pack effects put
 * on clips with `effect.add`. Each layer is one track, in layer order.
 */
function buildProject(
  info: { width: number; height: number; duration: number }[],
  cuts: readonly Cut[],
  size: Size,
  lutSizes: ReadonlyMap<string, number>,
): { project: Project; mediaIds: string[] } {
  const project = newProject("Benchmark", { width: size.width, height: size.height, fps: [60, 1] });
  const store = new ProjectStore(project);
  const run = (command: Command) => {
    const result = store.dispatch(command);
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
  };
  const mediaIds = info.map(() => createId());
  run({
    type: "media.import",
    payload: {
      items: info.map((source, i) => ({
        id: mediaIds[i],
        name: `source-${i}`,
        link: "copy",
        path: `media/source-${i}`,
        fingerprint: { size: 1, modified: 0, head: "bench" },
        duration: source.duration,
        video: { width: source.width, height: source.height, fps: [60, 1], codec: "avc" },
      })),
    },
  });
  const sequence = store.project.sequences[0];
  if (!sequence) throw new Error("No sequence");
  const luts = [...new Set(cuts.map((cut) => toTransform(cut.transform).lut).filter(Boolean))];
  for (const id of luts)
    run({
      type: "lut.add",
      payload: { id, name: id, size: lutSizes.get(id) ?? 33, file: `luts/${id}.cube` },
    });
  const layers = [...new Set(cuts.map((cut) => cut.layer ?? 0))].sort((a, b) => a - b);
  const tracks = new Map(layers.map((layer) => [layer, createId()]));
  for (const layer of layers) {
    const on = cuts.filter((cut) => (cut.layer ?? 0) === layer);
    const kind = on.some((cut) => cut.adjustment)
      ? "effect"
      : on.some((cut) => cut.text)
        ? "text"
        : "video";
    run({
      type: "track.add",
      payload: { sequence: sequence.id, id: tracks.get(layer), kind },
    });
  }
  const effects: { clip: string; uses: EffectUse[] }[] = [];
  for (const layer of layers) {
    const track = tracks.get(layer);
    const clips = [];
    for (const cut of cuts.filter((c) => (c.layer ?? 0) === layer)) {
      const t = toTransform(cut.transform);
      const id = createId();
      if (t.effects.length > 0) effects.push({ clip: id, uses: t.effects });
      if (cut.text) {
        const { content, style, runs, boxMode, width, animation } = cut.text;
        run({
          type: "text.add",
          payload: {
            track,
            id,
            start: cut.start,
            duration: cut.out - cut.in,
            content,
            style,
            runs,
            boxMode,
            width,
            position: [t.x, t.y],
          },
        });
        for (const [slot, use] of Object.entries(animation ?? {}))
          run({ type: "text.setAnimation", payload: { clips: [id], slot, animation: use } });
        continue;
      }
      const transform = transformComponent(t, cut);
      const components = [
        ...(transform ? [transform] : []),
        ...colourComponents(t),
        ...(cut.shape ? [{ type: "shape", ...cut.shape }] : []),
      ];
      const sticker = cut.sticker && stickerRef(cut.sticker);
      clips.push(
        cut.adjustment || cut.shape
          ? { id, start: cut.start, duration: cut.out - cut.in, components }
          : sticker
            ? { id, sticker, start: cut.start, duration: cut.out - cut.in, in: cut.in, components }
            : {
                id,
                media: mediaIds[cut.source],
                start: cut.start,
                duration: cut.out - cut.in,
                in: cut.in,
                components,
              },
      );
    }
    if (clips.length > 0) run({ type: "clip.add", payload: { track, clips } });
  }
  for (const { clip, uses } of effects)
    for (const use of uses)
      run({
        type: "effect.add",
        payload: {
          clips: [clip],
          id: use.id,
          pack: use.pack,
          item: use.item,
          version: use.version,
          ...(use.hash ? { hash: use.hash } : {}),
          params: use.params,
        },
      });
  return { project: store.project, mediaIds };
}

/** What `buildProject` does not write, so a project built from such a cut would lack it. */
const NOT_BUILT = [
  "freeze",
  "timing",
  "pair",
  "parents",
  "cameras",
  "matte",
  "matteSource",
  "reverse",
  "retime",
  "chain",
  "clock",
] as const satisfies readonly (keyof Cut)[];

/** Whether `buildProject` can write all of `cut` (links, S7.6, sit on its first keys). */
const buildable = (cut: Cut) =>
  NOT_BUILT.every((field) => cut[field] === undefined) &&
  toTransform(cut.transform).blend === "normal" &&
  !Object.values(cut.keys ?? {}).some((keys) => (keys as { drive?: unknown }[])[0]?.drive);

/** A sticker clip's item from the key the engine names it by, `pack/item@version`. */
function stickerRef(key: string) {
  const match = /^(.+)\/(.+)@(.+)$/.exec(key);
  if (!match) throw new Error(`not a sticker key: ${key}`);
  return { pack: match[1], item: match[2], version: match[3] };
}

/** Replaces `preview.load` and `preview.open` with the project route. */
export function routeThroughProject(preview: Preview, report: (check: ProjectCheck) => void): void {
  const direct = preview.load.bind(preview);
  // The project names a LUT with its size (`lut.add`); the benchmark gives the data to the preview.
  const lutSizes = new Map<string, number>();
  const setLut = preview.setLut.bind(preview);
  preview.setLut = (id, lut) => {
    if (lut) lutSizes.set(id, lut.size);
    setLut(id, lut);
  };
  const load = async (
    sources: MediaInput[],
    cuts: Cut[] | null,
    size?: Size,
  ): Promise<LoadedTimeline> => {
    // An edit list with something the project would lack is played as it is, and not counted.
    if (cuts && !cuts.every(buildable)) return direct(sources, cuts, size);
    // Open the files once (no cuts) to learn their sizes and lengths, as an import would.
    const opened = await direct(sources, []);
    const info = opened.sources.map((result) =>
      result.ok ? { width: result.width, height: result.height, duration: result.duration } : null,
    );
    if (info.some((i) => i === null)) return opened;
    const known = info as { width: number; height: number; duration: number }[];
    const list = cuts ?? [{ source: 0, in: 0, out: known[0]?.duration ?? 0, start: 0 }];
    const bottom = list.find((cut) => (cut.layer ?? 0) === 0) ?? list[0];
    const frameSize = size ?? known[bottom?.source ?? 0] ?? { width: 1920, height: 1080 };
    const { project, mediaIds } = buildProject(known, list, frameSize, lutSizes);
    const sequence = project.sequences[0];
    if (!sequence) throw new Error("No sequence");
    const lowered = cutsFromGraph(evaluateSequence(project, sequence.id), (media) => {
      const index = mediaIds.indexOf(media);
      return index < 0 ? null : index;
    });
    const a = normalise(list);
    const b = normalise(lowered);
    const index = a.findIndex((cut, i) => canonical(cut) !== canonical(b[i]));
    report({
      cuts: lowered.length,
      exact: a.length === b.length && index < 0,
      firstDifference:
        index < 0 ? null : `${JSON.stringify(a[index])} became ${JSON.stringify(b[index])}`,
    });
    // As the editor does: start empty at the sequence size, then update in place.
    await direct([], [], { width: sequence.width, height: sequence.height });
    const loaded = await preview.update(sources, lowered, {
      width: sequence.width,
      height: sequence.height,
    });
    return { ...loaded, sources: opened.sources };
  };
  preview.load = load;
  preview.open = async (input) => {
    const loaded = await load([input], null);
    return {
      video: loaded.sources[0] ?? {
        ok: false,
        reason: "unsupported-format",
        detail: "Nothing loaded",
      },
      audio: loaded.audio[0] ?? { ok: false, reason: "no-audio-track" },
    };
  };
}

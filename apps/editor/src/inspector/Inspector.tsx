// The inspector: follows the timeline selection. Nothing selected shows the project's settings and
// the sequence's canvas; selected picture clips show their transform, blending and crop. With
// several clips selected, a value they share is shown, and one they do not is "mixed" (an en
// dash); an edit applies to all of them in one step. A drag (slider or label) is one store
// gesture: one undo step, Escape cancels.

import {
  imageOf,
  isStill,
  BLEND_MODES,
  componentDefaults,
  isSeparated,
  keyFields,
  pairAt,
  valueAt,
  type BlendMode,
  isAdjustment,
  isCamera,
  isGenerator,
  isNull,
  isShape,
  captionsOf,
  isCaptionTrack,
  isText,
  type Clip,
  type Key,
  type KeyValue,
  type Gesture,
  type Project,
  type ProjectStore,
  type Sequence,
  type ViewStore,
} from "@renderly/core";
import {
  Select,
  Tabs,
  IconButton,
  PropertyChoice,
  PropertyRow,
  PropertySection,
  useToast,
  type EasePreset,
  type KeyframeState,
} from "@renderly/ui/react";
import { useRef, useState, useSyncExternalStore } from "react";
import { ActionButton, ActionTextButton, useActions } from "../actions/react";
import { t } from "../i18n";
import { behaviourState } from "./key-behaviour";
import { AudioSection } from "./AudioSection";
import { AudioEffectsSection } from "./AudioEffectsSection";
import { CanvasSection } from "./CanvasSection";
import { SpeedSection } from "./SpeedSection";
import { RetimeSection } from "./RetimeSection";
import { AnimationSection } from "./AnimationSection";
import { itemLibrary } from "../items/library";
import { ColourSection } from "./ColourSection";
import { DuckingSection } from "./DuckingSection";
import { CutoutSection } from "./CutoutSection";
import { EffectsSection, GeneratorSection } from "./EffectsSection";
import { generatorName } from "../effects/generators";
import { ChromaKeySection, MaskSection } from "./MaskSection";
import { TransitionSection } from "./TransitionSection";
import { ShapeSection } from "./ShapeSection";
import { shapeLabel } from "../shapes/shape";
import { CaptionLookSection, TextSection } from "./TextSection";
import { TextAnimationSection } from "./TextAnimationSection";
import { CameraSection } from "./CameraSection";
import { ParentRow } from "./ParentRow";
import { useExpressions } from "../links/expressions";
import { shownClip } from "../links/properties";
import { MatteSection } from "./MatteSection";
import type { ProjectLuts } from "../colour/luts";
import type { ProjectPictures } from "../colour/pictures";
import { CompoundContentsCache } from "../compound/contents";
import { CompoundSection } from "./CompoundSection";
import { inspectorTabs, rememberTab, shownTab, storedTab, type InspectorTab } from "./tabs";

export type Fields = Record<string, unknown> & { keys?: Record<string, Key[]> };

interface Transform {
  keys?: Partial<Record<Animatable, Key[]>>;
  position: [number, number];
  scale: [number, number];
  uniform: boolean;
  rotation: number;
  anchor: [number, number];
  flipX: boolean;
  flipY: boolean;
  opacity: number;
  fit: "fit" | "fill" | "stretch";
  motionBlur: boolean;
}

interface Crop {
  keys?: Partial<Record<CropEdge, Key[]>>;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The transform's fields that keyframes can animate. */
type Animatable = "position" | "scale" | "rotation" | "anchor" | "opacity";
const ANIMATABLE: Animatable[] = ["position", "scale", "rotation", "anchor", "opacity"];
type CropEdge = "left" | "top" | "right" | "bottom";
const CROP_EDGES: CropEdge[] = ["left", "top", "right", "bottom"];

/** A clip's component of `type`, with every field it does not set at its default. */
function componentOf<T>(clip: Clip, type: string): T {
  const found = clip.components.find((c) => (c as { type: string }).type === type);
  return { ...componentDefaults(type), ...(found as object | undefined) } as T;
}

/** A component as shown at clip time `t`: animated fields at their value there. */
function atTime<T extends Fields>(component: T, fields: readonly string[], t: number): T {
  if (!component.keys) return component;
  const shown = { ...component } as Record<string, unknown>;
  for (const field of fields) {
    const keys = component.keys[field];
    if (keys && keys.length > 0) shown[field] = valueAt(keys, t) as KeyValue;
    // A pair keyed per axis (S5.3) reads each axis from its own keys.
    else if (isSeparated(component, field)) shown[field] = pairAt(component, field, t);
  }
  return shown as T;
}

/** The value all `items` share, or null when they differ. */
function shared<T>(items: readonly T[]): T | null {
  const first = items[0];
  if (first === undefined) return null;
  return items.every((item) => Object.is(item, first)) ? first : null;
}

export function Inspector({
  store,
  project,
  view,
  readOnly,
  luts,
}: {
  store: ProjectStore;
  project: Project;
  view: ViewStore;
  readOnly: boolean;
  luts: ProjectLuts;
}) {
  const selection = useSyncExternalStore(
    (listener) => view.select((s) => s.selection, listener),
    () => view.get().selection,
  );
  const [wanted, setWanted] = useState<InspectorTab>(() => storedTab());
  const sequence =
    project.sequences.find((s) => s.id === view.get().sequence) ?? project.sequences[0];
  const clips = pictureClips(sequence, selection);
  const [contents] = useState(() => new CompoundContentsCache());
  const sounding = soundClips(project, sequence, selection, contents);
  const captions = captionClipsOf(sequence, selection);
  if (!sequence || (clips.length === 0 && sounding.length === 0 && captions.length === 0))
    return (
      <ProjectProperties
        store={store}
        project={project}
        sequence={sequence}
        readOnly={readOnly}
        pictures={luts.pictures}
      />
    );
  const all = new Set([...clips, ...sounding, ...captions]);
  const first = [...all][0];
  // Speed applies to clips that play media or a compound's sequence (not text, not a still image).
  const timed = [...all].filter(
    (clip) => (clip.media !== undefined && !isStill(project, clip)) || clip.sequence !== undefined,
  );
  const generators = clips.filter(isGenerator);
  const compounds = clips.filter((clip) => clip.sequence !== undefined);
  // Footage that moves (S9.5): clips with a picture from a file that plays.
  const filmed = clips.filter(
    (clip) => clip.media !== undefined && !imageOf(project, clip) && clip.speed > 0,
  );
  // Adjustment layers have no picture of their own: only their opacity and colour apply.
  // Cameras (S7.4) film what is below them: their viewfinder and camera moves, nothing that draws.
  const cameras = clips.filter(isCamera);
  const pictures = clips.filter((clip) => !isAdjustment(clip) && !isCamera(clip));
  const adjustments = clips.filter(isAdjustment);
  // Nulls (S7.3) only place their children: a transform and nothing that draws.
  const nulls = pictures.filter(isNull);
  const drawn = clips.filter((clip) => !isNull(clip) && !isCamera(clip));
  const drawnPictures = pictures.filter((clip) => !isNull(clip));
  // Text clips (S4.3): their Text tab, and transform, blending, mask, animation and effects; the
  // crop, key, colour and transitions are for pictures with a source.
  const texts = pictures.filter(isText);
  // Shapes (S10.3): the same, with their Shape tab.
  const shapes = pictures.filter(isShape);
  const sourced = drawnPictures.filter((clip) => !isText(clip) && !isShape(clip));
  // People are looked for in footage: not in a sticker or a compound (S11.1).
  const footage = sourced.filter((clip) => clip.media);
  // People are found in footage, not in image files (decisions 0059 and 0064).
  const people = footage.filter((clip) => !imageOf(project, clip));
  const tabs = inspectorTabs({
    pictures: pictures.length,
    adjustments: adjustments.length,
    clips: clips.length,
    timed: timed.length,
    sounding: sounding.length,
    texts: texts.length,
    shapes: shapes.length,
    captions: captions.length,
    nulls: nulls.length,
    compounds: compounds.length,
    generators: generators.length,
    cameras: cameras.length,
  });
  // The last tab chosen stays chosen while the selection has it; otherwise the first one shows.
  const tab = shownTab(tabs, wanted);
  const choose = (next: string) => {
    setWanted(next as InspectorTab);
    rememberTab(next as InspectorTab);
  };
  return (
    <div className="inspector">
      <p className="inspector__subject text-small">
        {all.size === 1
          ? clipName(project, first)
          : t("inspector.subject.count", { count: all.size })}
      </p>
      <Tabs
        id={TABS_ID}
        size="sm"
        label={t("inspector.tabs")}
        tabs={tabs.map((id) => ({ id, label: TAB_LABELS[id] }))}
        value={tab}
        controls={`${TABS_ID}-panel`}
        onChange={choose}
      />
      {/* Only the chosen tab is mounted, so nothing hidden can take focus. */}
      <div
        className="inspector__panel"
        id={`${TABS_ID}-panel`}
        role="tabpanel"
        aria-labelledby={`${TABS_ID}-${tab}`}
      >
        {tab === "captions" && (
          <CaptionLookSection
            store={store}
            project={project}
            clips={captions}
            readOnly={readOnly}
          />
        )}
        {tab === "text" && (
          <TextSection store={store} project={project} clips={texts} readOnly={readOnly} />
        )}
        {tab === "generator" && (
          <GeneratorSection store={store} clips={generators} readOnly={readOnly} />
        )}
        {tab === "shape" && <ShapeSection store={store} clips={shapes} readOnly={readOnly} />}
        {tab === "video" && (
          <>
            {compounds.length === 1 && all.size === 1 && (
              <CompoundSection project={project} clip={compounds[0] as Clip} />
            )}
            {pictures.length > 0 && (
              <>
                <TransformSection
                  store={store}
                  project={project}
                  sequence={sequence}
                  clips={pictures}
                  readOnly={readOnly}
                />
                {drawnPictures.length > 0 && (
                  <BlendSection store={store} clips={drawnPictures} readOnly={readOnly} />
                )}
                {sourced.length > 0 && (
                  <>
                    <CropSection store={store} clips={sourced} readOnly={readOnly} />
                    {/* In the order the picture goes through them: the cut-out, the key, then
                        (after its colour and effects) the mask. */}
                    {people.length > 0 && (
                      <CutoutSection store={store} clips={people} readOnly={readOnly} />
                    )}
                    <ChromaKeySection store={store} clips={sourced} readOnly={readOnly} />
                  </>
                )}
                {drawnPictures.length > 0 && (
                  <MaskSection store={store} clips={drawnPictures} readOnly={readOnly} />
                )}
                {drawnPictures.length === 1 && (
                  <MatteSection
                    store={store}
                    project={project}
                    sequence={sequence}
                    clip={drawnPictures[0] as Clip}
                    readOnly={readOnly}
                    name={clipName}
                  />
                )}
              </>
            )}
            {cameras.length > 0 && (
              <CameraSection
                store={store}
                project={project}
                sequence={sequence}
                clips={cameras}
                readOnly={readOnly}
              />
            )}
            {adjustments.length > 0 && pictures.length === 0 && (
              <AdjustmentLayerSection store={store} clips={adjustments} readOnly={readOnly} />
            )}
          </>
        )}
        {tab === "animation" && (
          <>
            {texts.length > 0 && (
              <TextAnimationSection store={store} clips={texts} readOnly={readOnly} />
            )}
            <AnimationSection clips={[...pictures, ...cameras]} readOnly={readOnly} />
          </>
        )}
        {tab === "colour" && (
          <ColourSection
            store={store}
            project={project}
            sequence={sequence}
            clips={drawn.filter((clip) => !isText(clip) && !isShape(clip))}
            readOnly={readOnly}
            luts={luts}
          />
        )}
        {tab === "effects" && <EffectsSection store={store} clips={drawn} readOnly={readOnly} />}
        {tab === "transition" && (
          <TransitionSection
            store={store}
            sequence={sequence}
            clips={sourced.filter((clip) => clip.sequence === undefined && !isGenerator(clip))}
            readOnly={readOnly}
          />
        )}
        {tab === "audio" && (
          <>
            <AudioSection store={store} project={project} clips={sounding} readOnly={readOnly} />
            <DuckingSection sequence={sequence} clips={sounding} readOnly={readOnly} />
            <AudioEffectsSection
              store={store}
              sequence={sequence}
              clips={sounding}
              readOnly={readOnly}
            />
          </>
        )}
        {tab === "speed" && (
          <>
            <SpeedSection store={store} clips={timed} readOnly={readOnly} />
            {filmed.length > 0 && (
              <RetimeSection store={store} clips={filmed} readOnly={readOnly} />
            )}
          </>
        )}
      </div>
    </div>
  );
}

const TABS_ID = "inspector-tab";

const TAB_LABELS: Record<InspectorTab, string> = {
  captions: t("inspector.tab.captions"),
  text: t("inspector.tab.text"),
  generator: t("inspector.tab.generator"),
  shape: t("inspector.tab.shape"),
  video: t("inspector.tab.video"),
  animation: t("inspector.tab.animation"),
  colour: t("inspector.tab.colour"),
  effects: t("inspector.tab.effects"),
  transition: t("inspector.tab.transition"),
  audio: t("inspector.tab.audio"),
  speed: t("inspector.tab.speed"),
};

/**
 * Selected clips with sound: audio clips, video clips over media with audio, and compound clips
 * something sounds in.
 */
function soundClips(
  project: Project,
  sequence: Sequence | undefined,
  selection: readonly string[],
  contents: CompoundContentsCache,
): Clip[] {
  const wanted = new Set(selection);
  const withSound = new Set(project.media.filter((m) => m.audio).map((m) => m.id));
  return (
    sequence?.tracks
      .filter((track) => track.kind === "audio" || track.kind === "video")
      .flatMap((track) => track.clips)
      .filter(
        (clip) =>
          wanted.has(clip.id) &&
          (clip.sequence !== undefined
            ? (contents.get(project, clip.sequence)?.sounds.length ?? 0) > 0
            : clip.media !== undefined && withSound.has(clip.media)),
      ) ?? []
  );
}

/** Selected caption clips, in timeline order. */
function captionClipsOf(sequence: Sequence | undefined, selection: readonly string[]): Clip[] {
  const wanted = new Set(selection);
  return (
    sequence?.tracks
      .filter(isCaptionTrack)
      .flatMap((track) => track.clips)
      .filter((clip) => wanted.has(clip.id)) ?? []
  );
}

/** Selected clips on picture tracks (the transform applies to them), in timeline order. */
function pictureClips(sequence: Sequence | undefined, selection: readonly string[]): Clip[] {
  const wanted = new Set(selection);
  return (
    sequence?.tracks
      // Caption tracks have a tab of their own (`captionClipsOf`).
      .filter((track) => track.kind !== "audio" && !isCaptionTrack(track))
      .flatMap((track) => track.clips)
      .filter((clip) => wanted.has(clip.id)) ?? []
  );
}

/** An adjustment layer's own setting: how much of its grade it mixes in. */
function AdjustmentLayerSection({
  store,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  clips: Clip[];
  readOnly: boolean;
}) {
  const { pick, handlers, keyframe } = useComponentEditor<Transform & Fields>(
    store,
    clips,
    "transform",
    ["opacity"],
    readOnly,
  );
  return (
    <PropertySection title={t("inspector.adjustmentLayer")} resetDisabled onReset={() => {}}>
      <p className="inspector__note text-small">{t("inspector.adjustmentLayer.note")}</p>
      <PropertyRow
        label={t("inspector.adjustmentLayer.amount")}
        keyframe={keyframe(["opacity"])}
        value={pick((t) => t.opacity)}
        min={0}
        max={1}
        step={0.01}
        display={100}
        unit="%"
        defaultValue={1}
        {...handlers("opacity")}
      />
    </PropertySection>
  );
}

export function clipName(project: Project, clip: Clip | undefined): string {
  if (!clip) return "";
  const captions = captionsOf(clip);
  if (captions) return captions.words.map((w) => w.text).join(" ") || t("inspector.tab.captions");
  if (isNull(clip)) return t("inspector.null");
  if (isCamera(clip)) return t("inspector.camera");
  if (isAdjustment(clip)) return t("inspector.adjustmentLayer");
  if (isText(clip)) return textLabel(clip) || t("inspector.tab.text");
  const generator = generatorName(clip);
  if (generator !== null) return generator;
  if (isShape(clip)) return shapeLabel(clip);
  if (clip.media !== undefined)
    return project.media.find((m) => m.id === clip.media)?.name ?? t("inspector.clip");
  return project.sequences.find((s) => s.id === clip.sequence)?.name ?? t("inspector.clip");
}

/** A text clip's words on one line, as its name. */
export function textLabel(clip: Clip): string {
  const text = clip.components.find((c) => (c as { type: string }).type === "text") as
    { content?: string } | undefined;
  return (text?.content ?? "").replace(/\s+/g, " ").trim();
}

/**
 * Editing one component on the selected clips: values at the playhead, handlers for property
 * rows (a drag is one gesture), the keyframe controls, and one-step changes.
 */
export function useComponentEditor<T extends Fields>(
  store: ProjectStore,
  clips: Clip[],
  component: string,
  animatable: readonly string[],
  readOnly: boolean,
  /** One of the clips' several masks (S7.5), by id; left out, the first. */
  mask?: string,
) {
  const toast = useToast();
  const actions = useActions();
  const view = actions.ctx.view;
  const gesture = useRef<Gesture | null>(null);
  // The mask id travels as `mask` in component commands and as `effect` in keyframe ones.
  const named = mask !== undefined && component === "mask";
  const maskField = named ? { mask } : {};
  const keyTarget = named ? { effect: mask } : {};
  // Values follow the playhead, so an animated clip shows what is on screen.
  const playhead = useSyncExternalStore(
    (listener) => view.select((s) => s.playhead, listener),
    () => view.get().playhead,
  );
  const ids = clips.map((c) => c.id);
  const componentIn = (clip: Clip) =>
    named
      ? ((clip.components.find(
          (c) =>
            (c as { type?: string; id?: string }).type === "mask" &&
            (c as { id?: string }).id === mask,
        ) as T | undefined) ?? componentOf<T>(clip, component))
      : componentOf<T>(clip, component);
  const stored = clips.map(componentIn);
  // A number that follows an expression shows what it gives (S7.6).
  const sequence = store.project.sequences.find((s) =>
    s.tracks.some((track) => track.clips.some((c) => c.id === ids[0])),
  );
  const all = clips.map((clip) =>
    atTime(componentIn(shownClip(sequence, clip)), animatable, playhead - clip.start),
  );
  const expression = useExpressions(clips, stored, {
    component,
    // A mask is named by its id when it has one.
    effect: component === "mask" ? (mask ?? (stored[0]?.["id"] as string | undefined)) : undefined,
  });
  const pick = <V,>(get: (t: T) => V) => shared(all.map(get));

  /** Field changes as one command for every selected clip. */
  const payload = (field: string, value: unknown, index?: number) => ({
    clips: ids,
    component,
    ...maskField,
    field,
    ...(index === undefined ? {} : { index }),
    value,
    // Animated fields take the value into the key at the playhead; in record mode every field
    // that can animate does (S5.2).
    time: playhead,
    ...(view.get().record ? { record: true } : {}),
  });
  const report = (result: { ok: boolean; error?: { message: string } }) => {
    if (!result.ok && result.error) toast(result.error.message, { kind: "danger" });
  };
  /** Handlers for one numeric field (or one element of a pair). */
  const handlers = (field: string, index?: number, both = false) => {
    const value = (v: number) => (both ? [v, v] : v);
    const axes = [0, 1].map((i) => `${field}.${i === 0 ? "x" : "y"}`);
    return {
      expression: expression(
        both ? axes : index === undefined ? [field] : [axes[index] ?? `${field}.${index}`],
      ),
      onBegin: () => {
        if (view.get().playing) actions.run("playback.pause");
        try {
          gesture.current = store.beginGesture(
            `inspector:${component}.${field}`,
            "component.setMany",
          );
        } catch (error) {
          toast(error instanceof Error ? error.message : String(error), { kind: "danger" });
        }
      },
      onPreview: (v: number) => {
        gesture.current?.preview(payload(field, value(v), index));
      },
      onCommit: (v: number) => {
        const running = gesture.current;
        gesture.current = null;
        if (running) report(running.commit(payload(field, value(v), index)));
        else
          report(
            store.dispatch({ type: "component.setMany", payload: payload(field, value(v), index) }),
          );
      },
      onCancel: () => {
        gesture.current?.cancel();
        gesture.current = null;
      },
      disabled: readOnly,
    };
  };
  /** The keyframe control of one or more animatable fields (a pair is one field). */
  const keyframe = (fields: readonly string[]): KeyframeState => {
    const local = (clip: Clip) => playhead - clip.start;
    // A pair keyed per axis (S5.3) is its two axes' key lists.
    const listsOf = (i: number) =>
      fields.flatMap((field) => (stored[i] ? keyFields(stored[i], field) : [field]));
    const keyTimes = clips.flatMap((clip, i) =>
      listsOf(i).flatMap((field) =>
        (stored[i]?.keys?.[field] ?? []).filter((k) => k.t >= 0).map((k) => clip.start + k.t),
      ),
    );
    const animated = keyTimes.length > 0;
    const on = clips.some((clip, i) =>
      listsOf(i).some((field) => stored[i]?.keys?.[field]?.some((k) => k.t === local(clip))),
    );
    const inside = clips.filter((clip) => local(clip) >= 0 && local(clip) <= clip.duration);
    const earlier = keyTimes.filter((t) => t < playhead);
    const later = keyTimes.filter((t) => t > playhead);
    const go = (t: number) => {
      void actions.ctx.link?.pause();
      view.set({ playhead: t });
    };
    return {
      state: on ? "on" : animated ? "animated" : "none",
      onToggle: () => {
        if (readOnly) return;
        if (inside.length === 0) {
          toast(t("inspector.keyframe.outside"));
          return;
        }
        if (view.get().playing) actions.run("playback.pause");
        const time = view.get().playhead;
        report(
          store.dispatch({
            type: on ? "keyframe.remove" : "keyframe.add",
            payload: { clips: inside.map((c) => c.id), component, ...keyTarget, fields, time },
          }),
        );
      },
      onPrevious: earlier.length ? () => go(Math.max(...earlier)) : undefined,
      onNext: later.length ? () => go(Math.min(...later)) : undefined,
      onEase: (preset: EasePreset) =>
        report(
          store.dispatch({
            type: "keyframe.ease",
            payload: { clips: ids, component, ...keyTarget, fields, time: playhead, preset },
          }),
        ),
      // Before the first key and after the last (S5.2): the first keyed clip's, set on all.
      behaviour: behaviourState(
        clips.flatMap((clip, i) =>
          fields.some((field) => stored[i]?.keys?.[field]?.length) ? [clip.id] : [],
        ),
        stored.flatMap((c) => fields.map((field) => c?.keys?.[field] ?? [])).find((l) => l.length),
        (keyed, change) =>
          report(
            store.dispatch({
              type: "keyframe.behaviour",
              payload: { clips: keyed, component, ...keyTarget, fields, ...change },
            }),
          ),
      ),
      // Easing curve presets from packs (S3.10).
      curves: itemLibrary.curves("easing").map((curve) => ({
        label: curve.def.name,
        onSelect: () =>
          report(
            store.dispatch({
              type: "keyframe.ease",
              payload: {
                clips: ids,
                component,
                ...keyTarget,
                fields,
                time: playhead,
                bezier: curve.def.bezier ?? [0, 0, 1, 1],
              },
            }),
          ),
      })),
    };
  };
  const setNow = (field: string, value: unknown) =>
    report(store.dispatch({ type: "component.setMany", payload: payload(field, value) }));
  const reset = () =>
    report(
      store.dispatch({ type: "component.reset", payload: { clips: ids, component, ...maskField } }),
    );
  const defaults = componentDefaults(component) as T;
  // Default: no keys, and every field as a new component has it (a mask's id and mode aside).
  const isDefault = stored.every((c) => {
    if (c.keys) return false;
    const own: Record<string, unknown> = { ...c };
    const base: Record<string, unknown> = { ...defaults };
    delete own["id"];
    delete own["mode"];
    delete base["mode"];
    return JSON.stringify({ ...base, ...own }) === JSON.stringify(base);
  });
  return { ids, all, pick, handlers, keyframe, setNow, reset, report, defaults, isDefault };
}

function TransformSection({
  store,
  project,
  sequence,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  project: Project;
  sequence: Sequence;
  clips: Clip[];
  readOnly: boolean;
}) {
  const toast = useToast();
  const {
    ids,
    all,
    pick,
    handlers,
    keyframe,
    setNow,
    reset,
    defaults: d,
    isDefault,
  } = useComponentEditor<Transform & Fields>(store, clips, "transform", ANIMATABLE, readOnly);
  const uniform = pick((t) => t.uniform) ?? false;
  const scaleX = pick((t) => t.scale[0]);
  const scaleY = pick((t) => t.scale[1]);
  const flipX = pick((t) => t.flipX);
  const flipY = pick((t) => t.flipY);
  const fit = pick((t) => t.fit);
  // A pair every selected clip keys per axis gets a key control per axis (S5.3).
  const separated = (pair: string) =>
    clips.length > 0 &&
    clips.every((clip) => isSeparated(componentOf<Transform & Fields>(clip, "transform"), pair));
  const axisKeys = (pair: string, index: 0 | 1) =>
    keyframe([separated(pair) ? `${pair}.${index === 0 ? "x" : "y"}` : pair]);
  const SEPARATE = {
    position: "keyframes.separatePosition",
    scale: "keyframes.separateScale",
    anchor: "keyframes.separateAnchor",
  } as const;
  const separation = (pair: "position" | "scale" | "anchor") => (
    <ActionTextButton id={SEPARATE[pair]}>
      {separated(pair) ? t(`inspector.join.${pair}`) : t(`inspector.separate.${pair}`)}
    </ActionTextButton>
  );
  const motionBlur = pick((t) => t.motionBlur);
  // Text is drawn without motion blur (decision 0039), so the switch shows for other pictures only.
  const blurrable = !clips.some(isText);

  return (
    <PropertySection
      title={t("inspector.transform")}
      keyframe={keyframe(ANIMATABLE)}
      resetDisabled={readOnly || isDefault}
      onReset={reset}
    >
      <ParentRow
        store={store}
        project={project}
        sequence={sequence}
        clips={clips}
        readOnly={readOnly}
        name={clipName}
      />
      <PropertyRow
        label={t("inspector.positionX")}
        keyframe={axisKeys("position", 0)}
        value={pick((t) => t.position[0])}
        min={-2}
        max={2}
        step={1 / sequence.width}
        display={sequence.width}
        unit="px"
        defaultValue={d.position[0]}
        {...handlers("position", 0)}
      />
      <PropertyRow
        label={t("inspector.positionY")}
        keyframe={axisKeys("position", 1)}
        value={pick((t) => t.position[1])}
        min={-2}
        max={2}
        step={1 / sequence.height}
        display={sequence.height}
        unit="px"
        defaultValue={d.position[1]}
        {...handlers("position", 1)}
      />
      {uniform ? (
        <PropertyRow
          label={t("inspector.scale")}
          keyframe={keyframe(["scale"])}
          value={scaleX !== null && scaleX === scaleY ? scaleX : null}
          min={0.01}
          max={4}
          step={0.001}
          display={100}
          precision={1}
          unit="%"
          defaultValue={1}
          {...handlers("scale", undefined, true)}
        />
      ) : (
        <>
          <PropertyRow
            label={t("inspector.scaleX")}
            keyframe={axisKeys("scale", 0)}
            value={scaleX}
            min={0.01}
            max={4}
            step={0.001}
            display={100}
            precision={1}
            unit="%"
            defaultValue={1}
            {...handlers("scale", 0)}
          />
          <PropertyRow
            label={t("inspector.scaleY")}
            keyframe={axisKeys("scale", 1)}
            value={scaleY}
            min={0.01}
            max={4}
            step={0.001}
            display={100}
            precision={1}
            unit="%"
            defaultValue={1}
            {...handlers("scale", 1)}
          />
        </>
      )}
      <PropertyRow
        label={t("inspector.rotation")}
        keyframe={keyframe(["rotation"])}
        value={pick((t) => t.rotation)}
        min={-360}
        max={360}
        step={0.1}
        precision={1}
        unit="°"
        defaultValue={0}
        {...handlers("rotation")}
      />
      <PropertyRow
        label={t("inspector.anchorX")}
        keyframe={axisKeys("anchor", 0)}
        value={pick((t) => t.anchor[0])}
        min={-1}
        max={1}
        step={0.001}
        display={100}
        precision={1}
        unit="%"
        defaultValue={0}
        {...handlers("anchor", 0)}
      />
      <PropertyRow
        label={t("inspector.anchorY")}
        keyframe={axisKeys("anchor", 1)}
        value={pick((t) => t.anchor[1])}
        min={-1}
        max={1}
        step={0.001}
        display={100}
        precision={1}
        unit="%"
        defaultValue={0}
        {...handlers("anchor", 1)}
      />
      {!readOnly && (
        <div className="inspector__toggles" role="group" aria-label={t("inspector.separateGroup")}>
          {separation("position")}
          {separation("scale")}
          {separation("anchor")}
        </div>
      )}
      {!readOnly && (
        <div className="inspector__toggles" role="group" aria-label={t("inspector.motionPath")}>
          <ActionTextButton id="keyframes.smoothPath">{t("inspector.smoothPath")}</ActionTextButton>
          <ActionTextButton id="keyframes.straightPath">
            {t("inspector.straightPath")}
          </ActionTextButton>
          <ActionButton id="transform.autoOrient" />
        </div>
      )}
      <PropertyRow
        label={t("inspector.opacity")}
        keyframe={keyframe(["opacity"])}
        value={pick((t) => t.opacity)}
        min={0}
        max={1}
        step={0.001}
        display={100}
        unit="%"
        defaultValue={1}
        {...handlers("opacity")}
      />
      <PropertyChoice label={t("inspector.fit")}>
        <div className="r-segmented r-segmented--sm" role="group" aria-label={t("inspector.fit")}>
          {(
            [
              ["fit", t("inspector.fit.fit")],
              ["fill", t("inspector.fit.fill")],
              ["stretch", t("inspector.fit.stretch")],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={fit === value}
              disabled={readOnly}
              onClick={() => setNow("fit", value)}
            >
              {label}
            </button>
          ))}
        </div>
      </PropertyChoice>
      <div className="inspector__toggles" role="group" aria-label={t("inspector.scaleAndMirror")}>
        <IconButton
          icon={uniform ? "linked" : "unlinked"}
          label={uniform ? t("inspector.scale.separate") : t("inspector.scale.together")}
          size="sm"
          aria-pressed={uniform}
          disabled={readOnly}
          onClick={() => {
            if (uniform) return setNow("uniform", false);
            // Linking makes Y follow X, so each clip keeps one scale: one undo step for both.
            const linked = store.transaction(t("inspector.scale.linkStep"), () =>
              [
                store.dispatch({
                  type: "component.setMany",
                  payload: { clips: ids, component: "transform", field: "uniform", value: true },
                }),
                store.dispatch({
                  type: "component.setMany",
                  payload: {
                    clips: ids,
                    component: "transform",
                    field: "scale",
                    values: all.map((s) => [s.scale[0], s.scale[0]]),
                  },
                }),
              ].every((result) => result.ok),
            );
            if (!linked) toast(t("inspector.scale.linkFailed"), { kind: "danger" });
          }}
        />
        <IconButton
          icon="flip-x"
          label={t("inspector.mirrorX")}
          size="sm"
          aria-pressed={flipX === true}
          disabled={readOnly}
          onClick={() => setNow("flipX", flipX !== true)}
        />
        <IconButton
          icon="flip-y"
          label={t("inspector.mirrorY")}
          size="sm"
          aria-pressed={flipY === true}
          disabled={readOnly}
          onClick={() => setNow("flipY", flipY !== true)}
        />
      </div>
      {blurrable && (
        <PropertyChoice label={t("inspector.motionBlur")}>
          <div
            className="r-segmented r-segmented--sm"
            role="group"
            aria-label={t("inspector.motionBlur")}
            title={t("inspector.motionBlur.note")}
          >
            {([false, true] as const).map((on) => (
              <button
                key={String(on)}
                type="button"
                aria-pressed={motionBlur === on}
                disabled={readOnly}
                onClick={() => setNow("motionBlur", on)}
              >
                {on ? t("inspector.motionBlur.on") : t("inspector.motionBlur.off")}
              </button>
            ))}
          </div>
        </PropertyChoice>
      )}
    </PropertySection>
  );
}

/** Names of the blend modes as the menu shows them. */
const BLEND_LABELS: Record<BlendMode, string> = {
  normal: t("inspector.blend.normal"),
  multiply: t("inspector.blend.multiply"),
  screen: t("inspector.blend.screen"),
  overlay: t("inspector.blend.overlay"),
  softLight: t("inspector.blend.softLight"),
  add: t("inspector.blend.add"),
  darken: t("inspector.blend.darken"),
  lighten: t("inspector.blend.lighten"),
  difference: t("inspector.blend.difference"),
  colorDodge: t("inspector.blend.colorDodge"),
  colorBurn: t("inspector.blend.colorBurn"),
  hue: t("inspector.blend.hue"),
  saturation: t("inspector.blend.saturation"),
  color: t("inspector.blend.color"),
  luminosity: t("inspector.blend.luminosity"),
};

function BlendSection({
  store,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  clips: Clip[];
  readOnly: boolean;
}) {
  const { pick, setNow, reset, isDefault } = useComponentEditor<{ mode: BlendMode } & Fields>(
    store,
    clips,
    "blend",
    [],
    readOnly,
  );
  const mode = pick((b) => b.mode);
  return (
    <PropertySection
      title={t("inspector.blending")}
      resetDisabled={readOnly || isDefault}
      onReset={reset}
    >
      <PropertyChoice label={t("inspector.blend.mode")} id="inspector-blend">
        <Select
          id="inspector-blend"
          size="sm"
          value={mode}
          placeholder={t("inspector.mixed")}
          disabled={readOnly}
          options={BLEND_MODES.map((m) => ({ value: m, label: BLEND_LABELS[m] }))}
          onChange={(m) => setNow("mode", m)}
        />
      </PropertyChoice>
    </PropertySection>
  );
}

function CropSection({
  store,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  clips: Clip[];
  readOnly: boolean;
}) {
  const { pick, handlers, keyframe, reset, isDefault } = useComponentEditor<Crop & Fields>(
    store,
    clips,
    "crop",
    CROP_EDGES,
    readOnly,
  );
  const labels: Record<CropEdge, string> = {
    left: t("inspector.crop.left"),
    top: t("inspector.crop.top"),
    right: t("inspector.crop.right"),
    bottom: t("inspector.crop.bottom"),
  };
  return (
    <PropertySection
      title={t("inspector.crop")}
      keyframe={keyframe(CROP_EDGES)}
      resetDisabled={readOnly || isDefault}
      onReset={reset}
    >
      {CROP_EDGES.map((edge) => (
        <PropertyRow
          key={edge}
          label={labels[edge]}
          keyframe={keyframe([edge])}
          value={pick((c) => c[edge])}
          min={0}
          max={1}
          step={0.001}
          display={100}
          precision={1}
          unit="%"
          defaultValue={0}
          {...handlers(edge)}
        />
      ))}
    </PropertySection>
  );
}

/** The project's own properties and its sequence's canvas. The name goes through the rename command. */
function ProjectProperties({
  store,
  project,
  sequence,
  readOnly,
  pictures,
}: {
  store: ProjectStore;
  project: Project;
  sequence: Sequence | undefined;
  readOnly: boolean;
  pictures: ProjectPictures;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const name = draft?.trim();
    setDraft(null);
    if (name && name !== project.name)
      store.dispatch({ type: "project.rename", payload: { name } });
  };
  return (
    <div className="inspector">
      <div className="r-form">
        <label className="r-label" htmlFor="project-name">
          {t("inspector.project.name")}
        </label>
        <div className={`r-field${readOnly ? " r-field--disabled" : ""}`}>
          <input
            id="project-name"
            value={draft ?? project.name}
            disabled={readOnly}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") commit();
              if (event.key === "Escape") setDraft(null);
            }}
          />
        </div>
      </div>
      {sequence && (
        <CanvasSection store={store} sequence={sequence} readOnly={readOnly} pictures={pictures} />
      )}
    </div>
  );
}

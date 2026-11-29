// @renderly/core: the project model. No DOM, React or GPU: it runs in workers and plain tests.

export * from "./time";
export { createId, deriveId, ID_LENGTH, ID_PATTERN, type RandomBytes } from "./ids";
export {
  ADJUST_FIELDS,
  ADJUST_POSITIVE,
  ADJUST_SIGNED,
  BLEND_MODES,
  CHANNEL_MAPS,
  FADE_CURVES,
  KEY_ANIMATABLE,
  MASK_ANIMATABLE,
  MASK_SHAPES,
  TRANSITION_EASINGS,
  TransitionEasing,
  componentDefaults,
  componentSchema,
  EffectParamValue,
  REPEATABLE_COMPONENTS,
  componentTypes,
  Ease,
  Keyframe,
  Keys,
  registerComponent,
  type AdjustField,
  type BlendMode,
  type ChannelMap,
  type EffectParamValue as EffectParam,
  type FadeCurve,
  type MaskShape,
} from "./components";
export {
  Background,
  CURRENT_VERSION,
  formatPath,
  LABEL_COLORS,
  Lut,
  Marker,
  MARKER_COLORS,
  Range,
  type LabelColor,
  type MarkerColor,
  type SequenceMarker,
  type SequenceRange,
  type ProjectLut,
  Media,
  PackRef,
  packKey,
  projectSchema,
  type ProjectPack,
  type BackgroundSettings,
  type Clip,
  type MediaItem,
  type Project,
  type Sequence,
  type Track,
} from "./schema";
export {
  migrate,
  parseProject,
  serialiseProject,
  type MigrateResult,
  type Problem,
} from "./migrate";
export { diffEntities, type Changes } from "./changes";
export {
  CommandError,
  commandTypes,
  defineCommand,
  failure,
  getCommand,
  type Command,
  type CommandDefinition,
  type Failure,
  type FailureCode,
} from "./commands";
export {
  ProjectStore,
  type DispatchOptions,
  type DispatchResult,
  type Gesture,
  type HistoryEntry,
  type StoreOptions,
  type UndoResult,
} from "./store";
export {
  AddMarker,
  MoveMarker,
  RemoveMarker,
  ResetComponent,
  SetComponentField,
  SetComponentFieldMany,
  SetMarker,
  SetProjectName,
} from "./basic-commands";
export {
  DeleteSide,
  JoinClips,
  MarkRange,
  markedRange,
  PasteAttributes,
  PasteClips,
  SetClipLabel,
} from "./editing-commands";
export { INITIAL_VIEW, ViewStore, type ViewState } from "./view-state";
export {
  checkTimeline,
  clipAt,
  clipEnd,
  clipsInRange,
  sequenceDuration,
  snapTargets,
  snapTo,
  clipTiming,
  isAdjustment,
  sourceAt,
  sourceDuration,
  sourceSpan,
  speedCurveOf,
  type ClipRef,
} from "./timeline";
export {
  MAX_SPEED,
  MIN_SPEED,
  SPEED_PRESETS,
  clipOffset,
  curveLength,
  curveProblem,
  isFlat,
  presetCurve,
  sliceCurve,
  sourceOffset,
  speedAt,
  speedAtTime,
  type ClipTiming,
  type CurvePoint,
  type SpeedPreset,
} from "./timemap";
export {
  AddClips,
  AddTrack,
  CloseGaps,
  DeleteClips,
  FreezeFrame,
  MoveClips,
  RemoveTracks,
  RippleDeleteClips,
  SetSpeed,
  SetTrackFlags,
  SplitClips,
  deleteClips,
  TrimClips,
  withLinked,
} from "./timeline-commands";
export { Crossfade, DetachAudio, LinkClips, UnlinkClips } from "./audio-commands";
export {
  audioGraphHash,
  audioSourcesHash,
  evaluateAudio,
  type AudioGraph,
  type AudioTrackInfo,
  type AudioVoice,
  type EvaluateAudioOptions,
} from "./evaluate-audio";
export { SetSequence } from "./sequence-commands";
export { newProject, type NewProjectOptions } from "./new-project";
export { AddKeyframes, EaseKeyframe, MoveKeyframe, RemoveKeyframes } from "./keyframe-commands";
export { ImportMedia, RemoveMedia } from "./media-commands";
export { AddLut, RemoveLuts } from "./colour-commands";
export { AddEffect, MoveEffect, RemoveEffect, SetEffect, UpdateEffect } from "./effect-commands";
export {
  AddTransition,
  ApplyTransitionToAll,
  RemoveTransition,
  SetTransition,
} from "./transition-commands";
export {
  easeProgress,
  trackTransitions,
  transitionClock,
  transitionOf,
  transitionRoom,
  type TransitionComponent,
  type TransitionUse,
  type TransitionWindow,
} from "./transitions";
export {
  cutPoints,
  effectItemKey,
  evaluateSequence,
  hasEffectKeys,
  frameAt,
  graphHash,
  IDENTITY_TRANSFORM,
  NO_GRADE_VALUES,
  stableHash,
  transformAt,
  type EffectUse,
  type EvaluateOptions,
  type FrameGraph,
  type FrameLayer,
  type GradeValues,
  type GraphClip,
  type GraphLayer,
  type GraphTransition,
  type KeyValues,
  type LayerTransform,
  type MaskValues,
  type SequenceGraph,
  type TransformKeys,
} from "./evaluate";
export {
  applyEase,
  colourToKey,
  insertKey,
  isHexColour,
  keyToColour,
  shiftKeys as shiftKeyframes,
  valueAt,
  type EasePreset,
  type Key,
  type KeyValue,
} from "./keyframes";
export {
  Jobs,
  type JobInfo,
  type JobProgress,
  type JobResult,
  type JobStart,
  type JobState,
  type JobTask,
} from "./jobs";
export { sourcePreview } from "./source-preview";

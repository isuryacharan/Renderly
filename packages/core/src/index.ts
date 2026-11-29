// @renderly/core: the project model. No DOM, React or GPU: it runs in workers and plain tests.

export * from "./time";
export { createId, deriveId, ID_LENGTH, ID_PATTERN, type RandomBytes } from "./ids";
export {
  BLEND_MODES,
  CHANNEL_MAPS,
  FADE_CURVES,
  componentDefaults,
  componentSchema,
  componentTypes,
  Ease,
  Keyframe,
  Keys,
  registerComponent,
  type BlendMode,
  type ChannelMap,
  type FadeCurve,
} from "./components";
export {
  Background,
  CURRENT_VERSION,
  formatPath,
  Marker,
  Media,
  PackRef,
  projectSchema,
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
  SetProjectName,
} from "./basic-commands";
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
export {
  cutPoints,
  evaluateSequence,
  frameAt,
  graphHash,
  IDENTITY_TRANSFORM,
  stableHash,
  transformAt,
  type EvaluateOptions,
  type FrameGraph,
  type FrameLayer,
  type GraphClip,
  type GraphLayer,
  type LayerTransform,
  type SequenceGraph,
  type TransformKeys,
} from "./evaluate";
export {
  applyEase,
  insertKey,
  shiftKeys as shiftKeyframes,
  valueAt,
  type EasePreset,
  type Key,
  type KeyValue,
} from "./keyframes";

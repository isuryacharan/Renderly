// Every action list the editor registers, in order. The editor frame registers them from here, and
// the generated shortcuts page of the user guide reads the same list.

import { AI_ACTIONS } from "./ai-actions";
import { PERSON_ACTIONS } from "./person-actions";
import { APP_ACTIONS } from "./app-actions";
import { AUTOMATION_ACTIONS } from "./automation-actions";
import { AUDIO_EFFECT_ACTIONS } from "./audio-effect-actions";
import { COMPOUND_ACTIONS } from "./compound-actions";
import { EDITOR_ACTIONS } from "./editor-actions";
import { FONT_ACTIONS } from "./font-actions";
import { GRAPH_ACTIONS } from "./graph-actions";
import { HELP_ACTIONS } from "./help-actions";
import { LAYOUT_TOOL_ACTIONS } from "./layout-tool-actions";
import { LINK_ACTIONS } from "./link-actions";
import { REMAP_ACTIONS } from "./remap-actions";
import { LOUDNESS_ACTIONS } from "./loudness-actions";
import { PRERENDER_ACTIONS } from "./prerender-actions";
import { PROXY_ACTIONS } from "./proxy-actions";
import { RECORDING_ACTIONS } from "./recording-actions";
import type { Action } from "./registry";
import { SCOPE_ACTIONS } from "./scope-actions";
import { SOUND_TOOL_ACTIONS } from "./sound-tool-actions";
import { SHAPE_ACTIONS } from "./shape-actions";
import { STUDIO_ACTIONS } from "./studio-actions";
import { TRANSCRIPT_ACTIONS } from "./transcript-actions";
import { SUGGESTION_ACTIONS } from "./suggestion-actions";

export const ALL_ACTION_LISTS: readonly (readonly Action[])[] = [
  EDITOR_ACTIONS,
  APP_ACTIONS,
  STUDIO_ACTIONS,
  FONT_ACTIONS,
  GRAPH_ACTIONS,
  AI_ACTIONS,
  PERSON_ACTIONS,
  HELP_ACTIONS,
  LAYOUT_TOOL_ACTIONS,
  SCOPE_ACTIONS,
  LOUDNESS_ACTIONS,
  AUDIO_EFFECT_ACTIONS,
  PRERENDER_ACTIONS,
  SOUND_TOOL_ACTIONS,
  PROXY_ACTIONS,
  COMPOUND_ACTIONS,
  RECORDING_ACTIONS,
  LINK_ACTIONS,
  REMAP_ACTIONS,
  TRANSCRIPT_ACTIONS,
  AUTOMATION_ACTIONS,
  SUGGESTION_ACTIONS,
  SHAPE_ACTIONS,
];

// The English catalogue: every area's messages in one object. Keys are unique across areas (a
// unit test checks each area keeps to its prefix).

import { ai } from "./ai";
import { app } from "./app";
import { automation } from "./automation";
import { suggestion } from "./suggestion";
import { beats } from "./beats";
import { bin } from "./bin";
import { browser } from "./browser";
import { captions } from "./captions";
import { compound } from "./compound";
import { dialogs } from "./dialogs";
import { editor } from "./editor";
import { exports } from "./export";
import { fonts } from "./fonts";
import { graph } from "./graph";
import { home } from "./home";
import { inspector } from "./inspector";
import { library } from "./library";
import { links } from "./links";
import { loudness } from "./loudness";
import { prerender } from "./prerender";
import { reverse } from "./reverse";
import { scopes } from "./scopes";
import { shape } from "./shape";
import { soundKeys } from "./soundKeys";
import { ducking, noise } from "./sound-tools";
import { studio } from "./studio";
import { text } from "./text";
import { store } from "./store";
import { timeline } from "./timeline";
import { textEdit } from "./textEdit";
import { transcript } from "./transcript";
import { voiceOver } from "./voiceOver";

export const areas = {
  app,
  home,
  editor,
  bin,
  browser,
  inspector,
  export: exports,
  dialogs,
  timeline,
  library,
  studio,
  prerender,
  reverse,
  scopes,
  store,
  captions,
  fonts,
  ai,
  text,
  textEdit,
  graph,
  links,
  loudness,
  compound,
  beats,
  voiceOver,
  soundKeys,
  transcript,
  automation,
  suggestion,
  noise,
  ducking,
  shape,
};

export const en = {
  ...app,
  ...home,
  ...editor,
  ...bin,
  ...browser,
  ...inspector,
  ...exports,
  ...dialogs,
  ...timeline,
  ...library,
  ...studio,
  ...prerender,
  ...reverse,
  ...scopes,
  ...links,
  ...loudness,
  ...store,
  ...captions,
  ...fonts,
  ...ai,
  ...text,
  ...textEdit,
  ...graph,
  ...compound,
  ...beats,
  ...voiceOver,
  ...soundKeys,
  ...transcript,
  ...automation,
  ...suggestion,
  ...noise,
  ...ducking,
  ...shape,
} as const;

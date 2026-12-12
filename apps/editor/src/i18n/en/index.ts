// The English catalogue: every area's messages in one object. Keys are unique across areas (a
// unit test checks each area keeps to its prefix).

import { ai } from "./ai";
import { app } from "./app";
import { bin } from "./bin";
import { browser } from "./browser";
import { captions } from "./captions";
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
import { scopes } from "./scopes";
import { studio } from "./studio";
import { text } from "./text";
import { store } from "./store";
import { timeline } from "./timeline";
import { textEdit } from "./textEdit";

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
} as const;

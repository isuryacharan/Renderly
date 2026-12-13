// English messages: ranges rendered ahead for playback (S9.3). Keys start with "prerender.".

export const prerender = {
  // The job, in the jobs list.
  "prerender.job": "Rendering for smooth playback",
  "prerender.full":
    "There is no room for more rendered parts. The rest plays as it is drawn. “Delete rendered parts” makes room.",
  // What the bar under the ruler says about a part, in its tooltip.
  "prerender.cached": "Rendered: plays smoothly from a file",
  "prerender.rendering": "Being rendered now",
  "prerender.needed": "Too much to draw at full speed here: will be rendered",
  "prerender.neededOff": "Too much to draw at full speed here: not rendered",
  "prerender.menu": "Rendered parts",
  // Actions.
  "prerender.started": { one: "Rendering {count} part", other: "Rendering {count} parts" },
  "prerender.nothing": "Everything there is already rendered.",
  "prerender.unsupported": "This browser cannot encode the video that rendered parts are kept in.",
  "prerender.empty": "There is nothing on the timeline to render.",
  "prerender.deleted": {
    one: "Deleted {count} rendered part",
    other: "Deleted {count} rendered parts",
  },
  "prerender.autoOn": "Parts that cannot play smoothly are now rendered by themselves.",
  "prerender.autoOff": "Parts are now rendered only when you ask.",
} as const;

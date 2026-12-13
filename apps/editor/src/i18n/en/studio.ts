// English messages: Pack Studio (S3.6), the developer mode for writing packs. Keys start with
// "studio.".

export const studio = {
  "studio.title": "Pack Studio",
  "studio.intro":
    "Open a pack folder to try its effects and transitions here. Saving a file reloads the pack. Nothing is installed or added to the project.",
  "studio.development": "In development",
  "studio.folder": "Folder {name}",
  "studio.reconnect": "This folder needs permission again before it can be read.",
  "studio.item": "Item",
  "studio.item.effect": "{name} (effect)",
  "studio.item.generator": "{name} (generator)",
  "studio.item.transition": "{name} (transition)",
  "studio.noItems": "This pack has no effects or transitions to show.",
  "studio.showOn": "Show on",
  "studio.view": "{name} on the sample picture",
  "studio.view.empty": "The sample picture",
  "studio.clip.none": "Select a clip to see the effect on it in the viewer.",
  "studio.clip.on": "Shown on the selected clip in the viewer.",
  "studio.watching.observer": "Watching the folder for changes",
  "studio.watching.polling": "Checking the folder for changes twice a second",
  "studio.reloads": { one: "Read {count} time", other: "Read {count} times" },

  "studio.problems": "Problems",
  "studio.problem.error": "Error",
  "studio.problem.warning": "Warning",
  "studio.compile": "Does not compile",
  "studio.lastGood": "Showing the last version that worked.",
  "studio.lastGood.none": "Nothing is shown until a version works.",

  "studio.checks": "Checks",
  "studio.checks.running": "Running the checks…",
  "studio.check.pass": "Passes",
  "studio.check.fail": "Fails",
  "studio.check.determinism": "Seek determinism",
  "studio.check.determinism.pass":
    "Frame {frame} rendered on its own equals frame {frame} after playing from 0, byte for byte.",
  "studio.check.determinism.fail":
    "Frame {frame} rendered on its own differs from frame {frame} after playing from 0: {pixels} pixels, by up to {largest} steps. The item keeps something from frame to frame.",
  "studio.check.endpoints": "Transition ends",
  "studio.check.endpoints.result":
    "At 0 it is {start} steps from the outgoing picture, at 1 it is {end} steps from the incoming one (1 allowed).",

  "studio.time": "Frame time",
  "studio.time.value": "{ms} ms per frame",
  "studio.time.sample": "Measured on the {width} × {height} sample.",
  "studio.time.clip": "Measured in the viewer.",
  "studio.time.waiting": "Measured once it has been drawn for a second.",
  "studio.time.slow": "Over budget",
  "studio.time.ok": "Within budget",
  "studio.time.budget": "The budget is {ms} ms per frame.",

  "studio.params": "Parameters",
  "studio.params.none": "This item has no parameters.",
} as const;

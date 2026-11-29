// English messages: library (the effects library panel, S3.4). Keys start with "library.".

export const library = {
  // The library panel's tabs: media, then one per kind of pack item.
  "library.tabs": "Library contents",
  "library.tab.media": "Media",
  "library.tab.effect": "Effects",
  "library.tab.transition": "Transitions",
  "library.tab.lut": "LUTs",

  // The Transitions and LUTs tabs (owner's requests of 2026-11-30).
  "library.search.transition": "Search transitions",
  "library.search.lut": "Search LUTs",
  "library.results.transition": "Matching transitions",
  "library.results.lut": "Matching LUTs",
  "library.empty.favourites.transition": "Mark transitions with the star to find them here.",
  "library.empty.favourites.lut": "Mark LUTs with the star to find them here.",
  "library.empty.recent.transition": "Transitions you add show up here.",
  "library.empty.recent.lut": "LUTs you apply show up here.",
  "library.empty.transition": "No transitions are installed.",
  "library.empty.lut": "No LUTs yet. Import a .cube file to add one to the project.",
  "library.hint.transition":
    "Click to add a transition after the selected clips, or + to add it at the cut nearest the playhead.",
  "library.hint.lut":
    "Click to apply a LUT to the selected clips, + for the clip at the playhead, or drag it onto a clip.",
  "library.lut.size": "{size}-point LUT in this project",
  "library.lut.cannotRead": "Cannot read",
  "library.lut.importLabel": "LUT file to import",

  "library.search": "Search effects",
  "library.searchPlaceholder": "Search",
  "library.show": "Show",
  "library.show.all": "All",
  "library.show.favourites": "Favourites",
  "library.show.recent": "Recently used",
  "library.results": "Matching effects",
  "library.empty.search": "Nothing matches “{query}”.",
  "library.empty.favourites": "Mark effects with the star to find them here.",
  "library.empty.recent": "Effects you apply show up here.",
  "library.count": { one: "{count} effect", other: "{count} effects" },
  "library.hint":
    "Point at an effect to see it on the selected clip. Click to apply it, or drag it onto a clip or an effect track.",
  "library.apply": "Apply {name}",
  "library.favourite": "Favourite {name}",
  "library.addAtPlayhead": "Add {name} at the playhead",
  "library.cannotRun": "Cannot run",

  // Categories, from the item's `category` slug.
  "library.category.glitch": "Glitch",
  "library.category.motion": "Motion",
  "library.category.film": "Film",
  "library.category.retro": "Retro",
  "library.category.cinematic": "Cinematic",
  "library.category.looks": "Looks",
  "library.category.light": "Light",
  "library.category.other": "Other",
  "library.category.project": "In this project",
  "library.category.basic": "Basic",
  "library.category.wipe": "Wipes",
  "library.category.slide": "Slides",
} as const;

// English messages: library (the effects library panel, S3.4). Keys start with "library.".

export const library = {
  // The library panel's tabs: media, then one per kind of pack item.
  "library.tabs": "Library contents",
  "library.tab.media": "Media",
  "library.tab.effect": "Effects",
  "library.tab.transition": "Transitions",
  "library.tab.filter": "Filters",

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
} as const;

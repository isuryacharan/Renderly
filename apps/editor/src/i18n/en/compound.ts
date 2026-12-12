// Compound clips (S7.2): making, opening, leaving and expanding one.

export const compound = {
  "compound.name": "Compound {n}",
  "compound.path": "Open sequences",
  "compound.viewing": "Inside {name}",
  "compound.gone": "The open compound clip is gone, so the timeline went back to {name}.",
  "compound.title": "Compound clip",
  "compound.contents.clips": { one: "{count} clip", other: "{count} clips" },
  "compound.contents.tracks": { one: "{count} track", other: "{count} tracks" },
  "compound.contents": "Contents",
  "compound.open": "Open",
  "compound.expand": "Expand",
  "compound.audioFx":
    "A compound clip takes no audio effects of its own: open it and add them to the clips inside.",
  "compound.shared": {
    one: "{count} other clip shows the same compound: a change inside shows in both.",
    other: "{count} other clips show the same compound: a change inside shows in all of them.",
  },
  "compound.why.selectClips": "Select the clips to put in the compound clip.",
  "compound.why.selectOne": "Select one compound clip.",
  "compound.why.notOpen": "No compound clip is open.",
  "compound.why.locked": "A selected clip is on a locked track.",
  "compound.why.noPicture": "A compound clip needs at least one clip on a video track.",
  "compound.why.covers":
    "Another clip lies between the selected ones on the same track. Select it too, or move it away.",
  "compound.why.changed":
    "This compound clip has a speed, effects or other changes of its own, which its clips would lose. Reset them first.",
  "compound.why.rate": "The compound has another frame rate than the sequence it is in.",
  "compound.why.trimmed": "This compound clip is trimmed through one of the clips inside it.",
} as const;

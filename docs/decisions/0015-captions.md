# 0015. Captions: word-timed caption clips that follow their source

- Status: Proposed
- Date: 2026-12-05
- Slice: S4.6 (caption model and editor)

## Context

Captions are the first text that comes with its own timing. Speech recognition (S4.7) will give
words with start and end times; people import and export subtitle files; caption styles (S4.8)
will animate words as they are spoken. The model had to answer five questions: where words live
and in which time base, how captions stay with the footage they describe when it is moved,
trimmed or split, how pages (what shows at once) are made and edited, how a text edit keeps the
timing of the words that did not change, and what survives a round trip through SRT, WebVTT and
ASS.

## Options

- **One clip per page** (as subtitle files store cues). Simple to draw, but a 30-minute talk
  makes about 600 clips, every re-pagination deletes and creates clips, and word timings would
  have to be split across clips on every page change.
- **One caption clip holding every word, with page and line breaks as flags on words** (chosen).
  Pages are derived, re-pagination only moves flags, and a clip is one object to link to its
  source.
- **Words in timeline time.** Easy to draw, but every move, trim or speed change of the source
  clip would have to rewrite every word.
- **Words in the source clip's time** (chosen): the caption clip shares its source clip's time
  base (`in`, `speed`), so it follows edits without its words changing.

## Decision

1. **Schema version 13.** A track may be a caption track (`captions: true`, text tracks only).
   A caption track holds only caption clips: a clip with no media, sequence or sticker and a
   `captions` component. The component holds `words` (start, end in integer flicks of the
   clip's source time, the text with no spaces, an optional `emphasis`, and `br: "line" | "page"`
   on the first word of a new line or page), `original` (the recognised or imported words,
   never changed by an edit), `paging` (`maxChars` 4-200, default 42; `maxLines` 1-4, default 2;
   `pauseGap` in flicks, default 0.6 s; `punctuation`, default on) and an optional `language`.
   `upgrade12to13` changes nothing stored. Styling is deliberately absent: it will come from the
   `text` component and a caption style (S4.8).
2. **Captions follow their source clip** by sharing its time base and joining its `link` group
   (`captions.add` with `link`). Moves, trims, splits, deletes and speed changes of linked
   clips already apply to every member, so no caption-specific code was needed. A trim hides
   words outside the window, as it hides footage; a split keeps all words in both halves, and
   each half shows the words in its own window.
3. **Pagination** (`paginate`): greedy, a new line when a line would pass `maxChars`, a new page
   after `maxLines` lines, after sentence-ending punctuation (Latin, CJK, Arabic, Devanagari and
   others) and before a pause longer than `pauseGap`. `captions.repaginate` runs it with new
   settings. Imports keep the file's cues as pages instead.
4. **Queries**: `pagesOf` (cached per words array), `captionPageAt` and `captionWordAt` (binary
   search, for every frame), `visiblePages`, `sequenceCaptionPages` and `timelinePageAt` for
   the editor.
5. **Text edits keep timings** (`realign`): a word-level edit distance between the old words
   and the new text, ignoring case and punctuation. Kept and changed words keep their time and
   emphasis; inserted words share their neighbour's time in proportion to their length;
   deleted words give their time to their neighbours (each takes half the gap). The result is
   always in order and inside the edited span (2,000 random edits in property tests).
6. **Commands**: `captions.addTrack`, `captions.add`, `captions.edit`, `captions.delete`,
   `captions.split`, `captions.merge`, `captions.retime` (dragging an edge shared by two words
   moves both), `captions.emphasis`, `captions.replace` (search and replace across clips, one
   undo step) and `captions.repaginate`. Each is one undo step; all refuse a locked track.
7. **Subtitle files** (`subtitles.ts`, pure): SRT, WebVTT and ASS readers and writers. `<b>`
   (SRT, WebVTT) and `\b1` (ASS) carry emphasis; WebVTT timestamp tags and ASS `\k` karaoke
   tags give word times; other styling is dropped on import and not written. A BOM and CRLF
   line ends are accepted. ASS times are centiseconds, so a round trip through ASS is exact
   only to 10 ms.
8. **The caption editor** is the library's Captions tab: a virtualised list (rows are placed at
   offsets from a prefix sum, only those in view are in the DOM), inline text editing, a canvas
   word strip for selecting words and dragging their edges (a store gesture, one undo step),
   search and replace, and page layout fields. A click moves the playhead; during playback the
   page on screen is marked and kept in view. Every button is an action in the registry
   (`caption-actions.ts`). Caption clips are drawn on the timeline with a block per page.

## Consequences

- Speech recognition (S4.7) only has to produce words in the source clip's time and call
  `captions.add` with `link` and `paginate: true`; `original` keeps what was recognised.
- Caption styles (S4.8) can read `captionWordAt` per frame for word-by-word animation and
  `emphasis` for highlighted words. Nothing is drawn in the viewer yet.
- One clip holding thousands of words means every edit replaces that clip's word array, and the
  store validates the whole project after each command. Measured with 2,000 pages (10,000
  words): a text edit costs 15 ms in the core (6.5 ms of it validation); in the editor (Edge,
  development build) an edit reaches the screen in 48-70 ms median, 90-118 ms at p95. Search
  keystrokes take 13-20 ms and replace-all over 658 matches 56-105 ms. If this becomes a
  problem, validating only the changed clip is the first step.
- A linked trim can leave a caption clip extending past the end of its source footage; the words
  there are hidden by the source clip's window only if it is trimmed with it.
- Unspaced scripts (Chinese, Japanese, Thai) are not split into words; a line of them is one
  word until speech recognition gives word times.

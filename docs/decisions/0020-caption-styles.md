# 0020. Caption styles: text items by key, pages drawn as text layers

- Status: Proposed
- Date: 2026-12-05
- Slice: S4.8 (caption styles and the M4 exit)

## Context

Caption clips (decision 0015) hold words timed in their source's time, broken into pages. They
had to be drawn in preview, scrub, export and golden frames, with no second render path (rule 5),
in animated styles that follow the spoken word, as a pure function of time (rule 4). Styles come
from packs (the app's own `builtin.captions` and, later, community packs), so they need a pack
item type, pinning like effects (rule 7), a picker with a hover preview that never reaches the
project or an export, and they must draw Arabic and Hindi (right to left, conjuncts) as well as
Latin text. An export may also write a subtitle file next to the video.

## Options

- **How a caption is drawn.** A caption renderer of its own (a second text path to keep in step
  with text clips), or the caption clip's current page turned into a text layer at each time and
  drawn by the text path of decision 0018 (one renderer; captions get strokes, boxes, shadows,
  gradients, blur and per-glyph animation for free).
- **How word timing reaches the animation.** New per-glyph animators bound to word times, or the
  text animators of decision 0014 with word-timing selectors added: which words a glyph state
  applies to (all, the spoken word, words already spoken, words to come, all but the spoken one;
  emphasised words only or never) and what drives its progress (the word's own span, a letter
  sweep within it, or a fixed time from the word's start).
- **How a style reaches the render and export workers.** The resolved style data carried in the
  caption clip's `GraphText` in the frame graph (no new message; built first), or the text-item
  channel of decision 0019 (items by key and pinned hash, as text animations travel). Both work;
  one channel for every text-related item is simpler to keep right.
- **Fonts for other scripts.** Require the person to choose an Arabic or Devanagari font, or give
  the text engine the Noto family of each script the words use, after the style's own font, so
  the engine's fallback chain finds it.
- **Subtitle files next to an export.** A second save picker opened in the video's folder,
  named after the video; or a folder picker for both files.

## Decision

- **Pages become text layers.** Core `captionFrameAt` turns the page on screen at a time into a
  text frame: the page's words joined with spaces and its line breaks, spans giving the style's
  emphasis style to emphasised words, the page-in and page-out animations as the text's own slot
  animations over the page's span, and a `caption` record (each word's UTF-16 range and source
  times, the source time now, the spoken word, the style's word animators and its placement).
  Between pages (after the last word's page ends and before the next starts) nothing is drawn.
  `show: "word"` shows only the spoken word. The engine's `textScene` path draws it like any text
  clip; the CPU reference draws the same scene.
- **Word-timing selectors extend the text animators.** `CaptionAnimator`: `unit` word or
  character, `select` (all, active, spoken, upcoming, notActive), `emphasis` (any, only, none),
  `drive` (word: progress across the word's span, swept letter by letter for `unit: character`;
  enter: progress over `duration` from the word's start) and the existing animatable properties.
  Progress depends only on the source time, so a frame is the same however it was reached.
- **Placement.** A style places its block: anchor bottom, middle or top with a margin, side
  centre, left or right with a side margin, and a maximum width (a fraction of the frame) past
  which the block is scaled down to fit. The default is the bottom centre, 10% up (inside the
  action-safe area). Placement adds to the clip's transform (`placedTransform`).
- **Styles are text items, delivered by key (decision 0019).** The graph names each caption
  clip's style by item key and pinned hash (`GraphCaption.item`; "" for `builtin.` packs, which
  are never pinned). `captionStyle` is one of the engine's `TEXT_ITEM_TYPES`: the editor's item
  library keeps caption styles with text animations, the engine link sends them by `text-item`
  messages and an export carries them in `textItems`. `TextLayouts.captionStyle` converts the
  item it was given (only the pinned copy) and core's `frameTextAt` draws the page in it; a style
  not given yet draws in the default style until it arrives. The hover preview is a field of the
  renderer's existing override (`PreviewOverride.caption`, a key and hash), which export never
  receives.
- **The item type.** `captionStyle` items (format reference: `docs/packs/format.md`, "Caption
  styles"): `base` (a text style patch), `emphasis`, `words` (up to 16 animators, durations in
  seconds), `pageIn` and `pageOut` (text animations), `placement`, `show`. Validated with a table
  of invalid cases; a CLI template; six built-in styles (karaoke highlight, word pop-in,
  active-word box, one word at a time, bounce on emphasis, clean lower third).
- **The project.** A caption clip may carry a `captionStyle` component `{pack, item, version}`
  (schema version 16; the 15 → 16 upgrade changes nothing stored). `captions.setStyle` sets or
  clears it on clips, or on every caption clip of a sequence ("apply to all captions"), one undo
  step, pinning and dropping packs like `effect.add`. A clip's own `text` component, when it has
  one, still wins over the style's base style.
- **Fonts per script.** Caption text uses the style's font (Geist by default, which ships with the
  app) and, at the same weight, the Noto family of every script its words use that a Latin font
  does not cover: Noto Sans Arabic, Noto Sans Devanagari, Hebrew, Bengali, Tamil, Telugu, Thai,
  CJK and others (`captionScriptFamilies`). They are resolved like any project font: the
  project's own copy, the font cache, then the font source.
- **Subtitle files.** The export dialog offers "Subtitle file": none, SRT, WebVTT or both, when
  the sequence has captions. After the video's save picker, one save picker per file opens in the
  video's folder with the video's name; the file holds the caption pages inside the exported
  range, timed from its start. Burned-in captions need no option: they are drawn.

## Consequences

- One renderer for text and captions: caption styles get every text feature, and the golden
  frames and determinism check of text cover captions (every built-in style at two times, an
  Arabic and a Hindi page, each style in the determinism check; GPU and SwiftShader).
- One channel for text animations and caption styles: the export snapshot, the golden page and
  the previews page give both the same way. A frame's hash names the style's key and hash, so it
  changes with the style even where the style is not given.
- The renderer lays a caption out once its fonts are given and loaded (an Arabic face is
  0.8 MB); until then the frame shows no caption, as with text clips. Checks wait for the
  caption to appear.
- The hover preview may draw with the fonts the project already has (a style whose weight is not
  given yet falls back to a given face) until the style is applied and its fonts load.
- A second save picker right after the first needs the browser's user activation still to be
  valid; if a browser refuses, the video still exports and the subtitle file can be written from
  the Captions tab's "Export subtitles". To check by hand in Chrome and Edge.
- Not done: the word-by-word highlight in an SRT or WebVTT file (pages only); a style editor in
  the app (styles are edited as pack files, in Pack Studio or the CLI).

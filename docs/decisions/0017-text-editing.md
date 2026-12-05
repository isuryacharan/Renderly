# 0017. Text editing on the viewer: a gesture per session, visual arrow keys, a hidden field

- Status: Proposed
- Date: 2026-12-05
- Slice: S4.4 (on-canvas text editing)

## Context

People type titles straight onto the picture. The text tool must move the caret correctly in
right-to-left and mixed text, accept input methods (Japanese, Chinese, Hindi), use the
clipboard, and style the selected part of a text. Every change to the project goes through a
command (AGENTS.md rule 1), and the engine draws text from the project, so what the person types
must reach the store before it is committed. A whole editing session should undo as one step,
and Escape should leave no trace.

## Options

How keys and typed text arrive:

1. **A `contenteditable` element over the picture, styled like the text.** The browser would
   move the caret and lay out text with its own fonts and shaping, which differ from our engine's
   (decision 0012), so the caret would drift away from the drawn glyphs.
2. **A hidden, focused `<textarea>` at the caret** (chosen). It receives keys, `beforeinput`,
   composition and clipboard events. Our own code moves the caret over our own layout and draws
   the caret and selection on the overlay canvas.

How the edits reach the project:

1. **A command per key.** Every key would be an undo step, and cancelling would leave a revision
   change and steps in the redo history.
2. **A store gesture for the session** (chosen). Each change is previewed against the state the
   edit started from; committing is one undo step; cancelling restores the project with the same
   revision and no undo entry. Content and runs change together (typing moves runs, bold changes
   them), so a new command `text.replace` sets both.

Left and Right in right-to-left text:

1. **Logical:** Right always moves forward in reading order, so in Arabic it moves the caret to
   the left.
2. **Visual** (chosen): Right always moves the caret to the right on screen, one grapheme at a
   time, including across a change of direction inside a line. This is what Chromium does in
   editable text, and what people expect when the text mixes directions.

## Decision

- The text tool is in `apps/editor/src/viewer/text-edit/`; caret movement, hit-testing and
  selection rectangles are pure functions over a layout in `packages/text/src/caret.ts`.
- A caret is a UTF-16 offset plus an affinity (attached to the grapheme before or after it).
  Where one offset has two places on screen (the end of a wrapped line and the start of the
  next; the edge between runs of different directions), the affinity says which.
- Arrow keys: Left and Right move visually. Ctrl+Left and Ctrl+Right move by word in reading
  order (Ctrl+Right goes forward in a left-to-right paragraph and backward in a right-to-left
  one), to the start of the next word or the start of this one. Up and Down keep a goal x.
  Home and End go to the logical start and end of the line; Ctrl+Home and Ctrl+End to the
  text's. Shift extends. Backspace and Delete remove a whole grapheme cluster (Ctrl: a word).
- The mouse: a click places the caret, a drag selects, a double-click selects a word, a triple-
  click a paragraph (between line breaks).
- Selections are logical ranges, drawn as one rectangle per visual stretch, so a selection
  across a direction change may show as several pieces.
- Input methods: the composed text is put into the text (previewed, underlined) as it changes
  and committed at `compositionend`; the whole composition is one step of the local history.
- While editing, only the text tool's own actions (scoped to its field `[data-text-editor]`)
  run from the keyboard: Ctrl+Enter commits, Ctrl+B and Ctrl+I toggle bold and italic on the
  selection, Ctrl+Z and Ctrl+Shift+Z step through the edit's own history, Ctrl+A selects the
  whole text. Escape cancels. Enter (`text.edit`) or a double-click starts an edit.
- A press outside the text (outside the viewer, except in the inspector) commits. The inspector
  styles the selection through `ctx.textEditing.setStyle`, because the gesture refuses other
  commands until it ends.
- Placement: the laid-out block is centred on the clip's layer, laid out in style units (1/1080
  of the frame's shorter side), so the transform's position is the block's centre. The
  renderer must place text the same way. The style's line spacing is a multiple of the font
  size; the engine's is a multiple of the font's natural line height, so it is converted with
  the base font's metrics.

## Consequences

- The caret matches the drawn glyphs only if the renderer lays text out with the same engine,
  fonts, placement and line spacing. The checks compare carets with the layout's glyph
  advances, not with pixels; once the engine draws text, a golden check of caret against
  glyph edges should follow.
- Text animations are ignored while editing: the caret follows the layout, not animated glyphs.
- Mirrored clips are handled; an anchor away from the centre is taken as a share of the frame,
  as the overlay does for pictures.
- Justified alignment is laid out from the start of the line (the engine does not stretch lines
  yet). Text case is applied character by character so offsets stay the same (ß keeps its form
  in upper case).
- While a text is being edited, other commands are refused (`gesture-active`): panels that edit
  the project must commit the edit first or go through `ctx.textEditing`.

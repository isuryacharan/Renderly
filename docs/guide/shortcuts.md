<!-- Generated from apps/editor/src/actions by `pnpm docs:shortcuts`; do not edit. -->

# Keyboard shortcuts

These are the default keys. Ctrl means Cmd on a Mac, and Alt is Option. Shortcuts do not
fire while you type in a field, while a dialog or menu is open, or (for Space and Enter) on a
focused button.

Every action, with or without a key, is in the command palette (<kbd>Ctrl+K</kbd>). In the
app, the **Keyboard shortcuts** button in the editor's toolbar (<kbd>?</kbd>) lists the keys
you use now, and its **Print the shortcuts** button prints them. To change a key, open
**Change keyboard shortcuts…** from the same list: see [Changing keys](#changing-keys).

## Playback

| Action | Keys |
|---|---|
| Play or pause | <kbd>Space</kbd> |
| Play | <kbd>L</kbd> |
| Pause | <kbd>K</kbd> |
| Back one second (paused; reverse play is not supported yet) | <kbd>J</kbd> |
| Go to the start | <kbd>Home</kbd> |
| Go to the end | <kbd>End</kbd> |
| Step back one frame | <kbd>←</kbd> |
| Step forward one frame | <kbd>→</kbd> |
| Step back ten frames | <kbd>Shift+←</kbd> |
| Step forward ten frames | <kbd>Shift+→</kbd> |
| Go to the previous cut | <kbd>↑</kbd> |
| Go to the next cut | <kbd>↓</kbd> |
| Loop the selection, or the whole sequence | <kbd>Shift+L</kbd> |

## Timeline

| Action | Keys |
|---|---|
| Selection tool | <kbd>V</kbd> |
| Blade tool | <kbd>B</kbd> |
| Split at the playhead | <kbd>S</kbd> |
| Delete the selected clips or markers | <kbd>Delete</kbd> or <kbd>Backspace</kbd> |
| Ripple delete: delete and close the gap | <kbd>Shift+Delete</kbd> or <kbd>Shift+Backspace</kbd> |
| Select all clips | <kbd>Ctrl+A</kbd> |
| Select the clips under the playhead | <kbd>D</kbd> |
| Select the clips from the playhead to the end | <kbd>Ctrl+Shift+→</kbd> |
| Select the clips from the start to the playhead | <kbd>Ctrl+Shift+←</kbd> |
| Clear the selection | <kbd>Esc</kbd> |
| Move the selected clips one frame earlier | <kbd>,</kbd> |
| Move the selected clips one frame later | <kbd>.</kbd> |
| Move the selected clips ten frames earlier | <kbd>Shift+,</kbd> |
| Move the selected clips ten frames later | <kbd>Shift+.</kbd> |
| Move the selected clips to the track above | <kbd>Alt+↑</kbd> |
| Move the selected clips to the track below | <kbd>Alt+↓</kbd> |
| Trim the start of the selected clips to the playhead | <kbd>[</kbd> |
| Trim the end of the selected clips to the playhead | <kbd>]</kbd> |
| Snapping | <kbd>N</kbd> |
| Zoom in | <kbd>=</kbd> or <kbd>Shift+=</kbd> |
| Zoom out | <kbd>-</kbd> |
| Zoom to fit | <kbd>Shift+Z</kbd> or <kbd>\</kbd> |
| Add a marker at the playhead | <kbd>M</kbd> |
| Edit the marker: name, colour and note | <kbd>Shift+M</kbd> |
| Go to the previous marker | <kbd>Shift+↑</kbd> |
| Go to the next marker | <kbd>Shift+↓</kbd> |
| Delete before the playhead and close the gap | <kbd>Q</kbd> |
| Delete after the playhead and close the gap | <kbd>W</kbd> |
| Mark in at the playhead | <kbd>I</kbd> |
| Mark out at the playhead | <kbd>O</kbd> |
| Clear the in and out marks | <kbd>Alt+X</kbd> |
| Go to the in mark | <kbd>Shift+I</kbd> |
| Go to the out mark | <kbd>Shift+O</kbd> |
| Insert mode: drops and moves push later clips along (Ctrl while dragging: the other) | <kbd>Shift+V</kbd> |
| Add text at the playhead | <kbd>T</kbd> |
| Add a clip marker | <kbd>Alt+Shift+M</kbd> |
| Make a compound clip of the selected clips | <kbd>Alt+G</kbd> |
| Open the compound clip to edit the clips inside it | <kbd>Alt+Enter</kbd> |
| Go back to the sequence the compound clip is in | <kbd>Alt+Shift+Enter</kbd> |
| Expand the compound clip back into its clips | <kbd>Alt+Shift+G</kbd> |

## Viewer

| Action | Keys |
|---|---|
| Fit the picture to the viewer | <kbd>Shift+F</kbd> |
| Show the safe areas | <kbd>'</kbd> |
| Show a rule-of-thirds grid | <kbd>Shift+'</kbd> |
| Show the selected clip's matte | <kbd>Alt+M</kbd> |
| Full screen viewer | <kbd>F</kbd> |
| Show rulers and guides | <kbd>Alt+Shift+R</kbd> |

## Edit

| Action | Keys |
|---|---|
| Undo | <kbd>Ctrl+Z</kbd> |
| Redo | <kbd>Ctrl+Shift+Z</kbd> or <kbd>Ctrl+Y</kbd> |
| Copy the selected clips | <kbd>Ctrl+C</kbd> |
| Cut the selected clips | <kbd>Ctrl+X</kbd> |
| Paste at the playhead | <kbd>Ctrl+V</kbd> |
| Duplicate the selected clips after themselves | <kbd>Ctrl+D</kbd> |
| Paste attributes: choose settings of the copied clip to paste | <kbd>Ctrl+Alt+V</kbd> |
| Undo history | <kbd>Ctrl+Shift+H</kbd> |
| Record mode: changes key the property at the playhead | <kbd>Shift+R</kbd> |
| Add a transition at the end of the selected clips | <kbd>Shift+T</kbd> |
| Edit the caption's text (in the caption list) | <kbd>Enter</kbd> |
| Delete the caption (in the caption list) | <kbd>Delete</kbd> |
| Edit the text on the viewer | <kbd>Enter</kbd> |
| Finish editing the text (while typing a text in the viewer) | <kbd>Ctrl+Enter</kbd> |
| Bold (selected text) (while typing a text in the viewer) | <kbd>Ctrl+B</kbd> |
| Italic (selected text) (while typing a text in the viewer) | <kbd>Ctrl+I</kbd> |
| Undo typing (while typing a text in the viewer) | <kbd>Ctrl+Z</kbd> |
| Redo typing (while typing a text in the viewer) | <kbd>Ctrl+Shift+Z</kbd> |
| Select all the text (while typing a text in the viewer) | <kbd>Ctrl+A</kbd> |
| Delete the selected words (in the transcript) | <kbd>Delete</kbd> or <kbd>Backspace</kbd> |

## Media

| Action | Keys |
|---|---|
| Import | <kbd>Ctrl+I</kbd> |
| Add to the timeline at the playhead (on a focused library item) | <kbd>Enter</kbd> or <kbd>E</kbd> |
| Remove from project (on a focused library item) | <kbd>Delete</kbd> or <kbd>Backspace</kbd> |
| Show in the viewer without adding it (on a focused library item) | <kbd>Shift+Enter</kbd> |

## Layout

| Action | Keys |
|---|---|
| Layout for editing | <kbd>Alt+1</kbd> |
| Layout for colour | <kbd>Alt+2</kbd> |
| Layout for vertical video | <kbd>Alt+3</kbd> |
| Layout for captions | <kbd>Alt+4</kbd> |
| Graph editor | <kbd>Shift+G</kbd> |

## Project

| Action | Keys |
|---|---|
| Export… | <kbd>Ctrl+E</kbd> |
| Export the frame at the playhead as an image… | <kbd>Ctrl+Shift+E</kbd> |

## Help

| Action | Keys |
|---|---|
| Keyboard shortcuts | <kbd>Shift+/</kbd> or <kbd>F1</kbd> |
| Find an action | <kbd>Ctrl+K</kbd> or <kbd>Ctrl+Shift+P</kbd> |

## Changing keys

**Change keyboard shortcuts…** opens the keymap editor. Choose a preset, then change any
action's keys; a key used twice in the same place is shown on both rows and must be fixed
before you can save. Tab, Shift+Tab, Esc and the browser's own keys (Ctrl+W, Ctrl+T, Ctrl+N,
Ctrl+Q and their Shift forms) cannot be chosen. The keymap is kept in this browser, not in
the project. The same dialog chooses which modifier zooms the timeline with the mouse wheel
and which scrolls its tracks.

### Left hand preset

Transport and cutting under the left hand, so the right stays on the mouse: A, S and D play backwards, pause and play; C splits; F selects under the playhead (G shows the viewer full screen); Z and X step frames.

| Action | Keys |
|---|---|
| Back one second (paused; reverse play is not supported yet) | <kbd>A</kbd> |
| Pause | <kbd>S</kbd> |
| Play | <kbd>D</kbd> |
| Split at the playhead | <kbd>C</kbd> |
| Select the clips under the playhead | <kbd>F</kbd> |
| Full screen viewer | <kbd>G</kbd> |
| Step back one frame | <kbd>Z</kbd> or <kbd>←</kbd> |
| Step forward one frame | <kbd>X</kbd> or <kbd>→</kbd> |
| Go to the previous cut | <kbd>Alt+Z</kbd> or <kbd>↑</kbd> |
| Go to the next cut | <kbd>Alt+C</kbd> or <kbd>↓</kbd> |

### Compact keyboard preset

For keyboards without Home and End: Ctrl (Cmd on a Mac) with Left and Right goes to the start and end, with Up and Down to the previous and next cut.

| Action | Keys |
|---|---|
| Go to the start | <kbd>Home</kbd> or <kbd>Ctrl+←</kbd> |
| Go to the end | <kbd>End</kbd> or <kbd>Ctrl+→</kbd> |
| Go to the previous cut | <kbd>↑</kbd> or <kbd>Ctrl+↑</kbd> |
| Go to the next cut | <kbd>↓</kbd> or <kbd>Ctrl+↓</kbd> |

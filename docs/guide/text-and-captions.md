# Text and captions

## Adding text

Press <kbd>T</kbd>, or use the **Add text at the playhead** button in the timeline's corner, to
add a text at the playhead. The menu beside the button adds one in a style: Plain, Title, Outline,
Double outline, Lower third, Caption, Neon or Sunset gradient. A text sits on a text track and is
moved, trimmed and split like any clip.

**Typing on the picture.** Double-click a text in the viewer, or select it and press
<kbd>Enter</kbd>, to type on it. Right-to-left scripts and input methods (for Japanese, say) work
as in any text field. While you type, <kbd>Ctrl+B</kbd> and <kbd>Ctrl+I</kbd> make the selected
letters bold or italic, and <kbd>Ctrl+Z</kbd> undoes typing. <kbd>Ctrl+Enter</kbd> finishes, and the
whole edit is one undo step; <kbd>Esc</kbd> cancels it.

## The Text tab

Select a text and open the inspector's **Text** tab:

- **Words** and **Sizing**: fit the box to the words, or a fixed width that wraps them.
- **Font**, **Weight**, **Style** (upright or italic), **Size**, **Spacing** between letters,
  **Lines** (line spacing), **Alignment** and **Case**.
- **Fill**: a solid colour, or a linear or radial gradient.
- **Strokes**: as many outlines as you like, each with a colour, width, position (outside, centred
  or inside) and corners.
- **Shadow**, **Glow** and a **Box** behind the text.
- Style presets to apply in one click.

Numbers and colours can be keyframed. Styling letters you have selected while typing changes only
those letters.

### Counting numbers

Under **Counter**, choose **A number** to show a number instead of the words. Set keyframes on
**Number** to count up or down, or give it an [expression](timeline.md#expressions-and-links).
You can set its decimals, the text before and after it, and how thousands are written. The words
you typed are kept, and come back when you choose **The words**.

## Fonts

**Fonts** in the toolbar opens the font picker: the Google Fonts catalogue, searchable by name,
category and script, with favourites and recently used fonts. Choosing a font saves it into the
project, so the project looks the same on another computer and offline. **Add a font file** adds a
TTF, OTF, WOFF or WOFF2 file from your computer. A font that cannot be found is replaced by a
close match until it is back; **Look for missing fonts again** retries.

## Text animation

The inspector's **Animation** tab gives a text an **In**, an **Out** and a **Loop** animation, each
with its own duration. The app has fades, rises, pops, a typewriter, waves and more, and packs add
others. Highlighting one in the list plays its preview and shows a moment of it on the selected
text, without changing anything.

## Captions

Captions live on caption tracks, linked to the clip whose speech they show, so they move, trim
and split with it. The library's **Captions** tab is the caption editor.

### Generating captions from speech

**Generate captions** (in the Captions tab, the palette, or a media item's menu) transcribes the
speech in the selected clips, the in-to-out range or the whole sequence, and makes one caption
clip per clip, word by word with timings. It runs on your computer: nothing is uploaded.

It needs a speech model. **Speech models** (in the toolbar) lists them with their size, languages
and licence; each is downloaded only after you agree, and kept in this browser. The larger
models are more accurate, especially for languages other than English, but need more memory; if a
model is too large for this browser, Renderly says so and suggests one that fits. Transcriptions
are kept in the project's cache, so running it again on the same file is instant. Cancelling
leaves the project unchanged.

**Transcribe speech** on a media item shows what was heard without adding captions.

### Editing captions

The Captions tab lists every caption page with its time. Select a page and press <kbd>Enter</kbd>
to edit its text (<kbd>Shift+Enter</kbd> starts a new line, <kbd>Esc</kbd>
cancels). Editing keeps the word timings, matching the words you changed to the ones that were
there. Under the list:

- **Word timing:** click a word to select it, drag the edge between two words to retime them.
- **Split the caption before the selected word**, **Merge with the caption before**, **Emphasise
  the selected word** and **Delete the caption**.
- **Search captions** and **Replace all**.
- **Page layout:** characters per line and lines per page, then **Re-paginate the captions**.

### Caption styles and looks

The caption style list in the Captions tab chooses how pages look and move: karaoke highlight,
word pop-in, a box behind the active word, one word at a time, a bounce on emphasised words, a
clean lower third, or styles from packs. Pointing at a style shows it without changing anything.
**Apply this style to all captions** gives every caption clip the same style.

Select a caption clip and open the inspector's **Captions** tab to change its own look over its
style: font, fill, strokes, shadow, glow, box, and its **Placement** (top, middle or bottom, a
side, and the widest it may be). **Apply this caption look to all captions** copies it; **Reset
the selected captions to their style** removes your changes.

### Subtitle files

**Import subtitles** reads SRT, WebVTT and ASS files onto a caption track. **Export subtitles**
writes the captions as SRT, WebVTT or ASS, optionally with word timing. The export dialog can also
write a subtitle file next to the video; see [Export](export.md#captions).

## Editing by the transcript

The library's **Transcript** tab shows the words spoken in the open sequence. If a recording has
no transcript yet, **Transcribe** makes one on your computer.

- **Click** a word to go to it. The word being spoken is underlined while playing.
- **Drag** or <kbd>Shift</kbd>+click to select more; **double-click** selects the sentence.
- <kbd>Delete</kbd> cuts the selected words out of the picture and the sound, and closes the space
  on every unlocked track, so captions and other cameras stay in step. A title or a music bed plays
  on through the cut.
- Deleted words stay in the list, struck through. Select them and choose **Restore the selected
  removed words** to bring them back.

**Clean up** lists filler words and silences. Tick the ones to go, choose how long a silence must
be and how much of it to leave, then **Remove**. Nothing is removed before that, and one undo
brings everything back. Recognition often leaves "um" and "uh" out of its text, so some will not
be listed.

Reversed clips and compound clips are left out; open a compound clip to edit the words inside it.
Words on a locked track cannot be deleted.

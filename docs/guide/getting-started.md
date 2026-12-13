# Getting started

## What you need

A current Chrome or Edge on a desktop computer. Renderly uses the browser's own video decoders and
encoders, its graphics processor (WebGL 2) and its file access, and these work fully only there.
Safari and Firefox are tried on a best-effort basis: some features are missing, and the app says
which. If the browser lacks something Renderly cannot run without, you get a page that names what
is missing instead of the app.

Renderly can be installed as an app from the browser's address bar, and once it has loaded it
also works offline.

## The home screen

The home screen lists your projects.

- **New project** asks for a name and opens the project.
- **Where projects are kept** switches between **Browser storage** (inside the browser, nothing
  to choose) and **Disk folder** (a folder on your computer you choose once; Chrome and Edge
  only). See [Storage and backups](storage.md).
- **Continue** reopens the project you worked on last.
- **Find a project** filters the list by name.
- Each project card has a menu: **Open**, **Rename…**, **Duplicate**, **Restore from a backup…**
  and **Delete**, which moves the project to the **Recycle bin**.
- **Theme** (dark, light or matching the system) and **Interface size** (90% to 150%) apply to
  the whole app.

## The editor

The editor has four panels: the **library** on the left, the **viewer** in the middle, the
**inspector** on the right and the **timeline** across the bottom. Drag the lines between them to
resize them. The toolbar along the top holds Home, undo and redo, the save status, **Export…**,
the fonts, the pack store, the speech models, the layout menu, Pack Studio, **Find an action**,
**Show the tour** and **Keyboard shortcuts**.

- **Library.** A rail of tabs down its left edge: **Media** (your imported files), **Effects**,
  **Generators**, **Transitions**, **LUTs**, **Presets**, **Stickers** and **Captions**.
- **Viewer.** The picture at the playhead, with the transport (play, frame steps, cuts) under it.
  The zoom menu fits the picture or shows it at 25% to 200%.
- **Inspector.** The settings of what is selected, in tabs: Video, Colour, Effects, Transition,
  Audio and Speed for clips, Text and Animation for text clips, Captions for caption clips,
  Generator for generators. Only the tabs that apply to the selection show. With nothing selected
  it shows the project's name and the sequence's **Canvas**: its shape, size, frame rate and
  background.
- **Timeline.** Tracks of clips over time. See [The timeline](timeline.md).

**Layouts.** The layout menu in the toolbar has presets for editing (<kbd>Alt+1</kbd>), colour
(<kbd>Alt+2</kbd>), vertical video (<kbd>Alt+3</kbd>) and captions (<kbd>Alt+4</kbd>), can hide
the library or the inspector, and saves your own layouts by name.

## Importing media

Import video, audio and [pictures](#pictures) with **Import** (<kbd>Ctrl+I</kbd>), **Import a
folder**, or by dropping files on the Media tab. A file is linked, not copied: the project remembers where it is
and reads it from there, so importing is quick even for large files. **Copy into project** in an
item's menu copies the file into the project's folder, which keeps the project whole if you move
it to another computer ([or save the project as one file](storage.md#taking-a-project-to-another-computer)).

If a linked file is moved, renamed or changed, its clips show as **Offline**. **Find in a
folder…** looks for the missing files in a folder you choose and relinks every one it finds;
**Relink…** on an item picks its file by hand. Relinking changes nothing in the edit, so every
clip comes back as it was. After a browser restart Renderly may need your permission again to
read files on disk: **Reconnect** asks for it.

A file the browser cannot decode is marked **Cannot play**, with the reason. Sound at any sample
rate from 8 to 192 kHz plays; a clip whose sound cannot be decoded is marked **No sound**.

To put a file on the timeline, drag it there, or focus it in the Media tab and press
<kbd>Enter</kbd> (adds it at the playhead). <kbd>Shift+Enter</kbd> or a double-click shows it in
the viewer without adding it; **Back to the timeline** returns.

### Pictures

PNG, JPEG, WebP, AVIF and GIF files are media like any other. They keep their transparency, and
photos from a phone come in upright. You can also paste a picture with <kbd>Ctrl+V</kbd>; if you
have copied clips in Renderly, <kbd>Ctrl+V</kbd> pastes those instead.

- A picture becomes a 5-second clip, which you can make as long as you like. It has no speed.
- An animated GIF or WebP plays at its own pace and repeats for as long as its clip lasts. You can
  change its speed, but it cannot play backwards.
- An SVG is drawn as a picture when you import it and copied into the project. Scripts in it never
  run, and pictures it takes from elsewhere are left out.
- HEIC photos cannot be read by browsers: save them as JPEG first. Numbered image sequences are not
  supported.

## Your first edit

1. Create a project and import a few clips.
2. Drag them onto the timeline. The first video track is the main track: clips on it sit end to
   end.
3. Press <kbd>Space</kbd> to play. Split a clip at the playhead with <kbd>S</kbd> and remove the
   part you do not want with <kbd>Delete</kbd>.
4. Select a clip and change it in the inspector: its position and scale in the Video tab, its
   colour in the Colour tab.
5. Press <kbd>Ctrl+E</kbd> and export. See [Export](export.md).

Your work is saved as you go; there is no Save command.

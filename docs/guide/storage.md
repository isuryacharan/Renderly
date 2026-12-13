# Storage and backups

## Where projects are kept

On the home screen, **Where projects are kept** chooses between:

- **Browser storage:** projects live inside the browser, in storage that belongs to this site.
  Nothing to set up. The home screen shows how much of it is used. Clearing the browser's site
  data deletes these projects, so keep anything precious in a disk folder too.
- **Disk folder:** projects live in a folder on your computer that you choose (Chrome and Edge
  only). Renderly reads and writes only that folder. After a browser restart it may ask for
  permission again: choose **Reconnect**.

Media you import is linked, not copied, unless you choose **Copy into project**
([Importing media](getting-started.md#importing-media)).

## What a project is

A project is a folder:

| Inside | What it holds |
|---|---|
| `project.json` | The edit itself. |
| `project.meta.json` | What the home screen shows: name, picture, length, when it was saved. |
| `backups/` | Earlier copies of `project.json`. |
| `media/` | Media copied into the project, including pasted pictures and pictures made from SVG files. |
| `luts/`, `images/`, `fonts/` | LUTs, background pictures and fonts the project uses. |
| `packs/` | Copies of the packs the project uses, so it opens offline and the same elsewhere. |
| `cache/` | Thumbnails, waveforms, transcriptions and the cover picture. Safe to delete: they are made again. |

To take a project to another computer, copy its folder (with its media copied in, or the media
files next to it to relink).

## Saving

Every change is saved by itself, a moment after you make it. The save status in the toolbar says
**Saved**, **Saving…** or **Not saved. Retrying**. If the page closes before a save finishes, the
next time you open the project its last edits are recovered.

**One tab edits at a time.** If you open a project that is already open in another tab, this tab
is **Read-only** and follows the other's changes. **Take over editing** makes this tab the one
that edits.

**Changed outside.** If the project's file on disk changes while you work (another program, or a
copy put back), Renderly stops and asks: **Keep mine** or **Load the version on disk**.

## Backups

While you edit, a backup of the project is made every five minutes. Renderly keeps the newest 20,
plus one for each of the last 14 days. On the home screen, a project card's **Restore from a
backup…** lists them by time; restoring one makes it the current version, and keeps the version
before it as a backup first, so you can go back.

## Duplicating, deleting and the recycle bin

**Duplicate** copies a project. **Delete** moves it to the **Recycle bin** on the home screen,
where **Restore** brings it back and **Delete for good…** removes it and every file in its folder
for ever.

## When something goes wrong

If part of the app stops working, that panel shows a message and the rest goes on; your project is
safe. If the whole page fails, the error screen offers **Save a copy and reload**, which saves the
project as it is in memory as a new project called "(recovered)" next to it before reloading.

If the graphics processor resets, the preview comes back by itself; if it keeps happening, Renderly
lowers the preview quality and tells you how to check the browser's graphics settings.

## Settings kept in the browser

Your theme, interface size, keyboard shortcuts, panel layouts, export choices, favourites and
colour presets are kept in this browser, not in projects. They follow you between projects but not
to another browser.

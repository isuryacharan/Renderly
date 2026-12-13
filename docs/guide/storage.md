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
| `cache/` | Thumbnails, waveforms, transcriptions, rendered parts (at most 2 GB) and the cover picture. Safe to delete: they are made again. |

## Taking a project to another computer

**Save as one file…** in a project card's menu makes one `.renderly.zip` file with the project and
everything it uses: media, fonts, packs, LUTs and pictures. Linked media is copied into it, so the
file is about as large as your media. Before you save, the window says how large it will be and
names anything that cannot be read now and would be left out. Backups are not in the file.

On the other computer, choose **Open a project file…** on the home screen. Every file is checked as
it is opened; a damaged or incomplete one is refused and nothing is added. If you open the same
project twice, the second one is added as a copy.

The file is an ordinary zip, so you can also look inside it. Do not pack it again with another
program: Renderly does not open compressed copies.

## Keeping projects in a synced folder

A **Disk folder** can be a folder that a sync program keeps the same on several computers. A few
habits keep that safe:

- **Copy into project** the media you use. Linked media stays where it is and does not travel with
  the folder.
- **Edit on one computer at a time.** Wait until the sync program has finished before you open the
  project on the other one. Renderly cannot see that the project is open on another computer.
- If the project changes on disk while it is open, Renderly asks: **Keep mine** or **Load the
  version on disk**.
- If the sync program leaves a second copy of `project.json` with another name, Renderly does not
  read it. **Restore from a backup…** brings back an earlier version of the project.
- Keep the folder on this computer, not "online only": media that has to be downloaded first plays
  badly or shows as offline.
- Do not use a synced folder for automation: anyone who can write to it could send requests.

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

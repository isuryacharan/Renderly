# Scripts and suggestions

A script or an assistant program on your computer can work on a project you have open: read it,
look at its frames, and suggest changes or make them. Renderly does not come with such a program;
this page is about letting one in. If you want to write one, see the
[automation interface](../automation/README.md).

## Letting a script in

Press <kbd>Ctrl+K</kbd> and choose **Let a script work on this project…**. It needs Chrome or Edge.

1. Choose what it may do:
   - **Look at the project and suggest changes**: it works in a hidden copy, and you decide.
   - **Look at and edit the project**: its edits go straight in, each one step you can undo.
   - **Only look at the project**.
2. Choose a folder. The script and Renderly pass notes through it, and any program that can write to
   that folder can send requests, so do not pick a shared or synced one.

A banner stays on screen while it is on. **Stop automation** ends it at once, and so does leaving
the project. It is never on by itself. Renderly sends nothing over the network for this; what the
script does with what it reads is up to the script.

## Suggestions

When a script has something to show you, a banner says what it did and what would change. Your
project has not changed yet.

- **Show the suggestion** plays it in the viewer, in place of your project. Press it again, or work
  on the timeline, to go back.
- **Use the suggestion** puts it in the place of your sequence, as one step you can undo. If you
  edited the sequence in the meantime this is not offered, so your edits are never overwritten.
- **Insert the suggestion at the playhead** adds it as a compound clip on a new track, next to what
  you have.
- **Discard the suggestion** throws it away.

A suggestion is not saved: it is gone when you leave or reload the project.

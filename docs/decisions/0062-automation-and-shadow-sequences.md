# 0062. Automation interface and shadow sequences

- Status: Accepted (on the owner's behalf while the owner was away, 2026-12-13)
- Date: 2026-12-13
- Slices: S16.1 and S16.2, post-1.0 plan

## Context

Spec §5.4 asks for a command layer a script or an agent can drive safely, and §10.4 for an
interface outside the app on top of it. The commands already have typed failures, an expected
revision, dry runs and request ids. What was open: how something outside the page reaches them
without letting any web page or another machine do so, and (S16.2) how an edit is tried without
touching the timeline. No cloud service, no key and no server of ours.

## Decision: the way in is a folder

The person turns automation on for the open project and picks a folder on disk. A script writes
request files there and reads reply files (`docs/automation/README.md`).

- **No page can connect**, because nothing listens: no port, no message handler, no global object,
  and no change to the content security policy. A page reaches a folder on disk only if the person
  picks that folder for it.
- **It works from any language**, with nothing to install.
- The protocol (`packages/core/src/automation.ts`) takes a request's text and gives a reply; it
  does not know about folders, so another channel can carry it later.

Considered and not taken:

| Channel | Why not |
|---|---|
| A WebSocket from the page to a program on `localhost` | Needs a program of ours to run as a server, a hole in the policy, and proof of who holds the port. Any page may connect to that program too. |
| `window.postMessage` or an object on `window` | Every page that opens or frames the app could try it; a script outside the browser needs a debugging port, which gives it everything. |
| A browser extension | Another thing to build, review and trust, with more rights than this needs. |

## Threat model

What is protected: the project, the pictures of its footage, and the person's undo history.

| Who | What they can do |
|---|---|
| A web page, another origin, another machine | Nothing: there is no endpoint. |
| A program on this computer that can write the folder | What the person allowed. It could already read and change a disk-folder project, so this adds no reach to the disk, but it adds sight of projects in browser storage. The window says any such program can send requests. |
| A folder that is synced or shared | Others who can write it could send requests while automation is on. The window says not to pick one. |
| A request from an earlier session | Refused: each session has a random name, and the folder is emptied at the start. |
| A hostile or broken request | Only names that are plain ids are read, at most 4 MiB of text, nested at most 64 deep; names that reach prototypes are refused; every method and command payload goes through its strict schema and the whole project is checked after each command. |
| A hostile project (text that gives orders to an agent) | Not something the app can stop; the interface's page tells script authors to treat project text as data. Edits stay undoable. |

Limits kept on purpose: the interface gives no file handle, no media bytes and no path outside the
project; commands that stand for a file (`media.import`, `font.add`, `font.addFiles`, `lut.add`) are
refused; it cannot export, open another project, turn itself on or change what it may do. An effect
from a pack can be named only by version and content hash, and a pack is fetched only from the
store the app already uses.

It is off by default, never remembered, only in the tab that edits the project, shown by a banner
that stays, and stopped by one button. Stopping refuses requests already waiting.

## Decision: what a write is

- `expectedRevision` is required, so an edit made against an older project is refused as
  `conflict` and changes nothing.
- A write's commands are one edit, one undo step and one revision, or nothing
  (`ProjectStore.batch`: worked out completely before anyone is told).
- The request id is the retry key.

## Decision: a suggestion is never in the project (S16.2)

A shadow sequence could be stored as a hidden sequence of the project. Then everything that reads
the project (export, cover, compound lists, font, media and pack use, saving, older versions) needs
a rule to skip it, and one missed rule is a leak. Instead it is a second `ProjectStore` over the
same document (`SequenceDraft`, `packages/core/src/draft.ts`), in memory, in which the same
commands edit the same sequence under the same id. Nothing is stored, so there is no new schema
version, and nothing can leak because there is nothing to find.

- **One at a time**, made by a script through `suggest` and `propose`. Once proposed it stands
  still: what the person looks at is what they accept.
- **It changes only its own sequence** and compounds made in it. A command that reaches the
  project's name, media, LUTs, fonts or another sequence is refused.
- **Use it** (`sequence.replace`): the sequence takes the copy's content, one undo step, only what
  differs. Refused when the sequence has changed since the copy was taken; there is no merging.
- **Insert it** (`sequence.insert`): the copy, under new ids, goes on a new top track at the
  playhead as a compound clip, one undo step. This always works.
- These two commands take a whole sequence, so they are not offered to scripts: they would step
  around the rule about deleting.
- **The viewer shows it on request**, through the same evaluation and renderer; the timeline goes on
  showing the project. Working on the timeline or any edit ends the look.
- A reload or leaving the project drops it, as does stopping automation before it is proposed. That
  is the price of storing nothing; a script can make it again.

**Suggesting is the default** of the three things the person can allow (look, suggest, edit).

### Target states

`sequence.setState` takes how some tracks should end up. What is not named stays: a track that is
not listed, a field left out, the clips of a track listed without `clips`. A listed `clips` is
complete, so a clip missing from it would be deleted; that is refused, naming the clips, unless
`allowDelete` says so. Times snap to frames, magnetic tracks are packed, the timeline rules are
checked at the end, and a state that is already there makes no undo step. Removing a whole track,
markers, guides and sequence settings have commands of their own and are not part of a state.

## Consequences

- Safari and Firefox cannot open folders on disk, so automation is not offered there.
- A reply takes up to a quarter of a second, more in a background tab of a browser without
  `FileSystemObserver`, whose timers slow down.
- Not checked: the browser's own disk folder handle in an automated run. A headless browser cannot
  answer the permission prompt, so the check gives the page a folder in browser storage and mirrors
  it to the disk folder a separate Node process works in.

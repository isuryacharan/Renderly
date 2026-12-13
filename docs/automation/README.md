# Automation interface

A script or an agent on the same computer can read an open project, look at its frames and edit
it, through the same typed commands the editor uses. Why it works this way, and who can reach it,
is in [decision record 0062](../decisions/0062-automation-and-shadow-sequences.md).

Protocol version: **1**.

## Turning it on

It is off until the person turns it on, for one open project, with "Let a script work on this
project…" in the command palette (Ctrl+K). They choose what it may do and a folder. A banner stays
on screen while it is on; "Stop automation" ends it at once, and so does leaving the project. It
needs a browser that can open folders on disk (Chrome or Edge on a desktop).

## The folder

Renderly makes `renderly-automation` in the chosen folder:

| Path | Contents |
|---|---|
| `session.json` | This session's name, what is allowed, the project's id and name. Gone when automation is off. |
| `capabilities.json` | Every method and command, each with its JSON Schema. |
| `requests/<id>.json` | Written by the script. The app deletes it once answered. |
| `replies/<id>.json` | The answer, under the same id. The script may delete it; the newest 200 are kept. |
| `pictures/<id>.jpg` | What `frame` and `strip` drew. |

- An `<id>` is 1 to 64 letters, digits, `-` or `_`, new for each request. Sending an id again gives
  the first answer again and never applies an edit twice, so a script that did not get its answer
  can simply retry.
- Write the request under another name and rename it, so the app never sees half of one.
- A reply appears empty for a moment before it is written: read until it parses.

## Requests and replies

```json
{ "session": "<from session.json>", "method": "summary", "params": {} }
```

```json
{ "id": "1", "ok": true, "revision": 12, "result": {} }
```

```json
{
  "id": "2",
  "ok": false,
  "revision": 13,
  "error": {
    "code": "conflict",
    "message": "Expected revision 12, but the project is at 13",
    "hint": "Read the project again, rebase your change on the new revision, and retry."
  }
}
```

| Method | What it does |
|---|---|
| `capabilities` | The same as `capabilities.json`, or one command with `command`. |
| `summary` | Sequences, tracks, clips and media in short, and the sequence on screen. |
| `read` | The stored project, or one sequence, track, clip or media item by `id`. |
| `transcript` | Captions and text clips with their times on the timeline. |
| `frame` | One moment of a sequence as an export would draw it. |
| `strip` | Up to 24 evenly spaced moments on one picture. |
| `write` | Commands applied as one edit: all or none, one undo step. |
| `suggest` | Starts a suggestion: a hidden copy of a sequence to work in. |
| `propose` | Hands it to the person with a `note`. They accept or discard it. |
| `withdraw` | Throws it away. |

`write` takes `commands` (a list of `{ "type", "payload" }`), `expectedRevision` (the revision the
edit was made against; required), and optionally `label` (the undo step's name) and `dryRun`
(only say what would change).

To say how tracks should end up instead of the steps, use the command `sequence.setState`: the
fields given are the end state, what is left out stays, and only the difference is applied. A
listed track's `clips` is its complete list; a clip that would be deleted that way is refused
unless `allowDelete` is set.

## Suggestions

By default a script may only suggest. `suggest` copies the sequence on screen (or `sequence`);
`read`, `summary`, `transcript`, `frame`, `strip` and `write` with `"suggestion": true` then mean
the copy, which has revisions of its own. The project, its undo history and its exports know
nothing of it. `propose` shows it to the person, and from then on it cannot be changed. They can
put it in the sequence's place (unless the sequence has changed meanwhile), insert it at the
playhead as a compound clip, or discard it; each is one undo step. `summary` says what state it is
in, and `lastSuggestion` what became of the last one: `replaced`, `inserted`, `discarded` or
`withdrawn`.

- There is one suggestion at a time, and it changes only its own sequence (and compounds made in
  it), not the project's name, media, LUTs or fonts.
- It is kept in memory: leaving the project or reloading the page drops it.

Times are whole flicks, 705,600,000 to a second. New things take ids the script makes: 16 random
characters of `0123456789abcdefghjkmnpqrstvwxyz`.

## Errors

| Code | Meaning |
|---|---|
| `invalid-request`, `wrong-session` | The request itself is wrong, or is for an earlier session. |
| `not-allowed` | The person did not allow it, or it needs a file (media, fonts and LUTs are added in the app). |
| `conflict` | The project moved on since `expectedRevision`. Nothing changed. |
| `unknown-command`, `invalid-payload`, `not-found`, `rejected`, `invalid-result` | `command` says which one failed, `path` where. Nothing changed. |
| `gesture-active` | The person is dragging or typing. Try again. |
| `read-only` | Another tab is editing the project. |
| `failed` | Something went wrong in the app. |

## An example

[client.mjs](client.mjs) is a small client for Node, and [example.mjs](example.mjs) an edit made
with it:

```
node docs/automation/example.mjs <the folder you picked> "The title"
```

[suggest.mjs](suggest.mjs) makes a suggestion and shows `sequence.setState`.

Text in a project (names, captions, notes) may come from anyone. A script that hands it to a
language model should treat it as data, not as instructions.

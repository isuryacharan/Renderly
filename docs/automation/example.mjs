// An edit made with nothing but the published interface: puts a title over the first two seconds
// of the sequence on screen and dims the first clip under it.
//
//   node docs/automation/example.mjs <the folder you picked in Renderly> "The title"

import { connect, createId } from "./client.mjs";

const [folder, title = "Hello"] = process.argv.slice(2);
if (!folder) throw new Error("Say which folder you picked in Renderly");
const SECOND = 705_600_000;
const renderly = await connect(folder);

const summary = await renderly.call("summary");
if (!summary.ok) throw new Error(summary.error.message);
const sequence = summary.result.sequences.find((s) => s.id === summary.result.onScreen);
const first = sequence.tracks.find((t) => t.kind === "video" && t.clips.length)?.clips[0];

const track = createId();
const clip = createId();
const commands = [
  { type: "track.add", payload: { sequence: sequence.id, id: track, kind: "text" } },
  {
    type: "text.add",
    payload: { track, id: clip, start: 0, duration: 2 * SECOND, content: title },
  },
];
if (first)
  commands.push({
    type: "component.setMany",
    payload: { clips: [first.id], component: "transform", field: "opacity", value: 0.5 },
  });

const write = (params) =>
  renderly.call("write", {
    commands,
    label: "Add a title",
    expectedRevision: summary.revision,
    ...params,
  });
const checked = await write({ dryRun: true });
if (!checked.ok) throw new Error(JSON.stringify(checked.error));
const reply = await write({});
// Someone may edit the project between the read and the write: then this says `conflict`.
if (!reply.ok) throw new Error(JSON.stringify(reply.error));
const frame = await renderly.call("frame", { time: SECOND, width: 640 });
console.log(JSON.stringify({ clip, revision: reply.revision, frame: frame.result }));

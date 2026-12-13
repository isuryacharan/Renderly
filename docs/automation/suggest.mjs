// A suggestion made with nothing but the published interface: the sequence on screen without its
// first clip's first second, and a title. The person accepts or discards it in the app.
//
//   node docs/automation/suggest.mjs <the folder you picked in Renderly> "The title"

import { connect, createId } from "./client.mjs";

const [folder, title = "Hello"] = process.argv.slice(2);
if (!folder) throw new Error("Say which folder you picked in Renderly");
const SECOND = 705_600_000;
const renderly = await connect(folder);
const must = async (method, params) => {
  const reply = await renderly.call(method, params);
  if (!reply.ok) throw new Error(`${method}: ${JSON.stringify(reply.error)}`);
  return reply;
};

// The hidden copy. From here `suggestion: true` means the copy, whose revisions are its own.
const { result, revision } = await must("suggest");
const copy = (await must("read", { id: result.sequence, suggestion: true })).result.value;
const track = copy.tracks.find((t) => t.kind === "video" && t.clips.length);
if (!track) throw new Error("There is no clip to shorten");
const [first, ...others] = track.clips;

// How the track should end up, not the steps to get there. Every clip of the track is listed: one
// left out would be deleted, which is refused without `allowDelete`.
const titles = createId();
const written = await must("write", {
  suggestion: true,
  expectedRevision: revision,
  commands: [
    {
      type: "sequence.setState",
      payload: {
        sequence: copy.id,
        tracks: [
          {
            id: track.id,
            clips: [
              { id: first.id, in: first.in + SECOND, duration: first.duration - SECOND },
              ...others.map(({ id }) => ({ id })),
            ],
          },
        ],
      },
    },
    { type: "track.add", payload: { sequence: copy.id, id: titles, kind: "text" } },
    {
      type: "text.add",
      payload: { track: titles, id: createId(), start: 0, duration: SECOND, content: title },
    },
  ],
});
const frame = await must("frame", { suggestion: true, time: 0, width: 640 });
const proposed = await must("propose", { note: "Starts a second later, with a title" });
console.log(
  JSON.stringify({ revision: written.revision, frame: frame.result, ...proposed.result }),
);

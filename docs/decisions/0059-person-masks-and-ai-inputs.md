# 0059: Person masks, cut-outs and AI inputs

- Status: accepted on the owner's behalf while the owner was away, 2026-12-13
- Slices: S11.1, S11.2

## Decision

**Model.** MODNet (code and weights Apache-2.0), `Xenova/modnet` at revision
`fa2fa546052fba4c08921230a26cc69a333fca12`, `onnx/model.onnx`, 25,888,640 bytes, SHA-256
`07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9`, downloaded with consent through
the flow of decision 0016. It reads the picture at about 512 pixels on the long side. A 256 × 256
selfie model has worse edges.

**A mask belongs to the source file**, not to the timeline: media id plus the source frame's file
time. The vision worker decodes the original file (never a proxy), runs the model once for each
source frame, smooths over a fixed window of one source frame either side (so a frame cold equals
the frame played), and packs half-second chunks into the analysis cache (0049), kind `person-mask`.

**One service shares them.** `InputService` (`packages/ai/src/inputs.ts`), one per open project.
Each render or export worker posts the chunks it wants, most urgent first, over a port; a chunk
several readers want is worked out once. Export waits for every frame's own mask. The preview
shows the nearest mask within a second while one is late, says so in the viewer, and draws a
resting picture again once its mask is here. While masks are late in playback, footage half a
second ahead goes first.

**Two findings about the runtime.** The WebGPU provider computes this network wrongly in its
default layout, so `preferredLayout: "NCHW"` is set; a browser check compares it with WebAssembly.
The model takes four frames at once, always a full (padded) batch: a batch of another size changes
a value by one step now and then, which would break cold equals played.

**Cut-out.** The `cutout` component (schema version 35): background none, colour or blur, edge,
outline. The small mask is refined with a guided filter (He, Sun and Tang). Order: source, cut-out,
chroma key, grade, mask, effects.

**Effects** declare `inputs: ["personMask"]` and read `u_personMask`: red is 0 to 1, placed in the
frame as the clip is, black outside it. `builtin.people` has People in colour, Spotlight on people
and Clones. An effect without its mask is left out and the clip drawn unchanged.

**Not available**, each with a typed reason (`INPUT_SUPPORT`): depth (Depth Anything V2 Small is
Apache-2.0 and the candidate; only one model download was part of this work), face and pose (no
model chosen). So light trails (pose) and glowing eyes (face) are not ported.

## Measured

Edge, RTX 5060, other sessions on the machine (CPU 26-37% busy).

- Masks: 49 frames a second with decoding, the model warm (30 one frame at a time); 33-43 beside
  playback. WebAssembly: 146-180 ms a frame.
- 1080p30 preview: prepared 29.8 fps, 0 dropped, every frame its own mask; not prepared 24.9 fps at
  the lowest, 5 of 236 dropped, 68% of frames with their own mask.
- 1080p60 preview: prepared 59.6 fps, 0 dropped, every frame its own mask; not prepared 59.6 fps but
  1% with their own mask: the model is slower than the footage, so prepare the clip first.
- The speed check run again the same day: 1080p30 not prepared 29.8 fps, 0 of 220 dropped, 66% own
  masks; 1080p60 not prepared 58.6 fps, 1 of 426 dropped, 15%. Prepared clips as above.
- Preview at rest equals export (largest difference 0). 62 model runs for 60 source frames with
  three readers in preview and export.

## Limits

No colour decontamination at the edge. A cut-out on a compound clip is ignored. Transitions, texts,
stickers and adjustment layers get no mask. The filter has no CPU reference; golden frames measure
it against a drawn person whose matte is known.

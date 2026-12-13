// The workers' side of the AI inputs (S11.1, S11.2): finding a source frame's mask, what is asked
// for and kept, and what an export may not change its mind about.

import {
  FLICKS_PER_SECOND,
  INPUT_CHUNK,
  packFrames,
  type FromInputHost,
  type InputChunkId,
  type ToInputHost,
} from "@renderly/media";
import { describe, expect, it, vi } from "vitest";
import { InputClient, type InputNeed } from "./input-client";

const FRAME = FLICKS_PER_SECOND / 30;

/** A service that answers by hand: frames 1/30 s apart, each mask filled with its frame number. */
function setup(latched = false) {
  const asked: InputChunkId[][] = [];
  const port = {
    onmessage: null as MessagePort["onmessage"],
    postMessage: (message: ToInputHost) => void asked.push(message.chunks),
  };
  const arrived = vi.fn();
  const client = new InputClient(port as unknown as MessagePort, arrived, latched);
  const send = async (message: FromInputHost) => {
    const before = arrived.mock.calls.length;
    port.onmessage?.call({} as MessagePort, { data: message } as MessageEvent);
    if (!(latched && message.type === "changed"))
      await vi.waitFor(() => expect(arrived.mock.calls.length).toBeGreaterThan(before));
  };
  const chunk = async (index: number, times?: number[]) => {
    const starts = times ?? Array.from({ length: 15 }, (_, i) => index * INPUT_CHUNK + i * FRAME);
    const data = new Uint8Array(starts.length * 4);
    starts.forEach((t, i) => data.fill(Math.round(t / FRAME), i * 4, i * 4 + 4));
    await send({
      type: "chunk",
      id: { input: "personMask", media: "m1", chunk: index },
      packed: await packFrames({ width: 2, height: 2, times: starts, data }),
    });
  };
  return { client, asked, send, chunk };
}

const need = (frame: number, media = "m1"): InputNeed => ({
  input: "personMask",
  media,
  time: frame * FRAME,
});

describe("InputClient", () => {
  it("finds each frame's own mask, also one that started in the chunk before", async () => {
    const { client, chunk } = setup();
    expect(client.find(need(3))).toEqual({ state: "waiting", mask: null });
    await chunk(0);
    // A frame held over the chunk's edge: chunk 1 begins two frames late.
    await chunk(
      1,
      [17, 18, 19].map((i) => i * FRAME),
    );
    const at = (frame: number) => {
      const found = client.find(need(frame));
      return found.state === "exact" ? found.mask.data[0] : found.state;
    };
    expect([0, 3, 14, 15, 16, 17, 19].map(at)).toEqual([0, 3, 14, 14, 14, 17, 19]);
    const a = client.find(need(15));
    const b = client.find(need(14));
    expect(a.state === "exact" && b.state === "exact" && a.mask.id === b.mask.id).toBe(true);
  });

  it("lets the nearest mask stand in for a late one, not one from a second away", async () => {
    const { client, chunk } = setup();
    await chunk(0);
    const late = client.find(need(20));
    expect(late).toMatchObject({ state: "waiting" });
    expect(late.state === "waiting" && late.mask?.data[0]).toBe(14);
    expect(client.find(need(50))).toEqual({ state: "waiting", mask: null });
    expect(client.find(need(3, "m2"))).toEqual({ state: "waiting", mask: null });
  });

  it("asks once for each chunk still missing, most urgent first, and again when that changes", async () => {
    const { client, asked, chunk } = setup();
    client.want([need(31), need(32), need(2), need(46)]);
    client.want([need(31), need(33), need(3), need(47)]);
    expect(asked.map((list) => list.map((c) => c.chunk))).toEqual([[2, 0, 3]]);
    await chunk(2);
    client.want([need(31), need(2)]);
    expect(asked.at(-1)?.map((c) => c.chunk)).toEqual([0]);
  });

  it("waits until every mask is there or cannot be had", async () => {
    const { client, send, chunk } = setup();
    let done = false;
    const ready = client.ready([need(1), need(16)]).then(() => (done = true));
    await chunk(0);
    expect(done).toBe(false);
    await send({
      type: "unavailable",
      id: { input: "personMask", media: "m1", chunk: 1 },
      reason: "no model",
    });
    await ready;
    expect(client.find(need(1)).state).toBe("exact");
    expect(client.find(need(16))).toEqual({ state: "unavailable", reason: "no model" });
  });

  it("stops waiting when it is told to", async () => {
    const { client } = setup();
    let stop = false;
    const ready = client.ready([need(1)], [], () => stop);
    stop = true;
    await ready;
  });

  it("asks again after a change; an export does not, until the next one", async () => {
    const refusal: FromInputHost = {
      type: "unavailable",
      id: { input: "personMask", media: "m1", chunk: 0 },
      reason: "no model",
    };
    const preview = setup();
    await preview.send(refusal);
    await preview.send({ type: "changed" });
    expect(preview.client.find(need(1)).state).toBe("waiting");
    const exporting = setup(true);
    await exporting.send(refusal);
    await exporting.send({ type: "changed" });
    expect(exporting.client.find(need(1)).state).toBe("unavailable");
    exporting.client.forget();
    expect(exporting.client.find(need(1)).state).toBe("waiting");
  });

  it("keeps the chunks it still wants when others go", async () => {
    const { client, chunk } = setup();
    await chunk(0);
    client.want([need(1)]);
    for (let i = 1; i <= 20; i++) await chunk(i);
    expect(client.find(need(1)).state).toBe("exact");
    expect(client.find(need(16)).state).toBe("waiting");
  });
});

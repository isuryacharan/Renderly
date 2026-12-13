// The automation interface's way in (S16.1, decision 0062): a folder on disk the person picked.
// A script writes requests/<id>.json; the app answers in replies/<id>.json and puts pictures in
// pictures/. No port is opened and nothing is fetched, so no web page or other machine can reach
// the project through it: only programs that may already write that folder.
//
// Everything the app reads here is untrusted. Names that are not plain ids and files larger than
// a request may be are never read, and only this folder's own three subfolders are ever touched.

import { MAX_REQUEST_LENGTH, type AutomationReply } from "@renderly/core";
import { list, readText, remove, subdir, writeText, type Dir } from "@renderly/storage";

export const CHANNEL_FOLDER = "renderly-automation";
const REQUEST_NAME = /^([A-Za-z0-9_-]{1,64})\.json$/;
const POLL_MS = 250;
/** With an observer the folder is still looked at now and then: a missed event costs a second. */
const WATCHED_POLL_MS = 1000;
/** A file that does not parse yet may still be being written; after this it is answered as it is. */
const SETTLE_MS = 2000;
/** Replies and pictures left in the folder. */
const KEEP_REPLIES = 200;

interface Observer {
  observe(handle: FileSystemHandle, options?: { recursive?: boolean }): Promise<void>;
  disconnect(): void;
}
type ObserverConstructor = new (callback: () => void) => Observer;

export class FolderChannel {
  private timer: ReturnType<typeof setInterval> | null = null;
  private observer: Observer | null = null;
  private looking = false;
  private again = false;
  private stopped = false;
  private readonly unsettled = new Map<string, number>();
  private readonly written: string[] = [];

  private constructor(
    private readonly dir: Dir,
    private readonly requests: Dir,
    private readonly replies: Dir,
    private readonly pictures: Dir,
    private readonly answer: (id: string, text: string) => Promise<AutomationReply>,
    private readonly failed: (message: string) => void,
  ) {}

  /** Empties what an earlier session left, writes `files` (session.json last) and starts looking. */
  static async open(
    picked: Dir,
    files: readonly (readonly [string, string])[],
    answer: (id: string, text: string) => Promise<AutomationReply>,
    failed: (message: string) => void,
  ): Promise<FolderChannel> {
    const dir = await subdir(picked, CHANNEL_FOLDER);
    await remove(dir, "session.json");
    for (const name of ["requests", "replies", "pictures"]) await remove(dir, name);
    const channel = new FolderChannel(
      dir,
      await subdir(dir, "requests"),
      await subdir(dir, "replies"),
      await subdir(dir, "pictures"),
      answer,
      failed,
    );
    for (const [name, text] of files) await writeText(dir, name, text);
    channel.watch();
    return channel;
  }

  /** Puts a picture next to the replies; its path as a script sees it. */
  async savePicture(id: string, picture: Blob): Promise<string> {
    await writeText(this.pictures, `${id}.jpg`, picture);
    return `pictures/${id}.jpg`;
  }

  /** Stops looking and says so on disk: session.json goes. */
  async close(): Promise<void> {
    this.stopped = true;
    this.observer?.disconnect();
    if (this.timer !== null) clearInterval(this.timer);
    await remove(this.dir, "session.json").catch(() => undefined);
  }

  private watch(): void {
    const poll = (every: number) => {
      if (this.timer !== null) clearInterval(this.timer);
      if (!this.stopped) this.timer = setInterval(() => void this.look(), every);
    };
    poll(POLL_MS);
    const Constructor = (globalThis as { FileSystemObserver?: ObserverConstructor })
      .FileSystemObserver;
    if (!Constructor) return;
    try {
      const observer = new Constructor(() => void this.look());
      observer.observe(this.requests).then(
        () => {
          if (this.stopped) return observer.disconnect();
          this.observer = observer;
          poll(WATCHED_POLL_MS);
        },
        () => undefined,
      );
    } catch {
      // polling goes on
    }
  }

  private async look(): Promise<void> {
    if (this.stopped) return;
    if (this.looking) {
      this.again = true;
      return;
    }
    this.looking = true;
    try {
      do {
        this.again = false;
        for (const entry of await list(this.requests)) {
          if (this.stopped) return;
          const id = entry.kind === "file" ? REQUEST_NAME.exec(entry.name)?.[1] : undefined;
          if (id !== undefined) await this.take(id, entry.name);
        }
      } while (this.again);
    } catch (error) {
      // The folder was moved, deleted or its permission taken back.
      if (!this.stopped) this.failed(error instanceof Error ? error.message : String(error));
    } finally {
      this.looking = false;
    }
  }

  private async take(id: string, name: string): Promise<void> {
    const file = await (await this.requests.getFileHandle(name)).getFile().catch(() => null);
    if (!file) return;
    // Larger than any request (a character is at most three bytes here): answered without reading.
    let text = " ".repeat(MAX_REQUEST_LENGTH + 1);
    if (file.size <= MAX_REQUEST_LENGTH * 3) {
      const read = await readText(this.requests, name).catch(() => null);
      if (read === null) return;
      text = read;
      if (!parses(text)) {
        const since = this.unsettled.get(id) ?? performance.now();
        this.unsettled.set(id, since);
        if (performance.now() - since < SETTLE_MS) return;
      }
    }
    this.unsettled.delete(id);
    const reply = await this.answer(id, text);
    if (this.stopped) return;
    await writeText(this.replies, `${id}.json`, `${JSON.stringify(reply)}\n`);
    await remove(this.requests, name);
    this.written.push(id);
    while (this.written.length > KEEP_REPLIES) {
      const old = this.written.shift();
      if (old === undefined || this.written.includes(old)) continue;
      await remove(this.replies, `${old}.json`);
      await remove(this.pictures, `${old}.jpg`);
    }
  }
}

function parses(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

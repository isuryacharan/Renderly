// Automation of one open project (S16.1, decision 0062): off until the person turns it on and
// picks a folder, and never remembered, so it is off again the next time the project opens. While
// it is on, the editor shows a banner with a stop button.

import {
  AUTOMATION_PROTOCOL,
  AutomationHost,
  automationCapabilities,
  type AutomationAccess,
  type ProjectStore,
  type Suggestions,
  type ViewStore,
} from "@renderly/core";
import type { Dir } from "@renderly/storage";
import type { Exports } from "../export/exports";
import { captionStyles } from "../captions/caption-styles";
import { catalogue } from "../effects/catalogue";
import type { ProjectPacks } from "../effects/project-packs";
import { CHANNEL_FOLDER, FolderChannel } from "./folder-channel";

export interface AutomationState {
  status: "off" | "starting" | "on";
  access: AutomationAccess;
  /** The picked folder's name. */
  folder: string | null;
  answered: number;
  edits: number;
  /** Why it stopped by itself, or could not start. */
  problem: string | null;
}

const OFF: AutomationState = {
  status: "off",
  access: "edit",
  folder: null,
  answered: 0,
  edits: 0,
  problem: null,
};

export class Automation {
  private current = OFF;
  private host: AutomationHost | null = null;
  private channel: FolderChannel | null = null;
  private readonly listeners = new Set<() => void>();
  /** Counts starts and stops, so a start overtaken by a stop gives up. */
  private turn = 0;

  constructor(
    private readonly store: ProjectStore,
    private readonly view: ViewStore,
    private readonly exports: Exports,
    private readonly suggestions: Suggestions,
    private readonly packs: ProjectPacks,
  ) {}

  get state(): AutomationState {
    return this.current;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(change: Partial<AutomationState>): void {
    this.current = { ...this.current, ...change };
    for (const listener of this.listeners) listener();
  }

  /** Turns automation on for this project through `folder`. */
  async start(folder: Dir, access: AutomationAccess): Promise<void> {
    await this.stop();
    const turn = ++this.turn;
    this.set({ ...OFF, status: "starting", access, folder: folder.name });
    const session = crypto.randomUUID();
    const host = new AutomationHost({
      store: this.store,
      session,
      access,
      suggestions: this.suggestions,
      onScreen: () => this.view.get().sequence,
      eyes: {
        picture: async ({ id, project, sequence, times, width }) => {
          // Packs and caption styles load when something uses them: wait, or the picture lacks them.
          this.packs.loadBuiltins(project);
          captionStyles.ensure(project);
          await catalogue.idle();
          const sheet = await this.exports.contactSheet(project, sequence, times, width);
          if (!this.channel) throw new Error("Automation was turned off");
          const { picture, ...about } = sheet;
          return { file: await this.channel.savePicture(id, picture), ...about };
        },
      },
    });
    try {
      const { project } = this.store;
      const channel = await FolderChannel.open(
        folder,
        [
          ["capabilities.json", `${JSON.stringify(automationCapabilities(), null, 2)}\n`],
          [
            "session.json",
            `${JSON.stringify(
              {
                renderly: "automation",
                protocol: AUTOMATION_PROTOCOL,
                session,
                access,
                project: { id: project.id, name: project.name },
              },
              null,
              2,
            )}\n`,
          ],
        ],
        async (id, text) => {
          const reply = await host.handle(id, text);
          if (this.host === host) this.set({ answered: host.answered, edits: host.edits });
          return reply;
        },
        (message) => {
          if (this.host === host) void this.stop(message);
        },
      );
      if (turn !== this.turn) return void (await channel.close());
      this.host = host;
      this.channel = channel;
      this.set({ status: "on" });
    } catch (error) {
      if (turn === this.turn)
        this.set({ ...OFF, problem: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Turns it off at once: waiting requests are refused and the folder is let go. */
  async stop(problem: string | null = null): Promise<void> {
    this.turn++;
    const { channel } = this;
    this.host?.close();
    // Nobody is left to finish a suggestion that was not handed over; one that was stays.
    if (this.suggestions.current?.proposed === false) this.suggestions.drop("withdrawn");
    this.host = null;
    this.channel = null;
    if (this.current.status !== "off" || problem !== null) this.set({ ...OFF, problem });
    await channel?.close();
  }
}

export { CHANNEL_FOLDER };

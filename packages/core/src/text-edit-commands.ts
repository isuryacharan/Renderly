// On-canvas text editing (S4.4): `text.replace` sets a text's content and its style runs
// together. The viewer's text tool previews it through a store gesture while the person types,
// selects and restyles, and commits it once: a whole editing session is one undo step, and
// cancelling it leaves the project as it was.

import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { Id } from "./schema";
import { normaliseRuns, runsProblem, splitsPair } from "./text";
import { textClip } from "./text-commands";
import { MAX_TEXT_LENGTH, TextRun } from "./text-schema";

/**
 * Replaces a text's content and runs. The runs are made valid (sorted, merged, clamped) and are
 * refused when a boundary splits a character in two. Keys and the base style are not touched.
 */
export const ReplaceText = defineCommand({
  type: "text.replace",
  payload: z.strictObject({
    clip: Id,
    content: z.string().max(MAX_TEXT_LENGTH),
    runs: z.array(TextRun).default([]),
  }),
  label: () => "Edit text",
  apply: (project, { clip: id, content, runs }) => {
    const { text } = textClip(project, id);
    for (const run of runs)
      if (splitsPair(content, run.start) || splitsPair(content, run.end))
        throw new CommandError("rejected", "A style run splits a character in two", "runs");
    const next = normaliseRuns(content, runs);
    const problem = runsProblem(content, next);
    if (problem) throw new CommandError("rejected", problem, "runs");
    text.content = content;
    text.runs = next;
  },
});

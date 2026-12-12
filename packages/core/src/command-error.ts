/** Thrown by a command's `apply` to reject it. The store turns it into a typed failure. */
export class CommandError extends Error {
  constructor(
    readonly code: "not-found" | "rejected",
    message: string,
    readonly path?: string,
  ) {
    super(message);
  }
}

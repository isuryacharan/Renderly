// Loading a pack: from files in memory, a folder or an archive. Each returns the validator's
// result, so a pack is never used without being validated.

import { type DirectoryHandleLike, directorySource, fileMapSource } from "./source";
import { validatePack, type ValidateOptions, type ValidateResult } from "./validate";
import { ArchiveError, type ArchiveBytes, zipSource } from "./zip";

export function loadPackFromFiles(
  files: Readonly<Record<string, Uint8Array | string>>,
  options?: ValidateOptions,
): Promise<ValidateResult> {
  return validatePack(fileMapSource(files), options);
}

export async function loadPackFromDirectory(
  handle: DirectoryHandleLike,
  options?: ValidateOptions,
): Promise<ValidateResult> {
  return validatePack(await directorySource(handle), options);
}

/** Loads a zip archive. `name` is used in messages about the archive itself. */
export async function loadPackFromArchive(
  archive: ArchiveBytes,
  options?: ValidateOptions & { name?: string },
): Promise<ValidateResult> {
  let source;
  try {
    source = await zipSource(archive);
  } catch (error) {
    if (!(error instanceof ArchiveError)) throw error;
    return {
      ok: false,
      issues: [
        { file: options?.name ?? "archive", path: "", message: error.message, severity: "error" },
      ],
    };
  }
  try {
    return await validatePack(source, options);
  } catch (error) {
    if (!(error instanceof ArchiveError)) throw error;
    return {
      ok: false,
      issues: [
        { file: options?.name ?? "archive", path: "", message: error.message, severity: "error" },
      ],
    };
  }
}

export type StartupErrorCode = "runner-incompatible" | "database-in-use" | "database-newer-than-app" | "migration-failed" | "database-unreadable" | "database-damaged" | "storage-unavailable";

/** Carries a code instead of a path or an SQL message, so it can be logged. */
export class StartupError extends Error {
  override name = "StartupError";
  readonly code: StartupErrorCode;

  constructor(code: StartupErrorCode, cause?: unknown) {
    super(code, { cause });
    this.code = code;
  }
}

/** SQLite's own words for storage that nobody can rely on: read-only, input or output error, damaged, full, cannot open, not a database. */
const storageCodes = new Set([8, 10, 11, 13, 14, 26]);

/** Whether the shared database itself failed, and not just one record in it. */
export function isStorageFailure(error: unknown): boolean {
  const code = (error as { errcode?: unknown } | null | undefined)?.errcode;
  return typeof code === "number" && storageCodes.has(code & 0xff);
}

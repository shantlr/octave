export type StartupErrorCode = "runner-incompatible" | "database-in-use" | "database-newer-than-app" | "migration-failed" | "database-unreadable";

/** Carries a code instead of a path or an SQL message, so it can be logged. */
export class StartupError extends Error {
  override name = "StartupError";
  readonly code: StartupErrorCode;

  constructor(code: StartupErrorCode, cause?: unknown) {
    super(code, { cause });
    this.code = code;
  }
}

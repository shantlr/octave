import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { updatePhases, type UpdatePhase } from "@octave/contracts";

// Shared with tools/update-app.ts. That program outlives the app it replaces, so they talk through a file.

/** The only copy of the app that updates itself. */
export const installedApp = "/Applications/Octave.app";

/** Tells the program that an app has started it, and where the app looks for its progress. */
export const updateFileVariable = "OCTAVE_UPDATE_FILE";

export type UpdateRecord =
  | { phase: UpdatePhase; /** The process that does the work. */ pid: number; revision: string }
  | { phase: "failed"; message: string };

export function readUpdate(file: string): UpdateRecord | undefined {
  try {
    const { phase, pid, revision, message } = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    if (phase === "failed" && typeof message === "string") return { phase, message };
    if (updatePhases.includes(phase as UpdatePhase) && Number.isSafeInteger(pid) && (pid as number) > 0 && typeof revision === "string") return { phase: phase as UpdatePhase, pid: pid as number, revision };
  } catch {
    // Missing or unreadable, so there is nothing to follow.
  }
  return undefined;
}

/** Appears complete or not at all, because the app may read it at any moment. */
export function writeUpdate(file: string, record: UpdateRecord) {
  // Before the first start of the installed app, nobody could read it.
  if (!existsSync(dirname(file))) return;
  writeFileSync(`${file}.new`, JSON.stringify(record), { mode: 0o600 });
  renameSync(`${file}.new`, file);
}

export const removeUpdate = (file: string) => rmSync(file, { force: true });

/** Whether the process behind it still works. */
export function isUpdating(record: UpdateRecord | undefined): boolean {
  if (!record || record.phase === "failed") return false;
  try {
    process.kill(record.pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const failures: Record<UpdatePhase, string> = {
  preparing: "The dependencies could not be installed. The installed app is unchanged.",
  building: "The build failed. The installed app is unchanged.",
  verifying: "The new app could not be verified. The installed app is unchanged.",
  restarting: "Octave could not be replaced by the new build.",
};

/** For a failure that did not explain itself. */
export const describeFailure = (phase: UpdatePhase) => failures[phase];

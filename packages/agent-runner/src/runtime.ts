import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { RunnerRuntime } from "@octave/core";

/**
 * The version inside the Electron of Octave, so an agent runs the same way on both sides. The checksums are from
 * https://nodejs.org/dist/v24.24.0/SHASUMS256.txt.
 */
export const runnerNode = {
  version: "24.24.0",
  sha256: {
    x64: "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937",
    arm64: "b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8",
  },
};

const digestOf = (content: string) => createHash("sha256").update(content).digest("hex");

/** What a runner needs besides Python. `program` is the built runner.js, and `lock` the package-lock.json of the adapters. */
export async function readRuntime(program: string, lock: string): Promise<RunnerRuntime> {
  const files = { runner: await readFile(program, "utf8"), lock: await readFile(lock, "utf8") };
  return { manifest: { node: runnerNode, adapters: digestOf(files.lock), runner: digestOf(files.runner) }, files };
}

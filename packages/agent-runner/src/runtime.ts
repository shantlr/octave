import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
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

/**
 * Installs the Node and the package manager that a repository asks for. The checksums are from
 * https://github.com/jdx/mise/releases/download/v2026.12.22/SHASUMS256.txt. After a change, run `tools/check-runner-tools.ts`.
 */
export const runnerMise = {
  version: "2026.12.22",
  sha256: {
    x64: "e810b35ce0d97bb8c8d06c4f2eff8561c3106086d95dc910f9da4f1c4c85a991",
    arm64: "095acb0362c8f4170fb629baf2526bcb27fe3d26d330fbd6f1d903722ff704c8",
  },
  space: 350e6,
};

/** What the installed parts take at least, so that a full disk is noticed before a download. `check-runner-agents.ts install` compares it. */
const space = { node: 120e6, adapters: 750e6 };

const digestOf = (content: string) => createHash("sha256").update(content).digest("hex");

/** Those that pnpm applies on the Mac, as far as a runner has the package. pnpm names each file after it: `@scope__name@1.0.0.patch`. */
async function readPatches(folder: string, lock: string) {
  const { packages } = JSON.parse(lock) as { packages: Record<string, unknown> };
  const patches: Record<string, string> = {};
  for (const file of (await readdir(folder)).filter((name) => name.endsWith(".patch")).toSorted()) {
    const name = file.slice(0, -".patch".length).replace("__", "/");
    // The version is not compared here. A runner refuses a patch for another one, instead of going on without it.
    if (Object.hasOwn(packages, `node_modules/${name.slice(0, name.lastIndexOf("@"))}`)) patches[name] = await readFile(join(folder, file), "utf8");
  }
  return JSON.stringify(patches);
}

/** What a runner needs besides Python. `program` is the built runner.js, `lock` the package-lock.json of the adapters, and `patches` the folder with those of pnpm. */
export async function readRuntime(program: string, lock: string, patches: string): Promise<RunnerRuntime> {
  const files = { runner: await readFile(program, "utf8"), lock: await readFile(lock, "utf8"), patches: "" };
  files.patches = await readPatches(patches, files.lock);
  // A runner never changes installed adapters, so everything that goes into them has to be part of their name.
  return { manifest: { node: runnerNode, mise: runnerMise, adapters: digestOf(`${files.lock}\0${files.patches}`), runner: digestOf(files.runner), space }, files };
}

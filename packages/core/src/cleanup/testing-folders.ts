import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { SnapshotFiles } from "../runners/command.ts";
import { processesInside } from "../worktrees/processes.ts";

type Failure = "busy" | "edited" | "unsupported";
const present = (path: string) => lstat(path).catch((error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT") return undefined;
  throw error;
});

// Include extra files, empty folders, permissions and link targets. Never follow links.
async function fingerprint(root: string) {
  const hash = createHash("sha256");
  async function visit(path: string) {
    const stat = await lstat(path);
    hash.update(JSON.stringify([relative(root, path), stat.mode]));
    if (stat.isDirectory()) {
      for (const name of (await readdir(path)).sort()) await visit(join(path, name));
    } else if (stat.isSymbolicLink()) hash.update(JSON.stringify(await readlink(path)));
    else if (stat.isFile() && stat.nlink === 1) {
      hash.update(String(stat.size) + "\n");
      for await (const chunk of createReadStream(path)) hash.update(chunk);
    } else throw Error("Unexpected file in testing folder");
  }
  await visit(root);
  return hash.digest("hex");
}

async function materialize(root: string, files: SnapshotFiles) {
  const links: [string, string][] = [];
  for (const [name, mode, encoded] of files) {
    if (name.split("/").some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git")) return false;
    const path = join(root, name);
    const bytes = Buffer.from(encoded, "base64");
    await mkdir(dirname(path), { recursive: true });
    if (mode === "120000") {
      const target = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (isAbsolute(target) || !resolve(dirname(path), target).startsWith(root + "/")) return false;
      links.push([path, target]);
    } else {
      await writeFile(path, bytes, { flag: "wx", mode: mode === "100755" ? 0o755 : 0o644 });
    }
  }
  // No archive entry can write through a link installed by an earlier entry.
  for (const [path, target] of links) await symlink(target, path);
  if (links.length) {
    const base = await realpath(root);
    for (const [path] of links) {
      const destination = await realpath(path).catch(() => undefined);
      if (!destination?.startsWith(base + "/")) return false;
    }
  }
  return true;
}

/** One private container per worker session. Its receipt lives outside the editable copy. */
export class TestingFolder {
  readonly #container: string;
  readonly path: string;
  readonly #unused: (path: string) => Promise<boolean>;

  constructor(root: string, session: string, unused = async (path: string) => (await processesInside(path))?.length === 0) {
    if (!/^[a-zA-Z0-9_-]+$/.test(session)) throw Error("Invalid session");
    this.#container = join(root, "testing-" + session);
    this.path = join(this.#container, "Local testing");
    this.#unused = unused;
  }

  async exists() {
    const parent = await present(this.#container);
    if (!parent) return false;
    if (!parent.isDirectory()) throw Error("Testing folder moved");
    return !!(await present(this.path));
  }

  async update(files: SnapshotFiles | null, allowed: () => boolean): Promise<Failure | undefined> {
    const exists = await this.exists();
    if (!exists && !files) return;
    await mkdir(this.#container, { recursive: true, mode: 0o700 });
    const receipt = join(this.#container, "digest");
    const previous = join(this.#container, "previous");
    if (await present(previous)) {
      // A quit between the two renames may have left the original parked.
      if (!exists) await rename(previous, this.path);
      return "edited";
    }
    const stage = await mkdtemp(join(this.#container, "saving-"));
    const next = join(stage, "files");
    try {
      if (files) {
        await mkdir(next);
        if (!await materialize(next, files)) return "unsupported";
        await writeFile(join(stage, "digest"), await fingerprint(next));
      }
      if (exists) {
        const expected = await readFile(receipt, "utf8").catch(() => "");
        if (!expected || await fingerprint(this.path) !== expected) return "edited";
        if (!await this.#unused(this.path) || !allowed()) return "busy";
        await rename(this.path, previous);
        // Catch an edit or a process starting while the first check ran.
        try {
          if (!await this.#unused(previous)) return "busy";
          if (await fingerprint(previous) !== expected || await present(this.path)) return "edited";
          if (!allowed()) return "busy";
          if (files) {
            await rename(next, this.path);
            await rename(join(stage, "digest"), receipt);
          } else await rm(receipt);
        } finally {
          if (await present(receipt) && !await present(this.path)) await rename(previous, this.path);
        }
        await rm(previous, { recursive: true });
      } else if (files) {
        if (!allowed() || await present(this.path)) return "busy";
        await rename(next, this.path);
        await rename(join(stage, "digest"), receipt);
      }
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
    return undefined;
  }
}

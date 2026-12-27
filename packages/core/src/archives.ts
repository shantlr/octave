import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { zip, unzipSync, type Unzipped } from "fflate";
import type { Store } from "./store.ts";
import { digestOf } from "./transcript-images.ts";

const hour = 3600000;
type Folder = ReturnType<Store["storageDiscussions"]>[number];

function directory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error("Unexpected link or file in discussion path");
  return !!stat;
}

function inventory(root: string) {
  const files: Unzipped = Object.create(null);
  let size = 0;
  function walk(dir: string) {
    for (const item of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (item.name.includes("\uFFFD") || item.name === "__proto__") throw new Error("Unsupported archive name");
      const key = dir + item.name;
      if (key === "workspace/.tmp" && item.isDirectory()) continue;
      if (item.isDirectory()) {
        files[key + "/"] = new Uint8Array();
        walk(key + "/");
      } else {
        const path = join(root, key);
        const info = lstatSync(path);
        if (!info.isFile() || info.nlink !== 1 || (size += info.size) > 128 * 1024 * 1024) throw new Error("Unsupported archive input");
        files[key] = readFileSync(path);
      }
    }
  }
  walk("");
  return files;
}

function verify(files: Unzipped, actual: Unzipped) {
  if (Object.keys(files).length !== Object.keys(actual).length ||
      Object.entries(files).some(([key, data]) => !Object.hasOwn(actual, key) || !Buffer.from(data).equals(actual[key]!))) {
    throw new Error("Discussion contents changed");
  }
}

// One core owns the profile. Only compression yields. Reopening cancels it, while
// publication, removal and restoration run to completion in one command turn.
export class Archives {
  readonly #store: Store;
  readonly #projects: string;
  readonly #jobs = new Map<string, AbortController>();
  readonly #timer: NodeJS.Timeout;
  readonly #startup: NodeJS.Timeout;
  readonly #idle: () => boolean;
  readonly #failed: (id: string) => void;
  #closed = false;
  #running = false;

  constructor(store: Store, projects: string, idle: () => boolean, failed: (id: string) => void) {
    this.#store = store;
    this.#projects = projects;
    this.#idle = idle;
    this.#failed = failed;
    this.#startup = setTimeout(() => void this.run(), 30000).unref();
    this.#timer = setInterval(() => void this.run(), 6 * hour).unref();
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#startup);
    clearInterval(this.#timer);
    for (const job of this.#jobs.values()) job.abort();
  }

  #paths({ id, homeProjectId }: Folder) {
    if (![id, homeProjectId].every(name => /^[\w-]+$/.test(name))) throw new Error("Invalid discussion path");
    const project = join(this.#projects, homeProjectId);
    const discussions = join(project, "discussions");
    const archived = join(project, "archived");
    for (const path of [this.#projects, project, discussions, archived]) directory(path);
    return { root: join(discussions, id), archive: join(archived, id + ".zip") };
  }

  async usage(database: string) {
    async function size(path: string): Promise<number> {
      const info = await lstat(path).catch(() => undefined);
      if (!info?.isDirectory()) return info?.size ?? 0;
      let total = 0;
      for (const name of await readdir(path)) total += await size(join(path, name));
      return total;
    }
    const result = { discussions: 0, archives: 0, images: 0, database: 0, eligible: 0, reclaimable: 0 };
    for (const item of this.#store.storageDiscussions()) {
      const { root, archive } = this.#paths(item);
      const bytes = await size(root);
      result.discussions += bytes;
      result.archives += await size(archive);
      if (bytes && item.closedAt && Date.parse(item.closedAt) <= Date.now() - 24 * hour) {
        result.eligible += bytes;
        if (directory(root) && directory(join(root, "workspace"))) result.reclaimable += await size(join(root, "workspace/.tmp"));
      }
    }
    result.images = await size(join(dirname(database), "transcript-images"));
    result.database = await size(database) + await size(database + "-wal");
    return result;
  }

  async run(now = Date.now()) {
    if (this.#running || this.#closed || !this.#idle()) return;
    this.#running = true;
    try {
      for (const item of this.#store.storageDiscussions()) {
        if (this.#closed || !this.#idle()) break;
        if (!item.closedAt || !(Date.parse(item.closedAt) <= now - 24 * hour)) continue;
        if (this.#store.findDiscussion(item.id)?.closedAt !== item.closedAt) continue;
        const job = new AbortController();
        this.#jobs.set(item.id, job);
        try {
          await this.#compress(item, job.signal);
        } catch {
          this.#failed(item.id);
        } finally {
          this.#jobs.delete(item.id);
        }
      }
    } finally {
      this.#running = false;
    }
  }

  async #compress(item: Folder, signal: AbortSignal) {
    const { root, archive } = this.#paths(item);
    if (!directory(root) || existsSync(archive)) return;
    const files = inventory(root);
    if (!Object.keys(files).some(key => !key.endsWith("/"))) return;
    const bytes = await new Promise<Uint8Array | undefined>((resolve, reject) => {
      const stop = zip(files, (err, data) => err ? reject(err) : resolve(data));
      signal.addEventListener("abort", () => { stop(); resolve(undefined); }, { once: true });
    });
    if (!bytes || signal.aborted || !this.#idle() || this.#store.findDiscussion(item.id)?.closedAt !== item.closedAt) return;
    this.#paths(item);
    if (!directory(root)) return;
    mkdirSync(dirname(archive), { recursive: true, mode: 0o700 });
    const staging = mkdtempSync(archive + "-");
    try {
      const temp = join(staging, "discussion.zip");
      writeFileSync(temp, bytes, { mode: 0o600 });
      const stored = readFileSync(temp);
      verify(inventory(root), unzipSync(stored));
      if (existsSync(archive)) return;
      this.#store.recordArchive(item.id, digestOf(stored));
      renameSync(temp, archive);
      renameSync(root, join(staging, "source"));
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }

  restore(item: Folder) {
    this.#jobs.get(item.id)?.abort();
    const { root, archive } = this.#paths(item);
    const info = lstatSync(archive, { throwIfNoEntry: false });
    if (!info) {
      if (!directory(root) && this.#store.archiveDigest(item.id)) throw new Error("Missing discussion archive");
      return;
    }
    if (!info.isFile()) throw new Error("Invalid discussion archive");
    const bytes = readFileSync(archive);
    if (digestOf(bytes) !== this.#store.archiveDigest(item.id)) throw new Error("Damaged discussion archive");
    const files = unzipSync(bytes);
    if (!directory(root)) {
      mkdirSync(dirname(root), { recursive: true, mode: 0o700 });
      const staging = mkdtempSync(root + "-");
      try {
        for (const [key, data] of Object.entries(files)) {
          if (key.startsWith("/") || key.split("/").includes("..")) throw new Error("Unsafe archive path");
          const path = join(staging, key);
          mkdirSync(key.endsWith("/") ? path : dirname(path), { recursive: true, mode: 0o700 });
          if (!key.endsWith("/")) writeFileSync(path, data, { flag: "wx", mode: 0o600 });
        }
        verify(files, inventory(staging));
        renameSync(staging, root);
      } finally {
        rmSync(staging, { recursive: true, force: true });
      }
    }
    verify(files, inventory(root));
    unlinkSync(archive);
    this.#store.clearArchive(item.id);
  }
}

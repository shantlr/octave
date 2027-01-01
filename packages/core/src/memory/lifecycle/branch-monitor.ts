import { watch } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

/** Calls `changed` with the name of what changed below the folder, or `null` when the system does not say. Tests replace it. */
export type WatchFolder = (folder: string, options: { recursive: boolean }, changed: (name: string | null) => void, failed: () => void) => { close: () => void };

const watchFolder: WatchFolder = (folder, options, changed, failed) => {
  const watcher = watch(folder, { ...options, persistent: false }, (_, name) => changed(name));
  watcher.on("error", failed);
  return watcher;
};

/** A commit, a rebase or a fetch moves several refs one right after the other. */
const burstPause = 300;
/** Somebody can move refs without a break, and that must not put off the look forever. */
const longestBurst = 3000;
/** macOS starts a watcher a moment later, and never tells what happened until then. */
const startTime = 1000;
/** Whatever no notification told about is found this late. It also takes up what failed. */
export const fallbackPause = 10 * 60_000;

/** One repository with all of its worktrees. */
interface Watched {
  /** The checkouts of Octave's records that belong to it. */
  paths: Set<string>;
  /** A folder that somebody made anew has another one, and the old watchers say nothing about it. */
  identity: string;
  watchers: { close: () => void }[];
  timer: NodeJS.Timeout | undefined;
  /** When the first change of this burst came. */
  since: number | undefined;
}

interface Options {
  /** The checkouts whose branches matter now. */
  paths: () => string[];
  /** Some branch may have moved there. Without `paths`, nobody knows where, so everything has to be read again. */
  changed: (paths?: ReadonlySet<string>) => void;
  watchFolder?: WatchFolder | undefined;
}

/**
 * Tells when local branches may have moved, without asking Git. It watches the refs of each repository once, however many
 * worktrees share them. A notification can get lost and a folder can be impossible to watch, so a rare check covers the rest.
 */
export class BranchMonitor {
  readonly #options: Options;
  readonly #watchFolder: WatchFolder;
  /** By the real path of the shared Git folder. */
  readonly #repositories = new Map<string, Watched>();
  #following: Promise<void> = Promise.resolve();
  #timer: NodeJS.Timeout | undefined;
  #first: NodeJS.Timeout | undefined;
  #isClosed = false;

  constructor(options: Options) {
    this.#options = options;
    this.#watchFolder = options.watchFolder ?? watchFolder;
  }

  /** The first look comes once the watchers are at work, so that one is enough. */
  start() {
    this.#timer = setInterval(() => {
      void this.follow();
      this.#options.changed();
    }, fallbackPause).unref();
    void this.#sync(false).then(() => {
      if (!this.#isClosed) this.#first = setTimeout(() => this.#options.changed(), startTime).unref();
    });
  }

  /** Call it when other repositories matter than before. One that is watched already stays as it is. */
  follow() {
    return this.#sync(true);
  }

  #sync(looks: boolean) {
    this.#following = this.#following.then(() => this.#follow(looks)).catch(() => {});
    return this.#following;
  }

  close() {
    this.#isClosed = true;
    clearInterval(this.#timer);
    clearTimeout(this.#first);
    for (const common of [...this.#repositories.keys()]) this.#leave(common);
  }

  /** The same for all checkouts of a repository. */
  repositoryOf(path: string) {
    return [...this.#repositories].find(([, { paths }]) => paths.has(path))?.[0] ?? path;
  }

  /** All checkouts of the same repository, so that one look covers them. */
  sharing(path: string): ReadonlySet<string> {
    return this.#repositories.get(this.repositoryOf(path))?.paths ?? new Set([path]);
  }

  async #follow(looks: boolean) {
    const wanted = new Map<string, { paths: Set<string>; identity: string }>();
    for (const path of new Set(this.#options.paths())) {
      const common = await commonFolder(path);
      // Moved, or on a disk that is away. The next check tries again.
      if (!common) continue;
      const known = wanted.get(common.folder);
      if (known) known.paths.add(path);
      else wanted.set(common.folder, { paths: new Set([path]), identity: common.identity });
    }
    if (this.#isClosed) return;
    for (const [folder, { identity }] of this.#repositories) if (wanted.get(folder)?.identity !== identity) this.#leave(folder);
    for (const [folder, { paths, identity }] of wanted) {
      const known = this.#repositories.get(folder);
      if (known) known.paths = paths;
      else await this.#watch(folder, paths, identity, looks);
    }
  }

  async #watch(folder: string, paths: Set<string>, identity: string, looks: boolean) {
    const isThere = (name: string) => stat(join(folder, name)).then((found) => found.isDirectory(), () => false);
    // A repository can also keep its refs in a table of its own.
    const hasTable = await isThere("reftable");
    const hasHeads = await isThere("refs/heads");
    if (this.#isClosed) return;
    const repository: Watched = { paths, identity, watchers: [], timer: undefined, since: undefined };
    this.#repositories.set(folder, repository);
    const failed = () => {
      if (this.#repositories.get(folder) === repository) this.#leave(folder);
    };
    const on = (name: string, recursive: boolean, matters: (name: string) => boolean) =>
      repository.watchers.push(this.#watchFolder(join(folder, name), { recursive }, (changed) => {
        if (changed === null || matters(changed)) this.#note(folder, repository);
      }, failed));
    try {
      if (hasHeads) on("refs/heads", true, isRef);
      if (hasTable) on("reftable", false, isRef);
      // Only the folder tells when Git puts a new file in the place of the old one. Everything else in it says nothing about branches.
      on(".", false, (name) => basename(name) === "packed-refs");
    } catch {
      return failed();
    }
    if (!looks) return;
    const first = setTimeout(() => this.#options.changed(repository.paths), startTime).unref();
    repository.watchers.push({ close: () => clearTimeout(first) });
  }

  #note(folder: string, repository: Watched) {
    if (this.#repositories.get(folder) !== repository) return;
    repository.since ??= Date.now();
    this.#wait(folder, repository, Math.min(burstPause, Math.max(0, repository.since + longestBurst - Date.now())));
  }

  #wait(folder: string, repository: Watched, pause: number) {
    clearTimeout(repository.timer);
    repository.timer = setTimeout(() => {
      repository.since = undefined;
      if (this.#repositories.get(folder) === repository) this.#options.changed(repository.paths);
    }, pause).unref();
  }

  #leave(folder: string) {
    const repository = this.#repositories.get(folder);
    if (!repository) return;
    this.#repositories.delete(folder);
    clearTimeout(repository.timer);
    for (const watcher of repository.watchers) watcher.close();
  }
}

/** Git writes the new value beside the ref first. Only the move into its place counts. */
const isRef = (name: string) => !name.endsWith(".lock");

/** The Git folder that a checkout shares with its other worktrees, read from the files that Git itself follows. */
async function commonFolder(path: string) {
  try {
    const link = join(path, ".git");
    let folder = link;
    if ((await stat(link)).isFile()) {
      const target = /^gitdir: (.+)$/m.exec(await readFile(link, "utf8"))?.[1];
      if (target === undefined) return undefined;
      folder = resolve(path, target);
      const common = await readFile(join(folder, "commondir"), "utf8").catch(() => undefined);
      // A submodule has such a link as well, and shares nothing.
      if (common !== undefined) folder = resolve(folder, common.trim());
    }
    const real = await realpath(folder);
    const { dev, ino } = await stat(real);
    return { folder: real, identity: `${dev}:${ino}` };
  } catch {
    return undefined;
  }
}

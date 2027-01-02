import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findUnsavedWork } from "./cleanup-checks.ts";
import { WorktreeError, type CleanupBlocker, type WorktreeCode } from "./errors.ts";
import { changeGit, commitOf, git, hasRef, isBranchInUse, listAdminFolders, listWorktrees, readIfPresent, writeToken, type AdminFolder } from "./git.ts";
import { canonicalPath, checkAbsolute, checkId, inodeOf, isInside, isSamePath, nameFor, openRoot, privateFolder, proposeRepositoryId, repositoryNameFor } from "./paths.ts";
import { processesInside, isInArguments } from "./processes.ts";
import { Locks, Records, replacedRepository, type ImplementationKey, type WorktreeRecord } from "./records.ts";

export interface PrepareRequest extends ImplementationKey {
  /** Top folder of a checkout the person trusts. Its Git configuration is used, its hooks are not. */
  location: string;
  /** A local branch, or a full name in refs/heads, refs/tags or refs/remotes. Resolved once. */
  baseRef: string;
}

export interface WorktreeBinding {
  repository: { id: string; commonDir: string };
  implementationId: string;
  branch: string;
  baseRef: string;
  /** The commit that `baseRef` named at the first request. */
  base: string;
  /** Canonical path of the checkout. */
  path: string;
}

export interface WorktreeInspection {
  /** Only `ready` may run. */
  state: "ready" | "unfinished" | "blocked" | "removed" | "discarded";
  binding: WorktreeBinding;
  /** Why it is not ready, and what to do. */
  issue: { code: WorktreeCode; message: string } | null;
  /** `unconfirmed` when Octave ended before the writer was released. `recover` settles it when no program is left inside. */
  writer: "none" | "active" | "unconfirmed";
  /** A snapshot for interrupted work. Missing when inspection failed. */
  processes?: { pid: number; command: string }[];
  /** Somebody ran `git worktree lock`. */
  isLocked: boolean;
  /** The commit that is checked out now. */
  head: string | null;
}

/**
 * recreate          bring a missing or removed checkout back, on its own branch
 * accept-checkout   the folder was replaced by a copy, and the person confirms it
 * accept-repository the repository was replaced by a copy, and the person confirms it
 * writer-stopped    the person confirms that no agent works here, although a program is still inside or nobody can tell
 */
export type Resolution = "recreate" | "accept-checkout" | "accept-repository" | "writer-stopped";

export interface WorktreeWriter {
  binding: WorktreeBinding;
  /**
   * What an agent in a sandbox must be able to write besides the checkout, or it cannot commit. Git keeps this in the
   * person's repository. Hooks, configuration and the person's own branches are not in here.
   */
  gitFolders: string[];
  /** Only call this when the agent and everything it started have ended. */
  release: () => void;
}

export type WorktreeStep = "recorded" | "branch-created" | "checkout-linked" | "identity-saved" | "files-written" | "ready" | "removal-recorded" | "checkout-set-aside" | "checkout-removed" | "removed" | "branch-deleted";

/** Only IDs, fixed words and numbers. No path, branch, file name or Git output. */
export interface WorktreeEvent extends Partial<ImplementationKey> {
  operation: "prepare" | "recover" | "cleanup" | "discard" | "delete-branch" | "open-writer" | "complete";
  outcome: "step" | "done" | "refused" | "failed";
  step?: WorktreeStep;
  reason?: string;
  blockers?: { code: string; count?: number }[];
  durationMs?: number;
}

export interface WorktreesOptions {
  /** Belongs to Octave alone. Holds the records and all checkouts. */
  root: string;
  record?: (event: WorktreeEvent) => void;
  lockTimeoutMs?: number;
  /** Runs when a step is on disk. Tests use it to stop there. */
  afterStep?: (step: WorktreeStep) => void | Promise<void>;
}

/** What the branch was when Octave merged it. */
export interface MergedWork {
  source: string;
  /** ISO time. */
  mergedAt: string | null;
}

/** Asked right before the step, without a wait in between. */
export interface DiscardChecks {
  mayRemove: () => boolean;
  mayDeleteBranch: () => boolean;
}

/** Name of a step to whoever follows the current operation. */
type Report = (step: WorktreeStep) => Promise<void>;

const standard = { checkouts: "checkouts", removing: "removing" };
const excluded = { checkouts: "checkouts.noindex", removing: "removing.noindex" };

/** Gives each implementation its own branch and checkout, and never touches the person's. */
export class Worktrees {
  readonly #options: WorktreesOptions;
  readonly #root: string;
  readonly #records: Records;
  readonly #locks: Locks;
  /** Also keeps the locks from being collected as garbage, which would release them. */
  readonly #writers = new Set<() => void>();

  constructor(options: WorktreesOptions) {
    this.#options = options;
    this.#root = openRoot(options.root);
    const folder = privateFolder(this.#root, "worktree-records");
    this.#records = new Records(folder);
    this.#locks = new Locks(folder);
  }

  /**
   * The repository ID to prepare with. The same repository can be known to its caller under several names, such as once in each
   * project, but its records have one ID. Changes nothing, and always gives the same answer for the same repository.
   */
  async repositoryIdFor(path: string): Promise<string> {
    const { commonDir } = await this.#openRepository(path);
    const inode = inodeOf(commonDir);
    return this.#records.repositoryIdOf(commonDir, inode) ?? proposeRepositoryId(commonDir, inode);
  }

  /** Repeating a request returns the same binding, also when an earlier attempt was interrupted. */
  prepare(request: PrepareRequest): Promise<WorktreeBinding> {
    return this.#operate("prepare", request, async (report) => {
      const baseRef = await normalizeBaseRef(this.#root, request.baseRef);
      const { commonDir, location } = await this.#openRepository(request.location);
      this.#records.checkRepository(request.repositoryId, commonDir, inodeOf(commonDir));

      let record = this.#records.find(request);
      if (record && record.baseRef !== baseRef) {
        throw new WorktreeError("conflicting-request", `This implementation started from ${record.baseRef}. Use that base, or a new implementation ID for another one.`);
      }
      if (!record) {
        record = await this.#plan(request, { baseRef, commonDir, location });
        this.#records.add(record);
        await report("recorded");
      } else await this.#waitForGit(record);
      if (record.state === "creating") record = await this.#create(record, report);
      if (record.state === "restoring") record = await this.#finish(record, report);
      await this.#requireReady(record);
      return bindingOf(record);
    });
  }

  /** Changes nothing. An `unfinished` one can also be in progress in another process. */
  async inspect(key: ImplementationKey): Promise<WorktreeInspection> {
    return this.#inspect(this.#find(key));
  }

  /** Finishes what was recorded. Everything else needs a resolution, which stands for a decision of the person. */
  recover(key: ImplementationKey, resolution?: Resolution, /** Where `recreate` finds the work when the branch was deleted. */ commit?: string): Promise<WorktreeInspection> {
    return this.#operate("recover", key, async (report) => {
      const record = this.#find(key);
      try {
        if (resolution === undefined) {
          const reconciled = await this.#reconcile(record, report);
          const inspection = await this.#inspect(reconciled);
          if (inspection.state === "ready" && inspection.writer === "unconfirmed" && inspection.processes?.length === 0) {
            this.#records.update(reconciled, { writer: null });
            return { ...inspection, writer: "none" as const };
          }
          return inspection;
        }
        await this.#resolve(record, resolution, report, commit);
      } catch (error) {
        if (!(error instanceof WorktreeError) || error.code === "resolution-not-applicable") throw error;
        return { ...(await this.#inspect(this.#find(key))), state: "blocked" as const, issue: { code: error.code, message: error.message } };
      }
      return this.#inspect(this.#find(key));
    });
  }

  /** Everything that `recoverOne` can be asked about, oldest first. */
  keys(): ImplementationKey[] {
    return this.#records.all().map(({ repositoryId, implementationId }) => ({ repositoryId, implementationId }));
  }

  /**
   * For the start of the app. A failure becomes the state of this one checkout. A look at one that is well needs no lock, so
   * even a slow one keeps nobody else away from the repository.
   */
  async recoverOne(key: ImplementationKey): Promise<WorktreeInspection> {
    const record = this.#find(key);
    try {
      if (record.state === "ready") {
        const inspection = await this.#inspect(record);
        if (inspection.state === "ready" && inspection.writer !== "unconfirmed") return inspection;
      }
      return await this.recover(record);
    } catch (error) {
      const issue = error instanceof WorktreeError ? { code: error.code, message: error.message } : { code: "unexpected" as const, message: "Octave could not check this checkout. Try again." };
      return { state: "blocked", binding: bindingOf(record), issue, writer: record.writer === null ? "none" : "unconfirmed", isLocked: false, head: null };
    }
  }

  /** The only way to work in a checkout. Refuses anything that is not ready, and a second writer. */
  openWriter(key: ImplementationKey, purpose: "setup" | "prompt" = "setup"): Promise<WorktreeWriter> {
    return this.#operate("open-writer", key, async () => {
      const record = this.#find(key);
      await this.#requireReady(record);
      const state = this.#writerState(record);
      if (state === "active" || (state === "unconfirmed" && purpose !== "prompt")) throw writerError(state);
      const gitFolders = gitFoldersFor(record);
      const unlock = await this.#locks.acquire(writerLock(record), 1000);
      try {
        // A prompt can borrow the lock without resolving an earlier interrupted writer.
        if (state === "none") this.#records.update(record, { writer: randomUUID() });
      } catch (error) {
        unlock();
        throw error;
      }
      const release = () => {
        if (!this.#writers.has(release)) return;
        // Can fail on a full disk. Then it still counts as open, and the caller can try again.
        if (state === "none") this.#records.update(record, { writer: null });
        this.#writers.delete(release);
        unlock();
      };
      this.#writers.add(release);
      return { binding: bindingOf(record), gitFolders, release };
    });
  }

  /**
   * Runs `work` while nothing else happens to this repository: no preparation, no cleanup, and no agent can start. An agent that
   * is already there shows in the inspection.
   */
  exclusively<Result>(key: ImplementationKey, work: (inspection: WorktreeInspection) => Promise<Result>): Promise<Result> {
    return this.#operate("complete", key, async () => work(await this.#inspect(this.#find(key))));
  }

  /**
   * Call this only when the person asked for it. Deletes the checkout with its ignored files. The branch with its commits stays, see `deleteBranch`.
   * `check` can refuse for reasons of the caller, by throwing. It runs last, while nothing else happens to this repository.
   */
  cleanup(key: ImplementationKey, check?: (binding: WorktreeBinding) => Promise<void>): Promise<WorktreeInspection> {
    return this.#operate("cleanup", key, async (report) => {
      let record = this.#find(key);
      if (record.state === "removing") record = await this.#reconcile(record, report);
      if (record.state === "removed" || record.state === "discarded") return this.#inspect(record);

      const { issue, admin } = await this.#examine(record);
      const isGone = !admin && !isPresent(record.path) && !this.#ownFolder(record);
      if (isGone && issue?.code === "checkout-missing") {
        // Without a branch there is nothing to keep, and a later request may start from the beginning.
        if (record.state === "creating" && !(await this.#hasOwnBranch(record))) {
          this.#records.forget(record);
          await report("removed");
          return this.#inspect({ ...record, state: "removed" });
        }
        record = this.#records.update(record, { state: "removed" });
        await report("removed");
        return this.#inspect(record);
      }
      if (record.state !== "ready") throw refuseCleanup([problem("creation-unfinished", record)]);
      if (issue || !admin) throw refuseCleanup([issue ?? problem("checkout-replaced", record)]);

      const blockers = await this.#findBlockers(record, admin);
      if (blockers.length > 0) throw refuseCleanup(blockers);
      await check?.(bindingOf(record));
      return this.#inspect(await this.#remove(record, admin, report));
    });
  }

  /** Whether merged work has nothing left but its branch, so `deleteBranch` would delete it. Changes nothing. */
  async isBranchLeftOver(key: ImplementationKey, merged: MergedWork, isDelivered: (commonDir: string) => Promise<boolean>): Promise<boolean> {
    const record = this.#find(key);
    return (await this.#hasLeftOverBranch(record, merged)) && (await isDelivered(record.commonDir));
  }

  /**
   * Deletes the local branch of merged work, and returns false when something still needs it. The branch has to be where it was at the
   * merge, without any checkout. `mayDelete` runs last, while nothing else happens to this repository.
   */
  deleteBranch(key: ImplementationKey, merged: MergedWork, mayDelete: (commonDir: string) => Promise<boolean>): Promise<boolean> {
    return this.#operate("delete-branch", key, async (report) => {
      const record = this.#find(key);
      const { commonDir, branch } = record;
      if (!(await this.#hasLeftOverBranch(record, merged)) || !(await mayDelete(commonDir))) return false;
      if (record.state === "ready") this.#records.update(record, { state: "removed" });
      // Git refuses when the branch moved since the look at it.
      await changeGit(commonDir, ["update-ref", "-d", refOf(record), merged.source]);
      // Where it was pushed to, which Git deletes together with a branch as well. The remote branch itself stays.
      await changeGit(commonDir, ["config", "--remove-section", `branch.${branch}`]).catch(() => {});
      await report("branch-deleted");
      return true;
    });
  }

  /** What `discard` would still delete. Only reads the records, so it is cheap. */
  leftOf(key: ImplementationKey): "checkout" | "branch" | "nothing" {
    const state = this.#records.find(key)?.state;
    return state === undefined || state === "discarded" ? "nothing" : state === "removed" ? "branch" : "checkout";
  }

  /**
   * Deletes the checkout of work that was given up, and then its branch, also what was never committed or merged. There is no way back.
   * It still refuses while somebody works there, and for a folder that is not the one Octave made. Returns whether nothing is left.
   * After a stop or a failure in the middle, the next call goes on from there.
   */
  discard(key: ImplementationKey, checks: DiscardChecks): Promise<boolean> {
    return this.#operate("discard", key, async (report) => {
      let record = this.#find(key);
      if (record.state === "discarded") return true;
      await this.#waitForGit(record);
      this.#requirePlaces(record);
      const writer = this.#writerState(record);
      if (writer === "active") throw writerError(writer);

      const aside = this.#asideFor(record);
      const own = this.#ownFolder(record);
      const hasFolder = isPresent(record.path) || isPresent(aside) || own !== undefined;
      // It was interrupted before Octave made anything, so a later request can start from the beginning.
      if (record.state === "creating" && !hasFolder && !(await this.#hasOwnBranch(record))) {
        if (checks.mayRemove()) this.#records.forget(record);
        return false;
      }
      if (record.state !== "removed") {
        // Git's own folder can be half gone after a stop, and then only its number tells that it is ours.
        const isRemoved = hasFolder || record.state === "removing" ? await this.#discardCheckout(record, own, checks.mayRemove, report) : checks.mayRemove();
        if (!isRemoved) return false;
        record = this.#records.update(record, { state: "removed", writer: null });
      }

      const { commonDir, branch } = record;
      const ref = refOf(record);
      if (await hasRef(commonDir, ref)) {
        const commit = await commitOf(commonDir, ref);
        if (commit === undefined) throw problem("branch-changed", record);
        if ((await isBranchInUse(commonDir, ref)) || !checks.mayDeleteBranch()) return false;
        // Git refuses when the branch moved since the look at it. A name that somebody made for another branch goes without that branch.
        await changeGit(commonDir, ["update-ref", "--no-deref", "-d", ref, commit]);
        await changeGit(commonDir, ["config", "--remove-section", `branch.${branch}`]).catch(() => {});
        await report("branch-deleted");
      }
      this.#records.update(record, { state: "discarded" });
      return true;
    });
  }

  /** Release all writers first. */
  close() {
    if (this.#writers.size > 0) throw writerError("active");
    this.#records.close();
  }

  // Creating

  async #openRepository(path: string) {
    checkAbsolute("repository location", path);
    const location = canonicalPath(path);
    if (!location) throw new WorktreeError("repository-missing", `There is no folder at ${path}. Select the repository again.`);
    let output: string;
    try {
      ({ output } = await git(location, ["rev-parse", "--path-format=absolute", "--git-common-dir", "--show-toplevel"]));
    } catch (error) {
      if (!(error instanceof WorktreeError) || error.code !== "git-failed") throw error;
      throw new WorktreeError("repository-unreadable", `Git cannot open a repository with files at ${location}. Select the top folder of a checkout.`, { gitOutput: error.gitOutput ?? "" });
    }
    const [commonDir = "", top = ""] = output.split("\n").map((line) => canonicalPath(line) ?? line);
    if (!isSamePath(top, location)) throw new WorktreeError("repository-unreadable", `${location} is inside the repository ${top}. Select that folder.`);
    const worktrees = await listWorktrees(commonDir);
    if ([location, commonDir, ...worktrees.map((worktree) => canonicalPath(worktree.path) ?? worktree.path)].some((folder) => isInside(folder, this.#root))) {
      throw new WorktreeError("unsafe-path", "Octave's data root is inside this repository. Choose a root outside of it.");
    }
    if (isInside(this.#root, location) || isInside(this.#root, commonDir)) throw new WorktreeError("unsafe-path", "This repository is inside Octave's data root. Select the original repository.");
    return { commonDir, location };
  }

  /** All refusals that leave no record, so the person can correct the request and send it again. */
  async #plan({ repositoryId, implementationId }: PrepareRequest, { baseRef, commonDir, location }: { baseRef: string; commonDir: string; location: string }): Promise<WorktreeRecord> {
    const base = await resolveBase(location, baseRef);
    const branch = `octave/${nameFor({ repositoryId, implementationId })}`;
    const layout = os.platform() === "darwin" ? excluded : standard;
    const path = join(this.#root, layout.checkouts, repositoryNameFor(repositoryId), nameFor({ repositoryId, implementationId }));
    const record: WorktreeRecord = {
      repositoryId,
      implementationId,
      commonDir,
      repositoryInode: inodeOf(commonDir),
      token: randomUUID(),
      baseRef,
      base,
      branch,
      path,
      inode: null,
      gitInode: null,
      state: "creating",
      writer: null,
    };
    if (await hasRef(commonDir, refOf(record))) throw problem("branch-collision", record);
    if (isPresent(path) || listAdminFolders(commonDir).some(({ checkout }) => checkout && isSamePath(checkout, path))) throw problem("directory-occupied", record);
    return record;
  }

  async #create(record: WorktreeRecord, report: Report) {
    this.#requirePlaces(record);
    const { commonDir, base } = record;
    const ref = refOf(record);
    if (!(await hasRef(commonDir, ref))) {
      try {
        // The zeros let this fail when the branch exists. The message proves later who made it.
        await changeGit(commonDir, ["update-ref", "--create-reflog", "-m", mark(record), ref, base, "0".repeat(base.length)]);
      } catch (error) {
        if (!(error instanceof WorktreeError) || error.code !== "git-failed") throw error;
        throw problem("branch-collision", record, error.gitOutput);
      }
    } else if (!(await this.#hasOwnBranch(record))) throw problem("branch-collision", record);
    await report("branch-created");
    return this.#finish(record, report);
  }

  /** For a record that was never ready, so nobody can have worked on the branch. */
  async #hasOwnBranch(record: WorktreeRecord) {
    if ((await commitOf(record.commonDir, refOf(record))) !== record.base) return false;
    const { output } = await git(record.commonDir, ["reflog", "show", "--format=%gs", refOf(record), "--"]);
    return output.split("\n").includes(mark(record));
  }

  /** Continues from whatever is on disk. Used for new checkouts and for those that come back. */
  async #finish(record: WorktreeRecord, report: Report) {
    this.#requirePlaces(record);
    const { commonDir, path, branch } = record;
    if (this.#ownFolder(record)?.isComplete === false) throw problem("creation-damaged", record);

    let isNew = false;
    let admin = folderFor(record);
    if (!admin) {
      if (this.#ownFolder(record)) throw problem("checkout-moved", record);
      if (isPresent(path)) throw problem("directory-occupied", record);
      if ((await commitOf(commonDir, refOf(record))) === undefined) throw problem("branch-missing", record);
      if ((await listWorktrees(commonDir)).some((worktree) => worktree.branch === refOf(record))) throw problem("branch-in-use", record);
      privateFolder(privateFolder(this.#root, this.#layout(record).checkouts), repositoryNameFor(record.repositoryId));
      // Git writes the lock before anything else, so even a half-made worktree can be recognized.
      await changeGit(commonDir, ["worktree", "add", "--quiet", "--no-checkout", "--lock", "--reason", mark(record), path, branch]);
      admin = folderFor(record);
      if (!admin) throw problem("checkout-replaced", record);
      isNew = true;
      await report("checkout-linked");
    } else if (!isOwn(admin, record)) {
      throw problem("directory-occupied", record);
    } else if (!isPresent(path)) {
      if (record.state !== "restoring") throw problem("checkout-missing", record);
      privateFolder(privateFolder(this.#root, this.#layout(record).checkouts), repositoryNameFor(record.repositoryId));
      mkdirSync(path, { mode: 0o700 });
      isNew = true;
    }

    // A checkout that comes back starts as an empty folder.
    if (record.state === "restoring" && isRealFolder(path) && readdirSync(path).length === 0) link(path, admin);
    if (!isLinked(record, admin) || (record.inode !== null && record.inode !== inodeOf(path))) throw problem("checkout-replaced", record);
    if (admin.token === undefined) {
      await includeAllFiles(admin);
      writeToken(admin, record.token);
    }
    record = this.#records.update(record, { inode: inodeOf(path) });
    await report("identity-saved");

    await this.#fill(record, admin, isNew);
    await report("files-written");

    if (admin.lockReason === mark(record)) await changeGit(commonDir, ["worktree", "unlock", path]);
    record = this.#records.update(record, { state: "ready" });
    await report("ready");
    return record;
  }

  /** Writes only files that are missing. A file that is there and differs is left for the person. */
  async #fill(record: WorktreeRecord, admin: AdminFolder, isNew: boolean) {
    const { path } = record;
    if (existsSync(join(admin.folder, "index.lock"))) throw problem("index-locked", record);
    if (!existsSync(join(admin.folder, "index"))) await changeGit(path, ["read-tree", "HEAD"]);
    if (record.state === "restoring") {
      // Git does not report files with this mark as missing.
      const { output } = await git(path, ["ls-files", "-z", "-t"], { isRaw: true });
      const hidden = namesIn(output).filter((entry) => entry.startsWith("S ")).map((entry) => entry.slice(2));
      if (hidden.length > 0) await changeGit(path, ["update-index", "--no-skip-worktree", "-z", "--stdin"], { input: hidden.join("\0"), isRaw: true });
    }
    const conflicts = await listConflicts(path);
    if (!isNew) {
      await changeGit(path, ["update-index", "-q", "--refresh"], { accepts: [1] });
      const { output: edited } = await git(path, ["diff-files", "--name-only", "-z", "--diff-filter=d", "--ignore-submodules=all"], { isRaw: true });
      const { output: unknown } = await git(path, ["ls-files", "-z", "--others"]);
      // Nobody has worked in a new checkout yet. One that comes back can have files of the person, which stay.
      if (namesIn(edited).some((name) => !conflicts.has(name)) || (record.state === "creating" && unknown !== "")) throw problem("files-uncertain", record);
    }
    const missing = [...new Set(namesIn((await git(path, ["ls-files", "-z", "--deleted"], { isRaw: true })).output))];
    const checkOut = async (names: string[], options: string[] = []) => {
      if (names.length > 0) await changeGit(path, ["checkout-index", "-u", ...options, "-z", "--stdin"], { input: names.join("\0"), isRaw: true });
    };
    await checkOut(missing.filter((name) => !conflicts.has(name)));

    // The conflict itself is still in the index. Only the files that show it have to be written again.
    const withStages = (stages: string) => missing.filter((name) => conflicts.get(name) === stages);
    const both = withStages("23");
    if (both.length > 0) await changeGit(path, ["--literal-pathspecs", "checkout", "--quiet", "--merge", "--pathspec-from-file=-", "--pathspec-file-nul"], { input: both.join("\0"), isRaw: true });
    await checkOut(withStages("2"), ["--stage=2"]);
    await checkOut(withStages("3"), ["--stage=3"]);
  }

  // Checking

  #find(key: ImplementationKey) {
    checkKey(key);
    const record = this.#records.find(key);
    if (!record) throw new WorktreeError("unknown-implementation", "Octave has no checkout for this implementation. Prepare it first.");
    return record;
  }

  #requirePlaces({ commonDir, repositoryInode, path }: WorktreeRecord) {
    // Git's links lead to the old place too, so moving the root back is the only repair that needs no guess.
    if (!isInside(this.#root, path)) throw new WorktreeError("root-moved", `Octave's data root moved to ${this.#root}, but this checkout was made at ${path}. Move the root back.`);
    if (!isRealFolder(commonDir)) throw new WorktreeError("repository-missing", `The repository is no longer at ${commonDir}. Move it back, or connect its volume.`);
    if (inodeOf(commonDir) !== repositoryInode) throw replacedRepository(commonDir);
  }

  #findMisplaced(record: WorktreeRecord) {
    try {
      this.#requirePlaces(record);
      return undefined;
    } catch (error) {
      if (error instanceof WorktreeError) return error;
      throw error;
    }
  }

  /** Found by its mark, wherever its checkout is now. */
  #ownFolder(record: WorktreeRecord) {
    return listAdminFolders(record.commonDir).find((folder) => isOwn(folder, record));
  }

  async #requireReady(record: WorktreeRecord) {
    if (record.state === "removed" || record.state === "discarded") throw problem(record.state, record);
    if (record.state === "removing") throw problem("cleanup-unfinished", record);
    if (record.state !== "ready") throw problem("creation-unfinished", record);
    const { issue } = await this.#examine(record);
    if (issue) throw issue;
  }

  /** Compares the record with the folder, Git's own folder and Git's list. */
  async #examine(record: WorktreeRecord): Promise<{ issue?: WorktreeError; admin?: AdminFolder; head?: string; isLocked?: boolean }> {
    const misplaced = this.#findMisplaced(record);
    if (misplaced) return { issue: misplaced };
    const admin = folderFor(record);
    const isOurs = admin !== undefined && isOwn(admin, record);
    if (!isOurs && this.#ownFolder(record)) return { issue: problem("checkout-moved", record) };
    if (!isPresent(record.path)) return { issue: problem("checkout-missing", record), ...(admin && { admin }) };
    if (!isOurs || !isLinked(record, admin)) return { issue: problem("checkout-replaced", record), ...(admin && { admin }) };

    const listed = (await listWorktrees(record.commonDir)).find((worktree) => isSamePath(worktree.path, record.path));
    if (!listed) return { issue: problem("checkout-replaced", record), admin };
    const found = { admin, isLocked: admin.lockReason !== undefined && admin.lockReason !== mark(record), ...(listed.head && { head: listed.head }) };
    if (record.inode !== null && record.inode !== inodeOf(record.path)) return { ...found, issue: problem("checkout-unconfirmed", record) };
    if (listed.branch !== refOf(record)) return { ...found, issue: problem("branch-changed", record) };
    if ((await commitOf(record.commonDir, refOf(record))) === undefined) return { ...found, issue: problem("branch-missing", record) };
    return found;
  }

  async #inspect(record: WorktreeRecord): Promise<WorktreeInspection> {
    const inspection = { binding: bindingOf(record), writer: this.#writerState(record), isLocked: false, head: null };
    if (record.state === "removed" || record.state === "discarded") return { ...inspection, state: record.state, issue: null };
    // A replacement folder says nothing about an agent that outlived Octave.
    const processes = inspection.writer === "unconfirmed" && isRealFolder(record.path) && record.inode === inodeOf(record.path)
      ? await processesInside(record.path)
      : undefined;
    const { issue: found, isLocked = false, head = null } = await this.#examine(record);
    const isUnfinished = record.state !== "ready";
    const issue = isUnfinished ? problem(record.state === "removing" ? "cleanup-unfinished" : "creation-unfinished", record) : found;
    return {
      ...inspection,
      ...(processes && { processes }),
      state: isUnfinished ? "unfinished" : issue ? "blocked" : "ready",
      issue: issue ? { code: issue.code, message: issue.message } : null,
      isLocked,
      head,
    };
  }

  #writerState(record: WorktreeRecord): WorktreeInspection["writer"] {
    if (record.writer === null) return "none";
    const release = this.#locks.tryAcquire(writerLock(record));
    release?.();
    return release ? "unconfirmed" : "active";
  }

  // Recovering

  /** When Octave was killed, its last Git can still be at work, and the lock is already free. All commands that make, move or remove have the token in their arguments. */
  async #waitForGit({ state, token }: WorktreeRecord) {
    if (state === "ready" || state === "removed" || state === "discarded") return;
    const end = Date.now() + Math.min(this.#options.lockTimeoutMs ?? 10_000, 10_000);
    while (await isInArguments(token)) {
      if (Date.now() >= end) throw new WorktreeError("busy", "Git is still finishing an operation that was interrupted. Try again in a moment.");
      await sleep(100);
    }
  }

  async #reconcile(record: WorktreeRecord, report: Report): Promise<WorktreeRecord> {
    await this.#waitForGit(record);
    if (record.state === "creating") return this.#create(record, report);
    if (record.state === "restoring") return this.#finish(record, report);
    if (record.state !== "removing") return record;

    this.#requirePlaces(record);
    const own = this.#ownFolder(record);
    const isUntouched = own?.checkout !== undefined ? isSamePath(own.checkout, record.path) : isPresent(record.path) && record.inode === inodeOf(record.path);
    // Everything is still in place, also what was done since.
    if (isUntouched && isPresent(record.path) && !isPresent(this.#asideFor(record))) return this.#records.update(record, { state: "ready" });
    return this.#finishRemoval(record, report);
  }

  async #resolve(record: WorktreeRecord, resolution: Resolution, report: Report, commit?: string) {
    await this.#waitForGit(record);
    const issue = record.state === "removed" ? this.#findMisplaced(record) : (await this.#examine(record)).issue;
    const notApplicable = () => new WorktreeError("resolution-not-applicable", `"${resolution}" does not fit this checkout. Inspect it again before you decide.`);
    const writer = this.#writerState(record);
    if (writer === "active") throw writerError(writer);
    switch (resolution) {
      case "writer-stopped":
        if (writer !== "unconfirmed") throw notApplicable();
        this.#records.update(record, { writer: null });
        return;
      case "accept-checkout":
        if (record.state !== "ready" || issue?.code !== "checkout-unconfirmed") throw notApplicable();
        this.#records.update(record, { inode: inodeOf(record.path) });
        return;
      case "accept-repository": {
        // A clone has neither. Only a copy has what Octave left in Git's folder.
        const isCopy = this.#ownFolder(record) !== undefined || (record.state === "removed" && (await hasRef(record.commonDir, refOf(record))));
        if (issue?.code !== "repository-replaced" || !isCopy) throw notApplicable();
        const inode = inodeOf(record.commonDir);
        this.#records.checkRepository(record.repositoryId, record.commonDir, record.repositoryInode);
        this.#records.acceptRepository(record, inode);
        return;
      }
      case "recreate":
        if (record.state === "removing" || record.state === "discarded" || (record.state !== "removed" && issue?.code !== "checkout-missing")) throw notApplicable();
        this.#requirePlaces(record);
        if (record.state === "creating" && !(await this.#hasOwnBranch(record))) throw problem("branch-collision", record);
        // Checked before anything is recorded, so a refusal leaves the old state.
        const folder = folderFor(record);
        if (folder && !isOwn(folder, record)) throw problem("directory-occupied", record);
        if (!folder) {
          if (isPresent(record.path)) throw problem("directory-occupied", record);
          if (!(await hasRef(record.commonDir, refOf(record)))) {
            if (record.state !== "removed" || commit === undefined) throw problem("branch-missing", record);
            await this.#bringBranchBack(record, commit);
          }
          if ((await listWorktrees(record.commonDir)).some(({ branch }) => branch === refOf(record))) throw problem("branch-in-use", record);
        }
        await this.#finish(this.#records.update(record, { state: "restoring", inode: null }), report);
    }
  }

  /** Its commits can be gone too, when Git has tidied up since and no other branch has them. */
  async #bringBranchBack(record: WorktreeRecord, commit: string) {
    const { commonDir, branch } = record;
    const { code } = await git(commonDir, ["cat-file", "-e", `${commit}^{commit}`], { accepts: [1, 128] });
    if (code !== 0) throw new WorktreeError("commit-missing", `The branch ${branch} was deleted, and its last commit ${commit.slice(0, 7)} is no longer in the repository. The checkout cannot be made again.`);
    await changeGit(commonDir, ["update-ref", "--create-reflog", "-m", mark(record), refOf(record), commit, "0".repeat(commit.length)]);
  }

  // Cleaning up

  async #hasLeftOverBranch(record: WorktreeRecord, { source, mergedAt }: MergedWork) {
    this.#requirePlaces(record);
    const { commonDir, path, state } = record;
    // The person can have removed the checkout with Git, and then the record does not know it yet.
    const isGone = !folderFor(record) && !isPresent(path) && !this.#ownFolder(record);
    if ((state !== "removed" && state !== "ready") || !isGone || this.#writerState(record) !== "none") return false;
    const ref = refOf(record);
    if ((await commitOf(commonDir, ref)) !== source || (await isBranchInUse(commonDir, ref))) return false;
    // It can have moved and come back. Then its history has commits that nothing else may know.
    const { output } = await git(commonDir, ["reflog", "show", "--date=unix", "--format=%gd %gs", ref, "--"]);
    return !output.split("\n").some((line) => {
      const [, seconds, reason] = /@\{(\d+)\} (.*)$/.exec(line) ?? [];
      return Number(seconds) * 1000 > Date.parse(mergedAt ?? "") && reason !== mark(record);
    });
  }

  /** False when it may not go any more. Nothing was touched then. */
  async #discardCheckout(record: WorktreeRecord, own: AdminFolder | undefined, mayRemove: () => boolean, report: Report) {
    const { path } = record;
    const aside = this.#asideFor(record);
    const isAside = isPresent(aside);
    const place = isAside ? aside : path;
    if (own?.lockReason !== undefined && own.lockReason !== mark(record)) throw refuseCleanup([lockedByOthers]);
    if (isAside) {
      this.#checkAside(record, aside);
    } else if (own?.checkout !== undefined && !isSamePath(own.checkout, path) && isPresent(own.checkout)) {
      throw problem("checkout-moved", record);
    } else if (isPresent(path)) {
      if (!own || !isLinked(record, own)) throw problem("checkout-replaced", record);
      if (record.inode !== null && record.inode !== inodeOf(path)) throw problem("checkout-unconfirmed", record);
    }
    if (isPresent(place)) {
      const user = await this.#findUser(place);
      if (user) throw refuseCleanup([user]);
    }

    if (!mayRemove()) return false;
    // No wait from here until the folder is out of the way, so nobody can come back to half a checkout.
    const before = record;
    record = this.#records.update(record, { state: "removing", ...(own && { gitInode: inodeOf(own.folder) }), ...(!isAside && isPresent(path) && { inode: record.inode ?? inodeOf(path) }) });
    if (!isAside && isPresent(path)) {
      try {
        this.#prepareMove(record, aside);
        // Not with Git, which moves no checkout with submodules.
        renameSync(path, aside);
      } catch (error) {
        this.#records.update(record, { state: before.state });
        throw error;
      }
      writeFileSync(join(own!.folder, "gitdir"), `${join(aside, ".git")}\n`, { flush: true });
    }
    await report("checkout-set-aside");
    if (isPresent(aside)) {
      this.#checkAside(record, aside);
      try {
        await rm(aside, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        throw problem("cleanup-leftover", { ...record, path: aside });
      }
    }
    await this.#finishRemoval(record, report);
    return true;
  }

  async #findUser(folder: string): Promise<CleanupBlocker | undefined> {
    const processes = (await processesInside(folder))?.length;
    if (processes === undefined) return { code: "use-unknown", message: "Octave cannot find out whether a program works in this checkout. Install lsof, then try again." };
    if (processes > 0) return { code: "process-inside", count: processes, message: "A program works in this checkout, such as a terminal. Close it or change its folder." };
    return undefined;
  }

  async #findBlockers(record: WorktreeRecord, admin: AdminFolder): Promise<CleanupBlocker[]> {
    const blockers: CleanupBlocker[] = [];
    const writer = this.#writerState(record);
    if (writer !== "none") blockers.push(writerError(writer));
    if (admin.lockReason !== undefined) blockers.push(lockedByOthers);
    const user = await this.#findUser(record.path);
    if (user) blockers.push(user);
    return [...blockers, ...(await findUnsavedWork(record.path, admin.folder))].map(({ code, message, count }) => ({ code, message, ...(count !== undefined && { count }) }));
  }

  // A restart or an upgrade must never change where we resume a recorded operation.
  #layout({ path }: WorktreeRecord) {
    return isSamePath(dirname(dirname(path)), join(this.#root, excluded.checkouts)) ? excluded : standard;
  }

  /** Where a checkout goes before it is deleted. A stopped deletion then never leaves half a checkout at the real path. */
  #asideFor(record: WorktreeRecord) {
    return join(this.#root, this.#layout(record).removing, record.token);
  }

  #checkAside(record: WorktreeRecord, aside: string) {
    privateFolder(this.#root, this.#layout(record).removing);
    const admin = this.#ownFolder(record);
    if (record.state !== "removing" || !admin || inodeOf(admin.folder) !== record.gitInode ||
        !isRealFolder(aside) || inodeOf(aside) !== record.inode ||
        (admin.checkout && !isSamePath(admin.checkout, aside) && !isSamePath(admin.checkout, record.path)) ||
        (isPresent(join(aside, ".git")) && !isLinked({ ...record, path: aside }, admin))) {
      throw problem("cleanup-leftover", { ...record, path: aside });
    }
  }

  #prepareMove(record: WorktreeRecord, aside: string) {
    privateFolder(this.#root, this.#layout(record).removing);
    if (isPresent(aside)) throw problem("directory-occupied", { ...record, path: aside });
    const admin = this.#ownFolder(record);
    if (!admin || inodeOf(admin.folder) !== record.gitInode || !isLinked(record, admin) || inodeOf(record.path) !== record.inode) throw problem("checkout-replaced", record);
  }

  async #remove(record: WorktreeRecord, admin: AdminFolder, report: Report) {
    const { commonDir, path } = record;
    const aside = this.#asideFor(record);
    record = this.#records.update(record, { state: "removing", gitInode: inodeOf(admin.folder) });
    await report("removal-recorded");
    try {
      this.#prepareMove(record, aside);
      await changeGit(commonDir, ["worktree", "move", path, aside]);
    } catch (error) {
      if (isPresent(path) && !isPresent(aside)) this.#records.update(record, { state: "ready" });
      throw error;
    }
    await report("checkout-set-aside");
    this.#checkAside(record, aside);
    try {
      // Without --force, so Git checks for edits once more.
      await changeGit(commonDir, ["worktree", "remove", aside]);
    } catch (error) {
      // Git deletes its own folder even when it could not delete every file. If that folder is there, nothing was deleted.
      if (isPresent(path) || !this.#ownFolder(record)) throw problem("cleanup-leftover", { ...record, path: aside }, error instanceof WorktreeError ? error.gitOutput : undefined);
      this.#checkAside(record, aside);
      await changeGit(commonDir, ["worktree", "move", aside, path]);
      this.#records.update(record, { state: "ready" });
      throw error;
    }
    return this.#finishRemoval(record, report);
  }

  /** Continues after a crash. By now the checkout was checked and set aside, so nobody works in it. */
  async #finishRemoval(record: WorktreeRecord, report: Report): Promise<WorktreeRecord> {
    const aside = { ...record, path: this.#asideFor(record) };
    const own = this.#ownFolder(record);
    if (isPresent(aside.path)) {
      const leftover = problem("cleanup-leftover", aside);
      if (!own) throw leftover;
      this.#checkAside(record, aside.path);
      // Git can have been stopped between moving the folder and noting its new place.
      writeFileSync(join(own.folder, "gitdir"), `${join(aside.path, ".git")}\n`, { flush: true });
      if (!isPresent(join(aside.path, ".git"))) link(aside.path, own);
      if (!isLinked(aside, own)) throw leftover;
      // Git refuses to remove a checkout with missing files, so the deleted ones come back for a moment.
      try {
        await this.#fill(aside, own, false);
      } catch (error) {
        throw error instanceof WorktreeError && error.code === "files-uncertain" ? leftover : error;
      }
      if ((await findUnsavedWork(aside.path, own.folder)).length > 0) throw leftover;
      this.#checkAside(record, aside.path);
      await changeGit(record.commonDir, ["worktree", "remove", aside.path]);
    } else {
      if (own?.checkout !== undefined && isPresent(own.checkout)) throw problem("checkout-moved", record);
      // The files are gone, and Git can have been stopped while it deleted its own folder. An inode alone could belong to a newer worktree, which has a place or a lock.
      const isRest = ({ folder, token, lockReason, checkout }: AdminFolder) =>
        inodeOf(folder) === record.gitInode && token === undefined && lockReason === undefined && (checkout === undefined || isSamePath(checkout, aside.path));
      const rest = own ?? listAdminFolders(record.commonDir).find(isRest);
      if (rest) rmSync(rest.folder, { recursive: true });
    }
    await report("checkout-removed");
    const removed = this.#records.update(record, { state: "removed" });
    await report("removed");
    return removed;
  }

  /** One operation per repository at a time, in all processes. Git's own worktree commands can fail when they overlap. */
  async #operate<Result>(operation: WorktreeEvent["operation"], { repositoryId, implementationId }: ImplementationKey, work: (report: Report) => Promise<Result>): Promise<Result> {
    checkKey({ repositoryId, implementationId });
    const start = Date.now();
    const record = (event: Pick<WorktreeEvent, "outcome" | "step" | "reason" | "blockers">) => {
      try {
        this.#options.record?.({ operation, repositoryId, implementationId, durationMs: Date.now() - start, ...event });
      } catch {
        // Losing a diagnostic must not undo what was done.
      }
    };
    let unlock: (() => void) | undefined;
    try {
      unlock = await this.#locks.acquire(`repository-${repositoryNameFor(repositoryId)}`, this.#options.lockTimeoutMs ?? 120_000);
      const result = await work(async (step) => {
        record({ outcome: "step", step });
        await this.#options.afterStep?.(step);
      });
      record({ outcome: "done" });
      return result;
    } catch (error) {
      if (error instanceof WorktreeError) {
        const blockers = error.blockers.map(({ code, count }) => ({ code, ...(count !== undefined && { count }) }));
        record({ outcome: "refused", reason: error.code, ...(blockers.length > 0 && { blockers }) });
      } else record({ outcome: "failed", reason: "unexpected" });
      throw error;
    } finally {
      unlock?.();
    }
  }
}

function checkKey({ repositoryId, implementationId }: ImplementationKey) {
  checkId("repository", repositoryId);
  checkId("implementation", implementationId);
}

/** Two spellings of one branch count as the same request. */
async function normalizeBaseRef(folder: string, baseRef: unknown) {
  const refusal = new WorktreeError("invalid-base", "Choose a local branch, or a full name that starts with refs/heads/, refs/tags/ or refs/remotes/.");
  if (typeof baseRef !== "string" || baseRef === "" || baseRef === "HEAD" || /[\u0000-\u001f]/.test(baseRef)) throw refusal;
  const ref = baseRef.startsWith("refs/") ? baseRef : `refs/heads/${baseRef}`;
  if (!/^refs\/(heads|tags|remotes)\//.test(ref)) throw refusal;
  const { code } = await git(folder, ["check-ref-format", ref], { accepts: [1] });
  if (code !== 0) throw refusal;
  return ref;
}

async function resolveBase(location: string, ref: string) {
  const commit = await commitOf(location, ref);
  if (commit !== undefined) return commit;
  if (await hasRef(location, ref)) throw new WorktreeError("base-not-a-commit", `${ref} does not name a commit. Choose a branch.`);
  const { output: current } = await git(location, ["symbolic-ref", "--quiet", "HEAD"], { accepts: [1] });
  if (current.trim() === ref) throw new WorktreeError("base-unborn", `${ref} has no commit yet. Make a first commit, then try again.`);
  throw new WorktreeError("base-missing", `This repository has no ${ref}. Choose a branch that exists here, or fetch it first.`);
}

/** Git copies the sparse checkout of the person into a new worktree, and would later delete files that Octave wrote. */
async function includeAllFiles({ folder }: AdminFolder) {
  rmSync(join(folder, "info", "sparse-checkout"), { force: true });
  const config = join(folder, "config.worktree");
  if (existsSync(config)) for (const name of ["core.sparseCheckout", "core.sparseCheckoutCone", "index.sparse"]) await git(folder, ["config", "--file", config, name, "false"]);
}

const namesIn = (output: string) => output.split("\0").filter((name) => name !== "");

/** Raw names of files in a conflict, with the sides that exist: "2" is ours, "3" is theirs. Submodules are left out. */
async function listConflicts(path: string) {
  const { output } = await git(path, ["ls-files", "-z", "--unmerged"], { isRaw: true });
  const conflicts = new Map<string, string>();
  for (const entry of namesIn(output)) {
    const name = entry.slice(entry.indexOf("\t") + 1);
    const [mode, , stage = ""] = entry.slice(0, entry.indexOf("\t")).split(" ");
    conflicts.set(name, (conflicts.get(name) ?? "") + (stage === "1" || mode === "160000" ? "" : stage));
  }
  return conflicts;
}

function gitFoldersFor(record: WorktreeRecord) {
  const { commonDir } = record;
  const branches = dirname(refOf(record));
  return [join(commonDir, "objects"), folderFor(record)!.folder, join(commonDir, branches), join(commonDir, "logs", branches)];
}

const refOf = ({ branch }: WorktreeRecord) => `refs/heads/${branch}`;
const mark = ({ token }: WorktreeRecord) => `octave:${token}`;
const writerLock = ({ token }: WorktreeRecord) => `writer-${token}`;

function bindingOf({ repositoryId, commonDir, implementationId, branch, baseRef, base, path }: WorktreeRecord): WorktreeBinding {
  return { repository: { id: repositoryId, commonDir }, implementationId, branch, baseRef, base, path };
}

/** A link that leads nowhere counts too. */
function isPresent(path: string) {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

function isRealFolder(path: string) {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

function folderFor({ commonDir, path }: WorktreeRecord) {
  return listAdminFolders(commonDir).find(({ checkout }) => checkout !== undefined && isSamePath(checkout, path));
}

/** The token counts as soon as it exists. Before that, only the lock that Git wrote for us does. */
function isOwn(folder: AdminFolder, record: WorktreeRecord) {
  return folder.token === undefined ? folder.lockReason === mark(record) : folder.token === record.token;
}

/** The folder is real, no parent is a link, and it leads to the same place in Git that leads to it. */
function isLinked({ path }: WorktreeRecord, admin: AdminFolder) {
  const real = canonicalPath(path);
  if (!isRealFolder(path) || !real || !isSamePath(real, path) || !lstatSync(join(path, ".git"), { throwIfNoEntry: false })?.isFile()) return false;
  const target = linkOf(path);
  const folder = target && canonicalPath(target);
  return folder !== undefined && isSamePath(folder, canonicalPath(admin.folder) ?? admin.folder);
}

function link(path: string, { folder }: AdminFolder) {
  writeFileSync(join(path, ".git"), `gitdir: ${folder}\n`, { flag: "wx", flush: true });
}

/** Where the checkout's `.git` file leads to. */
function linkOf(path: string) {
  const target = /^gitdir: (.+)$/.exec(readIfPresent(join(path, ".git")) ?? "")?.[1];
  return target === undefined ? undefined : resolve(path, target);
}

function writerError(state: "active" | "unconfirmed") {
  return state === "active"
    ? new WorktreeError("writer-active", "An agent is working in this checkout. Stop it or wait for it.")
    : new WorktreeError("writer-unconfirmed", "Octave ended while an agent worked in this checkout. Recover it. If a program is still inside, stop it, or confirm with writer-stopped that it is no agent.");
}

const lockedByOthers: CleanupBlocker = { code: "checkout-locked", message: "Somebody locked this checkout. Run git worktree unlock when it is no longer needed." };

function refuseCleanup(blockers: readonly CleanupBlocker[]) {
  const plain = blockers.map(({ code, message, count }) => ({ code, message, ...(count !== undefined && { count }) }));
  return new WorktreeError("cleanup-refused", `The checkout stays. ${plain.map(({ message }) => message).join(" ")}`, { blockers: plain });
}

type RecordProblem = Extract<
  WorktreeCode,
  | "branch-collision"
  | "branch-in-use"
  | "branch-missing"
  | "branch-changed"
  | "directory-occupied"
  | "checkout-missing"
  | "checkout-moved"
  | "checkout-replaced"
  | "checkout-unconfirmed"
  | "creation-unfinished"
  | "creation-damaged"
  | "files-uncertain"
  | "index-locked"
  | "cleanup-unfinished"
  | "cleanup-leftover"
  | "removed"
  | "discarded"
>;

function problem(code: RecordProblem, record: WorktreeRecord, gitOutput?: string) {
  const { path, branch, commonDir } = record;
  const messages: { [Code in RecordProblem]: () => string } = {
    "branch-collision": () => `Octave did not make the branch ${branch}, or it cannot create it next to an existing one. Rename the other branch, then recover.`,
    "branch-in-use": () => `The branch ${branch} is checked out somewhere else. Switch that checkout to another branch, then try again.`,
    "branch-missing": () => `The branch ${branch} no longer exists. Create it again at the commit you want, then try again.`,
    "branch-changed": () => `${path} is not on its branch ${branch}. Finish a running rebase, or switch back to it.`,
    "directory-occupied": () => `Something that Octave did not make is at ${path}. Move it away, then try again.`,
    "checkout-missing": () => `${path} is gone. Put it back, or use recreate. Edits that were not committed or staged cannot come back.`,
    "checkout-moved": () => `Git has this checkout at another place than ${path}. Run git worktree move to bring it back.`,
    "checkout-replaced": () => `The folder at ${path} is not the checkout that Octave made. Move it away, then use recreate.`,
    "checkout-unconfirmed": () => `${path} was replaced by a copy, for example from a backup. Look at it, then use accept-checkout, or move it away and use recreate.`,
    "creation-unfinished": () => `The checkout at ${path} is not finished. Recover it, or prepare it again.`,
    "creation-damaged": () => `Git was stopped while it created ${path}. Check that no Git process runs, delete the unfinished entry in ${join(commonDir, "worktrees")} that is locked with "${mark(record)}", move ${path} away, then try again.`,
    "files-uncertain": () => `Writing the files of ${path} was interrupted, and some are not as expected. Move the folder away, then use recreate.`,
    "index-locked": () => `Another Git process works in ${path}, or one was stopped. When none runs, delete index.lock in Git's folder of this worktree, then try again.`,
    "cleanup-unfinished": () => `The cleanup of ${path} was interrupted. Recover it to finish.`,
    "cleanup-leftover": () => `The checkout was set aside at ${path}, but not everything in it could be deleted. Look at what is left, delete that folder, then recover. The branch ${branch} is safe.`,
    removed: () => `The checkout was cleaned up. Its work is on ${branch}. Use recreate to continue it, or a new implementation ID.`,
    discarded: () => "This work was dropped, and its checkout and branch were deleted. Use a new implementation ID.",
  };
  return new WorktreeError(code, messages[code](), gitOutput === undefined ? {} : { gitOutput });
}

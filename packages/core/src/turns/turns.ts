import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { isLive, type ReviewResults, type WorkspaceChange } from "@octave/contracts";
import { compareTrees, listTreeChanges, readTreeChange } from "../completion/tree-changes.ts";
import type { Record as RecordDiagnostic } from "../diagnostics.ts";
import type { StoredImplementation } from "../implementations/store.ts";
import { RepositoryError } from "../review/git.ts";
import { Repository } from "../review/repository.ts";
import { captureTree, countLines } from "../review/snapshot.ts";
import type { Store } from "../store.ts";
import { changeGit, git } from "../worktrees/git.ts";
import type { StoredTurn } from "./store.ts";

interface Host {
  store: Store;
  record: RecordDiagnostic;
  change: (work: () => WorkspaceChange[]) => void;
  /** Resolves when the last agent has left the checkout. */
  free: (implementationId: string) => Promise<void>;
  /** Resolves when the checkout can be read again after the start. */
  recovered: (implementationId: string) => Promise<void>;
  /** Throws when the checkout cannot be used now. */
  checkoutOf: (discussionId: string) => Promise<string>;
  /** The files as the turn left them. May not throw. */
  captured: (turn: { runId: string; implementationId: string; checkout: string; tree: string }) => Promise<void>;
}

interface NewTurn {
  runId: string;
  discussionId: string;
  title: string;
}

/** An agent waits for the first capture. Without one, it still works, but nobody can say later what it changed. */
const startLimit = 20_000;
/** A program that outlives a stopped agent can still write. Longer than this, nobody waits for it. */
const endLimit = 5000;

type Compared = Awaited<ReturnType<typeof compareTrees>>;
type Files = Extract<ReviewResults["review.files"], { status: "loaded" }>["changes"];

/**
 * What each turn of an implementation did to its files. The checkout is captured before the agent starts and after it ended, so
 * later edits of the same files change nothing about an earlier turn. The core does both, whether or not a window is open.
 */
export class Turns {
  readonly #host: Host;
  /** By implementation, one after the other. A turn never starts before the last one was captured, and a release comes after both. */
  readonly #jobs = new Map<string, Promise<void>>();
  /** By run, while its agent waits for the first capture. */
  readonly #starting = new Map<string, () => void>();
  /** What a finished turn changed never changes again. The last one that was looked at. */
  #finished: { runId: string; changes: Compared } | undefined;
  /** The one that was looked at last while its agent works. */
  #live: { runId: string; repository: Repository } | undefined;
  readonly #stop = new AbortController();

  constructor(host: Host) {
    this.#host = host;
  }

  /** Settles what the last start left behind. */
  recover() {
    const { store, change, recovered } = this.#host;
    change(() => store.implementations.all().flatMap((implementation) => (isOver(store, implementation) ? this.#release(implementation) : [])));
    for (const implementationId of store.turns.released().keys()) this.#sweepSoon(implementationId);
    // Queued at once, so a new turn cannot overtake it.
    for (const { runId, implementationId } of store.turns.unfinished()) {
      void this.#enqueue(implementationId, async () => {
        await recovered(implementationId);
        await this.#finish(runId, true);
      });
    }
  }

  /** Before the agent gets the checkout. Resolves in any case, and at once when the run is stopped, because the next one needs the checkout. */
  async begin(turn: NewTurn, checkout: string) {
    const { id } = this.#host.store.implementations.findByDiscussion(turn.discussionId)!;
    if (!this.#canStart(turn.runId)) return;
    const { promise: stopped, resolve } = Promise.withResolvers<void>();
    this.#starting.set(turn.runId, resolve);
    const job = this.#enqueue(id, () => this.#start(turn, id, () => captureTree(checkout, { signal: AbortSignal.any([this.#stop.signal, AbortSignal.timeout(startLimit)]) })));
    await Promise.race([job, stopped]);
    this.#starting.delete(turn.runId);
  }

  /** The agent went on with another message, so there was no moment between the two turns. */
  follow(turn: NewTurn, previousRunId: string) {
    const { store } = this.#host;
    const implementation = store.implementations.findByDiscussion(turn.discussionId);
    if (!implementation) return;
    void this.#enqueue(implementation.id, () => this.#start(turn, implementation.id, async () => {
      const tree = store.turns.find(previousRunId)?.endTree;
      if (!tree) throw new RepositoryError("failed");
      return tree;
    }));
  }

  /** The run is over. An agent that was cut off may still be ending. */
  end({ id: runId, discussionId }: { id: string; discussionId: string }, isCutOff: boolean) {
    this.#starting.get(runId)?.();
    const implementation = this.#host.store.implementations.findByDiscussion(discussionId);
    if (implementation && !this.#isClosed) void this.#enqueue(implementation.id, () => this.#finish(runId, isCutOff));
  }

  /** Part of every change of the core. Work that was merged or closed needs no snapshots, however that came about. */
  observe(changes: readonly WorkspaceChange[]): WorkspaceChange[] {
    const { store } = this.#host;
    return changes.flatMap((change) => {
      const discussionId = change.type === "discussion.changed" ? change.discussion.id : change.type === "implementation.changed" ? change.implementation.discussionId : undefined;
      const implementation = discussionId === undefined ? undefined : store.implementations.findByDiscussion(discussionId);
      return implementation && isOver(store, implementation) ? this.#release(implementation) : [];
    });
  }

  async read({ discussionId, runId, path }: { discussionId: string; runId: string; path?: string }): Promise<ReviewResults["review.files"] | ReviewResults["review.file"]> {
    const turn = this.find(discussionId, runId);
    if (!turn || turn.state === "unavailable") return unknown;
    try {
      const viewed = this.#host.store.turns.viewed(runId);
      if (path === undefined) {
        const changes = await this.#files(turn);
        return {
          status: "loaded",
          changes: { ...changes, files: changes.files.map((file) => {
            const versions = viewed.get(file.path);
            return { ...file, viewed: versions === undefined ? "no" : versions.has(file.version) ? "yes" : "changed" };
          }) },
        };
      }
      const file = await this.#file(turn, path);
      return file ? { status: "loaded", file: { ...file, isViewed: viewed.get(path)?.has(file.version) === true } } : { status: "rejected", reason: "not-changed" };
    } catch (error) {
      if (error instanceof RepositoryError) return { status: "rejected", reason: error.reason };
      throw error;
    }
  }

  /** Resolves when every turn that is over was captured. */
  async settled(implementationId: string) {
    await this.#jobs.get(implementationId);
  }

  find(discussionId: string, runId: string) {
    const turn = this.#host.store.turns.find(runId);
    return turn?.discussionId === discussionId ? turn : undefined;
  }

  close() {
    this.#stop.abort();
  }

  /** After `close`. What was cut off is settled at the next start. */
  async settle() {
    await Promise.allSettled(this.#jobs.values());
  }

  // Reading

  async #files(turn: StoredTurn): Promise<Files> {
    const { startTree, endTree } = turn;
    if (startTree === null) return { ...comparedWith(turn), branch: null, files: [], omitted: 0 };
    if (endTree === null) {
      const { files, ...changes } = await (await this.#liveRepository(turn, startTree)).countedChanges();
      return { ...changes, ...comparedWith(turn), files: files.map((file) => ({ ...file, viewed: "no" })) };
    }
    const { added, removed } = turn;
    return { ...comparedWith(turn), branch: null, lines: { added, removed }, ...listTreeChanges(await this.#compare(turn, startTree, endTree)) };
  }

  async #compare(turn: StoredTurn, startTree: string, endTree: string) {
    if (this.#finished?.runId === turn.runId) return this.#finished.changes;
    const changes = await compareTrees(this.#folderOf(turn), startTree, endTree);
    this.#finished = { runId: turn.runId, changes };
    return changes;
  }

  async #file(turn: StoredTurn, path: string) {
    const { startTree, endTree } = turn;
    if (startTree === null) return undefined;
    const file = endTree === null ? await (await this.#liveRepository(turn, startTree)).file(path) : await readTreeChange(this.#folderOf(turn), await this.#compare(turn, startTree, endTree), path);
    return file && { ...file, head: null, base: startTree };
  }

  async #liveRepository(turn: StoredTurn, startTree: string) {
    const root = await this.#host.checkoutOf(turn.discussionId);
    if (this.#live?.runId !== turn.runId || this.#live.repository.root !== root) {
      this.#live = { runId: turn.runId, repository: new Repository(root, this.#stop.signal, comparedWith(turn, startTree).base, { isSnapshot: true }) };
    }
    return this.#live.repository;
  }

  // Capturing

  async #start({ runId, title }: NewTurn, implementationId: string, capture: () => Promise<string>) {
    const { store } = this.#host;
    if (!this.#canStart(runId)) return;
    const ref = `refs/octave/turns/${randomUUID()}`;
    this.#change(implementationId, () => store.turns.add({ runId, implementationId, ref, title }));
    await this.#capturing(runId, implementationId, async () => {
      const tree = await capture();
      await this.#pin(implementationId, `${ref}/start`, tree);
      return () => store.turns.setStart(runId, tree);
    });
  }

  /** Not when it was stopped before it began. */
  #canStart(runId: string) {
    const { store } = this.#host;
    return !this.#isClosed && !store.turns.find(runId) && isLive(store.findRun(runId)!.status);
  }

  async #finish(runId: string, isCutOff: boolean) {
    const { store, free } = this.#host;
    const turn = store.turns.find(runId);
    if (this.#isClosed || turn?.state !== "working") return;
    const { implementationId, startTree, ref } = turn;
    if (isCutOff) await Promise.race([free(implementationId), sleep(endLimit, undefined, { ref: false })]);
    await this.#capturing(runId, implementationId, async () => {
      const { path } = store.implementations.find(implementationId)!;
      if (startTree === null || path === null) throw new RepositoryError("failed");
      const tree = await captureTree(path, { since: startTree, signal: this.#stop.signal });
      await this.#pin(implementationId, `${ref}/end`, tree);
      await this.#host.captured({ runId, implementationId, checkout: path, tree });
      const folder = this.#folderOf(turn);
      const [files, lines] = await Promise.all([compareTrees(folder, startTree, tree), countLines(folder, startTree, tree)]);
      return () => store.turns.finish(runId, tree, { files: files.length, paths: files.flatMap(file => file.oldPath ? [file.oldPath, file.path] : [file.path]), ...lines });
    });
  }

  /** Runs `work`, and saves what it returns. A turn that cannot be captured says so, and holds up nothing else. */
  async #capturing(runId: string, implementationId: string, work: () => Promise<() => void>) {
    const { store, record } = this.#host;
    let save: () => void;
    try {
      save = await work();
    } catch (error) {
      if (this.#isClosed) return;
      record("turn.capture-failed", { implementationId, agentRunId: runId, reason: error instanceof RepositoryError ? error.reason : "unexpected" });
      save = () => store.turns.giveUp(runId);
    }
    if (!this.#isClosed) this.#change(implementationId, save);
  }

  #pin(implementationId: string, ref: string, tree: string) {
    return changeGit(this.#folder(implementationId), ["update-ref", ref, tree]);
  }

  // Releasing

  /** In the change that ends the work. Its refs follow. */
  #release({ id, discussionId }: StoredImplementation): WorkspaceChange[] {
    if (this.#host.store.turns.release(id) === 0) return [];
    queueMicrotask(() => this.#sweepSoon(id));
    return [{ type: "turns.changed", discussionId, turns: [] }];
  }

  #sweepSoon(implementationId: string) {
    void this.#enqueue(implementationId, async () => {
      const { store } = this.#host;
      if (this.#isClosed) return;
      const turns = store.turns.released().get(implementationId) ?? [];
      if (turns.length === 0) return;
      const folder = this.#folder(implementationId);
      const refs = (await git(folder, ["for-each-ref", "--format=%(refname)", ...turns.map(({ ref }) => ref)])).output.split("\n").filter((ref) => ref !== "");
      if (refs.length > 0) await changeGit(folder, ["update-ref", "--stdin"], { input: refs.map((ref) => `delete ${ref}\n`).join("") });
      if (!this.#isClosed) store.turns.remove(turns.map(({ runId }) => runId));
    });
  }

  // Around it

  #folderOf({ implementationId }: StoredTurn) {
    return this.#folder(implementationId);
  }

  /** Both share their objects and refs. The checkout goes away after a merge, and the person can move their own. */
  #folder(implementationId: string) {
    const { repositoryPath, path } = this.#host.store.implementations.find(implementationId)!;
    return path !== null && !existsSync(repositoryPath) ? path : repositoryPath;
  }

  #enqueue(implementationId: string, work: () => Promise<void>) {
    const before = this.#jobs.get(implementationId) ?? Promise.resolve();
    const job = before.then(work).catch(() => {
      // A release is tried again at the next start.
      if (!this.#isClosed) this.#host.record("turn.failed", { implementationId });
    }).finally(() => this.#jobs.get(implementationId) === job && this.#jobs.delete(implementationId));
    this.#jobs.set(implementationId, job);
    return job;
  }

  #change(implementationId: string, work: () => void) {
    const { store, change } = this.#host;
    change(() => {
      work();
      const { discussionId } = store.implementations.find(implementationId)!;
      return [{ type: "turns.changed", discussionId, turns: store.turns.of(discussionId) }];
    });
  }

  get #isClosed() {
    return this.#stop.signal.aborted;
  }
}

const unknown = { status: "rejected", reason: "unknown-turn" } as const;

/** Only for a person. No commit has this name. */
const comparedWith = ({ number }: StoredTurn, commit = "") => ({ head: null, base: { name: `the start of turn ${number}`, commit } });

/** Merged or closed. */
const isOver = (store: Store, { discussionId, completion }: StoredImplementation) => completion?.status === "merged" || store.findDiscussion(discussionId)?.closedAt !== null;


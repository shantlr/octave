import { isLive, type CancelResult, type Run } from "@octave/contracts";
import type { Survivor } from "./agent.ts";
import type { Record as RecordDiagnostic } from "./diagnostics.ts";
import { isStorageFailure, StartupError } from "./errors.ts";
import { pendingOf, type Link, type Steers } from "./steering.ts";
import type { RunRef, Store } from "./store.ts";

interface Host {
  store: Store;
  steers: Steers;
  record: RecordDiagnostic;
  cancelTimeout: number;
  /** Connects to an agent that outlived the last Octave. False when there is none. */
  restore: (runId: string) => boolean;
  /** See `AgentConnector.survivor`. */
  survivor: ((connectionId: string) => Survivor | undefined) | undefined;
  /** What a window sees of the run changed, and nothing that is saved. */
  changed: (runId: string) => void;
  stopping: (runId: string) => void;
  interrupt: (run: Run, reason: "app-stopped" | "missing-event") => void;
  timedOut: (run: Run) => void;
  /** Nothing of the discussion is under way any more. */
  closed: (discussionId: string) => void;
}

/** An agent that may still work, although Octave could not reconnect to it. Until it is over, its discussion and its checkout are taken. */
interface Unattached extends RunRef {
  since: string;
  survivor: Survivor | undefined;
  ended: Promise<void>;
}

/** One connection per discussion. It can span several runs while a message awaits a verdict. */
export class RunLinks {
  readonly #open = new Map<string, Link>();
  readonly #unattached = new Map<string, Unattached>();
  readonly #host: Host;
  #isClosed = false;

  constructor(host: Host) {
    this.#host = host;
  }

  /** Once after the start. Whatever goes wrong with one agent stays in its discussion, as long as the storage works. */
  recover(onStep: () => void) {
    const { store } = this.#host;
    const refs = store.liveRunRefs();
    // A run can be over while its agent still has to say what became of a message.
    for (const { runId } of store.pendingSteers()) {
      const ref = store.runRef(runId);
      if (ref && !refs.some(({ discussionId }) => discussionId === ref.discussionId)) refs.push(ref);
    }
    for (const ref of refs) {
      this.#reconnect(ref);
      onStep();
    }
  }

  #reconnect(ref: RunRef) {
    const { store, survivor: watch, record } = this.#host;
    // Only one can have the discussion, and it is there already.
    if (this.get(ref.discussionId) || this.#unattached.has(ref.discussionId)) return store.endUnreadableRun(ref.id);
    let isRestored: boolean;
    try {
      isRestored = this.#host.restore(ref.id);
    } catch (error) {
      this.#leave(ref.discussionId);
      if (isStorageFailure(error)) throw new StartupError("storage-unavailable", error);
      store.verifyAccess();
      record("recovery.unattached", { discussionId: ref.discussionId, agentRunId: ref.id, reason: error instanceof StartupError ? error.code : "unexpected" });
      let survivor: Survivor | undefined;
      try {
        survivor = watch?.(ref.connectionId);
        // Nobody was left to connect to.
        if (watch && !survivor) return this.#end(ref);
      } catch {
        // Nobody can tell. The next start tries again.
      }
      const over = Promise.withResolvers<void>();
      this.#unattached.set(ref.discussionId, { ...ref, since: new Date().toISOString(), survivor, ended: over.promise });
      void survivor?.ended.then((how) => {
        this.#settle(ref, how);
        over.resolve();
      });
      return;
    }
    if (!isRestored) this.#end(ref);
  }

  /** The agent that nobody could connect to is over. What it saved is read once more, because now nobody can be disturbed by that. */
  #settle(ref: RunRef, how: "finished" | "gone") {
    if (this.#isClosed) return;
    const { discussionId } = ref;
    this.#unattached.delete(discussionId);
    this.#host.record("recovery.settled", { discussionId, agentRunId: ref.id, reason: how });
    if (how === "finished") {
      try {
        if (this.#host.restore(ref.id)) return this.#host.changed(ref.id);
      } catch {
        this.#leave(discussionId);
      }
    }
    try {
      this.#end(ref);
    } catch {
      // The storage failed. The next start settles it.
      return;
    }
    this.#host.closed(discussionId);
  }

  /** There is no agent any more. */
  #end({ id, discussionId }: RunRef) {
    const { store, steers, interrupt, record } = this.#host;
    try {
      const run = store.findRun(id);
      if (run && isLive(run.status)) interrupt(run, "app-stopped");
      if (!this.get(discussionId)) steers.giveUp(discussionId);
    } catch (error) {
      if (isStorageFailure(error)) throw new StartupError("storage-unavailable", error);
      store.verifyAccess();
      store.endUnreadableRun(id);
      record("recovery.failed", { discussionId, agentRunId: id, reason: "run" });
    }
  }

  /** Takes back a connection that did not come about. An agent at its other end goes on. */
  #leave(discussionId: string) {
    const link = this.get(discussionId);
    if (!link) return;
    link.state = "closed";
    this.#open.delete(discussionId);
    clearTimeout(link.stopTimer);
    try {
      link.closeStudio?.("leave");
      if (link.connection?.detach) link.connection.detach();
      else link.connection?.close();
    } catch {
      this.#host.record("recovery.failed", { discussionId, agentRunId: link.runId, reason: "connection" });
    }
  }

  /** Why nobody else may work in this discussion, although there is no connection. */
  unattached(discussionId: string): Omit<Unattached, "survivor" | "connectionId"> | undefined {
    return this.#unattached.get(discussionId);
  }

  /** Resolves when the agent of this discussion is gone. Undefined when there is none. */
  runner(discussionId: string): Promise<void> | undefined {
    return this.get(discussionId)?.connection?.ended ?? this.#unattached.get(discussionId)?.ended;
  }

  track(link: Link) {
    this.#open.set(link.discussionId, link);
  }

  get(discussionId: string) {
    return this.#open.get(discussionId);
  }

  get isBusy() {
    return this.#open.size > 0 || this.#unattached.size > 0;
  }

  cancel(runId: string): CancelResult {
    const { store, stopping, cancelTimeout } = this.#host;
    const run = store.findRun(runId);
    if (!run) return { status: "rejected", reason: "unknown-run" };

    const unattached = this.#unattached.get(run.discussionId);
    if (unattached?.id === runId) {
      if (!unattached.survivor?.cancel()) return { status: "rejected", reason: "unreachable" };
      // Without a time limit, because only its end frees the checkout.
      if (isLive(run.status) && run.status !== "stopping") stopping(runId);
      return { status: "accepted" };
    }

    // Stop follows a follow-up on the same connection, never a later connection.
    const link = this.get(run.discussionId);
    const current = link?.id === run.connectionId ? store.findRun(link.runId) : undefined;
    if (!link?.connection || !current) return { status: "rejected", reason: "already-finished" };
    if (link.isStopped) return { status: "accepted" };

    // A detached runner can retry even if this core dies during the workspace commit.
    // Its cancellation only writes the durable stop flag. Local agents can answer synchronously.
    const independent = !!link.connection.detach;
    if (independent) link.connection.cancel();
    if (link.connection.waitsForRemoteStop) link.remoteStopping = true;
    else link.stopTimer = setTimeout(() => this.#timeout(link), cancelTimeout);
    if (isLive(current.status)) stopping(current.id);
    if (!independent) link.connection.cancel();
    return { status: "accepted" };
  }

  #timeout(link: Link) {
    const latest = this.#host.store.findRun(link.runId)!;
    if (isLive(latest.status)) this.#host.timedOut(latest);
    else this.close(link);
  }

  /** A verdict can itself start another run or close the connection. */
  afterVerdict(link: Link, missingEvent: boolean) {
    if (link.state !== "open") return;
    const current = this.#host.store.findRun(link.runId)!;
    if (!isLive(current.status)) this.closeIfSettled(link);
    else if (missingEvent) this.#host.interrupt(current, "missing-event");
  }

  closeIfSettled(link: Link) {
    if (pendingOf(link).length === 0) this.close(link);
  }

  close(link: Link) {
    if (link.state !== "open") return;
    // close() may synchronously deliver final text and steering verdicts.
    link.state = "closing";
    link.closeStudio?.();
    clearTimeout(link.stopTimer);
    link.connection?.close();
    link.state = "closed";
    this.#open.delete(link.discussionId);
    this.#host.steers.giveUp(link.discussionId);
    this.#host.closed(link.discussionId);
  }

  closeAll() {
    this.#isClosed = true;
    for (const { survivor } of this.#unattached.values()) survivor?.close();
    for (const link of [...this.#open.values()]) {
      if (!link.connection?.detach) this.close(link);
      else {
        clearTimeout(link.stopTimer);
        link.closeStudio?.();
        link.connection.detach();
        link.state = "closed";
      }
    }
  }

  /** For a start that failed. Saves nothing, and every agent that can goes on. */
  abandon() {
    this.#isClosed = true;
    for (const { survivor } of this.#unattached.values()) survivor?.close();
    for (const discussionId of [...this.#open.keys()]) this.#leave(discussionId);
  }
}

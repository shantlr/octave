import { isLive, type CancelResult, type Run } from "@octave/contracts";
import { pendingOf, type Link, type Steers } from "./steering.ts";
import type { Store } from "./store.ts";

interface Host {
  store: Store;
  steers: Steers;
  cancelTimeout: number;
  stopping: (runId: string) => void;
  interrupt: (run: Run, reason: "app-stopped" | "missing-event") => void;
  timedOut: (run: Run) => void;
}

/** One connection per discussion. It can span several runs while a message awaits a verdict. */
export class RunLinks {
  readonly #open = new Map<string, Link>();
  readonly #host: Host;

  constructor(host: Host) {
    this.#host = host;
  }

  /** A restart cannot prove what reached the agent. Never resend automatically. */
  recover() {
    const { store, interrupt, steers } = this.#host;
    for (const run of store.liveRuns()) interrupt(run, "app-stopped");
    steers.giveUp();
  }

  track(link: Link) {
    this.#open.set(link.discussionId, link);
  }

  get(discussionId: string) {
    return this.#open.get(discussionId);
  }

  get isBusy() {
    return this.#open.size > 0;
  }

  cancel(runId: string): CancelResult {
    const { store, stopping, cancelTimeout } = this.#host;
    const run = store.findRun(runId);
    if (!run) return { status: "rejected", reason: "unknown-run" };

    // Stop follows a follow-up on the same connection, never a later connection.
    const link = this.get(run.discussionId);
    const current = link?.id === run.connectionId ? store.findRun(link.runId) : undefined;
    if (!link?.connection || !current) return { status: "rejected", reason: "already-finished" };
    if (link.isStopped) return { status: "accepted" };

    link.stopTimer = setTimeout(() => this.#timeout(link), cancelTimeout);
    if (isLive(current.status)) stopping(current.id);
    link.connection.cancel();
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
  }

  closeAll() {
    for (const link of [...this.#open.values()]) this.close(link);
  }
}

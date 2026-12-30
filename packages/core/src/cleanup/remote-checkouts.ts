import type { Record as RecordDiagnostic } from "../diagnostics.ts";
import type { DiscardAnswer, DiscardRequest, RunnerPlace } from "../runners/command.ts";
import type { DiscussionRunners, RemoteCheckout } from "../runners/discussions.ts";
import type { Store } from "../store.ts";
import type { DroppedImplementations } from "./dropped-implementations.ts";

interface Host {
  store: Store;
  record: RecordDiagnostic;
  runners: DiscussionRunners;
  dropped: DroppedImplementations;
  /** An agent works in this discussion, or may still have to. */
  isBusy: (discussionId: string) => boolean;
  /** Merged work whose runner could not be reached. Resolves to whether the runner answered. */
  merged: { waiting: () => string[]; retry: (implementationId: string) => Promise<boolean> };
  /** Opens the folder of a closed discussion again, and takes over what `collect` brings. Returns what `collect` returns. */
  bringHome: <Result>(discussionId: string, collect: (workspace: string) => Promise<Result>) => Promise<Result>;
}

/** Resolves to `false` when the runner did not answer, so nothing else is asked of it now. */
type Job = () => Promise<boolean>;

const patience = 5 * 60_000;

/**
 * Deletes the checkouts on runners that nobody needs any more. Each runner has its own queue, and one that cannot be reached is asked
 * again later, so neither the Mac nor another runner waits for it. The worker looks at every checkout once more before it deletes it.
 */
export class RemoteCheckouts {
  readonly #host: Host;
  #running: Promise<number> | undefined;
  #timer: NodeJS.Timeout | undefined;
  #isClosed = false;

  constructor(host: Host) {
    this.#host = host;
  }

  close() {
    this.#isClosed = true;
    clearTimeout(this.#timer);
  }

  /** Dropped implementations on runners that a cleanup would work on now. */
  count(now: number) {
    return this.#host.store.launches.checkouts().filter((checkout) => checkout.isImplementation && this.#isDue(checkout, now)).length;
  }

  /** Resolves to how many dropped implementations are gone. One at a time, like the cleanup on the Mac. */
  run(now = Date.now()) {
    this.#running ??= this.#runOnce(now).finally(() => (this.#running = undefined));
    return this.#running;
  }

  async #runOnce(now: number) {
    if (this.#isClosed) return 0;
    const { store, merged } = this.#host;
    let deleted = 0;
    // A disk that is not mounted only holds up what is on it.
    const queues = new Map<string, Job[]>();
    const add = ({ runner, storage }: RunnerPlace, job: Job) => {
      const key = JSON.stringify([runner, storage]);
      queues.set(key, [...(queues.get(key) ?? []), job]);
    };
    for (const id of merged.waiting()) {
      const place = store.launches.implementation(store.implementations.find(id)!.discussionId);
      if (place) add(place, () => merged.retry(id));
    }
    for (const checkout of store.launches.checkouts()) {
      if (!this.#isDue(checkout, now)) continue;
      add(checkout, async () => {
        const answer = await this.#remove(checkout, now);
        if (answer === true && checkout.isImplementation) deleted++;
        return answer !== "unreachable";
      });
    }
    const answers = await Promise.all([...queues.values()].map((jobs) => this.#work(jobs)));
    if (answers.includes(false)) this.tryLater();
    return deleted;
  }

  /** After a runner did not answer. */
  tryLater() {
    if (this.#isClosed) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.run().catch(() => this.#isClosed || this.#host.record("cleanup.failed")), this.#host.runners.retryMs ?? patience).unref();
  }

  async #work(jobs: Job[]) {
    for (const job of jobs) {
      if (this.#isClosed) return true;
      if (!(await job())) return false;
    }
    return true;
  }

  async #remove(checkout: RemoteCheckout, now: number): Promise<DiscardAnswer | "unreachable"> {
    const { discussionId, session, isImplementation } = checkout;
    const { runners, store, record, dropped, bringHome } = this.#host;
    const { launches } = store;
    // Asked again right before each request, because the person can come back meanwhile.
    const isWanted = () => !this.#isClosed && this.#isDue(checkout, now);
    let answer: DiscardAnswer | "unreachable" = false;
    try {
      const client = await runners.resolve(checkout);
      const { discard } = client;
      if (!discard || !isWanted()) return false;
      const ask = async (request: DiscardRequest) => {
        launches.beginRemoval(session);
        return discard.call(client, session, request);
      };
      if (isImplementation) answer = await ask({ kind: "dropped" });
      else {
        answer = await ask({ kind: "brainstorm", expected: launches.sharedFiles(session) });
        if (answer === "changed" && isWanted()) {
          // The last turn was cut off before its files came here.
          launches.endRemoval(session, false);
          const expected = await bringHome(discussionId, (workspace) => launches.collect(checkout, client, workspace, isWanted)).catch(() => undefined);
          if (expected && isWanted()) answer = await ask({ kind: "brainstorm", expected });
        }
      }
    } catch {
      answer = "unreachable";
    }
    if (this.#isClosed) return answer;
    // Without an answer it stays unsure, and the next request finds out.
    if (answer !== "unreachable" && answer !== "removal-running" && answer !== "removal-failed") launches.endRemoval(session, answer === true);
    if (answer === true) {
      record(isImplementation ? "dropped.deleted" : "remote.deleted", { discussionId });
      if (isImplementation) dropped.tell(store.implementations.findByDiscussion(discussionId)!.id);
    } else record(isImplementation ? "dropped.delete-failed" : "remote.delete-failed", { discussionId, reason: answer === false ? "in-use" : answer });
    return answer;
  }

  #isDue({ discussionId, isImplementation }: RemoteCheckout, now: number) {
    const { store, dropped, isBusy } = this.#host;
    if (isBusy(discussionId)) return false;
    if (isImplementation) {
      const implementation = store.implementations.findByDiscussion(discussionId);
      return implementation !== undefined && dropped.isDue(implementation, now);
    }
    const discussion = store.findDiscussion(discussionId);
    return discussion !== undefined && store.cleanup.due("discussions", now)(discussion.homeProjectId, discussion.closedAt);
  }
}

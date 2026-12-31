import type { AgentRunner, RunnerPlace } from "./command.ts";
import type { DiscussionLaunches, DiscussionRunners } from "./discussions.ts";
import { agentHost, tidyPrograms } from "./remote-run.ts";

interface Host {
  launches: DiscussionLaunches;
  runners: DiscussionRunners;
  /** Somebody still follows this connection, or will. */
  isFollowed: (discussionId: string, connection: string) => boolean;
}

const patience = 5 * 60_000;
/** An agent that has to stop first gets some seconds for that. */
const longest = 60_000;

/**
 * Removes the journals of runs that are over, when that was not possible right at their end. An agent that still works although
 * Octave gave its run up is stopped with that.
 */
export class EndedRuns {
  readonly #host: Host;
  #running: Promise<void> | undefined;
  #timer: NodeJS.Timeout | undefined;
  #isClosed = false;

  constructor(host: Host) {
    this.#host = host;
  }

  close() {
    this.#isClosed = true;
    clearTimeout(this.#timer);
  }

  run() {
    this.#running ??= this.#runOnce().finally(() => (this.#running = undefined));
    return this.#running;
  }

  /** Several can end together. */
  soon(delay = 1000) {
    if (this.#isClosed) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.run().catch(() => this.soon(patience)), delay).unref();
  }

  async #runOnce() {
    const { launches, runners, isFollowed } = this.#host;
    const queues = Map.groupBy(launches.ended().filter(({ discussionId, connection }) => !isFollowed(discussionId, connection)), ({ runner, storage }) => JSON.stringify([runner, storage]));
    const answers = await Promise.all([...queues.values()].map(async (runs) => {
      for (const { connection, ...place } of runs) {
        if (this.#isClosed) return true;
        if (!(await this.#remove(connection, place).catch(() => false))) return false;
        if (!this.#isClosed) launches.markCleaned(connection);
      }
      await tidyPrograms(runners, runs[0]!);
      return true;
    }));
    if (answers.includes(false)) this.soon(runners.retryMs ?? patience);
  }

  async #remove(id: string, place: RunnerPlace) {
    const host = await agentHost(this.#host.runners, place);
    // After this, one that did not begin never does.
    if ((await host.cancelRun(id)) !== "started") return true;
    return closeRun(host, id);
  }
}

/** Resolves to whether nothing of the run is left. */
function closeRun(host: AgentRunner, id: string) {
  return new Promise<boolean>((resolve) => {
    const end = (isRemoved: boolean) => {
      clearTimeout(timer);
      stream.close();
      resolve(isRemoved);
    };
    const timer = setTimeout(() => end(false), longest);
    const stream = host.follow(id, (message) => message.type === "removed" && end(true), () => end(false));
    stream.send({ type: "close" });
  });
}

import type { AgentRunner, RunnerPlace } from "./command.ts";
import type { DiscussionLaunches, DiscussionRunners } from "./discussions.ts";
import { agentHost } from "./remote-run.ts";

interface Host {
  launches: DiscussionLaunches;
  runners: DiscussionRunners;
  /** Somebody still follows this connection, or will. */
  isFollowed: (discussionId: string, connection: string) => boolean;
}

const patience = 5 * 60_000;
/** For what only the person or an agent can end: an hour instead of five minutes. */
const rarely = 12;
/** An agent that has to stop first gets some seconds for that. */
const longest = 60_000;

/**
 * Removes what runs leave on a runner: their journals, when that was not possible right at their end, and then the programs that no
 * agent works with any more. An agent that still works although Octave gave its run up is stopped with that. Whatever could not be
 * done is tried again, so nobody has to come back for it.
 */
export class EndedRuns {
  readonly #host: Host;
  readonly #retryMs: number;
  /** Runners that can have old programs. */
  readonly #untidy = new Set<string>();
  #running: Promise<void> | undefined;
  #timer: NodeJS.Timeout | undefined;
  #due = Infinity;
  #isClosed = false;

  constructor(host: Host) {
    this.#host = host;
    this.#retryMs = host.runners.retryMs ?? patience;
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
  soon(runner?: string) {
    if (runner !== undefined) this.#untidy.add(runner);
    this.#within(1000);
  }

  /** Each run does everything, so only the earliest counts. */
  #within(delay: number) {
    const due = Date.now() + delay;
    if (this.#isClosed || this.#due <= due) return;
    clearTimeout(this.#timer);
    this.#due = due;
    this.#timer = setTimeout(() => {
      this.#due = Infinity;
      // One that is under way may have looked already.
      void (this.#running ?? Promise.resolve()).catch(() => {}).then(() => (this.#isClosed ? undefined : this.run())).catch(() => this.#within(this.#retryMs));
    }, delay).unref();
  }

  async #runOnce() {
    const { launches, isFollowed } = this.#host;
    const runs = Map.groupBy(launches.ended().filter(({ discussionId, connection }) => !isFollowed(discussionId, connection)), ({ runner }) => runner);
    const untidy = new Set([...this.#untidy, ...runs.keys()]);
    this.#untidy.clear();
    await Promise.all([...untidy].map(async (runner) => {
      // A disk that is not mounted only holds up what is on it.
      const queues = Map.groupBy(runs.get(runner) ?? [], ({ storage }) => storage);
      const isClean = (await Promise.all([...queues.values()].map((queue) => this.#removeAll(queue)))).every(Boolean);
      if (this.#isClosed) return;
      if (!isClean) this.#within(this.#retryMs);
      await this.#tidy(runner);
    }));
  }

  /** Resolves to whether nothing is left. */
  async #removeAll(runs: (RunnerPlace & { connection: string })[]) {
    let isClean = true;
    for (const { connection, ...place } of runs) {
      if (this.#isClosed) return true;
      const answer = await this.#remove(connection, place);
      if (answer === "removed" && !this.#isClosed) this.#host.launches.markCleaned(connection);
      else isClean = false;
      if (answer === "unreachable") return false;
    }
    return isClean;
  }

  async #remove(id: string, place: RunnerPlace) {
    let host: Awaited<ReturnType<typeof agentHost>> | undefined;
    try {
      host = await agentHost(this.#host.runners, place);
      // After this, one that did not begin never does.
      if ((await host.cancelRun(id)) !== "started") return "removed";
      return (await closeRun(host, id)) ? "removed" : "failed";
    } catch {
      // Something can be wrong with this one alone, and then the others still go.
      return (await host?.runState(id).then(() => "failed" as const, () => undefined)) ?? "unreachable";
    }
  }

  async #tidy(runner: string) {
    try {
      // The folder of the runner itself is always there, whatever happened to the one of a session.
      const left = await (await agentHost(this.#host.runners, { runner, session: "", storage: null })).tidy?.();
      // These go when the next agent starts.
      const reasons = left?.filter((reason) => reason !== "next-start") ?? [];
      if (this.#isClosed || !reasons.length) return;
      this.#untidy.add(runner);
      this.#within(reasons.some((reason) => reason === "busy" || reason === "soon") ? this.#retryMs : this.#retryMs * rarely);
    } catch {
      this.#untidy.add(runner);
      this.#within(this.#retryMs);
    }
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

import type { Archives } from "../archives.ts";
import type { DroppedImplementations } from "./dropped-implementations.ts";
import type { MergedBranches } from "./merged-branches.ts";
import type { RemoteCheckouts } from "./remote-checkouts.ts";

const hour = 3_600_000;
/** How long "Clean up now" waits for runners. They go on in the background. */
const runnerWait = 15_000;

interface Host {
  snapshots?: (now: number, idle: () => boolean) => Promise<void>;
  archives: Archives;
  branches: MergedBranches;
  dropped: DroppedImplementations;
  /** Runs beside the rest, because a runner can take long or be away. */
  remote?: RemoteCheckouts | undefined;
  /** No agent works on this Mac or elsewhere. */
  isIdle: () => boolean;
  failed: () => void;
}

/** How much went with one cleanup. */
interface Deleted {
  branches: number;
  dropped: number;
}

/** Tidies up in the background, shortly after the start and then at intervals, and only while no agent works. */
export class Cleanup {
  readonly #host: Host;
  #startup: NodeJS.Timeout | undefined;
  #timer: NodeJS.Timeout | undefined;
  #running: Promise<Deleted> | undefined;
  #isClosed = false;

  constructor(host: Host) {
    this.#host = host;
  }

  start() {
    const run = () => void this.run().catch(() => this.#isClosed || this.#host.failed());
    this.#startup = setTimeout(run, 30_000).unref();
    this.#timer = setInterval(run, 6 * hour).unref();
  }

  close() {
    this.#isClosed = true;
    clearTimeout(this.#startup);
    clearInterval(this.#timer);
    this.#host.archives.close();
    this.#host.remote?.close();
  }

  /** After `close`: Git is not stopped in the middle. */
  async settle() {
    await this.#running?.catch(() => {});
  }

  /** Something on a runner is due that could not be reached. */
  runnerAway() {
    this.#host.remote?.tryLater();
  }

  async usage(database: string) {
    const { archives, branches, dropped, remote } = this.#host;
    const [folders, count] = await Promise.all([archives.usage(database), branches.count(Date.now())]);
    return { ...folders, branches: count, dropped: dropped.count(Date.now()) + (remote?.count(Date.now()) ?? 0) };
  }

  /** One at a time, so whoever asks meanwhile gets the result of the one at work. */
  run() {
    this.#running ??= this.#runOnce().finally(() => {
      this.#running = undefined;
      void this.#host.remote?.run().catch(() => this.#isClosed || this.#host.failed());
    });
    return this.#running;
  }

  /** The same for a person who waits for it, with what runners get done in a moment. */
  async runNow() {
    const deleted = await this.run();
    const elsewhere = await Promise.race([this.#host.remote?.run(), new Promise<undefined>((resolve) => setTimeout(resolve, runnerWait, undefined).unref())]);
    return { ...deleted, dropped: deleted.dropped + (elsewhere ?? 0) };
  }

  async #runOnce(): Promise<Deleted> {
    const { archives, branches, dropped, isIdle } = this.#host;
    const mayGoOn = () => !this.#isClosed && isIdle();
    const deleted = { branches: 0, dropped: 0 };
    if (!mayGoOn()) return deleted;
    await archives.run();
    if (mayGoOn()) await this.#host.snapshots?.(Date.now(), mayGoOn);
    if (mayGoOn()) deleted.branches = await branches.clean(Date.now(), mayGoOn);
    if (mayGoOn()) deleted.dropped = await dropped.clean(Date.now(), mayGoOn);
    return deleted;
  }
}

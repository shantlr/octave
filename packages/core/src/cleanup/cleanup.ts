import type { Archives } from "../archives.ts";
import type { MergedBranches } from "./merged-branches.ts";

const hour = 3_600_000;

interface Host {
  archives: Archives;
  branches: MergedBranches;
  /** No agent works. */
  isIdle: () => boolean;
  failed: () => void;
}

/** Tidies up in the background, shortly after the start and then at intervals, and only while no agent works. */
export class Cleanup {
  readonly #host: Host;
  readonly #startup: NodeJS.Timeout;
  readonly #timer: NodeJS.Timeout;
  #running: Promise<number> | undefined;
  #isClosed = false;

  constructor(host: Host) {
    this.#host = host;
    const run = () => void this.run().catch(() => this.#isClosed || host.failed());
    this.#startup = setTimeout(run, 30_000).unref();
    this.#timer = setInterval(run, 6 * hour).unref();
  }

  close() {
    this.#isClosed = true;
    clearTimeout(this.#startup);
    clearInterval(this.#timer);
    this.#host.archives.close();
  }

  /** After `close`: Git is not stopped in the middle. */
  async settle() {
    await this.#running?.catch(() => {});
  }

  async usage(database: string) {
    const { archives, branches } = this.#host;
    const [folders, count] = await Promise.all([archives.usage(database), branches.count(Date.now())]);
    return { ...folders, branches: count };
  }

  /** Returns how many branches it deleted. One at a time, so whoever asks meanwhile gets the result of the one at work. */
  run() {
    this.#running ??= this.#runOnce().finally(() => (this.#running = undefined));
    return this.#running;
  }

  async #runOnce() {
    const { archives, branches, isIdle } = this.#host;
    const mayGoOn = () => !this.#isClosed && isIdle();
    if (!mayGoOn()) return 0;
    await archives.run();
    return mayGoOn() ? branches.clean(Date.now(), mayGoOn) : 0;
  }
}

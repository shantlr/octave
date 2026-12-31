import { watch, type FSWatcher } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

/** An agent that writes a lot is read in pieces and not letter by letter. */
const groupTime = 5;
/** SQLite writes a change and waits for the disk before others can read it, so the first look can be too early. */
const againTimes = [5, 10, 20, 40];
/** Without a word from the system. */
const lookEvery = 40;
/** Some file systems say nothing about changes. */
const longestWait = 250;

/** Tells a loop that reads the journal of one run on a runner when there is something new. Each loop has its own. */
export class JournalWatch {
  #watcher: FSWatcher | undefined;
  #hasChanged = false;
  /** Looks since the last change. */
  #looks = againTimes.length;
  #resolve: (() => void) | undefined;

  constructor(file: string) {
    try {
      this.#watcher = watch(dirname(file), () => this.wake()).on("error", () => this.close());
    } catch {
      // The system allows only so many. Then the loop looks more often.
    }
  }

  /** For a change that is not in the journal. */
  wake() {
    this.#hasChanged = true;
    this.#resolve?.();
  }

  /** Resolves soon after a change, also one since the last look, and at the latest after this time. */
  async changed(longest = this.#watcher ? longestWait : lookEvery) {
    const limit = Math.min(longest, againTimes[this.#looks++] ?? longest);
    if (!this.#hasChanged) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, limit);
        this.#resolve = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.#resolve = undefined;
    }
    if (!this.#hasChanged) return;
    await wait(groupTime);
    this.#looks = 0;
    this.#hasChanged = false;
  }

  close() {
    this.#watcher?.close();
    this.#watcher = undefined;
  }
}

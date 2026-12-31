import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { leaseHeld, type Journal, type State } from "./journal.ts";

const checkEvery = 1000;
/** A supervisor that has just started may not hold its lease yet. */
const startTime = 3000;
const maxLaunches = 3;

/** Starts the supervisor of one run, and replaces one that is gone. The run goes on without whoever does this. */
export class Keeper {
  readonly #journal: Journal;
  readonly #file: string;
  readonly #entry: string;
  #launches = 0;
  #lastLaunch = 0;
  #lastCheck = Date.now();
  readonly processId: number | undefined;

  /** `entry` is the program that runs `supervise`. */
  constructor(journal: Journal, file: string, entry: string) {
    this.#journal = journal;
    this.#file = file;
    this.#entry = entry;
    const { done, supervisor } = journal.state();
    this.processId = done || leaseHeld(`${file}.lease`) ? supervisor : this.#launch();
  }

  #launch() {
    this.#launches++;
    this.#lastLaunch = Date.now();
    const child = spawn(process.execPath, [this.#entry, "supervise", this.#file], {
      detached: true, stdio: "ignore", cwd: dirname(this.#file), env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    });
    child.on("error", () => {});
    child.unref();
    return child.pid;
  }

  /** Returns false when nobody works on the run any more, and nobody will. */
  check({ done }: State) {
    if (done || Date.now() - this.#lastCheck <= checkEvery || Date.now() - this.#lastLaunch <= startTime) return true;
    this.#lastCheck = Date.now();
    if (leaseHeld(`${this.#file}.lease`)) return true;
    if (this.#launches < maxLaunches) this.#launch();
    else if (!leaseHeld(`${this.#file}.worker`)) return this.#journal.state().done === 1;
    return true;
  }
}

/** Whether the supervisor and its worker are gone. */
export const isLeft = (file: string) => !leaseHeld(`${file}.lease`) && !leaseHeld(`${file}.worker`);

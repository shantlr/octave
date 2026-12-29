import { sampleProcesses } from "./process-details.ts";
import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

export interface ProcessEntry {
  stats?: string;
  pid: number;
  parent: number;
  group: number;
  /** An ID can be given again. Together with this, it names one process. */
  startedAt: string;
}

/** Undefined when the list cannot be read. */
function listProcesses(details: boolean): Promise<ProcessEntry[] | undefined> {
  return new Promise((done) => {
    const fields = "pid=,ppid=,pgid=,stat=,lstart=" + (details ? ",etime=,pcpu=,rss=,comm=" : "");
    execFile("/bin/ps", ["-axww", "-o", fields], { env: { LC_ALL: "C" }, maxBuffer: 16 * 1024 * 1024, timeout: 5000 }, (error, output) => {
      if (error) return done(undefined);
      const entries = output.split("\n").flatMap((line) => {
        const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)(?:\s+(.*))?\s*$/.exec(line);
        // One that ended and that nobody asked about any more does nothing.
        return match && !match[4]!.startsWith("Z") ? [{ pid: Number(match[1]), parent: Number(match[2]), group: Number(match[3]), startedAt: match[5]!, ...(match[6] && { stats: match[6] }) }] : [];
      });
      done(entries.some(entry => entry.pid === process.pid) ? entries : undefined);
    });
  });
}

/**
 * A program and everything it started, as far as that can be seen. Ending its process group is not always enough, because a
 * server that it started can have left the group. Programs of the person in the same folder, such as a terminal, do not count.
 */
export class OwnedProcesses {
  readonly #known = new Map<number, string>();
  readonly #root: number;
  readonly #timer: NodeJS.Timeout;
  #isRootSeen = false;

  constructor(root: number, interval = 2000) {
    this.#root = root;
    this.#timer = setInterval(() => void this.alive(), interval);
    // Looking must not keep a program alive that is otherwise done.
    this.#timer.unref();
    void this.alive();
  }

  /** Looks again. Undefined when nobody can tell. */
  async alive(): Promise<number[] | undefined> {
    return (await this.#snapshot(false))?.map(({ pid }) => pid);
  }

  async #snapshot(details: boolean) {
    const entries = await listProcesses(details);
    if (!entries) return undefined;
    const isKnown = ({ pid, startedAt }: ProcessEntry) => this.#known.get(pid) === startedAt;
    const root = this.#isRootSeen ? undefined : entries.find(({ pid }) => pid === this.#root);
    if (root) {
      this.#known.set(root.pid, root.startedAt);
      this.#isRootSeen = true;
    }
    const byId = new Map(entries.map((entry) => [entry.pid, entry]));
    // A child can come before its parent in the list, so it is read until nothing new is found.
    for (let isGrowing = true; isGrowing; ) {
      isGrowing = false;
      for (const entry of entries) {
        if (isKnown(entry)) continue;
        const parent = byId.get(entry.parent);
        const leader = byId.get(entry.group);
        // Its parent can be gone. Then its group still tells where it came from, while a member of that group is known.
        const isOwned = (parent && isKnown(parent)) || (leader && isKnown(leader)) || entry.group === this.#root;
        if (!isOwned) continue;
        this.#known.set(entry.pid, entry.startedAt);
        isGrowing = true;
      }
    }
    const alive = entries.filter(isKnown);
    // Whatever is gone cannot come back.
    for (const pid of this.#known.keys()) if (!alive.some(entry => entry.pid === pid)) this.#known.delete(pid);
    return alive;
  }

  async details() {
    const entries = await this.#snapshot(true);
    return entries ? sampleProcesses(entries) : null;
  }

  /** Waits for the last ones to go. Returns how many are left. When nobody can tell, one of them could be. */
  async settle(time: number) {
    const end = Date.now() + time;
    for (;;) {
      const left = (await this.alive())?.length ?? 1;
      if (left === 0 || Date.now() >= end) return left;
      await sleep(100);
    }
  }

  /** Only what it knows to be its own. */
  async end() {
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      for (const pid of (await this.alive()) ?? []) {
        try {
          process.kill(pid, signal);
        } catch {
          // Gone in the meantime.
        }
      }
      if ((await this.settle(2000)) === 0) return;
    }
  }

  stopLooking() {
    clearInterval(this.#timer);
  }
}

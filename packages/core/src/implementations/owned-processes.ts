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

type Scan = { entries?: ProcessEntry[]; commands?: string };
const timeout = 5000;

function parse(output: string, details: boolean) {
  const entries: ProcessEntry[] = [];
  const seen = new Set<number>();
  if (!output.endsWith("\n")) return undefined;
  for (const line of output.trimEnd().split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})(?:\s+(.*))?$/.exec(line);
    if (!match || (details && !/^\S+\s+\S+\s+\S+/.test(match[6] ?? ""))) return undefined;
    const pid = Number(match[1]);
    if (seen.has(pid)) return undefined;
    seen.add(pid);
    if (!match[4]!.startsWith("Z")) {
      entries.push({ pid, parent: Number(match[2]), group: Number(match[3]), startedAt: match[5]!, ...(match[6] && { stats: match[6] }) });
    }
  }
  return entries.some(entry => entry.pid === process.pid) ? entries : undefined;
}

/**
 * A program and everything it started, as far as that can be seen. Ending its process group is not always enough, because a
 * server that it started can have left the group. Programs of the person in the same folder, such as a terminal, do not count.
 */
export class OwnedProcesses {
  readonly #known = new Map<number, string>();
  readonly #root: number;
  readonly #interval: number;
  #timer?: NodeJS.Timeout;
  #stopped = false;
  #delay: number;
  #active: { kind: string; result: Promise<Scan | undefined> } | undefined;
  #first = true;

  constructor(root: number, interval = 2000) {
    this.#root = root;
    this.#interval = this.#delay = interval;
    this.#start("basic");
  }

  #schedule() {
    if (this.#stopped) return;
    this.#timer = setTimeout(() => this.#start("basic"), this.#delay);
    this.#timer.unref();
  }

  // A deadline ends the wait, but only close releases the slot. Even a killed
  // ps can remain in the kernel while the machine is under pressure.
  #start(kind: string) {
    clearTimeout(this.#timer);
    const details = kind === "details";
    const listing = details || kind === "basic";
    const fields = "pid=,ppid=,pgid=,stat=,lstart=" + (details ? ",etime=,pcpu=,rss=,comm=" : "");
    const args = listing ? ["-axww", "-o", fields] : ["-ww", "-p", kind, "-o", "pid=,lstart=,args="];
    const { promise, resolve } = Promise.withResolvers<Scan | undefined>();
    let expired = false;
    let stdout: string | undefined;
    let child;
    try {
      child = execFile("/bin/ps", args, { env: { LC_ALL: "C" }, maxBuffer: 16 * 1024 * 1024 }, (error, output) => {
        if (!error) stdout = output;
      });
    } catch {
      // A refused spawn can throw before a child exists.
      resolve(this.#complete(kind, undefined));
      return promise;
    }
    const timer = setTimeout(() => {
      expired = true;
      resolve(undefined);
      child.kill("SIGKILL");
    }, timeout);
    this.#active = { kind, result: promise };
    child.once("close", () => {
      clearTimeout(timer);
      this.#active = undefined;
      resolve(this.#complete(kind, expired ? undefined : stdout));
    });
    timer.unref();
    child.unref();
    for (const pipe of [child.stdin, child.stdout, child.stderr]) {
      if (pipe && "unref" in pipe && typeof pipe.unref === "function") pipe.unref();
    }
    return promise;
  }

  #complete(kind: string, stdout: string | undefined): Scan | undefined {
    if (kind !== "basic" && kind !== "details") {
      this.#schedule();
      return { commands: stdout ?? "" };
    }
    const entries = stdout && parse(stdout, kind === "details");
    this.#delay = entries ? this.#interval : Math.min(this.#delay * 2, Math.max(30000, this.#interval));
    this.#schedule();
    return entries ? { entries: this.#owned(entries) } : undefined;
  }

  // A number list requests commands for those shells. Keep these smaller ps
  // calls in the same slot as process listings.
  async #scan(kind: string, fresh = false, budget = timeout): Promise<Scan | undefined> {
    const { promise: expired, resolve } = Promise.withResolvers<undefined>();
    // Only explicit requests hold the event loop open, including while they
    // wait for a background scan to finish.
    const deadline = setTimeout(() => resolve(undefined), budget);
    try {
      while (this.#active) {
        const active = this.#active;
        const previous = await Promise.race([active.result, expired]);
        if (!previous) return undefined;
        if (!fresh && (kind === active.kind || (kind === "basic" && previous.entries))) return previous;
        // A listing begun after this request is fresh enough for cleanup.
        fresh = false;
      }
      return await Promise.race([this.#start(kind), expired]);
    } finally {
      clearTimeout(deadline);
    }
  }

  async alive(fresh = false, budget = timeout): Promise<number[] | undefined> {
    return (await this.#scan("basic", fresh, budget))?.entries?.map(({ pid }) => pid);
  }

  #owned(entries: ProcessEntry[]) {
    const isKnown = ({ pid, startedAt }: ProcessEntry) => this.#known.get(pid) === startedAt;
    const root = entries.find(({ pid }) => pid === this.#root);
    if (this.#first && root) this.#known.set(root.pid, root.startedAt);
    // Once the original group disappears its number can belong to a different run.
    const trustGroup = this.#first || (root ? isKnown(root) :
      this.#known.has(this.#root) || entries.some(entry => entry.group === this.#root && isKnown(entry)));
    this.#first = false;
    const byId = new Map(entries.map((entry) => [entry.pid, entry]));
    // A child can come before its parent in the list, so it is read until nothing new is found.
    for (let isGrowing = true; isGrowing; ) {
      isGrowing = false;
      for (const entry of entries) {
        if (entry.pid === this.#root || isKnown(entry)) continue;
        const parent = byId.get(entry.parent);
        const leader = byId.get(entry.group);
        // Its parent can be gone. Then its group still tells where it came from, while a member of that group is known.
        const isOwned = (parent && isKnown(parent)) || (leader && isKnown(leader)) || (trustGroup && entry.group === this.#root);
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
    const entries = (await this.#scan("details"))?.entries;
    return entries ? sampleProcesses(entries, async ids => (await this.#scan(ids))?.commands ?? "") : null;
  }

  /** Waits for the last ones to go. Returns how many are left. When nobody can tell, one of them could be. */
  async settle(time: number) {
    const end = Date.now() + time;
    for (;;) {
      const budget = time > 0 ? Math.min(timeout, Math.max(0, end - Date.now())) : timeout;
      const left = (await this.alive(true, budget))?.length ?? 1;
      if (left === 0 || Date.now() >= end) return left;
      await sleep(Math.min(100, end - Date.now()));
      if (Date.now() >= end) return left;
    }
  }

  /** Only what it knows to be its own. */
  async end() {
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      for (const pid of (await this.alive(true)) ?? []) {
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
    this.#stopped = true;
    clearTimeout(this.#timer);
  }
}

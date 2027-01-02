import { fork, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { lifetime, release, type Cleanup } from "../tests/support/lifetime.ts";
import { repositoryRoot } from "./launch.ts";
import type { FromHelper, ToHelper } from "./private-run-helper.ts";
import { recordLock, removeRecord, removeRun, runFolderVariable, saveRecord, type Outcome, type RunRecord } from "./run-folders.ts";
import { holdLock, tryLock } from "./test-lock.ts";

/** One file for each run that still has temporary files. They are outside of what they describe, and go with the checkout. */
export const recordsFolder = join(repositoryRoot, "test-reports", "recovery");

/** Milliseconds before each look at what is still in use. An Electron without its launcher needs some seconds to end in order. */
const usualLooks = [0, 1000, 2000, 4000, 8000];
const startLimit = 15_000;
/** More than all looks of the helper together. */
const finishLimit = 60_000;

/** Gives back everything that `work` takes, each step on its own, also when another one fails. The first error stays the first. */
export async function holding<Result>(work: (hold: (step: Cleanup) => void) => Promise<Result>): Promise<Result> {
  const steps: Cleanup[] = [];
  const errors: unknown[] = [];
  let result: Result | undefined;
  try {
    result = await work((step) => void steps.push(step));
  } catch (error) {
    errors.push(error);
  }
  await release(steps, errors);
  return result!;
}

/**
 * The private folder of one run, usually below the temporary folder that this process has. Nothing may start before it exists. It goes
 * when the run ends, also when the run is killed.
 */
export async function startPrivateRun({ records = recordsFolder, looks = usualLooks } = {}) {
  for (const line of recoverRuns(records)) console.error(`[tests] ${line}`);
  const owner = await lifetime();
  const helper = fork(new URL("./private-run-helper.ts", import.meta.url), [JSON.stringify([records, looks])], { detached: true, execArgv: ["--disable-warning=ExperimentalWarning"], stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const hear = async (limit: number) => {
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(limit)]);
    try {
      return await Promise.race([
        once(helper, "message", { signal }).then(([message]) => message as FromHelper),
        once(helper, "exit", { signal }).then(() => undefined),
      ]);
    } finally {
      stop.abort();
    }
  };
  let ready: Extract<FromHelper, { type: "ready" }>;
  try {
    const message = await hear(startLimit);
    if (message?.type !== "ready") throw new Error(message?.type === "failed" ? message.message : "its helper ended");
    ready = message;
  } catch (error) {
    // The helper then removes what it has made so far.
    if (helper.connected) helper.disconnect();
    const failure = new Error(`The private folder of this run could not be prepared, so nothing was started: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    await release([owner.close], [failure]);
    throw failure;
  }
  // A missed end must not itself keep the run alive.
  helper.unref();
  helper.channel?.unref();

  const tell = (message: ToHelper) => void (helper.connected && helper.send(message, () => {}));
  const { root, temporary, short, file } = ready;
  // The helper has it as well. Each of them alone keeps other runs away.
  const unlock = holdLock(recordLock(file));
  const env = {
    TMPDIR: temporary,
    // Chromium asks macOS for its temporary folder and not TMPDIR. It puts a socket there, so the path has to be short.
    MAC_CHROMIUM_TMPDIR: short,
    [runFolderVariable]: root,
  };

  /** A Node program that ends with this process, even when this process is killed. So do the Node programs that it forks. */
  function startNode(args: string[], variables: NodeJS.ProcessEnv = {}, cwd?: string): ChildProcess {
    // The program starts after the greeting. One that keeps its event loop busy at first could not hear it in time.
    const follow = `data:text/javascript,${encodeURIComponent(`${owner.node}while(!greeting.includes("\\n"))await new Promise(heard=>owner.once("data",heard));owner.unref();`)}`;
    const child = spawn(process.execPath, ["--import", follow, ...args], { cwd, env: { ...process.env, ...env, ...variables }, stdio: "inherit" });
    const { pid } = child;
    if (pid !== undefined) {
      tell({ type: "started", pid });
      child.once("exit", () => tell({ type: "ended", pid }));
    }
    return child;
  }

  let finished: Promise<void> | undefined;
  async function finish() {
    helper.ref();
    helper.channel?.ref();
    await release([owner.close, async () => {
      if (!helper.connected) throw new Error(`The helper of this run is gone, so ${root} is still there. The next run looks at it again.`);
      const exited = once(helper, "exit", { signal: AbortSignal.timeout(finishLimit) });
      const answer = hear(finishLimit);
      tell({ type: "remove" });
      const message = await answer;
      // It still has the record until then.
      await exited;
      if (message?.type !== "finished") throw new Error(`The helper of this run ended early, so ${root} may still be there. The next run looks at it again.`);
      const { outcome } = message;
      if (outcome.state === "kept") console.error(`[tests] Kept for a look, delete it afterwards: ${outcome.note}`);
      else if (outcome.state !== "removed") throw new Error(`Temporary files of this run are still there. ${outcome.note}. \`pnpm test:leftovers\` looks at them again.`);
    }, () => unlock?.()]);
  }

  return {
    root, env, helper: helper.pid!,
    /** Runs a Node program until it ends, and returns its exit code. */
    async run(args: string[], variables?: NodeJS.ProcessEnv, cwd?: string) {
      const child = startNode(args, variables, cwd);
      // Ctrl+C reaches the program directly. Waiting for it here lets its cleanup finish first.
      const forward = { SIGINT: () => {}, SIGTERM: () => void child.kill("SIGTERM"), SIGHUP: () => void child.kill("SIGHUP") };
      for (const [signal, handle] of Object.entries(forward)) process.on(signal, handle);
      try {
        return await new Promise<number>((resolve, reject) => {
          child.once("error", reject);
          child.once("exit", (code) => resolve(code ?? 1));
        });
      } finally {
        for (const [signal, handle] of Object.entries(forward)) process.off(signal, handle);
      }
    },
    finish: () => (finished ??= finish()),
  };
}

/**
 * One more look at each run whose helper gave up or was killed. It only knows them from their records, and never searches a
 * temporary folder. Returns what there is to say.
 */
export function recoverRuns(records = recordsFolder, { tellsKept = false } = {}): string[] {
  if (!existsSync(records)) return [];
  return readdirSync(records).filter((name) => name.endsWith(".json")).flatMap((name) => {
    const file = join(records, name);
    let unlock: (() => void) | undefined;
    try {
      // The run or its helper still has it.
      unlock = tryLock(recordLock(file), "unit");
      if (!unlock) return [];
      if (!existsSync(file)) {
        // Somebody else has just finished it.
        removeRecord(file);
        return [];
      }
      const record = JSON.parse(readFileSync(file, "utf8")) as RunRecord;
      const outcome: Outcome = removeRun(record, (changed) => saveRecord(file, changed));
      if (outcome.state === "removed") {
        removeRecord(file);
        return [`Removed what the run of ${record.startedAt} left behind.`];
      }
      if (record.note !== outcome.note) saveRecord(file, { ...record, note: outcome.note });
      if (outcome.state === "kept") return tellsKept ? [`Kept for a look, delete it afterwards: ${outcome.note}`] : [];
      return [`The run of ${record.startedAt} left something behind. ${outcome.note}. Nothing was removed without being sure. Record: ${file}`];
    } catch (error) {
      return [`The record ${file} could not be used: ${error instanceof Error ? error.message : String(error)}`];
    } finally {
      unlock?.();
    }
  });
}

if (import.meta.main) {
  const lines = recoverRuns(recordsFolder, { tellsKept: true });
  console.log(lines.length > 0 ? lines.join("\n") : "No test run of this checkout left anything behind.");
}

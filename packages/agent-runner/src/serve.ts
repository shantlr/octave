import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { text } from "node:stream/consumers";
import { setTimeout as wait } from "node:timers/promises";
import type { AgentRun, FromRun, ToRun } from "@octave/core";
import { isLeft, Keeper } from "./keeper.ts";
import { Journal, leaseHeld, pageSize, removeJournal } from "./journal.ts";
import { JournalWatch } from "./journal-watch.ts";
import type { AgentAccess, RunnerSettings } from "./settings.ts";

/** What the worker of a runner hands to `create`. */
export interface NewRun {
  run: AgentRun;
  place: Omit<RunnerSettings, "boot">;
  /** Missing for the real agents. */
  agents?: AgentAccess;
}

/** Process IDs and locks say nothing about a run from before the machine or its container started again. */
export function bootOf(proc = "/proc") {
  try {
    const started = readFileSync(join(proc, "1/stat"), "utf8").split(") ").at(-1)!.split(" ")[19];
    return `${readFileSync(join(proc, "sys/kernel/random/boot_id"), "utf8").trim()} ${started}`;
  } catch {
    return "unknown";
  }
}

/** When nobody works on a run, its adapters can have been removed. Those that are there now go on with it. */
function useAdapters(journal: Journal, file: string, adapters: string | undefined) {
  if (adapters && isLeft(file)) journal.db.prepare("UPDATE state SET job=json_set(job, '$.settings.runner.adapters', ?) WHERE done=0").run(adapters);
}

/**
 * Starts one run in the background. Its folder belongs to it alone, and somebody else keeps two of these apart. `adapters` takes the
 * place of those that the journal names.
 */
export async function create(file: string, entry: string, adapters?: string) {
  const folder = dirname(file);
  if (!existsSync(file)) {
    const { run, place, agents = { mode: "live" } } = JSON.parse(await text(process.stdin)) as NewRun;
    const fresh = `${file}.new`;
    removeJournal(fresh);
    const settings = { profileId: "runner", launchId: run.runId, scenario: "empty" as const, databasePath: file, logPath: join(folder, "log"), agentFolder: join(folder, "agent"), agents, runner: { ...place, boot: bootOf() } };
    new Journal(fresh, { run, settings }).db.close();
    // The journal is complete or missing, and never something in between.
    renameSync(fresh, file);
  }
  const journal = new Journal(file);
  useAdapters(journal, file, adapters);
  new Keeper(journal, file, entry);
  for (const end = Date.now() + 10_000; !leaseHeld(`${file}.lease`) && !journal.state().done; await wait(20)) {
    if (Date.now() > end) throw new Error("The agent could not be started");
  }
  journal.db.close();
}

/** Lets a connection that nobody reads any more end this program. */
const aliveEvery = 5000;

/** Connects Octave with one run, for as long as the input stays open. The run goes on without it. */
export async function serve(file: string, entry: string, adapters?: string) {
  const send = async (message: FromRun) => {
    if (!process.stdout.write(`${JSON.stringify(message)}\n`)) await once(process.stdout, "drain");
  };
  process.stdout.on("error", () => process.exit(0));
  if (!existsSync(file)) return send({ type: "removed" });
  const journal = new Journal(file);
  // Nobody may go on with work whose traces are unclear, and a restart leaves no process that could tell.
  if (journal.job().settings.runner?.boot !== bootOf()) journal.interrupt();
  useAdapters(journal, file, adapters);
  const keeper = new Keeper(journal, file, entry);
  const watch = new JournalWatch(file);

  let cursor: number | undefined;
  let isOpen = true;
  let isDone = false;
  createInterface({ input: process.stdin }).on("line", (line) => {
    const message = JSON.parse(line) as ToRun;
    switch (message.type) {
      case "from":
        cursor = message.after;
        watch.wake();
        // Octave then knows at once that the runner is there.
        void send({ type: "alive" });
        break;
      case "steer":
        journal.steer(message.id, message.text);
        break;
      case "return":
        journal.giveBack(message.id, message.undelivered);
        break;
      case "answer":
        journal.answer(message.id, message.decision);
        break;
      case "result":
        journal.db.prepare("UPDATE output SET result=? WHERE id=? AND result IS NULL").run(JSON.stringify(message.result), message.id);
        break;
      case "cancel":
        journal.cancel();
        break;
      case "close":
        journal.close();
    }
  }).on("close", () => {
    isOpen = false;
    watch.wake();
  });

  let told = Date.now();
  while (isOpen && existsSync(file)) {
    const state = journal.state();
    let isBehind = false;
    if (!keeper.check(state)) journal.interrupt();
    if (state.closed) {
      if (state.done && isLeft(file)) {
        journal.db.close();
        try {
          rmSync(dirname(file), { recursive: true, force: true });
        } catch {
          // An agent can leave files that nobody may delete. The worker looks after them, and the record itself is over.
          removeJournal(file);
          if (existsSync(file)) throw new Error("The record could not be removed");
        }
        return send({ type: "removed" });
      }
    } else if (cursor !== undefined) {
      const rows = journal.read("output", cursor);
      isBehind = rows.length === pageSize;
      for (const { id, body, result } of rows) {
        cursor = id;
        told = Date.now();
        await send({ type: "output", id, body, isAnswered: result !== null });
      }
      // Only then nothing writes in the checkout any more.
      if (state.done && !rows.length && !isDone && isLeft(file)) {
        isDone = true;
        await send({ type: "done" });
      }
    }
    if (Date.now() - told > aliveEvery) {
      told = Date.now();
      await send({ type: "alive" });
    }
    // The locks of the last programs go without a word in the journal.
    await watch.changed(isBehind ? 0 : state.done || state.closed ? 40 : undefined);
  }
}

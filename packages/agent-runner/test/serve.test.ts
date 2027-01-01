import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { run } from "../../../packages/agent-acp/test/support.ts";
import { acquireLease, Journal } from "../src/journal.ts";
import { bootOf } from "../src/serve.ts";
import type { RunSettings } from "../src/settings.ts";

let folder: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-serve-")));
  mkdirSync(join(folder, "run"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const file = () => join(folder, "run/run.db");
/** A run from a runner, with programs that can be gone. */
function leave(isDone: boolean) {
  const settings = { profileId: "runner", databasePath: file(), logPath: join(folder, "log"), runner: { kind: "discussion", folder, project: folder, adapters: "/gone/adapters", boot: bootOf() } } as unknown as RunSettings;
  const journal = new Journal(file(), { run: run({ connectionId: "one" }), settings });
  journal.tell({ type: "text", text: "The result." });
  if (isDone) {
    journal.tell({ type: "completed" });
    journal.db.exec("UPDATE state SET done=1");
  }
  journal.db.close();
}
const adaptersOf = () => {
  const journal = new Journal(file());
  try {
    return journal.job().settings.runner!.adapters;
  } finally {
    journal.db.close();
  }
};

/** Stands for the program of the runner. As its supervisor it does nothing. */
function serve(adapters: string) {
  const entry = join(folder, "entry.mjs");
  writeFileSync(entry, `if (process.argv[2] === "serve") { const { serve } = await import(${JSON.stringify(join(import.meta.dirname, "../src/serve.ts"))}); await serve(process.argv[3], process.argv[1], process.argv[4]); process.exit(0); }`);
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", entry, "serve", file(), adapters], { stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  return {
    send: (message: object) => child.stdin.write(JSON.stringify(message) + "\n"),
    async next(type: string) {
      for (;;) {
        const { value, done } = await lines.next();
        if (done) throw new Error(`Nothing of the type ${type}`);
        const message = JSON.parse(value);
        if (message.type === type) return message;
      }
    },
    close: () => child.kill(),
  };
}

test("a run that ended is read and removed with other programs than its own", async () => {
  leave(true);
  const program = serve("/new/adapters");
  try {
    program.send({ type: "from", after: 0 });
    expect(await program.next("output")).toMatchObject({ body: { message: { type: "text", text: "The result." } } });
    await program.next("done");
    program.send({ type: "close" });
    await program.next("removed");
    expect(existsSync(join(folder, "run"))).toBe(false);
  } finally {
    program.close();
  }
});

test("only a run on which nobody works goes on with other adapters", async () => {
  leave(false);
  const lease = acquireLease(`${file()}.worker`)!;
  for (const [adapters, isHeld] of [["/gone/adapters", true], ["/new/adapters", false]] as const) {
    if (!isHeld) lease.close();
    const program = serve("/new/adapters");
    try {
      program.send({ type: "from", after: 0 });
      await program.next("output");
      expect(adaptersOf()).toBe(adapters);
    } finally {
      program.close();
    }
  }
});

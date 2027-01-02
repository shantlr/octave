import { stopChild, stoppedSleep } from "../../../../tests/support/lifetime.ts";
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { listProcesses } from "../../src/main/terminal/process-tree.ts";
import { cleanup, owner, createFolder, createTerminals, createWorld, isAlive, placeOf } from "./support.ts";
import { pidIn, until } from "./terminals-setup.ts";

/** Start a program in a session of its own, as a daemon does, and print its number. macOS shows nothing about its own `perl`, except what it still has open. */
const ownDaemon = () => `perl -MPOSIX -e 'exit if fork; POSIX::setsid(); exit if fork; $|=1; print "PERL=$$\\n"; $SIG{HUP}=$SIG{TERM}="IGNORE"; ${owner.perl} scalar <$owner>'`;
const daemon = () => {
  const code = `process.on("SIGHUP",()=>{});process.on("SIGTERM",()=>{});${owner.node}`;
  return `'${process.execPath}' -e 'const c = require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(code)}], { detached: true, stdio: "ignore" }); c.unref(); console.log("DAEMON=" + c.pid)'`;
};
const leftCommand = () => `nohup '${process.execPath}' -e '${owner.node}' >/dev/null 2>&1 & echo LEFT=$!`;

describe("the end of a shell", () => {
  test("`exit` takes it away at once, with everything that it left behind", async () => {
    const { resolve } = await createWorld();
    const { open, tabsOf } = createTerminals(resolve);
    const [one, other] = [await open("own"), await open("own")];
    one.type(`${leftCommand()}\n${daemon()}\n${ownDaemon()}\n`);
    const labels = ["LEFT", "DAEMON", "PERL"];
    await until(() => labels.every((label) => pidIn(one.text(), label)));
    const pids = labels.map((label) => pidIn(one.text(), label));
    one.type("disown -a; exit 3\n");
    await until(() => tabsOf("own").length === 1);
    expect(tabsOf("own")[0]!.id).toBe(other.tabId);
    await until(() => !pids.some(isAlive));
    other.type("echo still-$((1+1))\n");
    await until(() => other.text().includes("still-2"));
  });

  test("one that never came up stays, so its message can be read", async () => {
    const { resolve } = await createWorld();
    const { terminals } = createTerminals(resolve);
    const states: string[] = [];
    terminals.follow("page", (event) => event.type === "state" && states.push(event.spaces[0]?.tabs[0]?.status ?? "none"));
    const { Terminals } = await import("../../src/main/terminal/terminals.ts");
    const broken = new Terminals({ resolve, folder: createFolder(), shell: { file: "/bin/bash", args: ["--noprofile", "--norc", "-c", "echo no-config-$((1+1)); exit 4"] } });
    cleanup(() => broken.close());
    let text = "";
    broken.follow("page", (event) => event.type === "state" && states.push(event.spaces[0]?.tabs[0]?.status ?? "none"));
    await broken.startShell({ ...placeOf("own"), tabId: "tab", viewId: "view", cols: 80, rows: 24 }, { owner: {}, send: (event) => "data" in event && (text += event.data) });
    await until(() => text.includes("ended with code 4"));
    expect(text).toContain("no-config-2");
    expect(states.at(-1)).toBe("failed");
    await broken.close();
  });

  test("closing asks first when a program runs, and then ends everything, also what ignores it", async () => {
    const { resolve, repository } = await createWorld();
    const { terminals, open, tabsOf } = createTerminals(resolve);
    const stranger = spawn("sleep", ["60"], { cwd: repository });
    cleanup(() => stopChild(stranger));
    const one = await open("own");
    one.type(`(trap '' HUP TERM; exec perl -e '$|=1; print "SUB=$$\\n"; ${owner.perl} scalar <$owner>') &\n`);
    // Before the pause it has to be more than a copy of the shell.
    await until(() => pidIn(one.text(), "SUB"));
    one.type(`${stoppedSleep(owner)} echo PID=$$\n`);
    await until(() => pidIn(one.text()) && pidIn(one.text(), "PAUSED") && pidIn(one.text(), "WATCHER"));
    const pids = [pidIn(one.text()), pidIn(one.text(), "PAUSED"), pidIn(one.text(), "SUB")];
    expect(await terminals.closeTab(one.tabId, false)).toMatchObject({ status: "in-use", programs: expect.arrayContaining(["sleep"]) });
    expect(pids.every(isAlive)).toBe(true);
    expect(await terminals.closeTab(one.tabId, true)).toEqual({ status: "closed" });
    await until(() => tabsOf("own").length === 0);
    await until(() => !pids.some(isAlive));
    expect(isAlive(stranger.pid!)).toBe(true);
    stranger.kill();
  });

  test("a cleanup is refused while a shell is open, and works while the terminal is held", async () => {
    const { resolve, keyOf, worktrees } = await createWorld("one", "two");
    const { terminals, open } = createTerminals(resolve);
    await open("one");
    const two = await open("two");
    await expect(worktrees.cleanup(keyOf("one"))).rejects.toMatchObject({ blockers: [{ code: "process-inside" }] });
    const release = await terminals.holdClosed("one");
    expect((await open("one")).result).toMatchObject({ status: "unavailable", message: "This checkout is being cleaned up." });
    expect((await worktrees.cleanup(keyOf("one"))).state).toBe("removed");
    release();
    expect((await open("one")).result).toMatchObject({ status: "unavailable" });
    two.type("echo still-$((1+1))\n");
    await until(() => two.text().includes("still-2"));
  });

  test("the end of a discussion takes its shells and commands, and what was being started", async () => {
    const { resolve } = await createWorld();
    const { terminals, open, save, run, tabsOf } = createTerminals(async (place) => {
      await new Promise((done) => setTimeout(done, 50));
      return resolve(place);
    });
    const one = await open("own");
    const other = await open("other");
    one.type("echo PID=$$\n");
    await until(() => pidIn(one.text()));
    const command = await save({ command: "sleep 300" });
    await run("own", command);
    const late = open("own");
    const lateRun = run("own", command);
    expect(await terminals.endDiscussion("own")).toEqual([]);
    expect((await late).result).toMatchObject({ status: "unavailable" });
    await lateRun;
    expect(isAlive(pidIn(one.text()))).toBe(false);
    other.type("echo still-$((1+1))\n");
    await until(() => other.text().includes("still-2"));
    expect(tabsOf("own")).toEqual([]);
  });

  test("what runs in it is found by the name of its terminal", async () => {
    const { resolve } = await createWorld();
    const { open } = createTerminals(resolve);
    const one = await open("own");
    one.type("echo TTY=$(tty); echo PID=$$\n");
    await until(() => pidIn(one.text()));
    const row = (await listProcesses())!.find(({ pid }) => pid === pidIn(one.text()))!;
    expect(`/dev/${row.tty}`).toBe(/TTY=(\/dev\/\S+)/.exec(one.text())![1]);
  });

  test("closing ends all, and nothing can start afterwards", async () => {
    const { resolve } = await createWorld("one", "two");
    const { terminals, open } = createTerminals(resolve);
    const views = [await open("one"), await open("two")];
    for (const view of views) view.type("echo PID=$$\n");
    await until(() => views.every((view) => pidIn(view.text())));
    const before = (await listProcesses())!.filter(({ parent }) => parent === process.pid).length;
    expect(await terminals.close()).toEqual([]);
    expect(views.map((view) => pidIn(view.text())).filter(isAlive)).toEqual([]);
    expect((await listProcesses())!.filter(({ parent }) => parent === process.pid).length).toBeLessThan(before);
    expect((await open("one")).result).toMatchObject({ status: "unavailable" });
  });

  test("an app that was opened from a shell stays", async () => {
    const { resolve } = await createWorld();
    const { terminals, open } = createTerminals(resolve);
    const app = join(createFolder(), "Editor.app", "Contents", "MacOS");
    mkdirSync(app, { recursive: true });
    copyFileSync(process.execPath, join(app, "Editor"));
    const one = await open("own");
    one.type(`perl -MPOSIX -e 'exit if fork; POSIX::setsid(); exit if fork; $|=1; print "EDITOR=$$\\n"; open STDOUT, ">/dev/null"; open STDERR, ">/dev/null"; exec @ARGV' '${join(app, "Editor")}' -e '${owner.node}' </dev/null; echo PID=$$\n`);
    await until(() => pidIn(one.text(), "EDITOR") && pidIn(one.text()));
    const editor = pidIn(one.text(), "EDITOR");
    await expect.poll(async () => (await listProcesses())!.find(({ pid }) => pid === editor)?.path, { timeout: 20_000 }).toContain("Editor.app");
    expect(await terminals.endAll()).toEqual([]);
    expect(isAlive(pidIn(one.text()))).toBe(false);
    expect(isAlive(editor)).toBe(true);
  });
});

describe("the folder", () => {
  test("a missing checkout is refused, and the original is no replacement", async () => {
    const { bindings, resolve } = await createWorld("one");
    const { terminals, open, records } = createTerminals(resolve);
    rmSync(bindings[0]!.path, { recursive: true });
    expect((await open("one")).result).toMatchObject({ status: "unavailable" });
    expect((await open("unknown")).result).toEqual({ status: "unavailable", message: "There is no such discussion." });
    expect(terminals.hasOpen()).toBe(false);
    expect(records.at(-1)).toEqual({ operation: "terminal.start", outcome: "refused", reason: "unknown" });
  });

  test("an answer that is wrong about the checkout is not believed", async () => {
    const { bindings, repository } = await createWorld("one", "two");
    const [one, two] = bindings as [(typeof bindings)[0], (typeof bindings)[0]];
    const right = { path: one.path, branch: one.branch, commonDir: one.repository.commonDir };
    const wrong = [{ path: repository }, { path: two.path }, { path: `${one.path}/src` }, { path: `${one.path}/missing` }, { commonDir: `${repository}/src` }].map((part) => ({ ...right, ...part }));
    for (const checkout of wrong) {
      const { terminals, open } = createTerminals(() => Promise.resolve({ status: "ready", title: "One", repository: { name: "shop", path: repository }, checkout }));
      expect((await open("one")).result).toMatchObject({ status: "unavailable" });
      expect(terminals.hasOpen()).toBe(false);
    }
  });
});

test("records have only fixed words, whatever is typed and printed", async () => {
  const { resolve } = await createWorld();
  const { terminals, records, open } = createTerminals(resolve);
  const one = await open("own");
  one.type("echo private-$((1+1)) >&2; no-such-program-xyz\n");
  await until(() => one.text().includes("private-2"));
  await terminals.endAll();
  expect(records).toEqual([
    { operation: "terminal.start", outcome: "done" },
    { operation: "terminal.end", outcome: "done", reason: "stopped" },
    { operation: "terminal.stop", outcome: "done" },
  ]);
});

test("after a crash, the next start ends what is left, and no process that only has the same number", async () => {
  const { repository } = await createWorld();
  const folder = createFolder();
  const script = fileURLToPath(new URL("./crash-host.ts", import.meta.url));
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", script, repository, folder, `${leftCommand()}\n${daemon()}; echo SHELL=$$\n`], { stdio: ["pipe", "pipe", "inherit"] });
  cleanup(() => stopChild(child));
  let output = "";
  child.stdout.on("data", (part) => (output += part));
  await until(() => output.includes("WRITTEN"));
  const pids = ["LEFT", "DAEMON", "SHELL"].map((label) => pidIn(output, label));
  expect(pids.every(isAlive)).toBe(true);
  child.kill("SIGKILL");
  // The system tells the shell. The others have chosen not to listen.
  await until(() => !isAlive(pids[2]!));
  expect(isAlive(pids[1]!)).toBe(true);

  const stranger = spawn("sleep", ["60"]);
  cleanup(() => stopChild(stranger));
  const file = join(folder, "terminal-processes.json");
  const entries = JSON.parse(readFileSync(file, "utf8")) as { known: unknown[] }[];
  entries[0]!.known.push({ pid: stranger.pid, started: "Mon Jan 1 00:00:00 2024" });
  writeFileSync(file, JSON.stringify(entries));
  const { terminals, left } = createTerminals(() => Promise.reject(new Error("unused")), folder);
  await terminals.recover();
  expect(pids.filter(isAlive)).toEqual([]);
  expect(left).toEqual([]);
  expect(isAlive(stranger.pid!)).toBe(true);
  stranger.kill();
});

import { spawn } from "node:child_process";
import { cpSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { createTerminals, createWorld, isAlive } from "./support.ts";
import { pidIn, until, waitForShell } from "./terminals-setup.ts";

describe("the end of a shell", () => {
  test("it stays ended until the person asks for a new one", async () => {
    const { resolve } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const one = await show("one");
    one.type("echo last-$((1+1)); exit 3\n");
    await until(() => one.exit());
    expect(one.exit()).toEqual({ reason: "exited", code: 3 });
    expect(terminals.hasRunning()).toBe(false);

    const again = await show("one");
    await until(() => again.exit());
    expect(again.text()).toContain("last-2");
    expect(terminals.hasRunning()).toBe(false);

    const fresh = await show("one", { restart: true });
    fresh.type("echo fresh-$((1+1))\n");
    await until(() => fresh.text().includes("fresh-2"));
    expect(fresh.text()).not.toContain("last-2");
  });

  test("a restart never replaces a shell that runs", async () => {
    const { resolve } = await createWorld("one");
    const { show } = createTerminals(resolve);
    const one = await show("one");
    one.type("echo PID=$$\n");
    await until(() => pidIn(one.text()));
    const again = await show("one", { restart: true });
    again.type("echo NOW=$$\n");
    await until(() => pidIn(again.text(), "NOW"));
    expect(pidIn(again.text(), "NOW")).toBe(pidIn(one.text()));
  });

  test("stopping ends everything of the shell, also what ignores it, and nothing else", async () => {
    const { resolve, keyOf, bindings } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const stranger = spawn("sleep", ["60"], { cwd: bindings[0]!.path });
    const one = await show("one");
    one.type("(trap '' HUP TERM; sh -c 'echo SUB=$PPID'; while :; do sleep 0.1; done) &\n");
    one.type("sleep 301 & echo PAUSED=$! ; kill -STOP $! ; echo PID=$$\n");
    await until(() => pidIn(one.text()) && pidIn(one.text(), "PAUSED") && pidIn(one.text(), "SUB"));
    const pids = [pidIn(one.text()), pidIn(one.text(), "PAUSED"), pidIn(one.text(), "SUB")];
    expect(pids.every(isAlive)).toBe(true);
    expect((await terminals.useOf(keyOf("one")))!.background).toBeGreaterThanOrEqual(2);

    const release = await terminals.holdClosed(keyOf("one"));
    expect(pids.filter(isAlive)).toEqual([]);
    expect(isAlive(stranger.pid!)).toBe(true);
    expect(await terminals.useOf(keyOf("one"))).toBeNull();
    expect((await show("one")).result).toMatchObject({ status: "unavailable", canStop: false });
    release();
    expect((await show("one", { restart: true })).result).toMatchObject({ status: "open" });
    stranger.kill();
  });

  test("M4-A refuses a cleanup while a shell is open, and does it afterwards", async () => {
    const { resolve, keyOf, worktrees } = await createWorld("one", "two");
    const { terminals, show } = createTerminals(resolve);
    await show("one");
    const two = await show("two");
    await expect(worktrees.cleanup(keyOf("one"))).rejects.toMatchObject({ blockers: [{ code: "process-inside" }] });
    const release = await terminals.holdClosed(keyOf("one"));
    expect((await worktrees.cleanup(keyOf("one"))).state).toBe("removed");
    release();
    expect((await show("one", { restart: true })).result).toMatchObject({ status: "unavailable" });
    two.type("echo still-$((1+1))\n");
    await until(() => two.text().includes("still-2"));
  });

  test("closing stops all shells, and none can start afterwards", async () => {
    const { resolve } = await createWorld("one", "two");
    const { terminals, show } = createTerminals(resolve);
    const views = [await show("one"), await show("two")];
    for (const view of views) view.type("echo PID=$$\n");
    await until(() => views.every((view) => pidIn(view.text())));
    expect(await terminals.close()).toBe(true);
    expect(views.map((view) => pidIn(view.text())).filter(isAlive)).toEqual([]);
    expect((await show("one")).result).toMatchObject({ status: "unavailable" });
  });
});

describe("the checkout", () => {
  test("a discussion without an implementation gets no shell", async () => {
    const { resolve } = await createWorld("one");
    const { terminals, show, records } = createTerminals(resolve);
    expect((await show("other")).result).toEqual({ status: "unavailable", message: "This discussion has no implementation.", canStop: false });
    expect(terminals.hasRunning()).toBe(false);
    expect(records).toEqual([{ operation: "terminal.start", outcome: "refused", reason: "no-implementation" }]);
  });

  test("a missing checkout is refused, and the original is no replacement", async () => {
    const { bindings, resolve } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    rmSync(bindings[0]!.path, { recursive: true });
    expect((await show("one")).result).toMatchObject({ status: "unavailable", canStop: false });
    expect(terminals.hasRunning()).toBe(false);
  });

  test("a host that is wrong about the checkout is not believed", async () => {
    const { bindings, repository } = await createWorld("one", "two");
    const [one, two] = bindings as [(typeof bindings)[0], (typeof bindings)[0]];
    const wrong = [
      { ...one, path: repository },
      { ...one, path: two.path },
      { ...one, path: `${one.path}/src` },
      { ...one, path: `${one.path}/missing` },
      { ...one, repository: { ...one.repository, commonDir: `${repository}/src` } },
    ];
    for (const binding of wrong) {
      const { terminals, show } = createTerminals(() => Promise.resolve({ status: "ready", binding }));
      expect((await show("one")).result).toMatchObject({ status: "unavailable" });
      expect(terminals.hasRunning()).toBe(false);
    }
  });

  test("a shell that runs stays usable on another branch, as in a rebase, and says so", async () => {
    const { resolve } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const one = await show("one");
    one.type("git switch --detach --quiet && echo detached-$((1+1))\n");
    await until(() => one.text().includes("detached-2"));
    terminals.hide(one.viewId);
    const again = await show("one");
    expect(again.result).toMatchObject({ status: "open", notice: expect.any(String) });
    again.type("git switch --quiet - && echo attached-$((1+1))\n");
    await until(() => again.text().includes("attached-2"));
    terminals.hide(again.viewId);
    expect((await show("one")).result).toMatchObject({ status: "open", notice: null });
  });

  test("a shell in a folder that was replaced is not shown as if it were in the new one", async () => {
    const { bindings, resolve } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const one = await show("one");
    await waitForShell(one);
    terminals.hide(one.viewId);
    const { path } = bindings[0]!;
    renameSync(path, `${path}-old`);
    mkdirSync(path);
    cpSync(`${path}-old`, path, { recursive: true });
    expect((await show("one")).result).toMatchObject({ status: "unavailable", canStop: true });
    await terminals.stopFor("one");
    expect(terminals.hasRunning()).toBe(false);
    rmSync(path, { recursive: true });
    renameSync(`${path}-old`, path);
    expect((await show("one", { restart: true })).result).toMatchObject({ status: "open" });
  });
});

test("records have only fixed words, whatever is typed and printed", async () => {
  const { resolve } = await createWorld("one");
  const { terminals, records, show } = createTerminals(resolve);
  const one = await show("one");
  one.type("echo private-$((1+1)) >&2; no-such-program-xyz\n");
  await until(() => one.text().includes("private-2"));
  await terminals.stopFor("one");
  expect(records).toEqual([
    { operation: "terminal.start", outcome: "done" },
    { operation: "terminal.end", outcome: "done", reason: "stopped" },
    { operation: "terminal.stop", outcome: "done" },
  ]);
});

test("shells end when Octave is killed", async () => {
  const { bindings } = await createWorld("one", "two");
  const script = fileURLToPath(new URL("./crash-host.ts", import.meta.url));
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", script, JSON.stringify(bindings)], { stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  child.stdout.on("data", (part) => (output += part));
  await until(() => output.includes("\n"));
  const pids = JSON.parse(output) as number[];
  expect(pids).toHaveLength(2);
  expect(pids.every(isAlive)).toBe(true);
  child.kill("SIGKILL");
  await until(() => !pids.some(isAlive));
});

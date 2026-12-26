import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import headless from "@xterm/headless";
import { describe, expect, test, vi } from "vitest";
import { drawScreen, splitOpenSequence } from "../../src/main/terminal/screen.ts";
import { SerializeAddon } from "../../src/main/terminal/serialize-addon.js";
import { createTerminals, createWorld, isAlive } from "./support.ts";

/** Ends as soon as it is true. Real shells take long while other worktrees keep the computer busy. */
const until = (check: () => unknown, timeout = 20_000) => vi.waitFor(() => expect(check()).toBeTruthy(), { timeout, interval: 20 });
/** Computed by the shell, so the echo of what was typed never looks like its answer. */
const pidIn = (text: string, label = "PID") => Number(new RegExp(`${label}=(\\d+)`).exec(text)?.[1]);

describe("shells", () => {
  test("two implementations have their own shell, in their own checkout", async () => {
    const { bindings, resolve } = await createWorld("one", "two");
    const { show } = createTerminals(resolve);
    const [one, two] = [await show("one"), await show("two")];
    expect(one.result).toEqual({ status: "open", branch: bindings[0]!.branch, notice: null });
    one.type('echo "AT=$(pwd -P)<" $((40+1))one\n');
    two.type('echo "AT=$(pwd -P)<" $((40+1))two\n');
    await until(() => one.text().includes("41one") && two.text().includes("41two"));
    const flat = (text: string) => text.replaceAll(/\r|\n/g, "").normalize("NFC");
    expect(flat(one.text())).toContain(bindings[0]!.path.normalize("NFC"));
    expect(flat(two.text())).toContain(bindings[1]!.path.normalize("NFC"));
    expect(one.text()).not.toContain("41two");
    expect(two.text()).not.toContain("41one");
  });

  test("a shell gets nothing that belongs to Octave", async () => {
    const { resolve } = await createWorld("one");
    const { show } = createTerminals(resolve);
    const one = await show("one");
    one.type('echo "<${OCTAVE_LAUNCH:-none}|${GIT_DIR:-none}|$TERM>"\n');
    await until(() => one.text().includes("<none|none|xterm-256color>"));
  });

  test("two requests at once start one shell", async () => {
    const { resolve } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    await Promise.all([show("one"), show("one"), show("one")]);
    expect(await terminals.inUse()).toHaveLength(1);
  });

  test("resizing reaches the program, and Ctrl+C interrupts it", async () => {
    const { resolve, keyOf } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const one = await show("one");
    terminals.resize(one.viewId, { cols: 71, rows: 19 });
    one.type("stty size\n");
    await until(() => one.text().includes("19 71"));
    one.type("sleep 300\n");
    await vi.waitFor(async () => expect(await terminals.useOf(keyOf("one"))).toMatchObject({ foreground: "sleep" }), { timeout: 20_000 });
    one.type("\x03");
    one.type("echo back-$((6*7))\n");
    await until(() => one.text().includes("back-42"));
    expect(await terminals.useOf(keyOf("one"))).toMatchObject({ foreground: null, background: 0 });
  });

  test("a program and half a command survive a switch, and the screen comes back", async () => {
    const { resolve } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const first = await show("one");
    first.type("for i in 1 2 3 4 5 6; do echo tick-$i; sleep 0.2; done\n");
    await until(() => first.text().includes("tick-2"));
    first.type("echo typed-early-$((1+1))");
    terminals.hide(first.viewId);
    const seen = first.text();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(first.text()).toBe(seen);

    const second = await show("one");
    await until(() => second.events.length > 0);
    expect(second.events[0]).toMatchObject({ type: "screen" });
    for (const line of ["tick-1", "tick-6", "echo typed-early-"]) expect(second.text()).toContain(line);
    second.type("\n");
    await until(() => second.text().includes("typed-early-2"));
    // The earlier view has no say any more.
    first.type("echo wrong-$((1+2))\n");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(second.text()).not.toContain("wrong-3");
  });

  test("a program gets its answers also while nobody shows the terminal", async () => {
    const { resolve } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const first = await show("one");
    first.type("sleep 0.5; printf '\\033[c'; read -s -t 3 -d c answer && echo answered-$((1+1))\n");
    await until(() => first.text().includes("sleep"));
    terminals.hide(first.viewId);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const second = await show("one");
    await until(() => second.text().includes("answered-2"));
  });

  test("nothing is lost or repeated when a view comes in the middle of output", async () => {
    const { resolve } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const first = await show("one");
    first.type("for i in $(seq 1 3000); do echo n$i.; done; echo all-$((1+1))\n");
    await until(() => first.text().includes("n50."));
    terminals.hide(first.viewId);
    const second = await show("one");
    await until(() => second.text().includes("all-2"));
    const numbers = [...second.text().matchAll(/n(\d+)\./g)].map(([, number]) => Number(number));
    expect(numbers).toEqual(Array.from({ length: 3000 }, (_, index) => index + 1));
  });

  test("a fast program waits for a slow page, and Ctrl+C still ends it", async () => {
    const { resolve, keyOf } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const slow = await show("one", { isSlow: true });
    slow.type("yes octave\n");
    await until(() => slow.received() > 400_000);
    const before = slow.received();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(slow.received() - before).toBeLessThan(200_000);
    slow.type("\x03");
    await vi.waitFor(async () => expect(await terminals.useOf(keyOf("one"))).toMatchObject({ foreground: null }), { timeout: 20_000 });
  });

  test("a view that is hidden while it opens does not appear, and holds nothing back", async () => {
    const { resolve } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const opening = show("one", { isSlow: true });
    terminals.hide("view-1");
    const first = await opening;
    expect(first.result).toMatchObject({ status: "open" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(first.events).toEqual([]);
    const second = await show("one");
    second.type("echo here-$((1+1))\n");
    await until(() => second.text().includes("here-2"));
  });

  test("a page that went away does not hold back a program", async () => {
    const { resolve } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const owner = {};
    const slow = await show("one", { isSlow: true, owner });
    slow.type("head -c 3000000 /dev/zero | tr '\\0' x; echo; echo all-$((1+1))\n");
    await until(() => slow.received() > 400_000);
    terminals.hideAllOf(owner);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const next = await show("one");
    await until(() => next.text().includes("all-2"));
  });
});

describe("what a review found", () => {
  test("what is typed while the checkout is checked reaches the shell, in order", async () => {
    const { resolve } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const opening = show("one");
    for (const key of "echo early-$((1+1))\n") terminals.input("view-1", key);
    const one = await opening;
    await until(() => one.text().includes("early-2"));
  });

  test("a program is not held back by a window that nobody sees, and the screen is complete afterwards", async () => {
    const { bindings, resolve } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const one = await show("one", { isSlow: true });
    await until(() => one.events.length > 0);
    terminals.setVisible(one.viewId, false);
    one.type("yes octave | head -c 3000000; touch finished-$((1+1)); echo all-$((1+1))\n");
    await until(() => existsSync(join(bindings[0]!.path, "finished-2")));
    expect(one.received()).toBeLessThan(1000);
    terminals.setVisible(one.viewId, true);
    // The shell writes the file before its last line, so that line is in the screen or right behind it.
    await until(() => one.text().includes("all-2"));
    expect(one.events.filter(({ type }) => type === "screen")).toHaveLength(2);
  });

  test("waking a view twice while it is drawn sends each screen once", async () => {
    const { resolve } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const one = await show("one");
    terminals.setVisible(one.viewId, false);
    one.type("echo x-$((1+1))\n");
    await new Promise((resolve) => setTimeout(resolve, 200));
    for (const isVisible of [true, false, true]) terminals.setVisible(one.viewId, isVisible);
    await until(() => one.text().includes("x-2"));
    one.type("echo y-$((1+1))\n");
    await until(() => one.text().includes("y-2"));
  });

  test("a program that a trap starts while the shell is stopped is stopped too, and an editor from before is not", async () => {
    const { resolve } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const one = await show("one");
    // Other worktrees can run this test at the same time.
    const [editor, trap] = [`octave-editor-${process.pid}`, `octave-trap-${process.pid}`];
    const run = (name: string) => `'${process.execPath}' -e 'setInterval(() => {}, 1000)' ${name} >/dev/null 2>&1`;
    // Leaves the terminal and its parent, as an app does.
    one.type(`python3 -c 'import os,sys; os.fork() and os._exit(0); os.setsid(); os.execvp(sys.argv[1], sys.argv[1:])' '${process.execPath}' -e 'setInterval(() => {}, 1000)' ${editor} </dev/null >/dev/null 2>&1; echo ok-$((1+1))\n`);
    await until(() => one.text().includes("ok-2"));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    one.type(`trap "nohup ${run(trap).replaceAll('"', '\\"')} &" EXIT; echo set-$((1+1))\n`);
    await until(() => one.text().includes("set-2"));
    const running = (name: string) => execFileSync("/bin/ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8" }).split("\n").filter((line) => line.endsWith(` ${name}`)).map((line) => Number.parseInt(line, 10));
    try {
      expect(running(editor)).toHaveLength(1);
      expect(await terminals.close()).toBe(true);
      expect(running(trap)).toEqual([]);
      expect(running(editor)).toHaveLength(1);
    } finally {
      for (const pid of [...running(editor), ...running(trap)]) process.kill(pid, "SIGKILL");
    }
  });

  test("a program of another user counts as running, and a second try does not forget it", async () => {
    const { resolve, keyOf } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const one = await show("one");
    // Its shell does not hang it up, or there would be nothing left to find.
    one.type("sleep 303 & disown; echo PID=$!\n");
    await until(() => pidIn(one.text()));
    const pid = pidIn(one.text());
    // As the system answers for a program that runs with sudo.
    const kill = process.kill.bind(process);
    const spy = vi.spyOn(process, "kill").mockImplementation((target, signal) => {
      if (target === pid) throw Object.assign(new Error("not permitted"), { code: "EPERM" });
      return kill(target, signal);
    });
    try {
      await expect(terminals.holdClosed(keyOf("one"))).rejects.toThrow("could not be stopped");
      expect(await terminals.useOf(keyOf("one"))).toMatchObject({ foreground: null, background: 1 });
      await expect(terminals.holdClosed(keyOf("one"))).rejects.toThrow("could not be stopped");
    } finally {
      spy.mockRestore();
    }
    (await terminals.holdClosed(keyOf("one")))();
    expect(isAlive(pid)).toBe(false);
    expect(await terminals.useOf(keyOf("one"))).toBeNull();
  });

  test("another discussion of the same implementation can stop a shell whose folder was replaced", async () => {
    const { bindings, resolve } = await createWorld("one");
    const { terminals, show } = createTerminals(() => resolve("one"));
    terminals.hide((await show("first")).viewId);
    const { path } = bindings[0]!;
    renameSync(path, `${path}-old`);
    cpSync(`${path}-old`, path, { recursive: true });
    expect((await show("second")).result).toMatchObject({ canStop: true });
    await terminals.stopFor("second");
    expect(terminals.hasRunning()).toBe(false);
  });

  test("a discussion with a new implementation does not get the shell of the old one", async () => {
    const { resolve } = await createWorld("one");
    let isMoved = false;
    const { terminals, show } = createTerminals((id) => (isMoved ? Promise.resolve({ status: "unavailable", code: "not-prepared", message: "Being prepared.", implementationId: "two" }) : resolve(id)));
    terminals.hide((await show("one")).viewId);
    isMoved = true;
    expect((await show("one")).result).toEqual({ status: "unavailable", message: "Being prepared.", canStop: false });
  });

  test("the screen of a program such as vim comes back with its mouse, cursor and scrolling part", async () => {
    const draw = async (text: string) => {
      const screen = new headless.Terminal({ cols: 40, rows: 10, allowProposedApi: true });
      const serializer = new SerializeAddon();
      screen.loadAddon(serializer);
      await new Promise<void>((done) => screen.write(text, done));
      return { screen, text: drawScreen(screen, serializer, 100) };
    };
    const first = await draw("\x1b[?1049h\x1b[?1002h\x1b[?1006h\x1b[?25l\x1b[3;7rhead\x1b[7;1Hlast");
    const second = await draw(first.text);
    expect(second.text).toBe(first.text);
    for (const mode of ["?1006h", "?25l", "[3;7r"]) expect(first.text).toContain(mode);
    // Only the part between the third and the seventh line moves.
    await new Promise<void>((done) => second.screen.write("\r\nnew", done));
    const lines = Array.from({ length: 10 }, (_, line) => second.screen.buffer.active.getLine(line)!.translateToString(true));
    expect([lines[0], lines[5], lines[6]]).toEqual(["head", "last", "new"]);
    expect((await draw("plain")).text).toBe("plain");
  });

  test("a control sequence is never cut", () => {
    for (const [text, rest] of [["a\x1b[3", "\x1b[3"], ["a\x1b", "\x1b"], ["a\x1b[38;5;10", "\x1b[38;5;10"], ["a\x1b]0;title", "\x1b]0;title"], ["a\x1b]0;title\x1b", "\x1b]0;title\x1b"], ["a\x1b[31mred", ""], ["a\x1b]0;t\x07", ""], ["a\x1b]0;t\x1b\\", ""], ["a\x1b7", ""], [`\x1b]0;${"x".repeat(5000)}`, ""]] as const) {
      expect(splitOpenSequence(text)).toEqual([text.slice(0, text.length - rest.length), rest]);
    }
  });
});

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
  const script = new URL("./crash-host.ts", import.meta.url).pathname;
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

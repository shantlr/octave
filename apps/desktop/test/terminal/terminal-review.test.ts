import { execFileSync } from "node:child_process";
import { cpSync, existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import headless from "@xterm/headless";
import { describe, expect, test, vi } from "vitest";
import { drawScreen, splitOpenSequence } from "../../src/main/terminal/screen.ts";
import { SerializeAddon } from "../../src/main/terminal/serialize-addon.js";
import { createTerminals, createWorld, isAlive } from "./support.ts";
import { pidIn, until, waitForShell } from "./terminals-setup.ts";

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
    // Advance only the simulated process's grace periods. Real children still exit on their own.
    const now = Date.now;
    let elapsed = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now() + elapsed);
    const spy = vi.spyOn(process, "kill").mockImplementation((target, signal) => {
      if (target !== pid) return kill(target, signal);
      if (signal === 0) elapsed += 1500;
      throw Object.assign(new Error("not permitted"), { code: "EPERM" });
    });
    try {
      const attempt = async () => {
        elapsed = 0;
        spy.mockClear();
        await expect(terminals.holdClosed(keyOf("one"))).rejects.toThrow("could not be stopped");
        const signals = spy.mock.calls.filter(([target, signal]) => target === pid && signal !== 0).map(([, signal]) => signal);
        expect(signals).toEqual(["SIGHUP", "SIGCONT", "SIGTERM", "SIGCONT", "SIGKILL", "SIGKILL"]);
      };
      await attempt();
      expect(await terminals.useOf(keyOf("one"))).toMatchObject({ foreground: null, background: 1 });
      await attempt();
    } finally {
      clock.mockRestore();
      spy.mockRestore();
    }
    (await terminals.holdClosed(keyOf("one")))();
    expect(isAlive(pid)).toBe(false);
    expect(await terminals.useOf(keyOf("one"))).toBeNull();
  });

  test("another discussion of the same implementation can stop a shell whose folder was replaced", async () => {
    const { bindings, resolve } = await createWorld("one");
    const { terminals, show } = createTerminals(() => resolve("one"));
    const first = await show("first");
    await waitForShell(first);
    terminals.hide(first.viewId);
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

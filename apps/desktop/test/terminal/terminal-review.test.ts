import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import headless from "@xterm/headless";
import { describe, expect, test, vi } from "vitest";
import { drawScreen, splitOpenSequence } from "../../src/main/terminal/screen.ts";
import { SerializeAddon } from "../../src/main/terminal/serialize-addon.js";
import { createTerminals, createWorld, isAlive } from "./support.ts";
import { pidIn, until } from "./terminals-setup.ts";

describe("what a review found", () => {
  test("a program is not held back by a window that nobody sees, and the screen is complete afterwards", async () => {
    const { bindings, resolve } = await createWorld("one");
    const { terminals, open } = createTerminals(resolve);
    const one = await open("one", { isSlow: true });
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
    const { terminals, open } = createTerminals(resolve);
    const one = await open("one");
    await until(() => one.text().includes("$ "));
    // A screen is drawn once an empty write is through. Holding those keeps the first drawing open until the second wake.
    const write = headless.Terminal.prototype.write;
    const held: (() => void)[] = [];
    const spy = vi.spyOn(headless.Terminal.prototype, "write").mockImplementation(function (this: InstanceType<typeof headless.Terminal>, data, done) {
      if (data === "") held.push(() => write.call(this, data, done));
      else write.call(this, data, done);
    });
    try {
      for (const name of ["x", "y"]) {
        terminals.setVisible(one.viewId, false);
        one.type(`echo ${name}-$((1+1))\n`);
        await until(() => spy.mock.calls.some(([data]) => String(data).includes(`${name}-2`)));
        terminals.setVisible(one.viewId, true);
      }
      expect(held).toHaveLength(2);
    } finally {
      spy.mockRestore();
      for (const release of held) release();
    }
    one.type("echo z-$((1+1))\n");
    await until(() => one.text().includes("z-2"));
    expect(one.text()).toContain("y-2");
    // The one from the start, and one for both wakes.
    expect(one.events.filter(({ type }) => type === "screen")).toHaveLength(2);
  });

  test("a program that a trap starts while the shell is stopped is stopped too", async () => {
    const { resolve } = await createWorld();
    const { terminals, open } = createTerminals(resolve);
    const one = await open("own");
    // Other worktrees can run this test at the same time.
    const trap = `octave-trap-${process.pid}`;
    one.type(`trap "nohup '${process.execPath}' -e 'setInterval(() => {}, 1000)' ${trap} >/dev/null 2>&1 &" EXIT; echo set-$((1+1))\n`);
    await until(() => one.text().includes("set-2"));
    const running = () => execFileSync("/bin/ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8" }).split("\n").filter((line) => line.endsWith(` ${trap}`)).map((line) => Number.parseInt(line, 10));
    try {
      expect(await terminals.close()).toEqual([]);
      expect(running()).toEqual([]);
    } finally {
      for (const pid of running()) process.kill(pid, "SIGKILL");
    }
  });

  test("a program of another user is named, and a second try does not forget it", async () => {
    const { resolve } = await createWorld();
    const { terminals, open, left } = createTerminals(resolve);
    const one = await open("own");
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
      for (let attempt = 0; attempt < 2; attempt += 1) {
        elapsed = 0;
        spy.mockClear();
        await expect(terminals.holdClosed("own")).rejects.toThrow("sleep could not be ended");
        const signals = spy.mock.calls.filter(([target, signal]) => target === pid && signal !== 0).map(([, signal]) => signal);
        expect(signals).toEqual(["SIGHUP", "SIGCONT", "SIGTERM", "SIGCONT", "SIGKILL", "SIGKILL"]);
      }
      expect(left).toEqual(["sleep", "sleep"]);
    } finally {
      clock.mockRestore();
      spy.mockRestore();
    }
    (await terminals.holdClosed("own"))();
    expect(isAlive(pid)).toBe(false);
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

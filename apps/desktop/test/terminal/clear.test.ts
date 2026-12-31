import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import headless from "@xterm/headless";
import type { TerminalEvent } from "@octave/contracts/terminal";
import { describe, expect, test, vi } from "vitest";
import * as processTree from "../../src/main/terminal/process-tree.ts";
import { clearAroundLine } from "../../src/main/terminal/screen.ts";
import { createFolder, createTerminals, createWorld, placeOf } from "./support.ts";
import { until } from "./terminals-setup.ts";

vi.mock("../../src/main/terminal/process-tree.ts", { spy: true });

const size = { cols: 40, rows: 12 };
const wait = { timeout: 10_000, interval: 20 };
const pause = (time: number) => new Promise((resolve) => setTimeout(resolve, time));
const write = (screen: headless.Terminal, data: string) => new Promise<void>((done) => screen.write(data, done));
const createScreen = () => new headless.Terminal({ ...size, scrollback: 5000, allowProposedApi: true });

/** Every row that can be read or scrolled to, without the empty ones at the end. `~` continues the row above. */
function rowsOf({ buffer: { active } }: headless.Terminal) {
  const rows = Array.from({ length: active.length }, (_, index) => active.getLine(index)!).map((line) => `${line.isWrapped ? "~" : ""}${line.translateToString(true).trimEnd()}`);
  while (rows.at(-1) === "") rows.pop();
  return rows;
}

type World = ReturnType<typeof createTerminals>;

/** Draws and answers as the page does. */
function createPage({ terminals }: World) {
  const viewId = randomUUID();
  const screen = createScreen();
  screen.onData((data) => terminals.input(viewId, data));
  const send = (event: TerminalEvent) => {
    if (event.type === "state") return;
    if (event.type === "screen") screen.write("", () => screen.reset());
    screen.write(event.data, () => event.type === "output" && terminals.reportDrawn(viewId, event.data.length));
  };
  return { viewId, viewer: { owner: {}, send }, rows: () => rowsOf(screen), cursor: () => [screen.buffer.active.cursorX, screen.buffer.active.cursorY], type: (data: string) => terminals.input(viewId, data), clear: () => terminals.clear(viewId) };
}

async function openShell(world: World) {
  const tabId = randomUUID();
  const page = createPage(world);
  await world.terminals.startShell({ ...placeOf("own"), tabId, viewId: page.viewId, ...size }, page.viewer);
  return { ...page, tabId };
}

/** What a view gets that comes later, which only the copy in the main process knows. */
async function rowsLater(world: World, tabId: string) {
  const page = createPage(world);
  world.terminals.show(tabId, page.viewId, size, page.viewer);
  await until(() => page.rows().length > 0);
  await pause(50);
  return page.rows();
}

const fish = ["/opt/homebrew/bin/fish", "/usr/local/bin/fish", "/usr/bin/fish"].find((file) => existsSync(file));
const shells = {
  zsh: { file: "/bin/zsh", args: ["-f"], setup: "PROMPT=$'first line\\n> '" },
  bash: { file: "/bin/bash", args: ["--noprofile", "--norc", "-i"], setup: "PS1='first line\\n> '" },
  fish: { file: fish ?? "", args: ["--no-config"], setup: "function fish_prompt; echo first line; echo -n '> '; end" },
};

async function openWith(name: keyof typeof shells) {
  const { resolve } = await createWorld();
  const { file, args, setup } = shells[name];
  const world = createTerminals(resolve, createFolder(), { shell: { file, args }, env: { HOME: createFolder(), HISTFILE: "", BASH_SILENCE_DEPRECATION_WARNING: "1" } });
  const shell = await openShell(world);
  await until(() => shell.rows().length > 0);
  await pause(300);
  shell.type(`${setup}\r`);
  await expect.poll(() => shell.rows().slice(-2), wait).toEqual(["first line", ">"]);
  return { world, shell };
}

// Only macOS has the shortcut, and the `stty` that this depends on.
describe.skipIf(process.platform !== "darwin")("clearing", () => {
  for (const name of ["zsh", "bash", "fish"] as const) {
    test.skipIf(name === "fish" && !fish)(`${name} keeps its whole prompt and a half-typed command`, async () => {
      const { world, shell } = await openWith(name);
      shell.type("seq 1 50\r");
      await until(() => shell.rows().includes("50") && shell.rows().at(-1) === ">");
      await shell.clear();
      await expect.poll(shell.rows, wait).toEqual(["first line", ">"]);
      await shell.clear();
      await pause(100);
      expect(shell.rows()).toEqual(["first line", ">"]);

      // With a job in the background, and a command on two rows.
      shell.type("sleep 300 &\r");
      await until(() => shell.rows().length > 3 && shell.rows().at(-1) === ">");
      const word = "abcdefghij".repeat(4);
      const typed = `echo ${word} old`;
      shell.type(typed);
      const command = ["first line", `> ${typed}`.slice(0, 40), `> ${typed}`.slice(40)];
      // Some shells move to the second row themselves, so it is not always marked.
      const rows = () => shell.rows().map((row) => row.replace(/^~/, ""));
      await expect.poll(() => rows().slice(-3), wait).toEqual(command);
      const [column] = shell.cursor();
      await shell.clear();
      await expect.poll(rows, wait).toEqual(command);
      await expect.poll(shell.cursor, wait).toEqual([column, 2]);
      expect((await rowsLater(world, shell.tabId)).map((row) => row.replace(/^~/, ""))).toEqual(command);

      // Edited and run, right after the key.
      world.terminals.show(shell.tabId, shell.viewId, size, shell.viewer);
      const isCleared = shell.clear();
      shell.type("\x7f\x7f\x7fnew\r");
      await isCleared;
      await expect.poll(() => rows().slice(3, 5), wait).toEqual([word, " new"]);
    });
  }

  test("a busy computer, where looking at the programs takes long, still keeps the whole prompt", async () => {
    const { shell } = await openWith("zsh");
    shell.type("seq 1 50\r");
    await until(() => shell.rows().includes("50") && shell.rows().at(-1) === ">");
    const list = vi.mocked(processTree.listProcesses);
    const { listProcesses } = await vi.importActual<typeof processTree>("../../src/main/terminal/process-tree.ts");
    list.mockImplementation(async () => {
      await pause(1500);
      return listProcesses();
    });
    try {
      await shell.clear();
      await expect.poll(shell.rows, wait).toEqual(["first line", ">"]);
    } finally {
      list.mockRestore();
    }
  });

  test("bash in vi mode takes the key as text, and gets it back", async () => {
    const { shell } = await openWith("bash");
    shell.type("set -o vi\r");
    await until(() => shell.rows().filter((row) => row === "first line").length === 2);
    shell.type("echo a$((1+1))");
    await expect.poll(() => shell.rows().at(-1), wait).toBe("> echo a$((1+1))");
    await shell.clear();
    await expect.poll(shell.rows, wait).toEqual(["> echo a$((1+1))"]);
    shell.type("b\r");
    await until(() => shell.rows().includes("a2b"));
  });

  test("a program gets no key, and its line stays with all of its rows", async () => {
    const { world, shell } = await openWith("zsh");
    // Shows every key that arrives.
    shell.type("cat -v\r");
    await until(() => world.tab(shell.tabId)?.status === "running");
    shell.type("one\r");
    await until(() => shell.rows().filter((row) => row === "one").length === 2);
    const typed = "abcdefghij".repeat(5);
    shell.type(typed);
    await expect.poll(() => shell.rows().at(-1), wait).toBe(`~${typed.slice(40)}`);
    await shell.clear();
    await expect.poll(shell.rows, wait).toEqual([typed.slice(0, 40), `~${typed.slice(40)}`]);
    shell.type("!\r");
    await until(() => shell.rows().length === 4);
    const lines = [typed.slice(0, 40), `~${typed.slice(40)}!`];
    expect(shell.rows()).toEqual([...lines, ...lines]);
    expect(await rowsLater(world, shell.tabId)).toEqual([...lines, ...lines]);
  });

  test("what a shell asks for itself does not get the key either", async () => {
    const { shell } = await openWith("bash");
    shell.type("read -p 'Name: ' name; echo \"<$name>\" | cat -v\r");
    await expect.poll(() => shell.rows().at(-1), wait).toBe("Name:");
    shell.type("shop");
    await expect.poll(() => shell.rows().at(-1), wait).toBe("Name: shop");
    await shell.clear();
    await expect.poll(shell.rows, wait).toEqual(["Name: shop"]);
    shell.type("\r");
    await until(() => shell.rows().includes("<shop>"));
  });

  test("a program that writes all the time goes on, and nothing is lost between the views", async () => {
    const { world, shell } = await openWith("bash");
    shell.type("for i in $(seq 1 1500); do echo n$i; sleep 0; done | cat; echo all-$((1+1))\r");
    await until(() => shell.rows().includes("n300"));
    await shell.clear();
    // The prompt comes a moment after the last output.
    await until(() => shell.rows().includes("all-2") && shell.rows().at(-1) === ">");
    const rows = shell.rows();
    const numbers = rows.filter((row) => /^n\d+$/.test(row)).map((row) => Number(row.slice(1)));
    expect(numbers).toEqual(Array.from({ length: numbers.length }, (_, index) => 1501 - numbers.length + index));
    expect(numbers).not.toContain(300);
    expect(await rowsLater(world, shell.tabId)).toEqual(rows);
  });

  test("a program in full screen keeps everything", async () => {
    const { shell } = await openWith("zsh");
    shell.type("seq 1 5; vim -u NONE -i NONE\r");
    await until(() => shell.rows().some((row) => row=== "~"));
    await pause(300);
    const before = shell.rows();
    await shell.clear();
    await pause(200);
    expect(shell.rows()).toEqual(before);
    shell.type(":q\r");
    await expect.poll(() => shell.rows().slice(-3), wait).toEqual(["5", "first line", ">"]);
  });

  test("a saved command leaves nothing after its end", async () => {
    const { resolve } = await createWorld();
    const world = createTerminals(resolve);
    const id = await world.save({ command: "seq 1 50" });
    const result = await world.run("own", id);
    const tabId = result.status === "started" ? result.tabId : "";
    const page = createPage(world);
    world.terminals.show(tabId, page.viewId, size, page.viewer);
    await until(() => page.rows().at(-1) === "Finished");
    await page.clear();
    await until(() => page.rows().length === 0);
    const later = createPage(world);
    world.terminals.show(tabId, later.viewId, size, later.viewer);
    await pause(200);
    expect(later.rows()).toEqual([]);
  });
});

describe("the line that stays", () => {
  test("keeps its colors, the place of the cursor, and what is below goes", async () => {
    const screen = createScreen();
    await write(screen, `${"old\r\n".repeat(30)}\x1b[31mred\x1b[0m line\r\nbelow\r\nbelow\x1b[2A\x1b[5G`);
    await write(screen, clearAroundLine(screen));
    expect(rowsOf(screen)).toEqual(["red line"]);
    expect([screen.buffer.active.cursorX, screen.buffer.active.cursorY]).toEqual([4, 0]);
    expect(screen.buffer.active.getLine(0)!.getCell(0)!.getFgColor()).toBe(1);
    await write(screen, clearAroundLine(screen));
    expect(rowsOf(screen)).toEqual(["red line"]);
  });

  test("goes on in the next row when it is full", async () => {
    for (const last of ["x", "値"]) {
      const screen = createScreen();
      const full = `${"a".repeat(40 - (last === "x" ? 1 : 2))}${last}`;
      await write(screen, `old\r\n${full}`);
      await write(screen, clearAroundLine(screen));
      await write(screen, "next");
      expect(rowsOf(screen)).toEqual([full, "~next"]);
    }
  });

  test("a region that scrolls stays, and the second screen is left alone", async () => {
    const screen = createScreen();
    await write(screen, "old\r\n\x1b[2;5r\x1b[4;1Hline");
    await write(screen, clearAroundLine(screen));
    await write(screen, "\r\n1\r\n2\r\n3\r\n4\r\n5");
    expect(rowsOf(screen)).toEqual(["line", "2", "3", "4", "5"]);
    await write(screen, "\x1b[?1049h");
    expect(clearAroundLine(screen)).toBe("");
  });
});

import { InvalidTerminalCommandError, maxInput, parseTerminalCommand } from "@octave/contracts/terminal";
import { expect, test } from "vitest";
import { cleanEnvironment, shellEnvironment } from "../../src/main/terminal/environment.ts";
import { activityOf, ownedBy, type ProcessRow } from "../../src/main/terminal/process-tree.ts";

test("a page cannot add a path or a program to a command", () => {
  const open = { type: "terminal.open", discussionId: "one", viewId: "view", restart: false, cols: 80, rows: 24 };
  expect(parseTerminalCommand({ ...open, path: "/", shell: "/bin/evil" })).toEqual(open);
  expect(parseTerminalCommand({ type: "open-in.launch", discussionId: "one", destination: "finder", app: "/evil.app" })).toEqual({ type: "open-in.launch", discussionId: "one", destination: "finder" });
});

test("commands that are not valid are refused without their content", () => {
  const wrong = [null, "text", {}, { type: "terminal.run" }, { type: "open-in.launch", discussionId: "one", destination: "/bin/sh" }, { type: "terminal.resize", viewId: "view", cols: 0, rows: 24 }, { type: "terminal.resize", viewId: "view", cols: 1.5, rows: 24 }, { type: "terminal.input", viewId: "view", data: "secret".repeat(maxInput) }, { type: "terminal.stop", discussionId: "" }];
  for (const input of wrong) expect(() => parseTerminalCommand(input)).toThrow(InvalidTerminalCommandError);
  expect(() => parseTerminalCommand({ type: "terminal.input", viewId: "view", data: ["secret"] })).toThrow(/^The data of the terminal command is not valid$/);
});

test("the environment keeps what is the person's", () => {
  expect(cleanEnvironment({ PATH: "/bin", OCTAVE_LAUNCH: "{}", ELECTRON_RUN_AS_NODE: "1", GIT_DIR: "/x", npm_config_a: "b", NVM_DIR: "/n", GITHUB_USER: "me" })).toEqual({ PATH: "/bin", NVM_DIR: "/n", GITHUB_USER: "me" });
  expect(shellEnvironment({ PATH: "/bin", TMUX: "x" })).toEqual({ PATH: "/bin", LANG: "en_US.UTF-8", TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "Octave" });
  expect(shellEnvironment({ LC_ALL: "fr_FR.UTF-8" })).not.toHaveProperty("LANG");
});

const row = (pid: number, parent: number, more: Partial<ProcessRow> = {}): ProcessRow => ({ pid, parent, group: pid, foreground: 10, tty: "ttys001", started: "then", name: "fish", ...more });

test("processes are owned through their parents or the terminal, and a number that is used again is not", () => {
  const shell = row(10, 1);
  const rows = [shell, row(11, 10), row(12, 11, { tty: "??" }), row(13, 1), row(20, 1, { tty: "ttys002" }), row(21, 1, { tty: "??" })];
  expect(ownedBy([shell], 10, rows).map(({ pid }) => pid).sort()).toEqual([10, 11, 12, 13]);
  expect(ownedBy([shell], 10, [row(10, 1, { started: "later" }), row(11, 10)])).toEqual([]);
  // Without a terminal, all other programs without one would seem to belong to it.
  const lost = row(10, 1, { tty: "??" });
  expect(ownedBy([lost], 10, [lost, row(21, 1, { tty: "??" })])).toEqual([lost]);
});

test("activity names the program with the keyboard", () => {
  const busy = { foreground: 11 };
  expect(activityOf(10, "fish", [row(10, 1, { ...busy, name: "-fish" }), row(11, 10, { ...busy, name: "node" }), row(12, 11, { ...busy, group: 11, name: "esbuild" }), row(13, 10, { ...busy, name: "helper" })])).toEqual({ foreground: "node", background: 1 });
  expect(activityOf(10, "fish", [row(10, 1)])).toEqual({ foreground: null, background: 0 });
  expect(activityOf(10, "fish", [row(10, 1, { name: "vim" })])).toEqual({ foreground: "vim", background: 0 });
});

import { commandProblem, describeRun, InvalidTerminalCommandError, maxInput, parseTerminalCommand, type CommandDraft } from "@octave/contracts/terminal";
import { expect, test } from "vitest";
import { cleanEnvironment, shellEnvironment } from "../../src/main/terminal/environment.ts";
import { hasKeyboard, ownedBy, programsOf, type ProcessRow } from "../../src/main/terminal/process-tree.ts";

test("a page cannot add a path or a program to a command", () => {
  const start = { type: "terminal.start-shell", discussionId: "one", repositoryId: "repo", tabId: "tab", viewId: "view", cols: 80, rows: 24 };
  expect(parseTerminalCommand({ ...start, path: "/", shell: "/bin/evil" })).toEqual(start);
  const draft = { name: "Dev", command: "pnpm dev", port: { number: 5173, passes: true, variable: "PORT", mode: "free", busy: "ask" }, env: [{ name: "A", value: "b" }] };
  const save = { type: "terminal.save-command", discussionId: "one", repositoryId: "repo", commandId: null, draft };
  expect(parseTerminalCommand({ ...save, draft: { ...draft, folder: "/", env: [{ name: "A", value: "b", more: 1 }] } })).toEqual(save);
});

test("commands that are not valid are refused without their content", () => {
  const wrong = [null, "text", {}, { type: "terminal.run" }, { type: "terminal.resize", viewId: "view", cols: 0, rows: 24 }, { type: "terminal.resize", viewId: "view", cols: 1.5, rows: 24 }, { type: "terminal.input", viewId: "view", data: "secret".repeat(maxInput) }, { type: "terminal.clear" }, { type: "terminal.stop", tabId: "" }, { type: "terminal.order", discussionId: "one", repositoryId: "repo", tabIds: [1] }, { type: "terminal.restart", tabId: "tab", answer: { type: "kill" } }];
  for (const input of wrong) expect(() => parseTerminalCommand(input)).toThrow(InvalidTerminalCommandError);
  expect(() => parseTerminalCommand({ type: "terminal.input", viewId: "view", data: ["secret"] })).toThrow(/^The data of the terminal command is not valid$/);
});

test("the environment keeps what is the person's", () => {
  expect(cleanEnvironment({ PATH: "/bin", OCTAVE_LAUNCH: "{}", ELECTRON_RUN_AS_NODE: "1", GIT_DIR: "/x", npm_config_a: "b", NVM_DIR: "/n", GITHUB_USER: "me" })).toEqual({ PATH: "/bin", NVM_DIR: "/n", GITHUB_USER: "me" });
  expect(shellEnvironment({ PATH: "/bin", TMUX: "x" })).toEqual({ PATH: "/bin", LANG: "en_US.UTF-8", TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "Octave" });
  expect(shellEnvironment({ LC_ALL: "fr_FR.UTF-8" })).not.toHaveProperty("LANG");
});

const row = (pid: number, parent: number, more: Partial<ProcessRow> = {}): ProcessRow => ({ pid, parent, group: pid, foreground: 10, tty: "ttys001", started: "then", name: "fish", path: `/bin/${more.name ?? "fish"}`, ...more });

test("processes are owned through their parents or the terminal, and a number that is used again is not", () => {
  const shell = row(10, 1);
  const rows = [shell, row(11, 10), row(12, 11, { tty: "??" }), row(13, 1), row(20, 1, { tty: "ttys002" }), row(21, 1, { tty: "??" })];
  expect(ownedBy([shell], 10, rows).map(({ pid }) => pid).sort()).toEqual([10, 11, 12, 13]);
  expect(ownedBy([shell], 10, [row(10, 1, { started: "later" }), row(11, 10)])).toEqual([]);
  // Without a terminal, all other programs without one would seem to belong to it.
  const lost = row(10, 1, { tty: "??" });
  expect(ownedBy([lost], 10, [lost, row(21, 1, { tty: "??" })])).toEqual([lost]);
});

test("what has detached itself is found, and an app with a window of its own is left alone", () => {
  const shell = row(10, 9);
  const lost = { tty: "??", path: "/usr/local/bin/node" };
  const editor = { tty: "??", path: "/Applications/Editor.app/Contents/MacOS/Editor" };
  const rows = [shell, row(30, 1, lost), row(31, 30, lost), row(40, 1, editor), row(41, 40, { ...lost, path: "/Applications/Editor.app/Contents/Frameworks/Helper" }), row(42, 41, lost), row(50, 10, editor)];
  expect(ownedBy([shell], 10, rows, new Set([30, 40, 41, 42])).map(({ pid }) => pid).sort()).toEqual([10, 30, 31, 50]);
});

test("the programs of a shell are its jobs, the one with the keyboard first", () => {
  const busy = { foreground: 11 };
  const names = (rows: ProcessRow[]) => programsOf(10, "fish", rows).map(({ name }) => name);
  const keeper = row(9, 1, { name: "sh" });
  expect(names([keeper, row(10, 9, { ...busy, name: "-fish" }), row(13, 10, { ...busy, name: "watcher" }), row(11, 10, { ...busy, name: "node" }), row(12, 11, { ...busy, group: 11, name: "esbuild" })])).toEqual(["node", "watcher"]);
  expect(names([keeper, row(10, 9), row(12, 10, { name: "gitstatusd-darwin-arm64" }), row(14, 10)])).toEqual([]);
  expect(names([keeper, row(10, 9, { name: "vim" })])).toEqual(["vim"]);
  // Some people start another shell from the settings of their login shell.
  expect(names([keeper, row(10, 9, { name: "zsh" })])).toEqual([]);
  expect(names([keeper, row(10, 9, { ...busy, name: "zsh" }), row(11, 10, { ...busy, name: "node" })])).toEqual(["node"]);
  // Its parent has ended, and the shell still knows it as a job.
  expect(names([keeper, row(10, 9), row(20, 1, { name: "server" })])).toEqual(["server"]);
});

test("a shell has the keyboard only while nothing else is in front or in its own group", () => {
  const keeper = row(9, 1, { name: "sh" });
  const check = (...rows: ProcessRow[]) => hasKeyboard(10, "fish", [keeper, ...rows]);
  expect(check(row(10, 9, { name: "-fish" }))).toBe(true);
  // In the background.
  expect(check(row(10, 9), row(11, 10, { name: "node" }))).toBe(true);
  expect(check(row(10, 9, { foreground: 11 }), row(11, 10, { foreground: 11, name: "node" }))).toBe(false);
  // Started by a key of the shell, and through a copy of it.
  expect(check(row(10, 9), row(11, 10, { group: 10 }), row(12, 11, { group: 10, name: "fzf" }))).toBe(false);
  expect(check(row(10, 9), row(11, 10, { group: 10 }), row(12, 10, { group: 10, name: "gitstatusd-darwin-arm64" }))).toBe(true);
  // `exec` has put it in the place of the shell.
  expect(check(row(10, 9, { name: "vim" }))).toBe(false);
  expect(check(row(10, 9, { name: "zsh" }))).toBe(true);
  expect(hasKeyboard(10, "fish", [])).toBe(false);
});

const draft: CommandDraft = { name: "Dev", command: "pnpm dev --port $PORT", port: { number: 5173, passes: true, variable: "PORT", mode: "default", busy: "ask" }, env: [{ name: "TOKEN", value: "secret" }] };

test("a command says what is wrong with it", () => {
  const problems: [change: Partial<CommandDraft>, problem: string | undefined][] = [
    [{}, undefined],
    [{ name: " " }, "Give the command a name."],
    [{ command: "" }, "Write the command to run."],
    [{ env: [{ name: "", value: "x" }] }, "Every variable needs a name."],
    [{ env: [{ name: "a-b", value: "x" }] }, "“a-b” is not a valid variable name."],
    [{ env: [{ name: "A", value: "x" }, { name: "A", value: "y" }] }, "A is there twice."],
    [{ env: [{ name: "PORT", value: "1" }] }, "Octave already sets PORT to the port. Remove it from the list, or use another name for the port."],
    [{ port: { ...draft.port!, number: 70000 } }, "Choose a port from 1 to 65535."],
    [{ port: { ...draft.port!, variable: "" } }, "“” is not a valid variable name."],
    [{ env: [{ name: "PORT", value: "1" }], port: { ...draft.port!, passes: false } }, undefined],
  ];
  for (const [change, problem] of problems) expect(commandProblem({ ...draft, ...change })).toBe(problem);
});

test("a run is described without the values of its variables", () => {
  expect(describeRun(draft, 5173)).toBe("TOKEN=… PORT=5173 pnpm dev --port $PORT");
  expect(describeRun({ ...draft, port: { ...draft.port!, passes: false } }, 5173)).toBe("TOKEN=… pnpm dev --port $PORT");
});

import { execFile } from "node:child_process";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export interface ProcessRow {
  pid: number;
  parent: number;
  group: number;
  /** The group that has the keyboard of this process's terminal. */
  foreground: number;
  tty: string;
  /** Together with the number it names one process. Numbers are used again. */
  started: string;
  name: string;
  path: string;
}

/**
 * For a name, `ps` on macOS searches all of `/dev` once for each process, and the opening of other terminals holds it up
 * there. With many programs that took seconds, and a stop looked like a failure. The number is known at once.
 */
const terminalField = process.platform === "darwin" ? "tdev" : "tty";

/** macOS names its terminals after the second part of their number. */
const terminalName = (field: string) => field.replace(/^16\/(\d+)$/, (_, number: string) => `ttys${number.padStart(3, "0")}`);

/** Undefined when it cannot be known. */
export function listProcesses(): Promise<ProcessRow[] | undefined> {
  return new Promise((done) => {
    execFile("/bin/ps", ["-axo", `pid=,ppid=,pgid=,tpgid=,${terminalField}=,lstart=,comm=`], { env: { LC_ALL: "C", TZ: "UTC" }, maxBuffer: 32 * 1024 * 1024, timeout: 5000 }, (error, output) => {
      done(error ? undefined : output.split("\n").flatMap(parseRow));
    });
  });
}

function parseRow(line: string): ProcessRow[] {
  const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(line);
  if (!match) return [];
  const [, pid, parent, group, foreground, tty = "", started = "", name = ""] = match;
  // It has ended, and only its parent has not asked for the result yet.
  if (/^\(.*\)$|<defunct>/.test(name.trim())) return [];
  return [{ pid: Number(pid), parent: Number(parent), group: Number(group), foreground: Number(foreground), tty: terminalName(tty), started, name: basename(name.trim()), path: name.trim() }];
}

export function stillRunning(known: readonly ProcessRow[], rows: readonly ProcessRow[]) {
  return rows.filter((row) => known.some(({ pid, started }) => pid === row.pid && started === row.started));
}

const isTerminal = (tty: string) => /\d/.test(tty);

/**
 * An app that was opened from the terminal, such as an editor with `code .`. It has a window of its own and is the
 * person's, although it got the variables of the shell. What a terminal really runs has a parent there, or its tty.
 */
const isOpenedApp = ({ parent, tty, path }: ProcessRow) => parent === 1 && !isTerminal(tty) && path.includes(".app/Contents/");

/**
 * Everything that belongs to a terminal: what was seen there before, what is attached to it, what has detached
 * itself, and all that they started. `keeper` is the process that holds the terminal open.
 */
export function ownedBy(known: readonly ProcessRow[], keeper: number | undefined, rows: readonly ProcessRow[], detached: ReadonlySet<number> = new Set()): ProcessRow[] {
  const owned = new Set(stillRunning(known, rows));
  const tty = [...owned].find(({ pid }) => pid === keeper)?.tty;
  if (tty !== undefined && isTerminal(tty)) for (const row of rows) if (row.tty === tty) owned.add(row);
  if (detached.size > 0) {
    const byId = new Map(rows.map((row) => [row.pid, row]));
    const isInOpenedApp = (row: ProcessRow) => {
      const seen = new Set<ProcessRow>();
      for (let at: ProcessRow | undefined = row; at && !seen.has(at); at = byId.get(at.parent)) {
        if (isOpenedApp(at)) return true;
        seen.add(at);
      }
      return false;
    };
    for (const row of rows) if (detached.has(row.pid) && !isInOpenedApp(row)) owned.add(row);
  }
  // A set also visits what is added on the way.
  for (const { pid } of owned) for (const row of rows) if (row.parent === pid) owned.add(row);
  return [...owned];
}

export const knownShells: ReadonlySet<string> = new Set(["bash", "dash", "fish", "ksh", "sh", "zsh"]);

/** Programs that some shells and prompts keep for themselves. */
const helpers = /^gitstatusd/;

/** What a person would say runs in a shell, the program with the keyboard first. Empty while the shell waits for a command. */
export function programsOf(shell: number, shellName: string, owned: readonly ProcessRow[]): ProcessRow[] {
  const root = owned.find(({ pid }) => pid === shell);
  if (!root) return [];
  const nameOf = ({ name }: ProcessRow) => name.replace(/^-/, "");
  const own = nameOf(root);
  // `exec` puts a program in the place of the shell. Some people start another shell in that way.
  if (own !== shellName && !knownShells.has(own)) return [root];
  const byId = new Map(owned.map((row) => [row.pid, row]));
  // A shell gives each command a group of its own, and its first process has the number of that group. The shell itself
  // also starts copies of itself, for example to draw a prompt.
  const jobs = owned.filter((row) => {
    if (row === root || row.pid === root.parent || helpers.test(row.name)) return false;
    const parent = byId.get(row.parent);
    const isTop = parent === undefined || parent === root || (nameOf(parent) === own && parent.group === row.group);
    return isTop && (nameOf(row) !== own || row.group === root.foreground);
  });
  return jobs.toSorted((left, right) => Number(right.group === root.foreground) - Number(left.group === root.foreground));
}

/** Whether the shell itself has the keyboard, and not a program or something that the shell runs in its own group. */
export function hasKeyboard(shell: number, shellName: string, owned: readonly ProcessRow[]): boolean {
  const root = owned.find(({ pid }) => pid === shell);
  if (!root || root.group !== root.foreground) return false;
  const nameOf = ({ name }: ProcessRow) => name.replace(/^-/, "");
  const own = nameOf(root);
  if (own !== shellName && !knownShells.has(own)) return false;
  // A search such as `fzf` on Ctrl+R shares the group of the shell. So do its copies, which draw prompts.
  return !owned.some((row) => row !== root && row.pid !== root.parent && row.group === root.group && nameOf(row) !== own && !helpers.test(row.name));
}

/**
 * Whether a line is being edited on this terminal: keys arrive one by one, and are not printed by the system. While a
 * shell runs something of its own, such as `read`, it is the other way around. Only macOS has this form of `stty`.
 */
export function isEditingLine(tty: string): Promise<boolean> {
  if (!isTerminal(tty)) return Promise.resolve(false);
  return new Promise((done) => {
    execFile("/bin/stty", ["-a", "-f", `/dev/${tty}`], { env: { LC_ALL: "C" }, timeout: 1000 }, (error, output) => done(!error && /(^|\s)-icanon\s/.test(output) && /(^|\s)-echo\s/.test(output)));
  });
}

/** Set for every shell, so a program that was started from it can be recognized. */
export const markVariable = "OCTAVE_TERMINAL_ID";

/** Which of these programs have one of the marks. macOS shows the variables of most programs, but not of its own, such as `sleep`. */
function listMarked(marks: readonly string[], among: readonly number[]): Promise<number[]> {
  if (process.platform !== "darwin" || marks.length === 0 || among.length === 0) return Promise.resolve([]);
  return new Promise((done) => {
    execFile("/bin/ps", ["-wwE", "-o", "pid=,command=", "-p", among.join(",")], { env: { LC_ALL: "C" }, maxBuffer: 64 * 1024 * 1024, timeout: 5000 }, (_error, output) => {
      const lines = output.split("\n").filter((line) => marks.some((mark) => line.includes(`${markVariable}=${mark}`)));
      done(lines.map((line) => Number.parseInt(line, 10)));
    });
  });
}

/** Which of these programs can still write to a terminal, although it is not theirs any more. */
function listWriters(tty: string | undefined, among: readonly number[]): Promise<number[]> {
  if (tty === undefined || !isTerminal(tty) || among.length === 0) return Promise.resolve([]);
  return new Promise((done) => {
    // It also fails when it finds nothing.
    execFile("/usr/sbin/lsof", ["-nP", "-t", "-a", "-p", among.join(","), `/dev/${tty}`], { env: { LC_ALL: "C" }, timeout: 5000 }, (_error, output) => done(output.split("\n").filter(Boolean).map(Number)));
  });
}

/** For a clock that was corrected in between. In milliseconds. */
const clockMargin = 10_000;

/**
 * What has left the terminal of `keeper` on purpose, as a daemon does, and can still be recognized. Such a program, or
 * one above it, has lost its parent, and started after the terminal. Looking closely only at these keeps a stop quick
 * on a busy computer, where a look at every program can take seconds.
 */
export async function listDetached(keeper: number | undefined, marks: readonly string[], since: number, rows: readonly ProcessRow[]): Promise<Set<number>> {
  // Octave holds the other end. Everything with a parent is found through it, and could be Octave's own.
  const orphans = rows.filter(({ parent, started }) => parent === 1 && !(Date.parse(`${started} UTC`) < since - clockMargin)).map(({ pid }) => pid);
  const children = Map.groupBy(rows, ({ parent }) => parent);
  const all = new Set(orphans);
  for (const pid of all) for (const child of children.get(pid) ?? []) all.add(child.pid);
  const [marked, writers] = await Promise.all([listMarked(marks, [...all]), listWriters(rows.find(({ pid }) => pid === keeper)?.tty, orphans)]);
  return new Set([...marked, ...writers]);
}

interface Step {
  signal: NodeJS.Signals;
  /** In milliseconds. */
  wait: number;
}
const byForce: Step[] = [
  { signal: "SIGKILL", wait: 1500 },
  // For what a program started in the last moment before. Nothing is left then that could start more.
  { signal: "SIGKILL", wait: 1500 },
];
/** As if the window of a terminal closed, then the usual request to end, then without a choice. */
export const closing: readonly Step[] = [{ signal: "SIGHUP", wait: 1500 }, { signal: "SIGTERM", wait: 1500 }, ...byForce];
/** As with Ctrl+C, which gives a server the time to clean up. */
export const interrupting: readonly Step[] = [{ signal: "SIGINT", wait: 3000 }, { signal: "SIGTERM", wait: 1500 }, ...byForce];

interface EndRequest {
  /** Undefined when it has ended, and only what it left is to be stopped. */
  keeper: number | undefined;
  marks: readonly string[];
  known: readonly ProcessRow[];
  /** When the first of the terminals started. */
  since: number;
  steps?: readonly Step[];
}

/** Ends a terminal and all that belongs to it. Resolves to what still runs, or to undefined when that cannot be known. */
export async function endTerminal({ keeper, marks, known, since, steps = closing }: EndRequest): Promise<ProcessRow[] | undefined> {
  let rows = await listProcesses();
  if (!rows) {
    if (keeper !== undefined) signal(keeper, "SIGHUP");
    return undefined;
  }
  let owned = [...known, ...rows.filter(({ pid, parent }) => pid === keeper && parent === process.pid)];
  const groups = new Set<number>();
  const find = async (all: readonly ProcessRow[]) => {
    const found = new Set(ownedBy(owned, keeper, all, await listDetached(keeper, marks, since, all)));
    // What a trap of the shell started has lost its parent and its terminal, and still is in one of these groups.
    if (found.size > 0) for (const row of all) if (groups.has(row.group)) found.add(row);
    for (const { group } of found) groups.add(group);
    return [...found];
  };

  for (const step of steps) {
    owned = await find(rows);
    if (owned.length === 0) return [];
    const others = owned.filter(({ pid }) => pid !== keeper);
    // The keeper goes last. Until then, everything that is attached to the terminal can be found.
    const isForced = step.signal === "SIGKILL";
    await signalAll(isForced ? owned : others, step);
    rows = await listProcesses();
    if (!rows) return undefined;
    if (isForced || keeper === undefined) continue;
    owned = await find(rows);
    if (owned.some(({ pid }) => pid !== keeper)) continue;
    await signalAll(owned, byForce[0]!);
    rows = await listProcesses();
    if (!rows) return undefined;
  }
  return find(rows);
}

/** Ends these programs only. Resolves to those that still run, or to undefined when that cannot be known. */
export async function endPrograms(programs: readonly ProcessRow[], steps: readonly Step[]): Promise<ProcessRow[] | undefined> {
  let left = [...programs];
  for (const step of steps) {
    const rows = await listProcesses();
    if (!rows) return undefined;
    left = stillRunning(left, rows);
    if (left.length === 0) return [];
    await signalAll(left, step);
  }
  const rows = await listProcesses();
  return rows && stillRunning(left, rows);
}

async function signalAll(rows: readonly ProcessRow[], step: Step) {
  for (const { pid } of rows) {
    signal(pid, step.signal);
    // A program that was paused with Ctrl+Z receives nothing until it goes on.
    if (step.signal !== "SIGKILL") signal(pid, "SIGCONT");
  }
  for (const end = Date.now() + step.wait; Date.now() < end && rows.some(({ pid }) => isAlive(pid)); ) await sleep(50);
}

function signal(pid: number, name: NodeJS.Signals) {
  try {
    process.kill(pid, name);
  } catch {
    // It ended by itself, or belongs to another user, as with sudo. What is left is counted at the end.
  }
}

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Not allowed to ask means that it is there.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

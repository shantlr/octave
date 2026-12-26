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
}

/** Undefined when it cannot be known. */
export function listProcesses(): Promise<ProcessRow[] | undefined> {
  return new Promise((done) => {
    execFile("/bin/ps", ["-axo", "pid=,ppid=,pgid=,tpgid=,tty=,lstart=,comm="], { env: { LC_ALL: "C", TZ: "UTC" }, maxBuffer: 32 * 1024 * 1024, timeout: 5000 }, (error, output) => {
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
  return [{ pid: Number(pid), parent: Number(parent), group: Number(group), foreground: Number(foreground), tty, started, name: basename(name.trim()) }];
}

export function stillRunning(known: readonly ProcessRow[], rows: readonly ProcessRow[]) {
  return rows.filter((row) => known.some(({ pid, started }) => pid === row.pid && started === row.started));
}

const isTerminal = (tty: string) => /\d/.test(tty);

/**
 * Everything that belongs to these processes: their descendants, and what else is attached to the terminal of the
 * shell, such as a program whose parent has ended. A program that left both on purpose is no longer Octave's.
 */
export function ownedBy(roots: readonly ProcessRow[], shell: number | undefined, rows: readonly ProcessRow[]): ProcessRow[] {
  const owned = new Set(stillRunning(roots, rows));
  const tty = [...owned].find(({ pid }) => pid === shell)?.tty;
  if (tty !== undefined && isTerminal(tty)) for (const row of rows) if (row.tty === tty) owned.add(row);
  // A set also visits what is added on the way.
  for (const { pid } of owned) for (const row of rows) if (row.parent === pid) owned.add(row);
  return [...owned];
}

export interface TerminalActivity {
  /** The program that has the keyboard, such as `node`. Null while the shell waits for a command. */
  foreground: string | null;
  /** Other programs that the shell started. Some shells always have a helper of their own. */
  background: number;
}

export function activityOf(shell: number, shellName: string, rows: readonly ProcessRow[]): TerminalActivity {
  const root = rows.find(({ pid }) => pid === shell);
  if (!root) return { foreground: null, background: 0 };
  const others = ownedBy([root], shell, rows).filter((row) => row !== root);
  // A shell gives each command a group of its own.
  const front = others.filter(({ group, tty }) => tty === root.tty && group === root.foreground && group !== root.group);
  // `exec` puts a program in the place of the shell. The name of a login shell starts with a hyphen.
  const replaced = root.name.replace(/^-/, "") === shellName ? null : root.name;
  return { foreground: (front.find(({ pid, group }) => pid === group) ?? front[0])?.name ?? replaced, background: others.length - front.length };
}

/** Set for every shell, so a program that was started from it can be recognized. */
export const markVariable = "OCTAVE_TERMINAL_ID";

/** macOS shows the variables of most programs, but not of its own, such as `sleep`. */
function listMarked(mark: string): Promise<Set<number>> {
  if (process.platform !== "darwin") return Promise.resolve(new Set());
  return new Promise((done) => {
    execFile("/bin/ps", ["-axwwE", "-o", "pid=,command="], { env: { LC_ALL: "C" }, maxBuffer: 64 * 1024 * 1024, timeout: 5000 }, (error, output) => {
      const lines = error ? [] : output.split("\n").filter((line) => line.includes(`${markVariable}=${mark}`));
      done(new Set(lines.map((line) => Number.parseInt(line, 10))));
    });
  });
}

/** First as if the window of a terminal closed, then the usual request to end, then without a choice. In milliseconds. */
const steps = [
  { signal: "SIGHUP", wait: 1500 },
  { signal: "SIGTERM", wait: 1500 },
  { signal: "SIGKILL", wait: 1500 },
  // For what a program started in the last moment before. Nothing is left then that could start more.
  { signal: "SIGKILL", wait: 1500 },
] as const;

interface EndRequest {
  /** Undefined when it has ended, and only `left` is to be stopped. */
  shell: number | undefined;
  mark: string;
  /** What an earlier attempt could not stop. */
  left: readonly ProcessRow[];
}

/** Ends the shell and all that belongs to it. Resolves to what still runs, or to undefined when that cannot be known. */
export async function endProcesses({ shell, mark, left }: EndRequest): Promise<ProcessRow[] | undefined> {
  // The start of a process is known to the second.
  const began = Math.floor(Date.now() / 1000) * 1000;
  let rows = await listProcesses();
  if (!rows) {
    if (shell !== undefined) signal(shell, "SIGHUP");
    return undefined;
  }
  let owned = [...left, ...rows.filter(({ pid, parent }) => pid === shell && parent === process.pid)];
  const groups = new Set<number>();
  /**
   * With what was started while it was stopped, such as by a trap of the shell. Such a program has lost its parent and
   * its terminal. The mark alone is not enough: an editor that was opened from the terminal has it as well, and stays.
   */
  const find = async (all: readonly ProcessRow[]) => {
    const found = new Set(ownedBy(owned, shell, all));
    const late = all.filter((row) => !found.has(row) && Date.parse(`${row.started} UTC`) >= began);
    const marked = late.length > 0 ? await listMarked(mark) : new Set<number>();
    for (const row of late) if (groups.has(row.group) || marked.has(row.pid)) found.add(row);
    for (const { group } of found) groups.add(group);
    return [...found];
  };

  for (const step of steps) {
    owned = await find(rows);
    if (owned.length === 0) return [];
    for (const { pid } of owned) {
      signal(pid, step.signal);
      // A program that was paused with Ctrl+Z receives nothing until it goes on.
      if (step.signal !== "SIGKILL") signal(pid, "SIGCONT");
    }
    for (const end = Date.now() + step.wait; Date.now() < end && owned.some(({ pid }) => isAlive(pid)); ) await sleep(50);
    rows = await listProcesses();
    if (!rows) return undefined;
  }
  return find(rows);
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

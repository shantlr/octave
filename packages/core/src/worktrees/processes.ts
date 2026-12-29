import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { isInside } from "./paths.ts";

/** Whether a process has this text in its arguments. A Git that Octave started keeps running when Octave is killed. */
export async function isInArguments(text: string): Promise<boolean> {
  if (process.platform === "linux") {
    return readdirSync("/proc").some((name) => {
      try {
        return /^\d+$/.test(name) && readFileSync(`/proc/${name}/cmdline`, "utf8").includes(text);
      } catch {
        return false;
      }
    });
  }
  return new Promise((done, reject) => {
    execFile("/bin/ps", ["-axww", "-o", "command="], { maxBuffer: 64 * 1024 * 1024 }, (error, output) => (error ? reject(error) : done(output.includes(text))));
  });
}

interface Process {
  folder: string;
  parent: number;
  command: string;
}

/** Own processes that work from inside the folder, such as a terminal or an agent that outlived Octave. Undefined when that cannot be known. */
export async function processesInside(folder: string) {
  const processes = process.platform === "linux" ? readProc() : await runLsof();
  // This process is always in a complete answer.
  if (!processes?.has(process.pid)) return undefined;
  // An open review keeps reading the checkout with Git. That is short, changes nothing, and must not look like somebody's work.
  const isOwnGit = ({ command, parent }: Process): boolean => {
    const starter = processes.get(parent);
    return command === "git" && (parent === process.pid || (starter !== undefined && isOwnGit(starter)));
  };
  return [...processes].filter(([, one]) => (isInside(folder, one.folder) || isInside(folder, realOrSame(decodeLsofPath(one.folder)))) && !isOwnGit(one))
    .map(([pid, { command }]) => ({ pid, command: command || "Unknown program" }));
}

function readProc() {
  const processes = new Map<number, Process>();
  for (const name of readdirSync("/proc").filter((entry) => /^\d+$/.test(entry))) {
    try {
      // "12 (name) S 1": the name can contain spaces and brackets.
      const [, command = "", parent] = /^\d+ \((.*)\) \S (\d+)/s.exec(readFileSync(`/proc/${name}/stat`, "utf8")) ?? [];
      processes.set(Number(name), { folder: readlinkSync(`/proc/${name}/cwd`), parent: Number(parent), command });
    } catch {
      // It ended, or it belongs to somebody else.
    }
  }
  return processes;
}

function runLsof(): Promise<Map<number, Process> | undefined> {
  return new Promise((done) => {
    // Its exit code is 1 as soon as one process could not be read. An app that was not started from a terminal can lack /usr/sbin in PATH.
    const command = existsSync("/usr/sbin/lsof") ? "/usr/sbin/lsof" : "lsof";
    execFile(command, ["-w", "-R", "-n", "-P", "-a", "-d", "cwd", "-u", String(process.getuid?.()), "-FpRcn"], { env: { ...process.env, LC_ALL: "C" }, maxBuffer: 64 * 1024 * 1024, timeout: 10_000, killSignal: "SIGKILL" }, (error, output) => {
      // It can hang on a network volume that is gone.
      if (error?.killed) return done(undefined);
      const processes = new Map<number, Process>();
      let [pid, parent, command] = [0, 0, ""];
      for (const line of output.split("\n")) {
        if (line.startsWith("p")) pid = Number(line.slice(1));
        if (line.startsWith("R")) parent = Number(line.slice(1));
        if (line.startsWith("c")) command = line.slice(1);
        if (line.startsWith("n")) processes.set(pid, { folder: line.slice(1), parent, command });
      }
      done(processes.size === 0 ? undefined : processes);
    });
  });
}

/** lsof writes "é" as "\xc3\xa9". It is asked to do so always, because an app that starts without a terminal has no UTF-8 locale either. */
export function decodeLsofPath(path: string) {
  return path.replace(/(?:\\x[0-9a-f]{2})+/g, (bytes) => Buffer.from(bytes.replaceAll("\\x", ""), "hex").toString("utf8"));
}

function realOrSame(path: string) {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

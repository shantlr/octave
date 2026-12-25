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

/** Own processes that work from inside the folder, such as a terminal or an agent that outlived Octave. Undefined when that cannot be known. */
export async function countProcessesInside(folder: string): Promise<number | undefined> {
  const folders = process.platform === "linux" ? readProc() : await runLsof();
  // This process is always in a complete answer.
  if (!folders?.has(process.pid)) return undefined;
  return [...folders.values()].filter((path) => isInside(folder, path) || isInside(folder, realOrSame(unescape(path)))).length;
}

function readProc() {
  const folders = new Map<number, string>();
  for (const name of readdirSync("/proc").filter((entry) => /^\d+$/.test(entry))) {
    try {
      folders.set(Number(name), readlinkSync(`/proc/${name}/cwd`));
    } catch {
      // It ended, or it belongs to somebody else.
    }
  }
  return folders;
}

function runLsof(): Promise<Map<number, string> | undefined> {
  return new Promise((done) => {
    // Its exit code is 1 as soon as one process could not be read. An app that was not started from a terminal can lack /usr/sbin in PATH.
    const command = existsSync("/usr/sbin/lsof") ? "/usr/sbin/lsof" : "lsof";
    execFile(command, ["-w", "-n", "-P", "-a", "-d", "cwd", "-u", String(process.getuid?.()), "-Fpn"], { env: { ...process.env, LC_ALL: "C" }, maxBuffer: 64 * 1024 * 1024, timeout: 10_000, killSignal: "SIGKILL" }, (error, output) => {
      // It can hang on a network volume that is gone.
      if (error?.killed) return done(undefined);
      const folders = new Map<number, string>();
      let pid = 0;
      for (const line of output.split("\n")) {
        if (line.startsWith("p")) pid = Number(line.slice(1));
        if (line.startsWith("n")) folders.set(pid, line.slice(1));
      }
      done(folders.size === 0 ? undefined : folders);
    });
  });
}

/** lsof writes "é" as "\xc3\xa9". It is asked to do so always, because an app that starts without a terminal has no UTF-8 locale either. */
function unescape(path: string) {
  return path.replace(/(?:\\x[0-9a-f]{2})+/g, (bytes) => Buffer.from(bytes.replaceAll("\\x", ""), "hex").toString("utf8"));
}

function realOrSame(path: string) {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

import { execFile } from "node:child_process";
import { readlink } from "node:fs/promises";
import { basename } from "node:path";
import { promisify } from "node:util";
import type { RunningProcess } from "@octave/contracts";
import type { ProcessEntry } from "./owned-processes.ts";
import { decodeLsofPath } from "../worktrees/processes.ts";

const run = promisify(execFile);
const options = { env: { LC_ALL: "C" }, timeout: 5000, maxBuffer: 16 * 1024 * 1024 };

async function folders(ids: string[]) {
  const result = new Map<number, string>();
  if (process.platform === "linux") {
    await Promise.all(ids.map(async (id) => {
      const path = await readlink(`/proc/${id}/cwd`).catch(() => undefined);
      if (path) result.set(Number(id), path);
    }));
  } else {
    // lsof may exit with 1 and still report the folders of surviving processes.
    const { stdout } = await run("/usr/sbin/lsof", ["-wnP", "-a", "-d", "cwd", "-p", ids.join(","), "-Fpn"], options)
      .catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? "" }));
    let pid = 0;
    for (const line of stdout.split("\n")) {
      if (line.startsWith("p")) pid = Number(line.slice(1));
      if (line.startsWith("n/")) result.set(pid, decodeLsofPath(line.slice(1)));
    }
  }
  return result;
}

function elapsed(value: string) {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(value);
  return match ? Number(match[1] ?? 0) * 86400 + Number(match[2] ?? 0) * 3600 + Number(match[3]) * 60 + Number(match[4]) : null;
}

const measurement = (value: string) => /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : null;

/** Ownership, parentage and metrics come from one snapshot, even for short-lived children. */
export async function sampleProcesses(entries: ProcessEntry[]) {
  if (!entries.length) return [];
  const paths = await folders(entries.map(({ pid }) => String(pid)));
  const rows: RunningProcess[] = entries.map(({ pid, parent, stats }) => {
    const [, time, cpu, rss, executable] = /^(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(stats ?? "") ?? [];
    const folder = paths.get(pid);
    return {
      pid, parent, name: basename(executable || "Unknown program"), seconds: elapsed(time ?? ""),
      cpu: measurement(cpu ?? ""), rssKiB: measurement(rss ?? ""), ...(folder && { folder }),
    };
  });

  // Request arguments only for owned Bash shells. A PID may have been reused since the snapshot.
  const shells = rows.filter(({ name }) => name === "bash");
  if (shells.length) {
    const ids = shells.map(({ pid }) => pid).join(",");
    const { stdout } = await run("/bin/ps", ["-ww", "-p", ids, "-o", "pid=,lstart=,args="], options).catch(() => ({ stdout: "" }));
    for (const line of stdout.split("\n")) {
      const [, id, start, command] = /^\s*(\d+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.+)$/.exec(line) ?? [];
      const shell = shells.find(({ pid }) => pid === Number(id));
      if (shell && command && entries.some(entry => entry.pid === shell.pid && entry.startedAt === start)) shell.command = command;
    }
  }
  return rows;
}

import { execFileSync } from "node:child_process";
import { expect } from "@playwright/test";

export function processTree(root: number) {
  const children = new Map<number, number[]>();
  for (const line of execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n")) {
    const [pid, parent] = line.trim().split(/\s+/).map(Number) as [number, number];
    children.set(parent, [...(children.get(parent) ?? []), pid]);
  }
  const tree = [root];
  for (const pid of tree) tree.push(...(children.get(pid) ?? []));
  return tree;
}

export function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Listening TCP addresses, of these processes or of every process of this user. */
export function listeners(pids?: number[]) {
  try {
    const only = pids ? ["-a", "-p", pids.join(",")] : [];
    const output = execFileSync("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", ...only, "-Fn"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return output.split("\n").filter((line) => line.startsWith("n")).map((line) => line.slice(1));
  } catch (error) {
    // lsof exits with 1 when nothing matches.
    if ((error as { status?: number }).status === 1) return [];
    throw error;
  }
}

export async function expectGone(pids: number[]) {
  await expect.poll(() => pids.filter(isAlive), { message: "processes that outlived their instance" }).toEqual([]);
}

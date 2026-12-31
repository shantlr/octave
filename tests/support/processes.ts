import { execFileSync } from "node:child_process";
import { connect } from "node:net";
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

/**
 * Which of these addresses still answer, no matter which program does. They look as `lsof` writes them, such as
 * "127.0.0.1:52100", "[::1]:52100" or "*:52100". Asking `lsof` for every port of the computer takes much longer.
 */
export async function stillListening(addresses: string[]) {
  const answers = await Promise.all(addresses.map((address) => new Promise<boolean>((resolve) => {
    const at = address.lastIndexOf(":");
    const host = address.slice(0, at).replace(/^\[|\]$/g, "");
    const socket = connect({ host: host === "*" ? "127.0.0.1" : host, port: Number(address.slice(at + 1)) });
    const finish = (isListening: boolean) => {
      socket.destroy();
      resolve(isListening);
    };
    // A program that is too busy to answer is still there.
    socket.setTimeout(1000, () => finish(true));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  })));
  return addresses.filter((_, index) => answers[index]);
}

export async function expectGone(pids: number[]) {
  await expect.poll(() => pids.filter(isAlive), { message: "processes that outlived their instance" }).toEqual([]);
}

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { connect } from "node:net";
import { expect } from "@playwright/test";

/** A small Linux machine has neither `ps` nor `lsof`. A process can end while it is read. */
function read<T>(from: () => T, otherwise: T): T {
  try {
    return from();
  } catch {
    return otherwise;
  }
}
const linuxProcesses = () => readdirSync("/proc").filter((name) => /^\d+$/.test(name)).map(Number);

function parents(): [pid: number, parent: number][] {
  if (process.platform !== "linux") return execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number) as [number, number]);
  // The name of a program comes before its parent, and can contain anything.
  return linuxProcesses().flatMap((pid) => read<[number, number][]>(() => [[pid, Number(readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[1])]], []));
}

/** The addresses as `lsof` writes them. */
function linuxListeners(pids = linuxProcesses()) {
  const open = new Set(pids.flatMap((pid) => read(() => readdirSync(`/proc/${pid}/fd`), []).map((fd) => read(() => readlinkSync(`/proc/${pid}/fd/${fd}`), ""))));
  return ["tcp", "tcp6"].flatMap((kind) => read(() => readFileSync(`/proc/net/${kind}`, "utf8"), "").trim().split("\n").slice(1).flatMap((line) => {
    const fields = line.trim().split(/\s+/);
    const [address, port] = fields[1]!.split(":") as [string, string];
    if (fields[3] !== "0A" || !open.has(`socket:[${fields[9]}]`)) return [];
    const host = /^0+$/.test(address) ? "*" : kind === "tcp6" ? "[::1]" : address.match(/../g)!.toReversed().map((byte) => parseInt(byte, 16)).join(".");
    return [`${host}:${parseInt(port, 16)}`];
  }));
}

/** When it started, so that another program with the same ID is not taken for it. Empty when it is gone. */
export function startOf(pid: number) {
  if (process.platform === "linux") return read(() => readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[19]!, "");
  return execFileSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", timeout: 3000 }).trim();
}

export function openFiles(pid: number) {
  if (process.platform === "linux") return readdirSync(`/proc/${pid}/fd`).map((fd) => read(() => readlinkSync(`/proc/${pid}/fd/${fd}`), ""));
  return execFileSync("/usr/sbin/lsof", ["-nP", "-p", String(pid), "-Fn"], { encoding: "utf8", timeout: 3000 }).split("\n").filter((line) => line.startsWith("n")).map((line) => line.slice(1));
}

export function processTree(root: number) {
  const children = new Map<number, number[]>();
  for (const [pid, parent] of parents()) {
    children.set(parent, [...(children.get(parent) ?? []), pid]);
  }
  const tree = [root];
  for (const pid of tree) tree.push(...(children.get(pid) ?? []));
  return tree;
}

export function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    // It has ended, and only its parent has not asked how. In a container nobody may ever do that.
    return process.platform !== "linux" || read(() => readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)![0] !== "Z", false);
  } catch {
    return false;
  }
}

/** Listening TCP addresses, of these processes or of every process of this user. */
export function listeners(pids?: number[]) {
  if (process.platform === "linux") return linuxListeners(pids);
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

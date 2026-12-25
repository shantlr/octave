import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { cpus, release, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { isAlive, processTree } from "../tests/support/processes.ts";
import { readDiagnostics } from "../tests/support/report.ts";
import { buildDesktop } from "./build.ts";
import { desktopRoot, electronPath, launchEnvironment, newId } from "./launch.ts";

const rounds = 5;
const settleTime = 3000;
const idleTime = 5000;

const id = newId();
const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-baseline-")));
const build = join(desktopRoot, "out", "baseline", id);
const owned = new Set<number>();

try {
  const electron = electronPath({ hidden: true });
  await buildDesktop(build);
  // The first start after an install includes checks by the operating system.
  await measure(electron, 1);

  console.log(`${cpus()[0]?.model}, ${process.platform} ${release()}, median of ${rounds} rounds, new profiles, hidden windows, busy-workspace\n`);
  console.log("| Instances | Start to usable window | Memory (RSS) | Memory (footprint) | Processes | Idle CPU |");
  console.log("| ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const count of [1, 3]) {
    const results: Awaited<ReturnType<typeof measure>>[] = [];
    for (let round = 0; round < rounds; round += 1) results.push(await measure(electron, count));
    const middle = (key: keyof (typeof results)[number]) => results.map((result) => result[key]).sort((a, b) => a - b)[Math.floor(rounds / 2)]!;
    const footprint = middle("footprint");
    console.log(
      `| ${count} | ${Math.round(middle("start"))} ms | ${Math.round(middle("rss"))} MB | ${Number.isNaN(footprint) ? "not measured" : `${Math.round(footprint)} MB`} | ${middle("processes")} | ${middle("idle").toFixed(1)} % |`,
    );
  }
} finally {
  for (const pid of owned) if (isAlive(pid)) process.kill(pid, "SIGKILL");
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  rmSync(build, { recursive: true, force: true });
}

/** Starts all instances at once. The start time is that of the slowest one. */
async function measure(electron: string, count: number) {
  const instances = Array.from({ length: count }, () => {
    const profile = { id: `baseline-${newId()}`, root: "", kind: "test" as const };
    profile.root = join(root, profile.id);
    const startedAt = Date.now();
    const child = spawn(electron, [join(build, "main.js")], { env: launchEnvironment({ profile, launchId: id, branch: "baseline", scenario: "busy-workspace", hidden: true }), stdio: "ignore" });
    owned.add(child.pid!);
    return { child, startedAt, logs: join(profile.root, "logs") };
  });

  const starts = await Promise.all(
    instances.map(async ({ startedAt, logs }) => {
      while (Date.now() - startedAt < 20_000) {
        const ready = readDiagnostics(logs).find(({ name }) => name === "window.ready");
        if (ready) return Date.parse(ready.at) - startedAt;
        await wait(10);
      }
      throw new Error("Octave did not become usable within 20 seconds");
    }),
  );

  await wait(settleTime);
  const pids = instances.flatMap(({ child }) => processTree(child.pid!));
  for (const pid of pids) owned.add(pid);
  const rss = sum(ps("rss", pids).map(Number)) / 1024;
  const footprint = readFootprint(pids);
  const before = sum(ps("time", pids).map(seconds));
  await wait(idleTime);
  const idle = ((sum(ps("time", pids).map(seconds)) - before) / (idleTime / 1000)) * 100;

  for (const { child } of instances) child.kill("SIGTERM");
  while (pids.some(isAlive)) await wait(20);
  return { start: Math.max(...starts), rss, footprint, processes: pids.length, idle };
}

function ps(column: string, pids: number[]) {
  return execFileSync("ps", ["-o", `${column}=`, "-p", pids.join(",")], { encoding: "utf8" }).trim().split("\n");
}

/** Unlike RSS, this does not count memory shared between processes more than once. */
function readFootprint(pids: number[]) {
  if (process.platform !== "darwin") return NaN;
  const output = execFileSync("footprint", ["-f", "bytes", ...pids.flatMap((pid) => ["-p", String(pid)])], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const totals = [...output.matchAll(/phys_footprint: (\d+) B/g)].map(([, bytes]) => Number(bytes));
  return totals.length === pids.length ? sum(totals) / 1024 / 1024 : NaN;
}

function seconds(time: string) {
  return time.trim().split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

function sum(values: number[]) {
  return values.reduce((total, value) => total + value, 0);
}

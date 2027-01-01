import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// The helper creates its own directory. No path supplied over IPC is ever removed.
if (!process.send) throw Error("Expected an IPC channel");
const root = realpathSync(mkdtempSync(join(process.argv[2] === "sockets" ? "/tmp" : tmpdir(), "octave-fixture-")));
const original = lstatSync(root);
let action: unknown;
process.on("message", (message) => {
  action = message;
  process.disconnect();
});
process.once("disconnect", async () => {
  if (action === "retain") {
    console.error(`Fixture cleanup incomplete. Retained ${root}`);
    return;
  }
  if (action !== "remove") {
    // Unexpected death. Give clients time to handle EOF, then check once.
    await delay(5500);
    const label = process.argv[3];
    if (label) await removeDockerFixtures(label);
    const check = spawnSync("/usr/sbin/lsof", ["-nP", "-Fp", "+D", root], { encoding: "utf8", timeout: 2500 });
    if (check.status !== 1 || check.stdout || check.stderr) {
      console.error(`Cannot confirm that the fixture is unused. Retained ${root}`);
      process.exitCode = 1;
      return;
    }
  }
  const current = lstatSync(root);
  if (original.dev !== current.dev || original.ino !== current.ino) throw Error(`Fixture identity changed at ${root}`);
  rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});
process.send(root, () => {});

// Only IDs with the random label assigned before build/run. The shared
// runtime volume has no such label and is never part of a fixture.
async function removeDockerFixtures(label: string) {
  if (!/^octave\.fixture=[a-f0-9-]{36}$/.test(label)) throw Error("Invalid fixture label");
  const { release } = await import("./lifetime.ts");
  const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", timeout: 10000 });
  await release((["container", "image", "volume"] as const).map((kind) => async () => {
    const ids = docker(kind, "ls", "-q", "--filter", `label=${label}`, ...(kind === "volume" ? [] : ["-a", "--no-trunc"]));
    await release(ids.trim().split("\n").filter(Boolean).map((id) => () => docker(kind, "rm", ...(kind === "container" ? ["-f"] : []), id)));
  }));
}

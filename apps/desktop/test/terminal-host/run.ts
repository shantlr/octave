/**
 * The terminal and Open in, with two throwaway checkouts and your own shell:
 *
 *     node --disable-warning=ExperimentalWarning apps/desktop/test/terminal-host/run.ts [--fake-apps] [--hidden]
 *
 * Everything is deleted when you quit.
 */
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { desktopRoot, electronPath, newId } from "../../../../tools/launch.ts";
import { buildTerminalHost } from "./build.ts";
import { hostVariable, type HostLaunch } from "./launch.ts";
import { createHostWorld } from "./world.ts";

const hidden = process.argv.includes("--hidden");
const build = join(desktopRoot, "out", `terminal-host-${newId()}`);
const world = await createHostWorld();
try {
  await buildTerminalHost(build);
  const launch: HostLaunch = { ...world.launch, hidden, fakeApps: process.argv.includes("--fake-apps") };
  console.log(`Original:  ${world.repository}\nDiscount:  ${world.bindings.discount.path}\nTax:       ${world.bindings.tax.path}`);
  const electron = spawn(electronPath({ hidden }), [join(build, "main.js")], { env: { ...process.env, [hostVariable]: JSON.stringify(launch) }, stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => electron.kill("SIGTERM"));
  await new Promise((done) => electron.once("exit", done));
} finally {
  world.remove();
  rmSync(build, { recursive: true, force: true });
}

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { installedAdapter } from "../packages/agent-acp/src/adapter.ts";
import { providers } from "../packages/agent-acp/src/providers.ts";
import { buildDesktop } from "./build.ts";
import { giveOwnUuid } from "./executable-id.ts";
import { electronPath, repositoryRoot } from "./launch.ts";

if (process.platform !== "darwin") throw new Error("Build the macOS app on a Mac.");
const revision = execFileSync("git", ["rev-parse", "--short=10", "HEAD"], { encoding: "utf8" }).trim();
const out = join(repositoryRoot, "out");
mkdirSync(out, { recursive: true });
const staging = mkdtempSync(join(out, "package-"));
const app = join(staging, "Octave.app");
const contents = join(app, "Contents");
const resources = join(contents, "Resources");
const payload = join(resources, "app");
const run = (tool: string, ...args: string[]) => execFileSync(tool, args, { stdio: "inherit" });
try {
  run("cp", "-Rc", resolve(dirname(electronPath()), "../.."), app);
  renameSync(join(contents, "MacOS/Electron"), join(contents, "MacOS/Octave"));
  for (const [key, value] of Object.entries({
    CFBundleExecutable: "Octave", CFBundleName: "Octave", CFBundleDisplayName: "Octave",
    CFBundleIdentifier: "local.octave.desktop",
    NSLocalNetworkUsageDescription: "Octave uses SSH to connect to runners you choose on your local network.",
  })) run("plutil", "-replace", key, "-string", value, join(contents, "Info.plist"));
  rmSync(join(resources, "default_app.asar"));
  const icons = join(staging, "Octave.iconset");
  mkdirSync(icons);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      run("sips", "-Z", String(size * scale), join(repositoryRoot, "docs/brand/octave-app-icon.png"), "--out",
        join(icons, `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`));
    }
  }
  run("iconutil", "-c", "icns", icons, "-o", join(resources, "electron.icns"));
  await buildDesktop(payload);
  // The app builds its next version from the same checkout.
  writeFileSync(join(payload, "package.json"), JSON.stringify({ name: "Octave", main: "main.js", type: "module", version: "0.0.0+" + revision, checkout: repositoryRoot }));
  // The ACP adapters and native terminal helper resolve their dependencies at runtime.
  const deploy = join(staging, "runtime");
  run("pnpm", "--filter", "@octave/desktop", "deploy", "--legacy", "--prod", "--offline", deploy);
  const modules = join(payload, "node_modules");
  run("cp", "-Rc", join(deploy, "node_modules"), modules);
  // pnpm patches one of the adapters. The app has to bring the same code that the tests ran.
  for (const { packageName } of Object.values(providers)) {
    const [tested, packaged] = [join(repositoryRoot, "packages/agent-acp/package.json"), join(realpathSync(join(modules, "@octave/agent-acp")), "package.json")].map((from) => readFileSync(installedAdapter(packageName, from).args[0]!, "utf8"));
    if (tested !== packaged) throw new Error(`The app has another ${packageName} than this checkout. Run pnpm install, and look at the patches in pnpm-workspace.yaml.`);
  }
  chmodSync(join(modules, "node-pty/prebuilds", "darwin-" + process.arch, "spawn-helper"), 0o755);
  giveOwnUuid(join(contents, "MacOS/Octave"), "local.octave.desktop");
  run("codesign", "--force", "--sign", "-", app);
  run("codesign", "--verify", app);
  run("plutil", "-type", "NSLocalNetworkUsageDescription", "-expect", "string", "-s", join(contents, "Info.plist"));
  const destination = join(out, "Octave.app");
  rmSync(destination, { recursive: true, force: true });
  renameSync(app, destination);
  console.log("Built", destination);
} finally {
  rmSync(staging, { recursive: true, force: true });
}

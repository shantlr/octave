import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { giveOwnUuid } from "../../tools/executable-id.ts";
import { developmentProfileId, repositoryRoot } from "../../tools/launch.ts";

/**
 * Runs before the main file of the packaged app, which would otherwise open the profile of builds that are not installed. Everything the app keeps goes below `appData`, and
 * nothing appears on screen. Without a sure redirect, it ends before any code of Octave is loaded. The keychain is the one other thing it leaves alone.
 */
const startFile = (appData: string) => `
import { app, BrowserWindow, Notification } from "electron";
const appData = ${JSON.stringify(appData)};
app.setPath("appData", appData);
if (!app.isPackaged || app.getPath("appData") !== appData) {
  console.error("The data of this copy is not redirected");
  process.exit(3);
}
app.commandLine.appendSwitch("use-mock-keychain");
for (const name of ["show", "showInactive", "focus", "moveTop"]) BrowserWindow.prototype[name] = () => {};
Notification.prototype.show = () => {};
app.focus = () => {};
import("./main.js");
`;

/** A disposable copy of `out/Octave.app` with a data folder of its own. The app that is installed is neither read nor touched. */
export function copyPackagedApp(folder: string) {
  const built = join(repositoryRoot, "out", "Octave.app");
  if (!existsSync(built)) throw new Error("Build it first with pnpm package:mac");
  const appData = join(folder, "app-data");
  mkdirSync(appData, { recursive: true });
  const copy = join(folder, "Octave.app");
  const run = (tool: string, ...args: string[]) => execFileSync(tool, args, { stdio: ["ignore", "ignore", "inherit"] });
  run("cp", "-Rc", built, copy);
  const plist = join(copy, "Contents", "Info.plist");
  run("plutil", "-replace", "CFBundleIdentifier", "-string", "local.octave.test", plist);
  run("plutil", "-replace", "LSUIElement", "-bool", "YES", plist);
  const payload = join(copy, "Contents", "Resources", "app");
  const description = JSON.parse(readFileSync(join(payload, "package.json"), "utf8")) as Record<string, unknown>;
  writeFileSync(join(payload, "package.json"), JSON.stringify({ ...description, main: "start-copy.js" }));
  writeFileSync(join(payload, "start-copy.js"), startFile(appData));
  // Otherwise macOS could take this copy for the installed app.
  giveOwnUuid(join(copy, "Contents", "MacOS", "Octave"), "local.octave.test");
  run("codesign", "--force", "--sign", "-", copy);
  return { executable: join(copy, "Contents", "MacOS", "Octave"), profileRoot: join(appData, "Octave Development", "profiles", developmentProfileId(repositoryRoot, "packaged")) };
}

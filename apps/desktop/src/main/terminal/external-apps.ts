import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Destination, DestinationId, LaunchResult } from "@octave/contracts/terminal";
import { cleanEnvironment } from "./environment.ts";
import type { TerminalRecord } from "./terminals.ts";
import { isCheckoutOf, type ResolveImplementationWorkspace } from "./workspace.ts";

interface KnownApp extends Destination {
  /** An app with the right name and another ID is not this app. */
  bundleIds: string[];
  bundles: string[];
  /** For `/usr/bin/open`. */
  argumentsFor: (app: string, folder: string) => string[];
}

/** As a folder that is dropped on the app. It comes to the front if it has the folder open already. */
const openFolder = (app: string, folder: string) => ["-a", app, folder];
/** These read a project from their arguments. The app hands it over to the one that already runs. */
const passFolder = (app: string, folder: string) => ["-n", "-a", app, "--args", folder];

const knownApps: readonly KnownApp[] = [
  { id: "finder", name: "Finder", bundleIds: ["com.apple.finder"], bundles: ["/System/Library/CoreServices/Finder.app"], argumentsFor: openFolder },
  { id: "terminal-app", name: "Terminal", bundleIds: ["com.apple.Terminal"], bundles: ["/System/Applications/Utilities/Terminal.app"], argumentsFor: openFolder },
  { id: "vscode", name: "Visual Studio Code", bundleIds: ["com.microsoft.VSCode"], bundles: ["Visual Studio Code.app"], argumentsFor: openFolder },
  { id: "cursor", name: "Cursor", bundleIds: ["com.todesktop.230313mzl4w4u92"], bundles: ["Cursor.app"], argumentsFor: openFolder },
  { id: "windsurf", name: "Windsurf", bundleIds: ["com.exafunction.windsurf"], bundles: ["Windsurf.app"], argumentsFor: openFolder },
  { id: "zed", name: "Zed", bundleIds: ["dev.zed.Zed"], bundles: ["Zed.app"], argumentsFor: openFolder },
  { id: "sublime-text", name: "Sublime Text", bundleIds: ["com.sublimetext.4", "com.sublimetext.3"], bundles: ["Sublime Text.app"], argumentsFor: openFolder },
  { id: "intellij-idea", name: "IntelliJ IDEA", bundleIds: ["com.jetbrains.intellij", "com.jetbrains.intellij.ce"], bundles: ["IntelliJ IDEA.app", "IntelliJ IDEA Ultimate.app", "IntelliJ IDEA CE.app", "IntelliJ IDEA Community Edition.app"], argumentsFor: passFolder },
  { id: "webstorm", name: "WebStorm", bundleIds: ["com.jetbrains.WebStorm"], bundles: ["WebStorm.app"], argumentsFor: passFolder },
  { id: "android-studio", name: "Android Studio", bundleIds: ["com.google.android.studio"], bundles: ["Android Studio.app"], argumentsFor: passFolder },
  { id: "xcode", name: "Xcode", bundleIds: ["com.apple.dt.Xcode"], bundles: ["Xcode.app"], argumentsFor: openFolder },
];

export interface ExternalAppsOptions {
  resolve: ResolveImplementationWorkspace;
  record?: (event: TerminalRecord) => void;
  /** Runs a program without a shell, and fails if it does. Tests replace it, so no app opens. */
  launch?: (file: string, args: string[]) => Promise<void>;
  /** Where people install apps. */
  folders?: string[];
  readBundleId?: (app: string) => Promise<string | undefined>;
  platform?: NodeJS.Platform;
}

/** Opens the checkout of a discussion in an app that is installed. Only the host knows the folder. */
export class ExternalApps {
  readonly #options: Required<Omit<ExternalAppsOptions, "record">> & Pick<ExternalAppsOptions, "record">;

  constructor(options: ExternalAppsOptions) {
    this.#options = { launch: run, folders: ["/Applications", join(homedir(), "Applications")], readBundleId, platform: process.platform, ...options };
  }

  /** Looked up each time, so an app that was just installed is there. */
  async list(): Promise<Destination[]> {
    const found = await Promise.all(knownApps.map(async (app) => ((await this.#find(app)) === undefined ? [] : [{ id: app.id, name: app.name }])));
    return found.flat();
  }

  async open(discussionId: string, destination: DestinationId): Promise<LaunchResult> {
    const known = knownApps.find(({ id }) => id === destination)!;
    const app = await this.#find(known);
    if (app === undefined) return this.#refuse("not-installed", "not-installed", `${known.name} is not installed on this Mac any more.`);
    // After the search, so nothing slow is left between this check and the launch.
    const workspace = await this.#options.resolve(discussionId);
    if (workspace.status === "unavailable") return this.#refuse("unavailable", workspace.code, workspace.message);
    if (!isCheckoutOf(workspace.binding)) return this.#refuse("unavailable", "checkout-changed", "The checkout of this implementation is missing or is not the expected one. Nothing was opened.");
    try {
      await this.#options.launch("/usr/bin/open", known.argumentsFor(app, workspace.binding.path));
    } catch {
      this.#options.record?.({ operation: "open-in", outcome: "failed", reason: destination });
      return { status: "failed", message: `${known.name} did not open. Start it once by itself, then try again.` };
    }
    this.#options.record?.({ operation: "open-in", outcome: "done", reason: destination });
    return { status: "opened" };
  }

  #refuse(status: "unavailable" | "not-installed", reason: string, message: string): LaunchResult {
    this.#options.record?.({ operation: "open-in", outcome: "refused", reason });
    return { status, message };
  }

  async #find({ bundles, bundleIds }: KnownApp) {
    const { platform, folders, readBundleId: read } = this.#options;
    if (platform !== "darwin") return undefined;
    for (const path of bundles.flatMap((bundle) => (bundle.startsWith("/") ? [bundle] : folders.map((folder) => join(folder, bundle))))) {
      if (existsSync(path) && bundleIds.includes((await read(path)) ?? "")) return path;
    }
    return undefined;
  }
}

function readBundleId(app: string): Promise<string | undefined> {
  return new Promise((done) => {
    execFile("/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", join(app, "Contents", "Info.plist")], { timeout: 5000 }, (error, output) => done(error ? undefined : output.trim()));
  });
}

/** `open` hands its variables on to the app, so they are cleaned here too. */
function run(file: string, args: string[]): Promise<void> {
  return new Promise((done, reject) => {
    execFile(file, args, { env: cleanEnvironment(), timeout: 15_000 }, (error) => (error ? reject(error) : done()));
  });
}

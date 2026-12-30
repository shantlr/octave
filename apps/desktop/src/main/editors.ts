import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { editorIds, isEditorId, shortPath, type Editor, type EditorId, type EditorSettings, type FolderTarget, type OpenFolderProblem, type OpenFolderResult, type RepositoryPlaceAnswer } from "@octave/contracts";
import type { TerminalPlaceAnswer } from "@octave/contracts/terminal";
import { cleanEnvironment } from "./terminal/environment.ts";
import { isCheckoutOf, isFolder } from "./terminal/workspace.ts";

interface KnownEditor extends Editor {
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

const details: Record<EditorId, Omit<KnownEditor, "id">> = {
  vscode: { name: "VS Code", bundleIds: ["com.microsoft.VSCode"], bundles: ["Visual Studio Code.app"], argumentsFor: openFolder },
  cursor: { name: "Cursor", bundleIds: ["com.todesktop.230313mzl4w4u92"], bundles: ["Cursor.app"], argumentsFor: openFolder },
  windsurf: { name: "Windsurf", bundleIds: ["com.exafunction.windsurf"], bundles: ["Windsurf.app"], argumentsFor: openFolder },
  zed: { name: "Zed", bundleIds: ["dev.zed.Zed"], bundles: ["Zed.app"], argumentsFor: openFolder },
  "sublime-text": { name: "Sublime Text", bundleIds: ["com.sublimetext.4", "com.sublimetext.3"], bundles: ["Sublime Text.app"], argumentsFor: openFolder },
  "intellij-idea": { name: "IntelliJ IDEA", bundleIds: ["com.jetbrains.intellij", "com.jetbrains.intellij.ce"], bundles: ["IntelliJ IDEA.app", "IntelliJ IDEA Ultimate.app", "IntelliJ IDEA CE.app", "IntelliJ IDEA Community Edition.app"], argumentsFor: passFolder },
  webstorm: { name: "WebStorm", bundleIds: ["com.jetbrains.WebStorm"], bundles: ["WebStorm.app"], argumentsFor: passFolder },
  "android-studio": { name: "Android Studio", bundleIds: ["com.google.android.studio"], bundles: ["Android Studio.app"], argumentsFor: passFolder },
  xcode: { name: "Xcode", bundleIds: ["com.apple.dt.Xcode"], bundles: ["Xcode.app"], argumentsFor: openFolder },
};
const knownEditors: readonly KnownEditor[] = editorIds.map((id) => ({ id, ...details[id] }));

/** The system says that an editor was started long before it has a window. In milliseconds. */
const startTime = 3000;

export interface EditorsOptions {
  /** Keeps the choice of the person. */
  file: string;
  findRepository: (projectId: string, repositoryId: string) => Promise<RepositoryPlaceAnswer>;
  findWorktree: (discussionId: string, repositoryId: string) => Promise<TerminalPlaceAnswer>;
  record?: (reason: string) => void;
  /** Where people install apps. */
  folders?: string[];
  /** The program that starts an app with a folder. Tests replace it, so none opens. */
  opener?: string;
  readBundleId?: (app: string) => Promise<string | undefined>;
  platform?: NodeJS.Platform;
  home?: string;
  startTime?: number;
}

/** Opens a repository or a worktree in the editor of the person. Only the host knows the folder. */
export class Editors {
  readonly #options: Required<Omit<EditorsOptions, "record">> & Pick<EditorsOptions, "record">;
  #chosen: EditorId | null;
  /** Until the editor has had the time to start, a further click is the same request. */
  readonly #opening = new Map<string, Promise<OpenFolderResult>>();

  constructor(options: EditorsOptions) {
    this.#options = { folders: ["/Applications", join(homedir(), "Applications")], opener: "/usr/bin/open", readBundleId, platform: process.platform, home: homedir(), startTime, ...options };
    this.#chosen = readChoice(options.file);
  }

  /** Looked up each time, so an editor that was just installed is there. */
  async look(): Promise<EditorSettings | null> {
    if (this.#options.platform !== "darwin") return null;
    const found = await Promise.all(knownEditors.map(async (editor) => ((await this.#find(editor)) === undefined ? [] : [nameOf(editor)])));
    const installed = found.flat();
    const chosen = knownEditors.find(({ id }) => id === this.#chosen);
    return { installed, current: chosen ? nameOf(chosen) : (installed[0] ?? null), home: this.#options.home };
  }

  choose(id: EditorId): Promise<EditorSettings | null> {
    writeFileSync(this.#options.file, JSON.stringify({ editor: id }));
    this.#chosen = id;
    return this.look();
  }

  open(target: FolderTarget, id: EditorId): Promise<OpenFolderResult> {
    const key = JSON.stringify([id, target.type, target.type === "worktree" ? target.discussionId : target.projectId, target.repositoryId]);
    const started = this.#opening.get(key);
    if (started) return started;
    const forget = () => void this.#opening.delete(key);
    const work = this.#open(target, knownEditors.find((editor) => editor.id === id)!);
    this.#opening.set(key, work);
    // One that did not open can be tried again at once.
    void work.then(({ status }) => (status === "opened" ? setTimeout(forget, this.#options.startTime).unref() : forget()), forget);
    return work;
  }

  async #open(target: FolderTarget, editor: KnownEditor): Promise<OpenFolderResult> {
    const app = await this.#find(editor);
    if (app === undefined) return this.#refuse("editor-missing", `${editor.name} is not installed any more. Nothing was opened.`);
    // After the search, so nothing slow is left between this check and the launch.
    const place = target.type === "worktree" ? await this.#findWorktree(target) : await this.#findRepository(target);
    if ("status" in place) return place;
    try {
      await run(this.#options.opener, editor.argumentsFor(app, place.folder));
    } catch {
      return this.#refuse("editor-failed", `${editor.name} did not open. Start it once by itself, then try again.`);
    }
    this.#options.record?.(`opened-${editor.id}`);
    return { status: "opened" };
  }

  async #findRepository({ projectId, repositoryId }: Extract<FolderTarget, { type: "repository" }>) {
    const place = await this.#options.findRepository(projectId, repositoryId);
    if (!place) return this.#refuse("folder-missing", "This repository is not part of the project any more. Nothing was opened.");
    if (!isFolder(place.path)) return this.#refuse("folder-missing", `The folder ${shortPath(place.path, this.#options.home)} is not there any more. Nothing was opened.`);
    return { folder: place.path };
  }

  async #findWorktree({ discussionId, repositoryId }: Extract<FolderTarget, { type: "worktree" }>) {
    const place = await this.#options.findWorktree(discussionId, repositoryId);
    if (place.status === "unavailable") return this.#refuse("worktree-unavailable", worktreeProblems[place.code] ?? wrongWorktree, place.code);
    // Without a worktree, the answer is the person's own folder, which must never open in its place.
    if (!place.checkout) return this.#refuse("worktree-unavailable", "This discussion has no worktree. Nothing was opened.", "no-implementation");
    if (!isCheckoutOf({ ...place.checkout, repository: place.checkout })) return this.#refuse("worktree-unavailable", wrongWorktree, "checkout-changed");
    return { folder: place.checkout.path };
  }

  #refuse(reason: OpenFolderProblem, message: string, code: string = reason): Extract<OpenFolderResult, { status: "refused" }> {
    this.#options.record?.(code);
    return { status: "refused", reason, message };
  }

  async #find({ bundles, bundleIds }: KnownEditor) {
    const { platform, folders, readBundleId: read } = this.#options;
    if (platform !== "darwin") return undefined;
    for (const path of bundles.flatMap((bundle) => folders.map((folder) => join(folder, bundle)))) {
      if (existsSync(path) && bundleIds.includes((await read(path)) ?? "")) return path;
    }
    return undefined;
  }
}

const wrongWorktree = "The worktree of this implementation is missing or is not the expected one. Nothing was opened.";
/** The core explains these with paths and with words for its own ways out. */
const worktreeProblems: Record<string, string> = {
  "not-prepared": "The worktree of this implementation is not ready yet. Try again in a moment.",
  removed: "The worktree of this implementation was removed. Nothing was opened.",
  discarded: "The worktree of this implementation was removed. Nothing was opened.",
  "branch-changed": "The worktree of this implementation is not on its branch, for example during a rebase. Nothing was opened.",
};

const nameOf = ({ id, name }: KnownEditor): Editor => ({ id, name });

/** Without a readable choice, Octave picks an editor as before the first one. */
function readChoice(file: string): EditorId | null {
  try {
    const { editor } = JSON.parse(readFileSync(file, "utf8")) as { editor?: unknown };
    return isEditorId(editor) ? editor : null;
  } catch {
    return null;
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

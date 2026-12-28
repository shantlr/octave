import { execFile, spawn } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import { userInfo } from "node:os";
import type { UpdateComparison, UpdateOverview, UpdateState } from "@octave/contracts";
import type { UpdateSource } from "./launch.ts";
import { cleanEnvironment } from "./terminal/environment.ts";
import { describeFailure, isUpdating, readUpdate, removeUpdate, updateFileVariable, writeUpdate } from "./update-record.ts";

const pollPause = 400;
/** More would not help to decide, and the page says how many there are. */
const maxCommits = 20;

interface UpdatesOptions extends UpdateSource {
  /** Progress of the program that builds and replaces the app. */
  file: string;
  logPath: string;
  onChange: (state: UpdateState) => void;
}

/**
 * Builds the installed app again from local main. The work belongs to `pnpm update:app`, which keeps going while this app
 * quits, so this only starts it and follows its record. An app that opens in the middle of an update follows it too.
 */
export class Updates {
  readonly #options: UpdatesOptions;
  #state: UpdateState = { status: "idle" };
  #timer: NodeJS.Timeout | undefined;
  #isStarting = false;
  /** The process of the update that opened this app. It still waits for the window, and has nothing left to show. */
  readonly #opener: number | undefined;

  constructor(options: UpdatesOptions) {
    this.#options = options;
    const record = readUpdate(options.file);
    if (record?.phase === "restarting" && isUpdating(record) && isSameCommit(record.revision, options.revision)) {
      this.#state = { status: "restarted" };
      this.#opener = record.pid;
    }
    if (record) this.#follow();
  }

  get state() {
    return this.#state;
  }

  async look(): Promise<UpdateOverview> {
    const comparison = await this.#compare();
    // Also notices an update that was started from a terminal.
    if (!this.#timer && readUpdate(this.#options.file)) this.#follow();
    return { comparison, state: this.#state };
  }

  async start() {
    if (this.#isStarting || this.#state.status === "running") return;
    this.#isStarting = true;
    try {
      const { problem, main } = await this.#compare();
      if (isUpdating(readUpdate(this.#options.file))) return this.#follow();
      if (problem !== null || main === null) return this.#change({ status: "failed", message: problem ?? "Local main could not be read.", hasLog: false });
      this.#run(main);
    } catch {
      this.#change({ status: "failed", message: "The rebuild could not start.", hasLog: false });
    } finally {
      this.#isStarting = false;
    }
  }

  close() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #run(revision: string) {
    const { checkout, file, logPath } = this.#options;
    const log = openSync(logPath, "w", 0o600);
    try {
      // A login shell, because an app that was opened from Finder does not have the person's PATH. No CI here: with it,
      // pnpm moves the modules of the checkout to another layout. The command installs by itself. Before that, pnpm would do it
      // without the development packages, because packaging leaves the checkout marked that way.
      const child = spawn(process.env["SHELL"] || userInfo().shell || "/bin/zsh", ["-l", "-c", "exec pnpm update:app"], {
        cwd: checkout,
        env: { ...cleanEnvironment(), pnpm_config_verify_deps_before_run: "false", [updateFileVariable]: file },
        stdio: ["ignore", log, log],
        detached: true,
      });
      child.on("error", () => {
        this.close();
        removeUpdate(file);
        this.#change({ status: "failed", message: "The rebuild could not start.", hasLog: false });
      });
      if (child.pid === undefined) return;
      child.unref();
      writeUpdate(file, { phase: "preparing", pid: child.pid, revision });
      this.#follow();
    } finally {
      closeSync(log);
    }
  }

  #follow() {
    this.close();
    const { file } = this.#options;
    const record = readUpdate(file);
    if (!record) {
      if (this.#state.status === "running") this.#change({ status: "idle" });
      return;
    }
    if (record.phase === "failed" || !isUpdating(record)) {
      // Told once. Another start of the app must not repeat it.
      removeUpdate(file);
      if (record.phase === "failed") this.#change({ status: "failed", message: record.message, hasLog: true });
      else if (record.pid !== this.#opener) this.#change({ status: "failed", message: describeFailure(record.phase), hasLog: true });
      return;
    }
    if (record.pid !== this.#opener) {
      const { phase, revision } = record;
      if (this.#state.status !== "running" || this.#state.phase !== phase || this.#state.revision !== revision) this.#change({ status: "running", phase, revision });
    }
    this.#timer = setTimeout(() => this.#follow(), pollPause);
    this.#timer.unref();
  }

  #change(state: UpdateState) {
    this.#state = state;
    this.#options.onChange(state);
  }

  async #compare(): Promise<UpdateComparison> {
    const { checkout, revision: installed } = this.#options;
    const git = (...args: string[]) => readGit(checkout, args);
    const nothing = { installed, main: null, relation: "different" as const, ahead: 0, commits: [] };
    if (!existsSync(checkout)) return { ...nothing, problem: "The checkout that Octave was built from is no longer there." };
    const [main, branch, changes] = await Promise.all([git("rev-parse", "--verify", "--quiet", "refs/heads/main^{commit}"), git("branch", "--show-current"), git("status", "--porcelain", "--untracked-files=no")]);
    if (!main) return { ...nothing, problem: "The checkout that Octave was built from has no main branch." };
    const problem =
      branch !== "main" ? "The checkout is not on main. Switch it to main before you rebuild."
      : changes === undefined ? "Git could not read the changes in the checkout."
      : changes ? "Local main has uncommitted changes. Commit them or set them aside before you rebuild."
      : null;
    if (isSameCommit(main, installed)) return { installed, main, relation: "same", ahead: 0, commits: [], problem };
    if ((await git("merge-base", "--is-ancestor", installed, main)) === undefined) return { installed, main, relation: "different", ahead: 0, commits: [], problem };
    const list = (...filter: string[]) => git("log", "--format=%H%x09%s", ...filter, `${installed}..${main}`);
    const lines = ((await list("--no-merges")) || (await list()) || "").split("\n").filter(Boolean);
    const commits = lines.slice(0, maxCommits).map((line) => {
      const [revision = "", ...subject] = line.split("\t");
      return { revision, subject: subject.join("\t") };
    });
    return { installed, main, relation: "ahead", ahead: lines.length, commits, problem };
  }
}

/** An installed app only knows the beginning of its commit. */
const isSameCommit = (commit: string, installed: string) => installed !== "" && commit.startsWith(installed);

/** Resolves to `undefined` when Git says no or fails. */
function readGit(folder: string, args: string[]) {
  return new Promise<string | undefined>((resolve) => {
    execFile("git", ["--no-pager", "-C", folder, ...args], { env: { ...cleanEnvironment(), LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0" }, encoding: "utf8", timeout: 15_000, maxBuffer: 16 * 1024 * 1024 }, (error, output) => resolve(error ? undefined : output.trim()));
  });
}

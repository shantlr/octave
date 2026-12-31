import { execFileSync, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { copyFileSync, existsSync, readdirSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import { test as base } from "./electron-test.ts";
import type { ProfileKind, ScenarioName } from "@octave/contracts";
import { runIdFor } from "@octave/core/ids";
import { fixtureIds } from "@octave/core/scenarios";
import type { AgentControl, AgentStats } from "../../apps/desktop/src/core/protocol.ts";
import type { AgentAccess, Launch, UpdateSource } from "../../apps/desktop/src/main/launch.ts";
import { prepareProfile } from "../../apps/desktop/src/main/profile.ts";
import { launchEnvironment, newId } from "../../tools/launch.ts";
import { holdBuild } from "../../tools/test-build.ts";
import { expectGone, isAlive, listeners, processTree, stillListening } from "./processes.ts";
import { readDiagnostics, writeReport, type ReportedInstance } from "./report.ts";
import { testRun } from "./test-run.ts";

export const checkoutRun = runIdFor(fixtureIds.checkoutSubmission);
export const checkoutRequest = `${checkoutRun}-permission-6`;

const startTimeout = 20_000;

// A worker can outlive the run that started it, and its build must stay for as long.
holdBuild(testRun().build);

interface LaunchOptions {
  /** Octave creates its database itself, through all migrations, as at its first start on a computer. */
  createsDatabase?: boolean;
  home?: string;
  scenario?: ScenarioName;
  build?: string;
  kind?: ProfileKind;
  rendererUrl?: string;
  agents?: AgentAccess;
  askBeforeQuit?: boolean;
  updates?: UpdateSource;
  terminalShell?: Launch["terminalShell"];
  editors?: Launch["editors"];
}

/** One running Octave with a real window. */
export class Instance {
  readonly app: ElectronApplication;
  readonly launch: Launch;
  electronVersion = "unknown";
  readonly pid: number;
  /** Set once the window exists. */
  page!: Page;
  #seenPids: number[] = [];

  constructor(app: ElectronApplication, launch: Launch) {
    this.app = app;
    this.launch = launch;
    this.pid = app.process().pid!;
    this.pids();
  }

  get profileId() { return this.launch.profile.id; }
  get launchId() { return this.launch.launchId; }
  get scenario() { return this.launch.scenario; }

  get message() { return this.page.getByRole("textbox", { name: "Message", exact: true }); }
  get reply() { return this.page.getByTestId("reply-text"); }
  get permission() { return this.page.getByRole("region", { name: "Permission request" }); }

  /** The row in a project's list. A shared discussion has one in each of its projects. */
  row(project: string, title: string) {
    return this.page.getByRole("region", { name: project }).getByRole("button", { name: title });
  }

  /** Clicks the title. In a row with a badge, the menu button is in the middle. */
  async openRow(project: string, title: string) {
    await this.row(project, title).getByText(title, { exact: true }).click();
  }

  pids() {
    this.#seenPids = [...new Set([...this.#seenPids, ...processTree(this.pid)])];
    return this.#seenPids;
  }

  isRunning() { return isAlive(this.pid); }
  diagnostics() { return readDiagnostics(join(this.launch.profile.root, "logs")); }

  controlAgent(control: AgentControl): Promise<AgentStats> {
    return this.app.evaluate((_electron, action) => (globalThis as unknown as { octaveTest: { controlAgent(control: AgentControl): Promise<AgentStats> } }).octaveTest.controlAgent(action), control);
  }

  /** Saved only when OCTAVE_SCREENSHOTS names a folder. */
  async screenshot(name: string) {
    const folder = process.env["OCTAVE_SCREENSHOTS"];
    if (folder) await this.page.screenshot({ path: join(folder, `${name}.png`), animations: "disabled" });
  }

  /** The oldest first. The workspace groups its runs by discussion, in the order of the list, so its last run can be an old one. */
  startedRuns() {
    return this.diagnostics().filter(({ name }) => name === "run.started").map(({ agentRunId }) => agentRunId!);
  }

  /** Plays the rest of the newest run, up to the next request. */
  async finishLatest(steps: number) {
    const live = await this.page.evaluate(() => (globalThis as unknown as { octave: { getWorkspace(): Promise<{ runs: { id: string; status: string }[] }> } }).octave.getWorkspace().then(({ runs }) => runs.filter(({ status }) => status === "streaming").map(({ id }) => id)));
    const runId = this.startedRuns().findLast((id) => live.includes(id))!;
    for (let step = 0; step < steps; step += 1) await this.controlAgent({ type: "deliver", runId });
  }

  async deliver(steps = 1) {
    for (let step = 0; step < steps; step += 1) await this.controlAgent({ type: "deliver", runId: checkoutRun });
  }

  /** Ends the app the normal way and proves that nothing stays behind. */
  async quit() {
    const pids = this.pids();
    const ports = listeners(pids);
    await this.app.close();
    // Ordinary teardown owns these temporary jobs. Restart tests close the app directly.
    const directory = join(this.launch.profile.root, "data", "runners");
    if (existsSync(directory)) {
      for (const name of readdirSync(directory).filter(name => name.endsWith(".db"))) {
        const db = new DatabaseSync(join(directory, name));
        db.exec("PRAGMA busy_timeout=3000; UPDATE state SET closed=1");
        db.close();
      }
    }
    await expectGone(pids);
    const left = await stillListening(ports);
    if (left.length > 0) throw new Error(`Still listening after quit: ${left.join(", ")}`);
  }

  /** A test with one active local agent can crash its runner separately from the desktop. */
  crashRunner() {
    const directory = join(this.launch.profile.root, "data", "runners");
    const runners = readdirSync(directory).filter(name => name.endsWith(".db")).flatMap(name => {
      const db = new DatabaseSync(join(directory, name), { readOnly: true });
      const row = db.prepare("SELECT runner FROM state WHERE dispatched AND NOT done AND NOT closed").get();
      db.close();
      return row ? [Number(row["runner"])] : [];
    });
    if (runners.length !== 1 || !runners[0]) throw Error("Expected one active runner");
    this.crashLocalProcess(runners[0], "execute");
  }

  crashLocalProcess(pid: number, role: "execute" | "supervise") {
    const command = execFileSync("/bin/ps", ["-ww", "-p", String(pid), "-o", "command="], { encoding: "utf8" });
    if (!command.includes("runner.js " + role + " " + join(this.launch.profile.root, "data", "runners") + "/")) throw Error("Unexpected runner identity");
    process.kill(pid, "SIGKILL");
  }

  /** Ends only the main process, as a crash would. The rest must notice by itself. */
  async crash() {
    const pids = this.pids();
    process.kill(this.pid, "SIGKILL");
    await expectGone(pids);
  }

  /** Last resort during cleanup. Touches only processes this instance started. */
  kill() {
    if (!this.isRunning()) return;
    for (const pid of this.pids()) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }
}

/** Launches instances for one test, below a folder that disappears with it. */
export class Lab {
  readonly run = testRun();
  readonly root: string;
  readonly instances: Instance[] = [];
  /** Instances that a test started by itself, so a failure report covers them too. */
  readonly observed: ReportedInstance[] = [];

  constructor() {
    this.root = realpathSync(mkdtempSync(join(this.run.root, "test-")));
    mkdirSync(join(this.root, "profiles"));
  }

  settings(profileId: string, { scenario = "busy-workspace", kind = "test", rendererUrl, askBeforeQuit, agents, updates, terminalShell, editors }: LaunchOptions = {}): Launch {
    return {
      profile: { id: profileId, root: join(this.root, "profiles", profileId), kind },
      launchId: `${this.run.id}-${newId()}`,
      branch: "test",
      scenario,
      hidden: !this.run.headed,
      ...(askBeforeQuit !== undefined && { askBeforeQuit }),
      ...(rendererUrl !== undefined && { rendererUrl }),
      ...(agents && { agents }),
      ...(updates && { updates }),
      ...(terminalShell && { terminalShell }),
      ...(editors && { editors }),
    };
  }

  /** All migrations take a good part of a start. The profile exists before, so only a new one gets the copy. */
  #giveDatabase({ profile }: Launch) {
    const path = join(prepareProfile(profile).data, "octave.db");
    if (!existsSync(path)) copyFileSync(this.run.database, path);
  }

  async open(profileId: string, options: LaunchOptions = {}) {
    const launch = this.settings(profileId, options);
    if (!options.createsDatabase) this.#giveDatabase(launch);
    const app = await _electron.launch({ timeout: startTimeout, executablePath: this.run.electron, args: [join(options.build ?? this.run.build, "main.js")], env: { ...launchEnvironment(launch), ...(options.terminalShell && { BASH_SILENCE_DEPRECATION_WARNING: "1" }), ...(options.home && { HOME: options.home }) } }).catch((error: unknown) => {
      // Playwright has ended the process by now. The report still needs what it logged.
      const { profile, launchId, scenario } = launch;
      this.observed.push({ profileId: profile.id, launchId, scenario, isRunning: () => false, diagnostics: () => readDiagnostics(join(profile.root, "logs")) });
      throw error;
    });
    // Registered before anything else can fail, so cleanup and reports always know about it.
    const instance = new Instance(app, launch);
    this.instances.push(instance);
    instance.electronVersion = await app.evaluate(() => process.versions["electron"]!);
    instance.page = await app.firstWindow({ timeout: startTimeout });
    await instance.page.getByTestId("profile").waitFor({ timeout: startTimeout });
    return instance;
  }

  /** Launches without Playwright and waits for the process to end. */
  openAndWait(launch: Launch | undefined, build = this.run.build) {
    const env = launchEnvironment(launch ?? this.settings("missing"));
    if (!launch) delete env["OCTAVE_LAUNCH"];
    return spawnSync(this.run.electron, [join(build, "main.js")], { env, encoding: "utf8", timeout: 20_000 });
  }

  report(info: Parameters<typeof writeReport>[1], run = this.run) {
    const electronVersion = this.instances[0]?.electronVersion ?? "not started";
    return writeReport(run, info, electronVersion, [...this.instances, ...this.observed]);
  }

  close() {
    for (const instance of this.instances) instance.kill();
    rmSync(this.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

export const test = base.extend<{ lab: Lab }>({
  lab: async ({}, use, info) => {
    const lab = new Lab();
    try {
      await use(lab);
      if (info.status !== info.expectedStatus) console.error(`Report: ${lab.report(info)}`);
    } finally {
      lab.close();
    }
  },
});
export { expect } from "@playwright/test";

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ProjectTools, ToolProblem } from "@octave/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ScriptedAgent } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import type { CommandRunner, Status } from "../src/runners/command.ts";
import { sampleSelection } from "../src/sample-catalog.ts";
import { fixtureIds, scenarios } from "../src/scenarios.ts";
import { RemoteProgram } from "./support/remote-program.ts";

const node = (version: string): ProjectTools => ({ tools: [{ name: "node", version, source: ".node-version" }], skipped: [], machineNode: "18.20.4" });
const missing: { failed: ToolProblem[] } = { failed: [{ key: "node@22.1.0", name: "node", version: "22.1.0", problem: "full", detail: "3 MB free" }] };

let folder: string;
let core: Core;
let open: () => Core;
/** What the runner was asked for, in order. */
let asked: string[];
let program: RemoteProgram;
let answer: ProjectTools | typeof missing | Error;
let setup: Status["state"];
let takesTarget: boolean;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-project-tools-"));
  asked = [];
  program = new RemoteProgram();
  answer = node("22.1.0");
  setup = "completed";
  takesTarget = true;
  const setups = new Set<string>();
  const host = {
    prepareTools: async (_session: string, without: string[]) => {
      asked.push(["tools", ...without].join(" "));
      if (answer instanceof Error) throw answer;
      return "failed" in answer && answer.failed.every(({ key }) => without.includes(key)) ? { tools: [], skipped: answer.failed.map(({ name, version }) => ({ name, version })), machineNode: "18.20.4" } : answer;
    },
    status: async (id: string) => (setups.has(id) ? { state: setup, version: "new", events: [], ...(setup === "failed" && { exitCode: 1 }) } : null),
    start: async ({ id, command }: { id: string; command: string }) => {
      asked.push(command);
      setups.add(id);
      return { state: "running", version: "new", events: [] };
    },
    delivery: async (_session: string, request: { operation: string; target?: string }) => {
      asked.push(`${request.operation} ${request.target}`);
      return takesTarget;
    },
    prepareAgent: () => program.prepareAgent(),
    startRun: (request: Parameters<RemoteProgram["startRun"]>[0]) => {
      asked.push("agent");
      return program.startRun(request);
    },
    runState: () => program.runState(),
    cancelRun: (id: string) => program.cancelRun(id),
    follow: (...args: Parameters<RemoteProgram["follow"]>) => program.follow(...args),
  } as unknown as CommandRunner;
  open = () => Core.start({
    databasePath: join(folder, "core.sqlite"), implementationFolder: join(folder, "implementations"), projectsFolder: join(folder, "projects"),
    agent: new ScriptedAgent({ script: scenarios.empty.script }), scenario: { ...scenarios.empty, projects: scenarios["busy-workspace"].projects }, record() {}, onEvent() {},
    discussionRunners: { resolve: () => host, prepare: async () => {}, pollMs: 5 },
  });
  core = open();
});
afterEach(() => {
  core.close();
  rmSync(folder, { recursive: true, force: true });
});

const view = () => core.handle({ type: "workspace.get" });
const one = () => view().implementations[0]!;
const runs = () => view().runs.map(({ status, failure }) => failure ?? status);
const decide = (choice: "continue" | "skip-tools") => core.handle({ type: "implementation.decide", implementationId: one().id, choice });
const setUp = (command: string) => core.handle({ type: "implementation.setup", implementationId: one().id, command });
const send = (submissionId: string) => core.handle({ type: "message.submit", submissionId, discussionId: one().discussionId, text: "Go on", selection: sampleSelection });

async function launch(setupCommand: string | null, bringsMain = false) {
  const repository = join(folder, "sample");
  mkdirSync(repository);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repository, encoding: "utf8" }).trim();
  git("init", "-q");
  writeFileSync(join(repository, "sample.txt"), "sample\n");
  git("add", ".");
  git("-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", "commit", "-qm", "root");
  const base = git("rev-parse", "HEAD");
  const baseRef = git("symbolic-ref", "HEAD");
  if (bringsMain) {
    git("checkout", "-qb", "newer");
    git("-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", "commit", "-qm", "newer", "--allow-empty");
  }
  const commit = git("rev-parse", "HEAD");
  const inspected = await core.review.read({ type: "repository.inspect", path: repository });
  if (!("path" in inspected)) throw new Error("No repository");
  core.handle({ type: "repositories.save", projectId: fixtureIds.octave, paths: [inspected.path as string] });
  core.handle({ type: "runner.add", name: "Paris", host: "paris" });
  const result = core.handle({ type: "implementation.launch", launchId: "launch", runner: view().runners![0]!.id, repositoryId: view().repositories[0]!.id, baseRef, base, targetRef: baseRef,
    selection: sampleSelection, setupCommand, source: { type: "goal", goal: "Try it", discussionId: null, ...(bringsMain && { conflict: { commit } }) } });
  expect(result).toMatchObject({ status: "accepted" });
  return commit;
}
const hasStarted = () => vi.waitFor(() => expect(program.started).toHaveLength(1));
/** The agent is done, and another one can come. */
async function finish() {
  program.finish();
  await vi.waitFor(() => expect(runs().at(-1)).toBe("completed"));
  program = new RemoteProgram();
  asked = [];
}

test("the tools come before the setup command and again before each message, with the version that counts then", async () => {
  await launch("pnpm install");
  await hasStarted();
  expect(asked).toEqual(["tools", "pnpm install", "tools", "agent"]);
  expect(one()).toMatchObject({ status: "started", tools: node("22.1.0"), setup: { state: "done" } });
  await finish();
  answer = node("24.0.0");
  send("second");
  await hasStarted();
  expect(asked).toEqual(["tools", "agent"]);
  expect(one().tools).toEqual(node("24.0.0"));
});

test("a missing tool holds the setup command back, until it is there or the person goes on without it", async () => {
  answer = missing;
  await launch("pnpm install");
  await vi.waitFor(() => expect(one()).toMatchObject({ status: "blocked", issue: { code: "tools-missing", message: "Node 22.1.0: the disk is full (3 MB free).", tools: missing.failed } }));
  core.close();
  core = open();
  expect(asked).toEqual(["tools"]);
  expect(decide("continue")).toEqual({ status: "accepted" });
  await vi.waitFor(() => expect(asked).toEqual(["tools", "tools"]));
  await vi.waitFor(() => expect(one().status).toBe("blocked"));
  expect(view().runs).toEqual([]);
  expect(decide("skip-tools")).toEqual({ status: "accepted" });
  await hasStarted();
  expect(asked.slice(2)).toEqual(["tools node@22.1.0", "pnpm install", "tools node@22.1.0", "agent"]);
  expect(one()).toMatchObject({ issue: null, tools: { tools: [], skipped: [{ name: "node", version: "22.1.0" }] } });
});

test("a message to an implementation that has started waits for a missing tool, and goes out after another try", async () => {
  await launch(null);
  await hasStarted();
  await finish();
  answer = missing;
  send("second");
  await vi.waitFor(() => expect(runs()).toEqual(["completed", "tools-missing"]));
  expect(asked).toEqual(["tools"]);
  expect(one()).toMatchObject({ status: "started", issue: { code: "tools-missing" } });
  expect(send("third")).toMatchObject({ status: "rejected" });
  // The runner is away, which says nothing about the tool.
  answer = new Error("SSH disconnected");
  decide("continue");
  await vi.waitFor(() => expect(one().issue).toMatchObject({ code: "tools-missing", message: expect.stringContaining("could not be reached") }));
  answer = node("22.1.0");
  await vi.waitFor(() => expect(decide("continue")).toEqual({ status: "accepted" }));
  await vi.waitFor(() => expect(one()).toMatchObject({ issue: null, tools: node("22.1.0") }));
  send("fourth");
  await hasStarted();
});

test("an implementation from before gets a setup command, without another first message", async () => {
  await launch(null);
  await hasStarted();
  expect(setUp("pnpm install")).toEqual({ status: "rejected", reason: "run-active" });
  await finish();
  // As the update finds it.
  core.close();
  const database = new DatabaseSync(join(folder, "core.sqlite"));
  database.exec("UPDATE implementations SET tools = NULL");
  database.close();
  core = open();
  expect(one().tools).toBeUndefined();
  setup = "failed";
  expect(setUp("pnpm install")).toEqual({ status: "accepted" });
  await vi.waitFor(() => expect(one()).toMatchObject({ status: "setup-failed", setup: { state: "failed", exitCode: 1 } }));
  expect(asked).toEqual(["tools", "pnpm install"]);
  setup = "completed";
  await vi.waitFor(() => expect(setUp("pnpm install --offline")).toEqual({ status: "accepted" }));
  expect(send("too early")).toMatchObject({ status: "rejected" });
  await vi.waitFor(() => expect(one()).toMatchObject({ status: "started", setupCommand: "pnpm install --offline", setup: { state: "done" }, tools: node("22.1.0") }));
  expect(asked).toEqual(["tools", "pnpm install", "tools", "pnpm install --offline"]);
  expect(runs()).toEqual(["completed"]);
  send("second");
  await hasStarted();
});

test("the work that brings main into a branch gets the commit of main before anything runs there", async () => {
  takesTarget = false;
  const commit = await launch("pnpm install", true);
  await vi.waitFor(() => expect(one()).toMatchObject({ status: "blocked", issue: { code: "remote-setup" } }));
  expect(asked).toEqual([`target ${commit}`]);
  takesTarget = true;
  asked = [];
  decide("continue");
  await hasStarted();
  expect(asked).toEqual([`target ${commit}`, "tools", "pnpm install", "tools", "agent"]);
});

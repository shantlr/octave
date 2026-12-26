import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { emptyBrief, renderBrief, type AgentSelection, type CoreCommand, type Decision, type Implementation, type LaunchRequest, type LaunchResult, type WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentConnector, AgentMessage, AgentRun } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import type { MemoryOptions } from "../src/memory/capture/capture.ts";
import { sampleCatalog, sampleSelection } from "../src/sample-catalog.ts";
import { fixtureIds, scenarios } from "../src/scenarios.ts";
import type { SteerableConnection, SteerableMessage } from "../src/steering.ts";
import { ImplementationStore } from "../src/implementations/store.ts";
import { Records } from "../src/worktrees/records.ts";
import { createRepository, fingerprint, git, write } from "./support/repository.ts";

const { diagnostics, octave: octaveProject, oes } = fixtureIds;
const otherSelection: AgentSelection = { backendId: sampleCatalog.backends.find(({ id, availability }) => id !== "sample" && availability.status === "available")!.id, modelId: null, thinkingId: null };

let folder: string;
let cores: Core[];
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-implementations-")));
  cores = [];
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const core of cores) {
    try {
      core.close();
    } catch {
      // The test closed it.
    }
    await core.settle(3000);
  }
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** One agent. The test decides what it says, and a real program can stand for it. */
class Worker {
  readonly run: AgentRun;
  readonly #receive: (message: SteerableMessage) => void;
  #sequence = 0;
  readonly steers: string[] = [];
  readonly answers: Decision[] = [];
  child: ChildProcess | undefined;
  isClosed = false;

  constructor(run: AgentRun, receive: (message: SteerableMessage) => void) {
    this.run = run;
    this.#receive = receive;
  }

  get folder() {
    return this.run.workspace!.path;
  }

  send(message: Record<string, unknown> & { type: AgentMessage["type"] | "steer-read" }) {
    this.#receive({ ...message, sequence: ++this.#sequence } as SteerableMessage);
  }

  reply(text = "Done.") {
    this.send({ type: "session", providerSessionId: `provider-${this.run.runId}`, effective: null });
    this.send({ type: "text", text });
    this.send({ type: "completed" });
  }
}

class Crew implements AgentConnector {
  readonly catalog = sampleCatalog;
  offersTool() { return true; }
  readonly workers: Worker[] = [];
  /** Runs in the checkout for as long as the agent does. */
  program: string | undefined;
  onCatalogChange() {}
  restoreCatalog() {}
  refreshCatalog() {}

  connect(run: AgentRun, receive: (message: AgentMessage) => void) {
    return this.connectSteerable(run, receive as (message: SteerableMessage) => void);
  }

  connectSteerable(run: AgentRun, receive: (message: SteerableMessage) => void): SteerableConnection {
    const worker = new Worker(run, receive);
    this.workers.push(worker);
    const child = this.program && run.workspace ? spawn("/bin/sh", ["-c", this.program], { cwd: run.workspace.path, detached: true, stdio: "ignore" }) : undefined;
    worker.child = child;
    const { promise: ended, resolve } = Promise.withResolvers<void>();
    return {
      source: "sample",
      processId: child?.pid,
      ended,
      answer: (_id, decision) => void worker.answers.push(decision),
      cancel: () => worker.send({ type: "cancelled" }),
      steer: (submissionId, text) => {
        worker.steers.push(text);
        worker.send({ type: "steer-read", submissionId, startsRun: false });
      },
      pendingSteers: [],
      close: () => {
        worker.isClosed = true;
        if (!child) return resolve();
        child.once("exit", () => resolve());
        process.kill(-child.pid!, "SIGKILL");
      },
    };
  }
}

function start(crew = new Crew(), memory: MemoryOptions = {}) {
  const events: WorkspaceEvent[] = [];
  const { submission: _, ...scenario } = scenarios["busy-workspace"];
  const records: { name: string; reason: string | undefined }[] = [];
  const core = new Core({ databasePath: join(folder, "octave.db"), implementationFolder: join(folder, "implementations"), scenario, agent: crew, memory, record: (name, details) => records.push({ name, reason: details?.reason }), onEvent: (event) => events.push(event) });
  cores.push(core);
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  const workspace = () => handle({ type: "workspace.get" });
  return {
    core,
    crew,
    events,
    records,
    handle,
    workspace,
    add: async (projectId: string, path: string) => {
      await core.review.read({ type: "repository.inspect", path });
      handle({ type: "repositories.save", projectId, paths: [path] });
      return workspace().repositories.find((repository) => repository.projectId === projectId)!.id;
    },
    look: async (repositoryId: string) => {
      const result = await core.readImplementation({ type: "implementation.look", repositoryId });
      if (result.status !== "found") throw new Error(result.reason);
      return result.base;
    },
    found: (discussionId: string) => workspace().implementations.find((implementation) => implementation.discussionId === discussionId)!,
    launch: (request: LaunchRequest) => handle({ type: "implementation.launch", ...request }),
    submit: (discussionId: string, submissionId: string, text: string, selection: AgentSelection = sampleSelection) => handle({ type: "message.submit", discussionId, submissionId, text, selection }),
    files: async (discussionId: string) => {
      const { repositoryId } = workspace().implementations.find((implementation) => implementation.discussionId === discussionId)!;
      return core.review.read({ type: "review.files", discussionId, repositoryId }) as Promise<{ status: string; reason?: string; changes: { head: string; base: { name: string; commit: string }; branch: string; files: { path: string; status: string }[] } }>;
    },
  };
}
type Octave = ReturnType<typeof start>;

const idOf = (result: LaunchResult) => {
  if (result.status !== "accepted") throw new Error(result.reason);
  return result.discussionId;
};
const app = () => createRepository(join(folder, "app"), { "price.txt": "10\n", "src/keep.txt": "keep\n" });
const until = (check: () => void) => vi.waitFor(check, { timeout: 20_000, interval: 20 });
const reaches = (octave: Octave, discussionId: string, status: Implementation["status"]) => until(() => expect(octave.found(discussionId).status).toBe(status));

/** A repository in a project, and everything for a quick fix. */
async function prepared({ setupCommand = null, crew = new Crew(), memory }: { setupCommand?: string | null; crew?: Crew; memory?: MemoryOptions } = {}) {
  const octave = start(crew, memory);
  const root = app();
  const repositoryId = await octave.add(octaveProject, root);
  const { branches } = await octave.look(repositoryId);
  const request = (more: Partial<LaunchRequest> = {}): LaunchRequest => ({ launchId: "launch-1", source: { type: "goal", goal: "Fix the price", discussionId: null }, repositoryId, baseRef: branches[0]!.ref, base: branches[0]!.commit, selection: sampleSelection, setupCommand, ...more });
  return { ...octave, octave, root, repositoryId, request, branches };
}

test("shows what a launch starts from, and that edits stay out", async () => {
  const { look, root, repositoryId, octave } = await prepared();
  git(root, "branch", "older");
  write(root, { "price.txt": "11\n", "new.txt": "new\n" });
  const { branches, editedFiles, setupCommand } = await look(repositoryId);
  expect(branches.map(({ name, isCurrent }) => [name, isCurrent]).sort()).toEqual([["main", true], ["older", false]]);
  expect(branches[0]).toMatchObject({ commit: git(root, "rev-parse", "HEAD").trim(), subject: "Start" });
  expect([editedFiles, setupCommand]).toEqual([2, null]);
  expect(await octave.core.readImplementation({ type: "implementation.look", repositoryId: "other" })).toEqual({ status: "rejected", reason: "unknown-repository" });
});

test("an approved brief goes to an agent in a checkout of its own, and the original stays as it is", async () => {
  const { octave, root, request, crew } = await prepared();
  const brief = { ...emptyBrief, goal: "Lower the price" };
  const { discussions, projects } = octave.workspace();
  const discussion = discussions.find(({ id }) => id === diagnostics)!;
  const markdown = renderBrief({ discussion, projects, decisions: [], brief });
  expect(octave.handle({ type: "brief.approve", discussionId: diagnostics, revisionId: "brief-1", brief, markdown })).toMatchObject({ status: "accepted" });
  // Approving alone starts nothing.
  expect(octave.workspace().implementations).toEqual([]);

  write(root, { "price.txt": "my own edit\n", "mine.txt": "mine\n" });
  const before = fingerprint(root);
  const discussionId = idOf(octave.launch(request({ source: { type: "brief", revisionId: "brief-1" } })));
  // Saved with everything that it needs, before anything happened on the disk.
  expect(octave.found(discussionId)).toMatchObject({ status: "preparing", planningDiscussionId: diagnostics, scope: { type: "brief", revisionId: "brief-1", number: 1, markdown }, baseRef: "refs/heads/main", branch: null, agent: sampleSelection });
  await reaches(octave, discussionId, "started");
  await until(() => expect(crew.workers).toHaveLength(1));

  const [worker] = crew.workers;
  const { branch } = octave.found(discussionId);
  expect(worker!.folder.startsWith(join(folder, "implementations", "checkouts"))).toBe(true);
  expect(worker!.run.workspace!.gitFolders).toHaveLength(4);
  expect(worker!.run.prompt).toContain(markdown.trim());
  expect(worker!.run.prompt).toContain(`branch ${branch}`);
  expect(octave.workspace().entries.filter((entry) => entry.discussionId === discussionId).map(({ text }) => text)).toEqual([`Implement the approved brief “${discussion.title}” (Ready 1).`]);
  expect(octave.workspace().discussions.at(-1)).toMatchObject({ id: discussionId, homeProjectId: octaveProject, title: discussion.title });
  expect(readFileSync(join(worker!.folder, "price.txt"), "utf8")).toBe("10\n");
  expect(existsSync(join(worker!.folder, "mine.txt"))).toBe(false);

  writeFileSync(join(worker!.folder, "price.txt"), "9\n");
  worker!.reply();
  // Git adds its branch, objects and its own folder for the worktree. The files, the index and the branch of the person stay.
  const unshared = (entries: Record<string, string>) => Object.fromEntries(Object.entries(entries).filter(([path]) => path !== "" && !/^\.git(\/(objects|worktrees|refs|logs)(\/|$)|$)/.test(path)));
  expect(unshared(fingerprint(root))).toEqual(unshared(before));
  expect(git(root, "rev-parse", "main")).toBe(git(root, "rev-parse", "HEAD"));
  // The planning discussion did not change either.
  expect(octave.workspace().runs.filter((run) => run.discussionId === diagnostics)).toEqual([]);
});

test("project permissions are captured for each implementation run, including a resumed one", async () => {
  const { octave, request, crew } = await prepared();
  const setAuto = (auto: boolean) => octave.handle({ type: "project.permissions", projectId: octaveProject, auto });
  expect(octave.launch(request({ autoPermissions: true, repositoryId: "missing" }))).toMatchObject({ status: "rejected" });
  expect(octave.workspace().projects.some((project) => project.autoPermissions)).toBe(false);
  const launch = request({ autoPermissions: true });
  const discussionId = idOf(octave.launch(launch));
  expect(octave.workspace().projects.filter((project) => project.autoPermissions).map(({ id }) => id)).toEqual([octaveProject]);
  await until(() => expect(crew.workers).toHaveLength(1));
  expect(setAuto(false)).toMatchObject({ status: "accepted" });
  expect(octave.launch(launch)).toMatchObject({ duplicate: true });
  expect(octave.workspace().projects.some((project) => project.autoPermissions)).toBe(false);
  expect(octave.workspace().runs.find((run) => run.discussionId === discussionId)?.autoPermissions).toBe(true);
  expect(crew.workers[0]!.run.workspace?.autoPermissions).toBe(true);
  crew.workers[0]!.reply();
  await until(() => expect(octave.submit(discussionId, "later", "Check the change")).toMatchObject({ status: "accepted" }));
  await until(() => expect(crew.workers).toHaveLength(2));
  expect(crew.workers[1]!.run.workspace?.autoPermissions).toBeFalsy();
  expect(octave.workspace().runs.find((run) => run.submissionId === "later")?.autoPermissions).toBe(false);
  crew.workers[1]!.reply();
});

test("a launch settles nothing new for the memory, and what the person says there later can", async () => {
  const { octave, request, crew } = await prepared({ memory: { capture: true } });
  const discussionId = idOf(octave.launch(request()));
  await until(() => expect(crew.workers).toHaveLength(1));
  const [worker] = crew.workers;
  expect(worker!.run.tool).toBeDefined();
  expect(worker!.run.prompt).not.toContain("octave-reference");
  worker!.reply();
  await reaches(octave, discussionId, "started");
  expect(octave.core.memoryStatus(discussionId).gaps).toEqual([]);

  await until(() => expect(octave.submit(discussionId, "later", "Prices are always whole numbers")).toMatchObject({ status: "accepted" }));
  await until(() => expect(crew.workers).toHaveLength(2));
  const later = crew.workers[1]!;
  const [, message] = /has the reference (m-[0-9a-f]+)/.exec(later.run.prompt)!;
  later.run.tool!.call({ items: [{ message, quote: "Prices are always whole numbers", kind: "decision", status: "settled", topic: "Prices", statement: "Prices are whole numbers" }] });
  later.reply();
  expect(octave.core.knowledge.read(diagnostics, null).candidates.filter(({ isEvidence }) => !isEvidence)).toMatchObject([{ text: "Prices are whole numbers", scope: { kind: "project" } }]);
});

test("the same launch twice is one implementation, and another one with its ID is refused", async () => {
  const { octave, request, crew } = await prepared();
  const first = octave.launch(request());
  expect(octave.launch(request())).toEqual({ status: "accepted", discussionId: idOf(first), duplicate: true });
  expect(octave.launch(request({ setupCommand: "true" }))).toEqual({ status: "rejected", reason: "launch-conflict" });
  await reaches(octave, idOf(first), "started");
  expect(octave.launch(request())).toEqual({ status: "accepted", discussionId: idOf(first), duplicate: true });
  await until(() => expect(crew.workers).toHaveLength(1));
  expect(octave.workspace().implementations).toHaveLength(1);
});

test("refuses a launch that cannot be right", async () => {
  const { octave, request } = await prepared();
  const other = await octave.add(oes, createRepository(join(folder, "fares"), {}));
  const refused = (more: Partial<LaunchRequest>) => octave.launch(request(more));
  expect(refused({ source: { type: "brief", revisionId: "none" } })).toEqual({ status: "rejected", reason: "unknown-brief" });
  expect(refused({ repositoryId: "none" })).toEqual({ status: "rejected", reason: "unknown-repository" });
  // The discussion does not belong to that project.
  expect(refused({ repositoryId: other, source: { type: "goal", goal: "x", discussionId: diagnostics } })).toEqual({ status: "rejected", reason: "unknown-repository" });
  expect(refused({ selection: { ...sampleSelection, backendId: "none" } })).toEqual({ status: "rejected", reason: "unknown-backend" });
  expect(octave.workspace().implementations).toEqual([]);
});

test("two implementations of one repository work at the same time, also from two projects", async () => {
  const { octave, request, root, crew } = await prepared();
  // The same checkout in another project has another ID there.
  const second = await octave.add(oes, root);
  const [one, two] = [idOf(octave.launch(request())), idOf(octave.launch(request({ launchId: "launch-2", repositoryId: second })))];
  await Promise.all([reaches(octave, one, "started"), reaches(octave, two, "started")]);
  await until(() => expect(crew.workers).toHaveLength(2));
  const workerOf = (discussionId: string) => crew.workers.find(({ run }) => run.discussionId === discussionId)!;
  expect(workerOf(one).folder).not.toBe(workerOf(two).folder);
  writeFileSync(join(workerOf(one).folder, "price.txt"), "1\n");
  writeFileSync(join(workerOf(two).folder, "src/keep.txt"), "2\n");
  expect((await octave.files(one)).changes.files.map(({ path }) => path)).toEqual(["price.txt"]);
  expect((await octave.files(two)).changes.files.map(({ path }) => path)).toEqual(["src/keep.txt"]);
  expect(git(root, "status", "--porcelain")).toBe("");
});

test("asks again when the branch has moved since it was on screen", async () => {
  const { octave, request, root } = await prepared();
  write(root, { "price.txt": "12\n" });
  git(root, "commit", "--quiet", "--all", "--message", "Next");
  const moved = git(root, "rev-parse", "HEAD").trim();
  const id = idOf(octave.launch(request()));
  await reaches(octave, id, "blocked");
  expect(octave.found(id).issue).toMatchObject({ code: "base-moved", base: moved });
  expect(octave.crew.workers).toEqual([]);
  expect(octave.handle({ type: "implementation.decide", implementationId: octave.found(id).id, choice: "accept-base" })).toEqual({ status: "accepted" });
  await reaches(octave, id, "started");
  expect(octave.found(id).base).toBe(moved);
});

test("a setup command runs once before the agent, and a failed one waits for the person", async () => {
  const { octave, request, crew } = await prepared();
  const count = join(folder, "count");
  const id = idOf(octave.launch(request({ setupCommand: `echo run >> '${count}'; echo installing; test -f '${folder}/ok'` })));
  const { id: implementationId } = octave.found(id);
  const decide = (choice: "retry-setup" | "skip-setup" | "continue") => octave.handle({ type: "implementation.decide", implementationId, choice });
  await reaches(octave, id, "setup-failed");
  expect(octave.found(id).setup).toEqual({ state: "failed", exitCode: 1, output: expect.stringContaining("installing") });
  expect(crew.workers).toEqual([]);
  expect(decide("continue")).toEqual({ status: "rejected", reason: "not-applicable" });
  expect(octave.submit(id, "s1", "Go")).toEqual({ status: "rejected", reason: "workspace-unavailable" });

  // Two clicks are one more run.
  expect(decide("retry-setup")).toEqual({ status: "accepted" });
  expect(decide("retry-setup")).toEqual({ status: "rejected", reason: "not-applicable" });
  await until(() => expect(readFileSync(count, "utf8")).toBe("run\nrun\n"));
  await reaches(octave, id, "setup-failed");
  writeFileSync(join(folder, "ok"), "");
  decide("retry-setup");
  await reaches(octave, id, "started");
  expect(octave.found(id).setup.state).toBe("done");
  expect(readFileSync(count, "utf8")).toBe("run\nrun\nrun\n");
  await until(() => expect(crew.workers).toHaveLength(1));
  // The next launch in this repository starts with the same command.
  expect((await octave.look(octave.found(id).repositoryId)).setupCommand).toContain("installing");
});

test("a setup can be stopped and skipped, and its programs end before the agent starts", async ({ onTestFinished }) => {
  // This fixture reads $! to track the background process, which requires a POSIX shell.
  vi.stubEnv("SHELL", "/bin/sh");
  onTestFinished(() => { vi.unstubAllEnvs(); });
  const { octave, request, crew } = await prepared();
  const pids = join(folder, "pids");
  const id = idOf(octave.launch(request({ setupCommand: `sleep 100 & echo $! >> '${pids}'; perl -e 'use POSIX; if (!fork) { POSIX::setsid(); exec "sleep", "101" } sleep 3'; echo setup-ready; sleep 100` })));
  const { id: implementationId } = octave.found(id);
  await until(() => expect(octave.found(id).setup.output.split("\n")).toContain("setup-ready"));
  const pid = Number(readFileSync(pids, "utf8"));
  octave.handle({ type: "implementation.decide", implementationId, choice: "stop-setup" });
  await reaches(octave, id, "setup-failed");
  expect(() => process.kill(pid, 0)).toThrow();
  octave.handle({ type: "implementation.decide", implementationId, choice: "skip-setup" });
  await reaches(octave, id, "started");
  expect(octave.found(id).setup.state).toBe("skipped");
  await until(() => expect(crew.workers).toHaveLength(1));
});

test("another agent takes over only after the last one has ended, and gets the scope again", async () => {
  const crew = new Crew();
  crew.program = "sleep 100";
  const { octave, request } = await prepared({ crew });
  const id = idOf(octave.launch(request()));
  await until(() => expect(crew.workers).toHaveLength(1));
  const [first] = crew.workers;
  first!.reply("I changed the price.");
  expect(octave.submit(id, "s2", "Now the test", otherSelection)).toMatchObject({ status: "accepted" });
  await until(() => expect(crew.workers).toHaveLength(2));
  expect(() => process.kill(first!.child!.pid!, 0)).toThrow();
  const { run } = crew.workers[1]!;
  expect(run.workspace).toEqual(first!.run.workspace);
  expect(run.prompt).toContain("<scope>\nFix the price\n</scope>");
  expect(run.prompt).toContain("I changed the price.");
  expect(run.prompt.endsWith("Now the test")).toBe(true);
  crew.workers[1]!.reply();
  // The same agent goes on in its own session, which knows the scope.
  octave.submit(id, "s3", "And the docs", otherSelection);
  await until(() => expect(crew.workers).toHaveLength(3));
  expect(crew.workers[2]!.run.prompt).toBe("And the docs");
});

test("messages and a stop also count while the checkout is still being looked at", async () => {
  const { octave, request, crew } = await prepared();
  const id = idOf(octave.launch(request()));
  await until(() => expect(crew.workers).toHaveLength(1));
  crew.workers[0]!.reply();
  const second = octave.submit(id, "s2", "Go on");
  if (second.status !== "accepted") throw new Error();
  expect(octave.handle({ type: "message.steer", discussionId: id, runId: second.runId, submissionId: "s3", text: "One more", draft: { text: "", commentIds: [] } })).toMatchObject({ status: "accepted" });
  await until(() => expect(crew.workers[1]?.steers).toEqual(["One more"]));
  crew.workers[1]!.reply();

  const third = octave.submit(id, "s4", "Never mind");
  if (third.status !== "accepted") throw new Error();
  octave.handle({ type: "message.steer", discussionId: id, runId: third.runId, submissionId: "s5", text: "Lost?", draft: { text: "", commentIds: [] } });
  octave.handle({ type: "run.cancel", runId: third.runId });
  expect(octave.workspace().runs.find((run) => run.id === third.runId)!.status).toBe("cancelled");
  expect(octave.workspace().steers).toMatchObject([{ id: "s5", status: "returned" }]);
  // The checkout is free again, and no agent was started.
  octave.submit(id, "s6", "Go");
  await until(() => expect(crew.workers).toHaveLength(3));
});

test("a missing checkout refuses, and only comes back when the person wants it", async () => {
  const { octave, request, crew } = await prepared();
  const id = idOf(octave.launch(request()));
  const { id: implementationId } = octave.found(id);
  await until(() => expect(crew.workers).toHaveLength(1));
  const [worker] = crew.workers;
  worker!.reply();
  const aside = `${worker!.folder}-aside`;
  await until(() => expect(octave.records.some(({ name }) => name === "workspace.released")).toBe(true));
  renameSync(worker!.folder, aside);

  const sent = octave.submit(id, "s2", "Go on");
  if (sent.status !== "accepted") throw new Error();
  await until(() => expect(octave.workspace().runs.at(-1)).toMatchObject({ status: "failed", failure: "workspace-unavailable" }));
  expect(crew.workers).toHaveLength(1);
  expect(octave.found(id).issue).toMatchObject({ code: "checkout-missing" });
  expect(existsSync(worker!.folder)).toBe(false);
  expect(await octave.core.resolveImplementationWorkspace(id)).toMatchObject({ status: "unavailable", reason: "blocked", code: "checkout-missing" });
  expect(await octave.files(id)).toEqual({ status: "rejected", reason: "workspace-unavailable" });
  expect(octave.submit(id, "s3", "Go on")).toEqual({ status: "rejected", reason: "workspace-unavailable" });

  const decide = (choice: "continue" | "recreate") => octave.handle({ type: "implementation.decide", implementationId, choice });
  // Put back by the person, with everything in it.
  renameSync(aside, worker!.folder);
  decide("continue");
  await until(() => expect(octave.found(id).issue).toBeNull());
  rmSync(worker!.folder, { recursive: true });
  expect(await octave.files(id)).toEqual({ status: "rejected", reason: "workspace-unavailable" });
  decide("recreate");
  await until(() => expect(octave.found(id).issue).toBeNull());
  expect(readFileSync(join(worker!.folder, "price.txt"), "utf8")).toBe("10\n");
});

test("resolves a checkout from the records of the core, and says why there is none", async () => {
  const { octave, request, crew } = await prepared();
  expect(await octave.core.resolveImplementationWorkspace(diagnostics)).toEqual({ status: "unavailable", reason: "not-an-implementation" });
  const id = idOf(octave.launch(request()));
  expect(await octave.core.resolveImplementationWorkspace(id)).toEqual({ status: "unavailable", reason: "not-prepared" });
  await until(() => expect(crew.workers).toHaveLength(1));
  // Also while the agent works.
  expect(await octave.core.resolveImplementationWorkspace(id)).toMatchObject({ status: "ready", implementationId: octave.found(id).id, binding: { path: crew.workers[0]!.folder, base: request().base, baseRef: "refs/heads/main" } });
});

test("a program that the agent left behind keeps the checkout until it is gone", async () => {
  const crew = new Crew();
  // It leaves the group of the agent, as a server in the background can.
  crew.program = `perl -e 'use POSIX; if (!fork) { POSIX::setsid(); exec "sleep", "102" } sleep 100'`;
  const { octave, request } = await prepared({ crew });
  const id = idOf(octave.launch(request()));
  await until(() => expect(crew.workers).toHaveLength(1));
  // Long enough to be seen at work.
  await new Promise((resolve) => setTimeout(resolve, 2500));
  crew.workers[0]!.reply();
  await until(() => expect(octave.found(id).issue?.code).toBe("processes-left"));
  expect(octave.submit(id, "s2", "Go on")).toEqual({ status: "rejected", reason: "workspace-unavailable" });
  octave.handle({ type: "implementation.decide", implementationId: octave.found(id).id, choice: "end-processes" });
  await until(() => expect(octave.found(id).issue).toBeNull());
  crew.program = undefined;
  expect(octave.submit(id, "s3", "Go on")).toMatchObject({ status: "accepted" });
  await until(() => expect(crew.workers).toHaveLength(2));
}, 30_000);

test("compares with the commit it started from: commits, staged, unstaged and new files", async () => {
  const { octave, request, crew } = await prepared();
  const id = idOf(octave.launch(request()));
  await until(() => expect(crew.workers).toHaveLength(1));
  const { folder: checkout } = crew.workers[0]!;
  writeFileSync(join(checkout, "price.txt"), "9\n");
  git(checkout, "commit", "--quiet", "--all", "--message", "Lower the price");
  const { changes } = await octave.files(id);
  expect(git(checkout, "status", "--porcelain")).toBe("");
  expect(changes).toMatchObject({ head: git(checkout, "rev-parse", "HEAD").trim(), base: { name: "main", commit: request().base }, branch: octave.found(id).branch, files: [{ path: "price.txt", status: "changed" }] });
  expect(changes.head).not.toBe(changes.base.commit);

  writeFileSync(join(checkout, "price.txt"), "8\n");
  writeFileSync(join(checkout, "src/keep.txt"), "staged\n");
  git(checkout, "add", "src/keep.txt");
  writeFileSync(join(checkout, "new.txt"), "new\n");
  expect((await octave.files(id)).changes.files.map(({ path, status }) => [path, status])).toEqual([["new.txt", "new"], ["price.txt", "changed"], ["src/keep.txt", "changed"]]);
  const { repositoryId } = octave.found(id);
  const file = await octave.core.review.read({ type: "review.file", discussionId: id, repositoryId, path: "price.txt" });
  // Committed and then edited is not the same as partly staged.
  expect(file).toMatchObject({ status: "loaded", file: { head: changes.head, base: changes.base.commit, original: { text: "10\n" }, current: { text: "8\n" }, notices: [] } });

  // A comment on the original belongs to the start, so another commit does not make it old.
  const version = git(checkout, "rev-parse", `${changes.base.commit}:price.txt`).trim();
  const saved = octave.handle({ type: "code-comment.save", comment: { id: "c1", discussionId: id, repositoryId, repositoryName: "app", path: "price.txt", side: "original", start: 1, end: 1, excerpt: "10", revision: { head: changes.head, base: changes.base.commit, version }, text: "Why 10?", isAdded: true } });
  expect(saved).toEqual({ status: "accepted" });
  git(checkout, "commit", "--quiet", "--all", "--message", "Lower it again");
  expect(await octave.core.review.read({ type: "review.check", discussionId: id })).toEqual({ c1: "current" });
  expect(octave.workspace().codeComments).toMatchObject([{ discussionId: id, revision: { base: changes.base.commit } }]);
});

test("after a crash nothing is sent or set up again by itself", async () => {
  const crew = new Crew();
  const { octave, request } = await prepared({ crew });
  const count = join(folder, "count");
  const id = idOf(octave.launch(request({ setupCommand: `echo run >> '${count}'; sleep 100` })));
  await until(() => expect(existsSync(count)).toBe(true));
  expect(octave.found(id).setup.state).toBe("running");
  octave.core.close();
  await octave.core.settle(5000);

  const again = start(crew);
  expect(again.found(id)).toMatchObject({ status: "setup-uncertain", setup: { state: "uncertain" } });
  await again.core.settle(1000).catch(() => {});
  expect(readFileSync(count, "utf8")).toBe("run\n");
  expect(crew.workers).toEqual([]);
}, 30_000);

test("a launch that was cut off before the agent goes on only when the person says so", async () => {
  const crew = new Crew();
  const { octave, request } = await prepared({ crew });
  const id = idOf(octave.launch(request()));
  octave.core.close();
  await octave.core.settle(5000);
  expect(crew.workers).toEqual([]);

  const again = start(crew);
  expect(again.found(id).status).toBe("interrupted");
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(crew.workers).toEqual([]);
  expect(again.handle({ type: "implementation.decide", implementationId: again.found(id).id, choice: "continue" })).toEqual({ status: "accepted" });
  await reaches(again, id, "started");
  await until(() => expect(crew.workers).toHaveLength(1));
  again.core.close();
  await again.core.settle(5000);

  // Now it had started, so its run was cut off, and its scope was sent once.
  const third = start(crew);
  expect(third.found(id).status).toBe("started");
  expect(third.workspace().runs.filter((run) => run.discussionId === id)).toMatchObject([{ status: "interrupted" }]);
  expect(third.launch(request())).toEqual({ status: "accepted", discussionId: id, duplicate: true });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(crew.workers).toHaveLength(1);
  // The checkout is free for the next message.
  third.submit(id, "s2", "Go on");
  await until(() => expect(crew.workers).toHaveLength(2));
  expect(crew.workers[1]!.folder).toBe(crew.workers[0]!.folder);
}, 30_000);

test("what was launched cannot be changed, and the discussion stays open while it is prepared", async () => {
  const { octave, request } = await prepared();
  const id = idOf(octave.launch(request({ setupCommand: "sleep 0.5" })));
  expect(octave.handle({ type: "discussion.close", discussionId: id })).toEqual({ status: "rejected", reason: "run-active" });
  await reaches(octave, id, "started");
  octave.core.close();
  await octave.core.settle(3000);
  const database = new DatabaseSync(join(folder, "octave.db"));
  expect(() => database.exec(`UPDATE implementations SET scope = '{}'`)).toThrow("What was launched never changes");
  database.close();
});

test("discussions work without a place for checkouts", async () => {
  writeFileSync(join(folder, "implementations"), "in the way");
  const octave = start();
  const repositoryId = await octave.add(octaveProject, app());
  const { branches } = await octave.look(repositoryId);
  expect(octave.launch({ launchId: "l", source: { type: "goal", goal: "x", discussionId: null }, repositoryId, baseRef: branches[0]!.ref, base: branches[0]!.commit, selection: sampleSelection, setupCommand: null })).toEqual({ status: "rejected", reason: "storage-unavailable" });
  expect(octave.submit(diagnostics, "s1", "Hello")).toMatchObject({ status: "accepted" });
  expect(octave.crew.workers[0]!.run.workspace).toBeUndefined();
});

test("a checkout that is made again gets its setup again before any agent, and the launch message stays the only one", async () => {
  const { octave, request, crew } = await prepared();
  const count = join(folder, "count");
  const id = idOf(octave.launch(request({ setupCommand: `echo run >> '${count}'; echo x > installed.txt; test ! -e '${folder}/broken'` })));
  await until(() => expect(crew.workers).toHaveLength(1));
  const { folder: checkout } = crew.workers[0]!;
  crew.workers[0]!.reply();
  await until(() => expect(octave.records.filter(({ name }) => name === "workspace.released")).toHaveLength(2));
  rmSync(checkout, { recursive: true });
  await octave.core.resolveImplementationWorkspace(id);
  const { id: implementationId, issue } = octave.found(id);
  expect(issue?.code).toBe("checkout-missing");
  writeFileSync(join(folder, "broken"), "");
  octave.handle({ type: "implementation.decide", implementationId, choice: "recreate" });
  await reaches(octave, id, "setup-failed");
  expect(octave.submit(id, "s2", "Go on")).toEqual({ status: "rejected", reason: "workspace-unavailable" });
  rmSync(join(folder, "broken"));
  octave.handle({ type: "implementation.decide", implementationId, choice: "retry-setup" });
  await reaches(octave, id, "started");
  expect(readFileSync(count, "utf8")).toBe("run\nrun\nrun\n");
  expect(existsSync(join(checkout, "installed.txt"))).toBe(true);
  expect(octave.workspace().runs.filter((run) => run.discussionId === id)).toHaveLength(1);
  expect(crew.workers).toHaveLength(1);
});

test("a changed choice also counts when it is the default of the project", async () => {
  const { octave, request, crew } = await prepared();
  const id = idOf(octave.launch(request({ setupCommand: "exit 1" })));
  await reaches(octave, id, "setup-failed");
  const { projects } = octave.workspace();
  const { name, color } = projects.find((project) => project.id === octaveProject)!;
  const { id: implementationId } = octave.found(id);
  octave.handle({ type: "project.update", projectId: octaveProject, name, color, agentOverride: { selection: null } });
  octave.handle({ type: "discussion.choose-agent", discussionId: id, agent: null });
  octave.handle({ type: "implementation.decide", implementationId, choice: "skip-setup" });
  await reaches(octave, id, "agent-refused");
  expect(octave.found(id).issue?.code).toBe("no-agent");
  octave.handle({ type: "project.update", projectId: octaveProject, name, color, agentOverride: { selection: otherSelection } });
  octave.handle({ type: "implementation.decide", implementationId, choice: "continue" });
  await until(() => expect(crew.workers).toHaveLength(1));
  expect(crew.workers[0]!.run.selection).toEqual(otherSelection);
});

test("a state that Git only passes through does not block for longer than it lasts", async () => {
  const { octave, request, crew } = await prepared();
  const id = idOf(octave.launch(request()));
  await until(() => expect(crew.workers).toHaveLength(1));
  const { folder: checkout } = crew.workers[0]!;
  git(checkout, "checkout", "--quiet", "--detach");
  // While the agent works, this is its own business.
  expect(await octave.core.resolveImplementationWorkspace(id)).toMatchObject({ status: "unavailable", reason: "blocked" });
  expect(octave.found(id).issue).toBeNull();
  crew.workers[0]!.reply();
  await until(() => expect(octave.records.some(({ name }) => name === "workspace.released")).toBe(true));
  await octave.core.resolveImplementationWorkspace(id);
  expect(octave.found(id).issue).not.toBeNull();
  git(checkout, "checkout", "--quiet", octave.found(id).branch!);
  expect(await octave.core.resolveImplementationWorkspace(id)).toMatchObject({ status: "ready" });
  expect(octave.found(id).issue).toBeNull();
});

test("what cannot be saved for a moment ends neither Octave nor the work", async () => {
  const { octave, request, crew } = await prepared();
  const update = ImplementationStore.prototype.update;
  let failures = 0;
  // As on a full disk: every output, and the first word about the end.
  vi.spyOn(ImplementationStore.prototype, "update").mockImplementation(function (this: ImplementationStore, id, changes) {
    const isOutput = Object.keys(changes).join() === "setupOutput";
    if (isOutput || (changes.setupState === "done" && failures === 0) || (changes.status === "blocked" && failures === 1)) {
      if (!isOutput) failures += 1;
      throw new Error("database or disk is full");
    }
    update.call(this, id, changes);
  });
  const id = idOf(octave.launch(request({ setupCommand: "echo on; sleep 1" })));
  await reaches(octave, id, "blocked");
  expect(failures).toBe(2);
  octave.handle({ type: "implementation.decide", implementationId: octave.found(id).id, choice: "continue" });
  // Nobody knows for sure any more, so the person decides.
  await reaches(octave, id, "setup-uncertain");
  octave.handle({ type: "implementation.decide", implementationId: octave.found(id).id, choice: "skip-setup" });
  await until(() => expect(crew.workers).toHaveLength(1));

  let refused = 0;
  const save = Records.prototype.update;
  vi.spyOn(Records.prototype, "update").mockImplementation(function (this: Records, record, changes) {
    if (changes.writer === null && refused < 1) {
      refused += 1;
      throw new Error("database or disk is full");
    }
    return save.call(this, record, changes);
  });
  crew.workers[0]!.reply();
  expect(octave.submit(id, "s2", "Go on")).toMatchObject({ status: "accepted" });
  await until(() => expect(crew.workers).toHaveLength(2));
  expect(refused).toBe(1);
}, 30_000);

test("an agent that answers after the end changes nothing", async () => {
  const crew = new Crew();
  let announce = (_catalog: typeof sampleCatalog) => {};
  crew.onCatalogChange = (listener?: typeof announce) => void (listener && (announce = listener));
  const { core } = start(crew);
  core.close();
  expect(() => announce(sampleCatalog)).not.toThrow();
});

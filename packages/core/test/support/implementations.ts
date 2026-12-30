import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSelection, CoreCommand, Decision, Implementation, LaunchRequest, LaunchResult, WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { AgentConnector, AgentMessage, AgentRun } from "../../src/agent.ts";
import { Core } from "../../src/core.ts";
import type { MemoryOptions } from "../../src/memory/capture/capture.ts";
import { sampleCatalog, sampleSelection } from "../../src/sample-catalog.ts";
import { fixtureIds, scenarios } from "../../src/scenarios.ts";
import type { SteerableConnection, SteerableMessage } from "../../src/steering.ts";
import { createRepository } from "./repository.ts";
import { repositoryCopies } from "./repository-copies.ts";
import { databasePath } from "./database.ts";

const copyRepository = repositoryCopies((root) => createRepository(root, { "price.txt": "10\n", "src/keep.txt": "keep\n" }));

// Shared by the test files beside it. Each file is a process of its own, so they run at the same time.

export const { diagnostics, octave: octaveProject, oes } = fixtureIds;
export const otherSelection: AgentSelection = { backendId: sampleCatalog.backends.find(({ id, availability }) => id !== "sample" && availability.status === "available")!.id, modelId: null, thinkingId: null };
export let folder: string;
export let cores: Core[];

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
export class Worker {
  readonly run: AgentRun;
  readonly #receive: (message: SteerableMessage) => void;
  #sequence = 0;
  readonly steers: string[] = [];
  readonly answers: Decision[] = [];
  child: ChildProcess | undefined;
  isClosed = false;
  /** Messages without a verdict, for a crew that holds them. */
  readonly link = { pendingSteers: [] as string[] };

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

export class Crew implements AgentConnector {
  readonly catalog = sampleCatalog;
  offersTool() { return true; }
  readonly workers: Worker[] = [];
  /** Runs in the checkout for as long as the agent does. */
  program: string | undefined;
  /** The test says what became of a message. */
  holdsSteers = false;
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
        if (this.holdsSteers) return void worker.link.pendingSteers.push(submissionId);
        worker.send({ type: "steer-read", submissionId, startsRun: false });
      },
      pendingSteers: worker.link.pendingSteers,
      close: () => {
        worker.isClosed = true;
        if (!child) return resolve();
        child.once("exit", () => resolve());
        process.kill(-child.pid!, "SIGKILL");
      },
    };
  }
}

export function start(crew = new Crew(), memory: MemoryOptions = {}) {
  const events: WorkspaceEvent[] = [];
  const { submission: _, ...scenario } = scenarios["busy-workspace"];
  const records: { name: string; reason: string | undefined }[] = [];
  const core = Core.start({ databasePath: databasePath(folder), implementationFolder: join(folder, "implementations"), scenario, agent: crew, memory, record: (name, details) => records.push({ name, reason: details?.reason }), onEvent: (event) => events.push(event) });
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

export type Octave = ReturnType<typeof start>;

export const idOf = (result: LaunchResult) => {
  if (result.status !== "accepted") throw new Error(result.reason);
  return result.discussionId;
};

export const app = () => copyRepository(join(folder, "app"));
export const until = (check: () => void) => vi.waitFor(check, { timeout: 20_000, interval: 20 });
export const reaches = (octave: Octave, discussionId: string, status: Implementation["status"]) => until(() => expect(octave.found(discussionId).status).toBe(status));

/** A repository in a project, and everything for a quick fix. */
export async function prepared({ setupCommand = null, crew = new Crew(), memory = { defaults: { isCapturing: false } } }: { setupCommand?: string | null; crew?: Crew; memory?: MemoryOptions } = {}) {
  const octave = start(crew, memory);
  const root = app();
  const repositoryId = await octave.add(octaveProject, root);
  const { branches } = await octave.look(repositoryId);
  const request = (more: Partial<LaunchRequest> = {}): LaunchRequest => ({ launchId: "launch-1", source: { type: "goal", goal: "Fix the price", discussionId: null }, repositoryId, baseRef: branches[0]!.ref, base: branches[0]!.commit, selection: sampleSelection, setupCommand, ...more });
  return { ...octave, octave, root, repositoryId, request, branches };
}

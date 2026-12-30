import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CompletionCommand, CompletionResults, CoreCommand, LaunchRequest, MergePreview } from "@octave/contracts";
import type { AgentConnector, AgentMessage, AgentRun } from "../../src/agent.ts";
import type { CompletionStep } from "../../src/completion/completions.ts";
import type { FeatureStep } from "../../src/features/features.ts";
import { Core } from "../../src/core.ts";
import { sampleCatalog, sampleSelection } from "../../src/sample-catalog.ts";
import { fixtureIds, scenarios } from "../../src/scenarios.ts";
import { git, write } from "../support/repository.ts";
import { databasePath } from "../support/database.ts";

export const projectId = fixtureIds.octave;

/** Answers at once, unless it is told to wait. */
export class Agent implements AgentConnector {
  readonly catalog = sampleCatalog;
  readonly runs: AgentRun[] = [];
  /** Finishes what is still open. */
  readonly open: (() => void)[] = [];
  waits = false;
  says = "Done.";
  onCatalogChange() {}
  restoreCatalog() {}
  refreshCatalog() {}
  connect(run: AgentRun, receive: (message: AgentMessage) => void) {
    this.runs.push(run);
    let sequence = 0;
    const finish = () => {
      receive({ type: "session", providerSessionId: `provider-${run.runId}`, effective: null, sequence: ++sequence } as AgentMessage);
      receive({ type: "text", text: this.says, sequence: ++sequence } as AgentMessage);
      receive({ type: "completed", sequence: ++sequence } as AgentMessage);
    };
    if (this.waits) this.open.push(finish);
    else queueMicrotask(finish);
    return { source: "sample" as const, ended: Promise.resolve(), answer() {}, cancel() {}, close() {} };
  }
}

export function openCore(folder: string, afterStep?: (step: CompletionStep) => void | Promise<void>, afterFeatureStep?: (step: FeatureStep) => void | Promise<void>) {
  const agent = new Agent();
  const released = new Set<string>();
  const { submission: _, ...scenario } = scenarios["busy-workspace"];
  const core = Core.start({
    databasePath: databasePath(folder),
    implementationFolder: join(folder, "implementations"),
    projectsFolder: join(folder, "projects"),
    scenario, agent, onEvent: () => {},
    ...(afterStep && { afterCompletionStep: afterStep }),
    ...(afterFeatureStep && { afterFeatureStep }),
    record(name, details) {
      if (name === "workspace.released" && details?.implementationId) released.add(details.implementationId);
    },
  });
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  const complete = <Type extends CompletionCommand["type"]>(command: Extract<CompletionCommand, { type: Type }>) => core.complete(command) as Promise<CompletionResults[Type]>;
  const workspace = () => handle({ type: "workspace.get" });
  const found = (discussionId: string) => workspace().implementations.find((implementation) => implementation.discussionId === discussionId)!;
  const look = async (discussionId: string) => {
    const result = await complete({ type: "completion.look", discussionId });
    if (result.status !== "found") throw new Error(result.reason);
    return result.look;
  };
  const preview = async (discussionId: string): Promise<MergePreview> => {
    const result = await look(discussionId);
    if (result.status !== "open") throw new Error(result.status);
    return result.preview;
  };
  return { core, agent, released, handle, complete, workspace, found, look, preview };
}
export type Octave = ReturnType<typeof openCore>;

export async function eventually(check: () => boolean | Promise<boolean>, what: string) {
  const end = Date.now() + 20_000;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Still waiting: ${what}`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

export async function addRepository({ core, handle, workspace }: Octave, ...paths: string[]) {
  for (const path of paths) await core.review.read({ type: "repository.inspect", path });
  handle({ type: "repositories.save", projectId, paths });
  return paths.map((path) => workspace().repositories.find((repository) => repository.path === path)!.id);
}

/** An implementation whose agent has answered. It has no change yet. */
export async function launch(octave: Octave, repositoryId: string, more: Partial<LaunchRequest> = {}) {
  const look = await octave.core.readImplementation({ type: "implementation.look", repositoryId });
  if (look.status !== "found") throw new Error(look.reason);
  const branch = look.base.branches.find(({ ref }) => ref === (more.baseRef ?? "refs/heads/main"))!;
  const request: LaunchRequest = { launchId: `launch-${Math.random()}`, source: { type: "goal", goal: "Fix the price", discussionId: null }, repositoryId, baseRef: branch.ref, base: branch.commit, targetRef: branch.ref, selection: sampleSelection, setupCommand: null, ...more };
  const result = octave.handle({ type: "implementation.launch", ...request });
  if (result.status !== "accepted") throw new Error(result.reason);
  const { discussionId } = result;
  // The writer can release before the final turn ref has been pinned.
  // Wait for both before taking snapshots or making the first edit.
  await eventually(() => {
    const { implementations, runs, turns } = octave.workspace();
    const implementation = implementations.find((item) => item.discussionId === discussionId);
    return implementation?.status === "started" && octave.released.has(implementation.id) &&
      !runs.some((run) => run.discussionId === discussionId && run.status !== "completed") &&
      turns.some((turn) => turn.discussionId === discussionId && turn.state === "finished");
  }, "the checkout and its first turn");
  const implementationBranch = octave.found(discussionId).branch;
  const checkout = octave.agent.runs.find((run) => run.discussionId === discussionId)?.workspace?.path;
  if (!checkout || !implementationBranch) throw new Error("Agent started without an implementation checkout");
  return { discussionId, checkout, branch: implementationBranch };
}

export function commit(folder: string, files: Record<string, string>, message = "Change") {
  write(folder, files);
  git(folder, "add", "--all");
  git(folder, "commit", "--quiet", "--message", message);
}

export function commitAndHead(folder: string, files: Record<string, string>, message = "Change") {
  commit(folder, files, message);
  return head(folder);
}
export const head = (folder: string, ref = "HEAD") => git(folder, "rev-parse", ref).trim();

/** All of the person's repository that a merge can touch. */
export function stateOf(root: string) {
  const read = (name: string) => (existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8") : null);
  return {
    refs: git(root, "for-each-ref", "--format=%(refname) %(objectname)"),
    current: git(root, "symbolic-ref", "HEAD"),
    index: git(root, "ls-files", "--stage"),
    status: git(root, "status", "--porcelain", "--untracked-files=all"),
    worktrees: git(root, "worktree", "list", "--porcelain"),
    stash: git(root, "stash", "list"),
    files: ["price.txt", "other.txt", "notes.txt", ".env", "src/keep.txt"].map(read),
  };
}

export const newFolder = () => realpathSync(mkdtempSync(join(tmpdir(), "octave-completion-")));
export const remove = (folder: string) => rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

export interface KillJob {
  folder: string;
  killAt: CompletionStep;
  command: Extract<CompletionCommand, { type: "completion.merge" }>;
}

/** A second Octave that merges, and is killed in the middle of it. */
export function mergeAndDie(job: KillJob) {
  return new Promise<NodeJS.Signals | null>((done, reject) => {
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", join(import.meta.dirname, "worker.ts"), JSON.stringify(job)], { stdio: ["ignore", "inherit", "inherit"] });
    child.on("error", reject);
    child.on("close", (_code, signal) => done(signal));
  });
}

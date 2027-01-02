import { cpSync, existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { emptyBrief, renderBrief, type CoreCommand, type WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { AgentConnector, AgentMessage, AgentRun } from "../../src/agent.ts";
import { Core } from "../../src/core.ts";
import { sampleCatalog, sampleSelection } from "../../src/sample-catalog.ts";
import type { WatchFolder } from "../../src/memory/lifecycle/branch-monitor.ts";
import type { SampleKnowledge } from "../../src/memory/capture/store.ts";
import type { SteerableConnection, SteerableMessage } from "../../src/steering.ts";
import { createRepository, git, write } from "../support/repository.ts";
import { repositoryCopies } from "../support/repository-copies.ts";
import { databasePath } from "../support/database.ts";

const copyRepository = repositoryCopies((root) => createRepository(root, { "price.txt": "1\n", "README.md": "# Made up\n" }));

export let folder: string;
let cores: Core[];
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-lifecycle-")));
  cores = [];
});
afterEach(async () => {
  for (const core of cores) await stop(core);
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
export const stop = async (core: Core) => {
  try {
    core.close();
  } catch {
    // The test closed it.
  }
  await core.settle(3000);
};

class Agent implements AgentConnector {
  readonly catalog = sampleCatalog;
  readonly runs: { run: AgentRun; say: (text: string) => void; finish: () => void; read: (submissionId: string) => void }[] = [];
  onCatalogChange() {}
  restoreCatalog() {}
  refreshCatalog() {}
  offersTool() { return true; }
  connect(run: AgentRun, receive: (message: AgentMessage) => void) { return this.connectSteerable(run, receive as (message: SteerableMessage) => void); }
  connectSteerable(run: AgentRun, receive: (message: SteerableMessage) => void): SteerableConnection {
    let sequence = 0;
    const send = (message: object) => receive({ ...message, sequence: ++sequence } as SteerableMessage);
    send({ type: "session", providerSessionId: `provider-${run.discussionId}`, effective: null });
    this.runs.push({ run, say: (text) => send({ type: "text", text }), finish: () => send({ type: "completed" }), read: (submissionId) => send({ type: "steer-read", submissionId, startsRun: false }) });
    return { source: "sample", processId: undefined, ended: Promise.resolve(), answer() {}, cancel: () => send({ type: "cancelled" }), steer() {}, pendingSteers: [], close() {} };
  }
}

const project = (id: string) => ({ id, name: id, color: "#000", agentOverride: null });
const discussion = (id: string, homeProjectId: string, linkedProjectIds: string[] = []) => ({ id, title: `About ${id}`, homeProjectId, linkedProjectIds, closedAt: null, agent: null, isTitleProvisional: false });
/** "plan" is at home in the shop and also belongs to the depot. */
const scenario = { projects: [project("shop"), project("depot"), project("garden")], discussions: [discussion("plan", "shop", ["depot"]), discussion("other", "shop"), discussion("depot-talk", "depot"), discussion("roses", "garden")], script: () => [] };

export const until = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 20_000, interval: 20 });

export function start({ knowledge, watchBranches }: { knowledge?: SampleKnowledge[]; watchBranches?: WatchFolder } = {}) {
  const agent = new Agent();
  const events: WorkspaceEvent[] = [];
  const records: string[] = [];
  const core = Core.start({ databasePath: databasePath(folder), implementationFolder: join(folder, "implementations"), scenario: { ...scenario, ...(knowledge && { knowledge }) }, agent, ...(watchBranches && { watchBranches }), record: (name, details) => records.push(`${name}:${details?.reason ?? ""}`), onEvent: (event) => events.push(event) });
  cores.push(core);
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  const workspace = () => handle({ type: "workspace.get" });
  const evidence = (discussionId = "other") => core.knowledge.read(discussionId, null).candidates.filter(({ isEvidence }) => isEvidence);
  const octave = {
    core, agent, events, records, handle, workspace, evidence,
    add: async (projectId: string, path: string) => {
      await core.review.read({ type: "repository.inspect", path });
      handle({ type: "repositories.save", projectId, paths: [path] });
      return workspace().repositories.find((repository) => repository.projectId === projectId)!.id;
    },
    approve: (revisionId: string, goal: string) => {
      const { discussions, projects } = workspace();
      const brief = { ...emptyBrief, goal };
      const markdown = renderBrief({ discussion: discussions.find(({ id }) => id === "plan")!, projects, decisions: [], brief });
      expect(handle({ type: "brief.approve", discussionId: "plan", revisionId, brief, markdown })).toEqual({ status: "accepted" });
      return markdown;
    },
    /** Starts the work and lets its first run wait for the test. */
    launch: async (root: string, repositoryId: string, source: { type: "brief"; revisionId: string } | string, launchId = `launch-${repositoryId}`) => {
      const count = agent.runs.length;
      const result = handle({ type: "implementation.launch", launchId, source: typeof source === "string" ? { type: "goal", goal: source, discussionId: null } : source, repositoryId, baseRef: "refs/heads/main", base: git(root, "rev-parse", "main").trim(), selection: sampleSelection, setupCommand: null });
      if (result.status !== "accepted") throw new Error(result.reason);
      await until(() => expect(agent.runs.length).toBeGreaterThan(count));
      const run = agent.runs.at(-1)!;
      await until(() => expect(workspace().implementations.find(({ discussionId }) => discussionId === result.discussionId)!.status).toBe("started"));
      const work = workspace().implementations.find(({ discussionId }) => discussionId === result.discussionId)!;
      return { id: work.id, discussionId: result.discussionId, branch: work.branch!, checkout: run.run.workspace!.path, run };
    },
    status: (title: string, discussionId = "other") => evidence(discussionId).find(({ text, topic }) => topic.includes(title) && text.startsWith("Implementation"))!,
    look: () => core.lookAtImplementations(),
  };
  return octave;
}
type Octave = ReturnType<typeof start>;

export const commit = (root: string, files: Record<string, string>, message = "Change") => {
  write(root, files);
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--message", message);
  return git(root, "rev-parse", "HEAD").trim();
};
export const createShop = (name = "shop") => copyRepository(join(folder, name));
/** Only the core may open its database, so this is a copy of the moment. */
export function openCopy() {
  const copy = join(mkdtempSync(join(folder, "copy-")), "octave.db");
  for (const end of ["", "-wal"]) if (existsSync(join(folder, `octave.db${end}`))) cpSync(join(folder, `octave.db${end}`), copy + end);
  return new DatabaseSync(copy);
}
export const kinds = (id: string) => {
  const database = openCopy();
  const rows = database.prepare("SELECT kind FROM memory_lifecycle_events WHERE implementation_id = ? ORDER BY id").all(id).map(({ kind }) => kind);
  database.close();
  return rows;
};

/** Work on a quick fix whose agent has committed once, and is done. */
export async function worked(octave: Octave, root: string, goal = "Whole prices") {
  const repositoryId = await octave.add("shop", root);
  const work = await octave.launch(root, repositoryId, goal);
  const tip = commit(work.checkout, { "price.txt": "2\n" });
  work.run.say("It is merged into main, and all tests passed.");
  work.run.finish();
  await octave.look();
  return { ...work, tip, repositoryId };
}

export const merge = (root: string, ref: string) => git(root, "merge", "--quiet", "--no-ff", "--no-edit", ref);

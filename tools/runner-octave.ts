import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { attachment, type AgentCatalog, type AgentSelection } from "@octave/contracts";
import { Core } from "../packages/core/src/core.ts";
import { ScriptedAgent } from "../packages/core/src/agent.ts";
import { fixtureIds, scenarios } from "../packages/core/src/scenarios.ts";
import type { RunnerPlace } from "../packages/core/src/runners/command.ts";
import { sshDiscussions } from "../packages/core/src/runners/ssh.ts";
import { workerSource, type runnerAgents } from "./runner-agents.ts";
import type { Fixture } from "./vps-fixture.ts";

export type Agents = Awaited<ReturnType<typeof runnerAgents>>;

/** Octave with one project on this Mac and the runner. */
export async function octave(fixture: Fixture, agents: Pick<Agents, "client" | "runtime">, isOnlineFile = join(fixture.directory, "desktop-ssh")) {
  const { directory, config } = fixture;
  writeFileSync(isOnlineFile, readFileSync(config));
  const repository = join(directory, "sample");
  mkdirSync(repository);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repository, encoding: "utf8" }).trim();
  git("init", "-q");
  writeFileSync(join(repository, "sample.txt"), "sample\n");
  git("add", ".");
  git("-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", "commit", "-qm", "root");
  const files = new Map<string, Buffer>();
  let source = workerSource;
  let runtime = agents.runtime;
  const clients = new Map<string, ReturnType<Agents["client"]>>();
  const runners = sshDiscussions(async ({ runner, storage }: RunnerPlace) => {
    const programs = core.runnerStorage(runner);
    const key = JSON.stringify([storage, programs]);
    if (!clients.has(key)) clients.set(key, agents.client({ config: isOnlineFile, storage, programs, runtime }, source));
    return clients.get(key)!;
  }, async ({ id }) => files.get(id) ?? Promise.reject(new Error("Gone")));
  const open = () => Core.start({
    databasePath: join(directory, "core.sqlite"), implementationFolder: join(directory, "implementations"), projectsFolder: join(directory, "projects"),
    // The samples have other agents than a runner.
    agent: Object.defineProperty(new ScriptedAgent({ script: scenarios.empty.script, usesTool: true }), "catalog", { value: runnerCatalog }), scenario: { ...scenarios.empty, projects: scenarios["busy-workspace"].projects }, record() {}, onEvent() {},
    discussionRunners: { ...runners, pollMs: 100, retryMs: 500 },
  });
  let core = open();
  let isOpen = true;
  const view = () => core.handle({ type: "workspace.get" });
  const projectId = fixtureIds.octave;
  const inspected = await core.review.read({ type: "repository.inspect", path: repository });
  assert.ok("status" in inspected && inspected.status === "found" && "path" in inspected);
  core.handle({ type: "repositories.save", projectId, paths: [inspected.path] });
  const repositoryId = view().repositories.find((repo) => repo.projectId === projectId)!.id;
  core.handle({ type: "runner.add", name: "Fixture", host: "fixture" });
  const runner = view().runners![0]!.id;
  const until = async (check: () => boolean, what: string, seconds = 40) => {
    for (const end = Date.now() + seconds * 1000; !check(); await delay(50)) {
      if (Date.now() > end) throw Error(`Timed out: ${what} ${JSON.stringify([view().runs.map(({ status, failure, runnerSetup, outage }) => [status, failure, runnerSetup, outage]), view().steers.map(({ text, status }) => [text, status])])}`);
    }
  };
  const lastRun = (discussionId: string) => view().runs.filter((run) => run.discussionId === discussionId).at(-1)!;
  return {
    view, until, lastRun, git, repository, repositoryId, runner, config: isOnlineFile,
    core: () => core,
    discuss(discussionId: string) {
      assert.equal(core.handle({ type: "discussion.create", projectId, discussionId, title: discussionId, runner }).status, "accepted");
    },
    submit(discussionId: string, text: string, agent: "claude-code" | "codex" | AgentSelection = "claude-code") {
      const result = core.handle({ type: "message.submit", submissionId: randomUUID(), discussionId, text, selection: typeof agent === "string" ? selections[agent] : agent });
      assert.equal(result.status, "accepted", JSON.stringify(result));
      return result.runId;
    },
    implement(goal: string, backendId: "claude-code" | "codex", setupCommand: string | null = null) {
      const launched = core.handle({ type: "implementation.launch", launchId: randomUUID(), runner, repositoryId, baseRef: git("symbolic-ref", "HEAD"), base: git("rev-parse", "HEAD"),
        selection: selections[backendId], setupCommand, source: { type: "goal", goal, discussionId: null } });
      assert.equal(launched.status, "accepted", JSON.stringify(launched));
      return launched.discussionId;
    },
    /** A message to an agent that works. */
    steer(discussionId: string, text: string) {
      const submissionId = randomUUID();
      const result = core.handle({ type: "message.steer", discussionId, runId: lastRun(discussionId).id, submissionId, text, draft: { text: "", commentIds: [] } });
      assert.equal(result.status, "accepted", JSON.stringify(result));
      return { id: submissionId, isQueued: "isQueued" in result && result.isQueued === true };
    },
    /** In the order in which the conversation shows it. */
    transcript: (discussionId: string) => view().entries.filter((entry) => entry.discussionId === discussionId).map(({ role, text }) => `${role}: ${text.trim()}`),
    file(name: string, bytes: Buffer) {
      const one = attachment(randomUUID(), name);
      files.set(one.id, bytes);
      return one;
    },
    /** Takes the connections away that there are, and lets no new one through. */
    disconnect() {
      renameSync(isOnlineFile, `${isOnlineFile}.off`);
      try {
        execFileSync("/usr/bin/pkill", ["-f", isOnlineFile]);
      } catch {
        // There was none at the moment.
      }
    },
    connect: () => writeFileSync(isOnlineFile, readFileSync(config)),
    close() {
      if (!isOpen) return;
      isOpen = false;
      core.close();
    },
    reopen() {
      if (isOpen) core.close();
      core = open();
      isOpen = true;
    },
    /** Octave was updated. */
    update(change: { source?: string; runtime?: Agents["runtime"] }) {
      ({ source = source, runtime = runtime } = change);
      clients.clear();
    },
  };
}

/** What the live checks use. */
const smallModels = {
  "claude-code": [{ id: "haiku", name: "Haiku", thinkingLevels: [] }],
  codex: [{ id: "gpt-6-luna", name: "GPT-6 Luna", thinkingLevels: [{ id: "low", name: "Low" }] }],
};
export const runnerCatalog: AgentCatalog = { backends: (["claude-code", "codex"] as const).map((id) => ({ id, name: id, kind: "live", availability: { status: "available" }, models: smallModels[id], thinkingLevels: [], defaults: { modelId: null, thinkingId: null } })) };
export const selections = { "claude-code": { backendId: "claude-code", modelId: null, thinkingId: null }, codex: { backendId: "codex", modelId: null, thinkingId: null } } as const;

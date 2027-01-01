import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import { defaultDelivery, emptyBrief, readDocument, renderBrief, type AgentSelection, type OctaveBridge, type Plan } from "@octave/contracts";
import type { AgentAccess, Launch } from "../../../apps/desktop/src/main/launch.ts";
import { fixtureIds } from "../../../packages/core/src/scenarios.ts";
import { createRepository, git } from "../../../packages/core/test/support/repository.ts";
import { StandInAgents } from "../../../tests/support/stand-ins.ts";
import { electronPath, launchEnvironment, newId } from "../../../tools/launch.ts";
import { acquireBuild } from "../../../tools/test-build.ts";
import { trackedFolder } from "../../../tools/run-folders.ts";
import { FakeClaude } from "../test/steering/fake-claude.ts";
import type { FakeCodex } from "../test/steering/fake-codex.ts";
import type { BackendId } from "../src/events.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { forget, settle } from "./agents.ts";
import { mayRun } from "./shell-rule.ts";

/**
 * Both agents bring main into the shared branch of a plan, in a hidden, disposable Octave. Each first builds a small brief, then main
 * changes the same line. The session that Octave starts has to leave a real merge commit with both changes. The repositories squash,
 * and this merge must not.
 */
const { values } = parseArgs({ options: { /** Plays both agents, and uses nothing. */ rehearse: { type: "boolean", default: false }, only: { type: "string" } } });
const isLive = !values.rehearse;
const tokenLimit = 250_000;
/** For the whole script. The next message is not sent when it could go beyond this. */
const totalLimit = 1_000_000;
type Global = { octave: OctaveBridge };
const selections: AgentSelection[] = [{ backendId: "claude-code", modelId: "haiku", thinkingId: null }, { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" }];
const file = "src/price.ts";
/** Nobody watches, so only plain commands are allowed. */
const guidance = "This sample has no tests, no build and nothing to check with Node or TypeScript. Read files to check them. Use plain Git commands without `-c`, and give commit messages with `-m`. Git knows the author.\n";
const shared = "refs/heads/feature/currency";

const parent = join(dirname(sharedLedger), "live-worktrees");
mkdirSync(parent, { recursive: true, mode: 0o700 });
const root = trackedFolder(parent, "conflict-");
const repositories = selections.filter(({ backendId }) => !values.only || backendId.startsWith(values.only)).map((selection) => {
  const folder = createRepository(join(root, selection.backendId), { "AGENTS.md": guidance, "CLAUDE.md": "@AGENTS.md\n", [file]: "export const price = { amount: 1 };\n" });
  for (const [key, value] of [["user.name", "Test"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"]] as const) git(folder, "config", key, value);
  return { selection, folder };
});
let build: string;
const ledger = isLive ? new Ledger(sharedLedger) : undefined;
const standIns = isLive ? undefined : await new StandInAgents().open();
if (standIns) standIns.onAgent = (agent) => void play(agent);
const profile: Launch["profile"] = { id: "live", root: join(root, "live"), kind: isLive ? "development" : "test" };
const agents: AgentAccess = standIns?.access ?? { mode: "live" };
let spent = 0;
/** What was sent and has not said yet what it used. */
let reserved = 0;
let app: ElectronApplication | undefined;
let page!: Page;

function check(what: string, isTrue: boolean) {
  console.log(`${isTrue ? "ok  " : "FAIL"} ${what}`);
  if (!isTrue) process.exitCode = 1;
}
const workspace = () => page.evaluate(() => (globalThis as unknown as Global).octave.getWorkspace());
async function until(what: string, isDone: () => Promise<boolean>, time = 180_000) {
  for (const deadline = Date.now() + time; !(await isDone()); await wait(200)) if (Date.now() > deadline) throw new Error(`Too long: ${what}`);
}

async function play(agent: FakeClaude | FakeCodex) {
  const texts = () => (agent instanceof FakeClaude ? agent.received : agent.starts).map(({ text }) => text);
  while (texts().length === 0) await new Promise<void>((resolve) => setTimeout(resolve, 50).unref());
  const commit = /Merge main `?([0-9a-f]{40})/.exec(texts()[0]!)?.[1];
  const edit = (folder: string) => {
    if (commit) try { git(folder, "merge", "--quiet", commit); } catch { /* It conflicts. */ }
    writeFileSync(join(folder, file), `export const price = { amount: ${commit ? 2 : 1}, currency: "EUR" };\n`);
    git(folder, "commit", "--quiet", "--all", "--message", commit ? "Merge main" : "Add the currency");
  };
  if (agent instanceof FakeClaude) {
    const [first] = agent.received;
    agent.takes(first!);
    agent.init();
    edit(agent.folder);
    agent.says("Done.");
    agent.result([first!], 900);
    return agent.idle();
  }
  const [first] = agent.starts;
  agent.records(first!);
  edit(agent.thread["cwd"] as string);
  agent.says(first!.turnId, "Done.");
  agent.uses(first!.turnId, 900);
  agent.completes(first!.turnId);
}

/** The shared rule, the one merge that is the task, and a look at a commit. */
const mayDo = (command: string) => mayRun(command.replace(/\bgit (merge(?= )(?! --(abort|squash))|cat-file)(?= )/g, "git log"), root);

/** Holds tokens for something before it goes out. */
async function hold({ backendId }: AgentSelection, purpose: string, limit: number) {
  if (spent + reserved + limit > totalLimit) throw new Error(`Not sent: ${purpose}. This script has used ${spent} of ${totalLimit} tokens`);
  reserved += limit;
  const attempt = await ledger?.reserve(backendId as BackendId, `shared branch conflict: ${purpose}`, limit);
  const startedAt = Date.now();
  return (end: string, tokens: number | null, elapsedMs = Date.now() - startedAt) => {
    reserved -= limit;
    spent += tokens ?? limit;
    if (attempt !== undefined) settle(ledger!, attempt, { end, elapsedMs, tokens, costUsd: null });
    console.log(`\n${backendId}, ${purpose}: ${end}, ${tokens ?? "unknown"} tokens, ${(elapsedMs / 1000).toFixed(1)} s`);
  };
}

/** One turn, from its message to the capture of its files. */
async function converse(selection: AgentSelection, purpose: string, send: () => Promise<string>) {
  const settled = await hold(selection, purpose, tokenLimit);
  const known = new Set((await workspace()).runs.map(({ id }) => id));
  let discussionId = "";
  const newest = async () => (await workspace()).runs.find((run) => !known.has(run.id) && run.discussionId === discussionId);
  try {
    discussionId = await send();
    await until(purpose, async () => {
      const run = await newest();
      if (!run) return false;
      const request = (await workspace()).requests.find(({ runId, status }) => runId === run.id && status === "pending");
      if (request) {
        const decision = mayDo(request.title) ? "allow" : "deny";
        console.log(`     asked, ${decision}: ${JSON.stringify(`${request.title} ${request.detail}`.slice(0, 400))}`);
        await page.evaluate(([runId, id, answer]) => (globalThis as unknown as Global).octave.answerRequest(runId, id, answer), [run.id, request.id, decision] as const);
      }
      return !["streaming", "waiting", "stopping"].includes(run.status);
    });
  } finally {
    const run = await newest().catch(() => undefined);
    if (run && ["streaming", "waiting"].includes(run.status)) await page.evaluate((id) => (globalThis as unknown as Global).octave.cancelRun(id), run.id).catch(() => {});
    settled(run?.failure ?? run?.status ?? "error", reportedTokens([run?.usage]));
  }
  const run = (await newest())!;
  const reply = (await workspace()).entries.filter(({ runId, role }) => runId === run.id && role === "agent").map(({ text }) => text).join("\n");
  console.log(reply.replace(/^/gm, "  < "));
  check(`${selection.backendId}, ${purpose}: it completed`, run.status === "completed");
  await until("the capture", async () => (await workspace()).turns.every((turn) => turn.discussionId !== discussionId || turn.state !== "working"), 30_000);
  return discussionId;
}

/** Only after Octave has ended, because it keeps its database to itself. */
function read<Row>(sql: string) {
  const file = join(profile.root, "data", "octave.db");
  if (!existsSync(file)) return [];
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    return database.prepare(sql).all() as unknown as Row[];
  } finally {
    database.close();
  }
}
async function mergeWork(discussionId: string, message?: string) {
  let token: string | undefined;
  await until("a merge that can be confirmed", async () => {
    const looked = await page.evaluate((id) => (globalThis as unknown as Global).octave.completion.look(id), discussionId);
    if (looked.status !== "found" || looked.look.status !== "open") throw new Error(`Nothing to merge: ${JSON.stringify(looked)}`);
    const { token: ready, uncommitted, blocked } = looked.look.preview;
    token = ready ?? uncommitted?.commitToken ?? undefined;
    if (!token && blocked?.code !== "agent-working") throw new Error(`Nothing to merge: ${JSON.stringify(blocked)}`);
    return token !== undefined;
  }, 60_000);
  return page.evaluate(([id, mergeId, approval, text]) => (globalThis as unknown as Global).octave.completion.merge(id, mergeId, approval, true, text), [discussionId, newId(), token!, message] as const);
}

async function resolveConflict({ selection, folder }: (typeof repositories)[number], repositoryId: string) {
  const { backendId } = selection;
  const planId = `plan-${newId()}`;
  const revisionId = `approval-${newId()}`;
  const text = `Add the field currency with the value "EUR" to the object price in ${file}, on the same line. Commit it.`;
  const node = { id: "currency", title: "Prices with a currency", document: text, requires: [], mockups: [] };
  const plan: Plan = { branch: "feature/currency", destination: { kind: "new", repositoryId }, outcomes: [node] };
  await page.evaluate(async ([id, projectId, agent, plan, empty]) => {
    const { octave } = globalThis as unknown as Global;
    await octave.createDiscussion(id, projectId, "Currencies");
    await octave.chooseAgent(id, agent);
    await octave.saveBrief(id, { ...empty, plan });
  }, [planId, fixtureIds.octave, selection, plan, emptyBrief] as const);
  const { discussions, projects, decisions, briefs } = await workspace();
  const brief = readDocument({ ...emptyBrief, agentVersion: briefs[planId]!.agentVersion, artifacts: [{ kind: "outcome", id: node.id, label: node.title, revision: null }] }, text)!;
  const markdown = renderBrief({ discussion: discussions.find(({ id }) => id === planId)!, projects, decisions, brief });
  const built = await converse(selection, "a brief", async () => {
    const approved = await page.evaluate(([id, revision, value, words]) => (globalThis as unknown as Global).octave.briefs.approve(id, revision, value, words), [planId, revisionId, brief, markdown] as const);
    if (approved.status !== "accepted") throw new Error(`Not approved: ${JSON.stringify(approved)}`);
    const result = await page.evaluate((request) => (globalThis as unknown as Global).octave.implementations.launch(request), { launchId: newId(), source: { type: "brief" as const, revisionId }, repositoryId, baseRef: shared, targetRef: shared, base: git(folder, "rev-parse", "main").trim(), selection, setupCommand: null });
    if (result.status !== "accepted") throw new Error(`Not launched: ${result.reason}`);
    return result.discussionId;
  });
  check(`${backendId}: the brief is in the shared branch`, (await mergeWork(built, "Add the currency")).status === "merged");

  writeFileSync(join(folder, file), "export const price = { amount: 2 };\n");
  git(folder, "commit", "--quiet", "--all", "--message", "Raise the price");
  const main = git(folder, "rev-parse", "main").trim();
  const merge = () => page.evaluate((id) => (globalThis as unknown as Global).octave.features.merge(id, []), planId);
  const refused = await merge();
  check(`${backendId}: the conflict blocks the merge into main`, refused.status === "rejected" && (await workspace()).features.find(({ id }) => id === planId)?.merge?.issue?.code === "conflicts");

  const resolved = await converse(selection, "the conflict", async () => {
    const result = await page.evaluate(([id, launchId]) => (globalThis as unknown as Global).octave.features.resolve(id, launchId), [planId, newId()] as const);
    if (result.status !== "accepted") throw new Error(`Not started: ${result.reason}`);
    return result.discussionId;
  });
  // No message, which a squash would need.
  const merged = await mergeWork(resolved);
  check(`${backendId}: the session merges without a squash`, merged.status === "merged");
  check(`${backendId}: main is part of the shared branch`, git(folder, "merge-base", "main", shared).trim() === main);
  const line = git(folder, "show", `${shared}:${file}`);
  console.log(line.replace(/^/gm, "     "));
  check(`${backendId}: both changes are there`, /amount: 2\b/.test(line) && /currency: ["']EUR["']/.test(line) && !/[<>=]{7}/.test(line));
  check(`${backendId}: the shared branch goes into main`, (await merge()).status === "merged" && git(folder, "rev-parse", "main").trim() === git(folder, "rev-parse", shared).trim());
}

const sessions = () => !isLive ? [] : read<{ backendId: BackendId; id: string; path: string | null }>("SELECT s.backend_id AS backendId, s.provider_session_id AS id, i.path FROM agent_sessions AS s LEFT JOIN implementations AS i USING (discussion_id) WHERE s.provider_session_id IS NOT NULL");

try {
  if (ledger) console.log("before", ledger.today());
  ({ path: build } = await acquireBuild());
  const launch: Launch = { profile, launchId: newId(), branch: "live", scenario: "busy-workspace", hidden: true, askBeforeQuit: false, agents };
  app = await _electron.launch({ executablePath: electronPath({ hidden: true }), args: [join(build, "main.js")], env: launchEnvironment(launch) });
  page = await app.firstWindow();
  await page.getByTestId("profile").waitFor();
  await page.evaluate(() => (globalThis as unknown as Global).octave.refreshCatalog());
  await until("the agents", async () => (await workspace()).catalog.backends.filter(({ kind }) => kind === "live").every(({ availability }) => availability.status === "available"), 60_000);
  for (const { folder } of repositories) {
    await app.evaluate(({ dialog }, path) => void (dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] })), folder);
    await page.evaluate(() => (globalThis as unknown as Global).octave.review.chooseRepository());
  }
  const ids = await page.evaluate(async ([projectId, paths, delivery]) => {
    const { octave } = globalThis as unknown as Global;
    await octave.review.saveRepositories(projectId, [...paths]);
    const saved = (await octave.getWorkspace()).repositories.filter((repository) => repository.projectId === projectId);
    for (const { id } of saved) await octave.completion.saveDelivery(id, delivery);
    return paths.map((path) => saved.find((repository) => repository.path === path)!.id);
  }, [fixtureIds.octave, repositories.map(({ folder }) => folder), { ...defaultDelivery, mode: "local" as const }] as const);
  const results = await Promise.allSettled(repositories.map((repository, index) => resolveConflict(repository, ids[index]!)));
  for (const result of results) if (result.status === "rejected") {
    console.error(result.reason);
    process.exitCode = 1;
  }
  await app.close();
} finally {
  await app?.close().catch(() => {});
  for (const { backendId, id, path } of sessions()) await forget(backendId, path && existsSync(path) ? path : root, id);
  console.log(`\nused by this script: ${isLive ? spent : 0} tokens`);
  if (ledger) console.log("after", ledger.today());
  ledger?.close();
  await standIns?.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

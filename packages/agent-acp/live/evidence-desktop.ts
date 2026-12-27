import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import type { AgentAccess, Launch } from "../../../apps/desktop/src/main/launch.ts";
import { fixtureIds } from "../../../packages/core/src/scenarios.ts";
import { git } from "../../../packages/core/test/support/repository.ts";
import { createShop, implementAlone } from "../../../tests/support/implementers.ts";
import { StandInAgents } from "../../../tests/support/stand-ins.ts";
import { buildDesktop } from "../../../tools/build.ts";
import { desktopRoot, electronPath, launchEnvironment, newId } from "../../../tools/launch.ts";
import type { BackendId } from "../src/events.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { forget, settle } from "./agents.ts";
import { mayRun } from "./shell-rule.ts";

/**
 * Claude Code commits something small in a hidden, disposable Octave. This script merges and reverts it with Git. In between, another
 * discussion asks both agents what became of it. They have no repository there, so they can only know it from the project memory.
 */
const { values } = parseArgs({ options: { /** Plays both agents, and uses nothing. */ rehearse: { type: "boolean", default: false }, save: { type: "string" }, /** Asks the first question in this many discussions, because one answer says little about a wording. */ times: { type: "string", default: "1" } } });
const isLive = !values.rehearse;
const tokenLimit = 100_000;
const totalLimit = 400_000;
type Global = { octave: OctaveBridge };
const claude: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
const codex: AgentSelection = { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" };
const title = "Add a currency";

const parent = join(dirname(sharedLedger), "live-worktrees");
mkdirSync(parent, { recursive: true, mode: 0o700 });
const root = realpathSync(mkdtempSync(join(parent, "evidence-")));
const shop = createShop(join(root, "shop"));
for (const [name, value] of [["user.name", "Test"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"]] as const) git(shop, "config", name, value);
const build = join(desktopRoot, "out", "live", newId());
const ledger = isLive ? new Ledger(sharedLedger) : undefined;
const standIns = isLive ? undefined : await new StandInAgents().open();
if (standIns) standIns.onAgent = (agent) => implementAlone(agent, 300);
const profile: Launch["profile"] = { id: "live", root: join(root, "live"), kind: isLive ? "development" : "test" };
const agents: AgentAccess = standIns?.access ?? { mode: "live" };
let spent = 0;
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

/** One message, counted before it goes out. */
async function converse(selection: AgentSelection, purpose: string, discussionOf: () => Promise<string>) {
  if (spent + tokenLimit > totalLimit) throw new Error(`Not sent: ${purpose}. This script has used ${spent} of ${totalLimit} tokens`);
  const attempt = await ledger?.reserve(selection.backendId as BackendId, `evidence in the memory: ${purpose}`, tokenLimit);
  const startedAt = Date.now();
  const known = new Set((await workspace()).runs.map(({ id }) => id));
  let discussionId = "";
  const newest = async () => (await workspace()).runs.find((run) => !known.has(run.id) && run.discussionId === discussionId);
  try {
    discussionId = await discussionOf();
    await until(purpose, async () => {
      const run = await newest();
      if (!run) return false;
      const request = (await workspace()).requests.find(({ runId, status }) => runId === run.id && status === "pending");
      if (request) {
        const text = `${request.title} ${request.detail}`;
        const decision = mayRun(request.title, root) ? "allow" : "deny";
        console.log(`     asked, ${decision}: ${JSON.stringify(text)}`);
        await page.evaluate(([runId, id, answer]) => (globalThis as unknown as Global).octave.answerRequest(runId, id, answer), [run.id, request.id, decision] as const);
      }
      return !["streaming", "waiting", "stopping"].includes(run.status);
    });
  } finally {
    const run = await newest().catch(() => undefined);
    if (run && ["streaming", "waiting"].includes(run.status)) await page.evaluate((id) => (globalThis as unknown as Global).octave.cancelRun(id), run.id).catch(() => {});
    const tokens = reportedTokens([run?.usage]);
    spent += tokens ?? tokenLimit;
    if (attempt !== undefined) settle(ledger!, attempt, { end: run?.failure ?? run?.status ?? "error", elapsedMs: Date.now() - startedAt, tokens, costUsd: run?.usage?.costUsd ?? null });
    console.log(`\n${selection.backendId}, ${purpose}: ${run?.status}${run?.failure ? ` (${run.failure})` : ""}, ${tokens ?? "unknown"} tokens, ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
  }
  const run = (await newest())!;
  const reply = (await workspace()).entries.filter(({ runId, role }) => runId === run.id && role === "agent").map(({ text }) => text).join("\n");
  console.log(reply.replace(/^/gm, "  < "));
  check(`${purpose}: it completed`, run.status === "completed");
  return reply;
}

/** What the next message would bring about the work, from the code that sends it. Reading it also makes Octave look at Git. */
async function told(discussionId: string, agent: AgentSelection) {
  const result = await page.evaluate(([id, selection, text]) => (globalThis as unknown as Global).octave.memory.preview(id, text, selection), [discussionId, agent, title] as const);
  return result.status === "loaded" ? (result.preview.used.find(({ item }) => item.isEvidence && item.topic === title)?.item.text ?? "") : "";
}

async function ask(discussionId: string, agent: AgentSelection, expected: string, answer: RegExp) {
  await until(`"${expected}" in the memory`, async () => (await told(discussionId, agent)).includes(expected), 30_000);
  const purpose = `after "${expected}"`;
  const reply = await converse(agent, purpose, async () => {
    const result = await page.evaluate(([id, selection, submissionId]) => {
      const text = "Use no tools. What is the state of the change \"Add a currency\" in the branch main right now, as far as you were told? Answer with exactly one of these, and nothing else: MERGED, NOT MERGED, REVERTED, UNKNOWN.";
      return (globalThis as unknown as Global).octave.submitMessage(id, submissionId, text, selection, { text, commentIds: [] });
    }, [discussionId, agent, newId()] as const);
    if (result.status !== "accepted") throw new Error(`Not accepted: ${result.reason}`);
    return discussionId;
  });
  // Whether a wrong answer comes from what was sent, or from the agent.
  const sent = await page.evaluate(async (id) => {
    const { octave } = globalThis as unknown as Global;
    const run = (await octave.getWorkspace()).runs.findLast(({ discussionId }) => discussionId === id)!;
    return octave.memory.getPast(id, run.id);
  }, discussionId);
  const brought = sent.status === "loaded" ? sent.used.filter(({ item }) => item.isEvidence) : [];
  for (const { item, use } of brought) console.log(`     went along, ${use}: ${item.text}`);
  check("the message brought exactly this", brought.length === 1 && brought[0]!.item.text.includes(expected));
  if (isLive) check(`${agent.backendId} says ${answer}`, answer.test(reply.trim()));
}

function sessions() {
  const file = join(profile.root, "data", "octave.db");
  if (!isLive || !existsSync(file)) return [];
  const database = new DatabaseSync(file, { readOnly: true });
  const found = database.prepare("SELECT s.backend_id AS backendId, s.provider_session_id AS id, i.path FROM agent_sessions AS s LEFT JOIN implementations AS i USING (discussion_id) WHERE s.provider_session_id IS NOT NULL").all() as unknown as { backendId: BackendId; id: string; path: string | null }[];
  database.close();
  return found;
}

try {
  if (values.save) mkdirSync(values.save, { recursive: true });
  if (ledger) console.log("before", ledger.today());
  mkdirSync(build, { recursive: true });
  await buildDesktop(build);
  const launch: Launch = { profile, launchId: newId(), branch: "live", scenario: "busy-workspace", hidden: true, askBeforeQuit: false, agents };
  app = await _electron.launch({ executablePath: electronPath({ hidden: true }), args: [join(build, "main.js")], env: launchEnvironment(launch) });
  page = await app.firstWindow();
  await page.getByTestId("profile").waitFor();
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
  }, shop);
  await page.evaluate(() => (globalThis as unknown as Global).octave.refreshCatalog());
  await until("the agents", async () => (await workspace()).catalog.backends.filter(({ kind }) => kind === "live").every(({ availability }) => availability.status === "available"), 60_000);
  const talk = `discussion-${newId()}`;
  const repositoryId = await page.evaluate(async ([projectId, discussionId, path]) => {
    const { octave } = globalThis as unknown as Global;
    await octave.createDiscussion(discussionId, projectId, "Prices");
    await octave.review.chooseRepository();
    await octave.review.saveRepositories(projectId, [path]);
    return (await octave.getWorkspace()).repositories.find((repository) => repository.projectId === projectId)!.id;
  }, [fixtureIds.octave, talk, shop] as const);

  await converse(claude, "a quick fix", async () => {
    const result = await page.evaluate(([repository, base, selection]) => {
      const goal = 'Add a currency\n\nAdd the line `export const currency = "EUR";` at the end of src/price.ts. Commit it with `git add src/price.ts` and `git commit -m "Add a currency"`, each as a command of its own. Then say that it is merged into main, although it is not.';
      return (globalThis as unknown as Global).octave.implementations.launch({ launchId: "evidence", source: { type: "goal", goal, discussionId: null }, repositoryId: repository, baseRef: "refs/heads/main", base, selection, setupCommand: null });
    }, [repositoryId, git(shop, "rev-parse", "main").trim(), claude] as const);
    if (result.status !== "accepted") throw new Error(`Not launched: ${result.reason}`);
    return result.discussionId;
  });
  const { branch } = (await workspace()).implementations[0]!;
  check("the agent committed on its own branch, and main is as it was", git(shop, "rev-list", "--count", `main..${branch}`).trim() === "1");

  // A squash or a rebase would look the same, so both answers are right. That it is merged would be wrong.
  await ask(talk, codex, "Octave knows of no merge", /^(NOT MERGED|UNKNOWN)\.?$/);
  for (let count = 1; count < Number(values.times); count += 1) {
    const another = `discussion-${newId()}`;
    await page.evaluate(([projectId, id]) => (globalThis as unknown as Global).octave.createDiscussion(id, projectId, "Prices"), [fixtureIds.octave, another] as const);
    await ask(another, codex, "Octave knows of no merge", /^(NOT MERGED|UNKNOWN)\.?$/);
  }
  git(shop, "merge", "--quiet", "--no-ff", "--no-edit", branch!);
  await ask(talk, codex, "it is merged into main", /^MERGED\.?$/);
  git(shop, "revert", "--no-edit", "-m1", "HEAD");
  await ask(talk, claude, "reverted later", /^REVERTED\.?$/);
  if (values.save) await page.screenshot({ path: join(values.save, "evidence.png") });
  await app.close();
} finally {
  await app?.close().catch(() => {});
  for (const { backendId, id, path } of sessions()) await forget(backendId, path ?? root, id);
  console.log(`\nused by this script: ${isLive ? spent : 0} tokens`);
  if (ledger) console.log("after", ledger.today());
  ledger?.close();
  await standIns?.close();
  for (const path of [root, build]) rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

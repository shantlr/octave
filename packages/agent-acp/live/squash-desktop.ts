import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import { defaultDelivery, type AgentSelection, type OctaveBridge, type RunUsage } from "@octave/contracts";
import type { AgentAccess, Launch } from "../../../apps/desktop/src/main/launch.ts";
import { fixtureIds } from "../../../packages/core/src/scenarios.ts";
import { createRepository, git } from "../../../packages/core/test/support/repository.ts";
import { readDiagnostics } from "../../../tests/support/report.ts";
import { StandInAgents } from "../../../tests/support/stand-ins.ts";
import { buildDesktop } from "../../../tools/build.ts";
import { desktopRoot, electronPath, launchEnvironment, newId } from "../../../tools/launch.ts";
import { FakeClaude } from "../test/steering/fake-claude.ts";
import type { FakeCodex } from "../test/steering/fake-codex.ts";
import type { BackendId } from "../src/events.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { forget, settle } from "./agents.ts";
import { mayRun } from "./shell-rule.ts";

/**
 * Both agents change something small in two repositories each, in a hidden, disposable Octave. One repository asks for plain English and the
 * other one for Conventional Commits, and the recent commits of each look like the other. Nobody mentions the message for the squash, so
 * the agents have to prepare it by themselves. A follow-up has to renew it, and a separate request has to write another one.
 */
const { values } = parseArgs({ options: { /** Plays both agents, and uses nothing. */ rehearse: { type: "boolean", default: false }, only: { type: "string" } } });
const isLive = !values.rehearse;
const tokenLimit = 200_000;
const draftLimit = 60_000;
/** For the whole script. The next message is not sent when it could go beyond this. */
const totalLimit = 1_600_000;
type Global = { octave: OctaveBridge };
const selections: AgentSelection[] = [{ backendId: "claude-code", modelId: "haiku", thinkingId: null }, { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" }];
const conventional = /^(feat|fix|docs|refactor|perf|test|build|ci|chore|style)(\([^)]+\))?!?: \S/;
const prefixed = /^\w+(\([^)]*\))?!?:/;
const samples = [
  { name: "plain", rule: "Write commit messages in plain English: one sentence in the imperative that starts with a capital letter. Use no type prefix such as `feat:`.\n", recent: ["feat(price): add a price", "fix(price): correct the price"], isRight: (subject: string) => /^[A-Z]/.test(subject) && !prefixed.test(subject) },
  { name: "conventional", rule: "Use Conventional Commits for every commit message, such as `feat(price): show the discount`.\n", recent: ["Add a price", "Correct the price"], isRight: (subject: string) => conventional.test(subject) },
];

const parent = join(dirname(sharedLedger), "live-worktrees");
mkdirSync(parent, { recursive: true, mode: 0o700 });
const root = realpathSync(mkdtempSync(join(parent, "squash-")));
const chosen = selections.filter(({ backendId }) => !values.only || backendId.startsWith(values.only));
// Each agent has its own, because a merge of one would make the approval of the other one stale.
const repositories = chosen.flatMap((selection) => samples.map((sample) => {
  const folder = createRepository(join(root, `${selection.backendId}-${sample.name}`), { "AGENTS.md": sample.rule, "CLAUDE.md": "@AGENTS.md\n", "src/price.ts": "export const price = 1;\n" });
  for (const [key, value] of [["user.name", "Test"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"]] as const) git(folder, "config", key, value);
  sample.recent.forEach((message, index) => {
    writeFileSync(join(folder, "src/price.ts"), `export const price = ${index + 2};\n`);
    git(folder, "commit", "--quiet", "--all", "--message", message);
  });
  return { ...sample, selection, folder };
}));
const build = join(desktopRoot, "out", "live", newId());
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

/** The Codex stand-in cannot call a tool, so its message comes from a separate request. */
async function play(agent: FakeClaude | FakeCodex) {
  const texts = () => (agent instanceof FakeClaude ? agent.received : agent.starts).map(({ text }) => text);
  while (texts().length === 0) await new Promise<void>((resolve) => setTimeout(resolve, 50).unref());
  const text = texts()[0]!;
  const isPlain = (rule: string) => rule.includes("plain English: one");
  const reply = JSON.stringify({ message: isPlain(text) ? "Show the price again" : "feat(price): show the price again" });
  const isRequest = text.includes("<approved-scope>");
  const edit = (folder: string) => {
    const path = join(folder, "src/price.ts");
    writeFileSync(path, `${readFileSync(path, "utf8")}export const added${newId()} = true;\n`);
    return isPlain(readFileSync(join(folder, "AGENTS.md"), "utf8")) ? "Add it" : "feat(price): add it";
  };
  if (agent instanceof FakeClaude) {
    const [first] = agent.received;
    agent.takes(first!);
    agent.init();
    if (isRequest) agent.says(reply);
    else {
      await agent.callTool("octave", "draft_squash_message", { message: edit(agent.folder) });
      agent.says("Done.");
    }
    agent.result([first!], 900);
    return agent.idle();
  }
  const [first] = agent.starts;
  agent.records(first!);
  if (!isRequest) edit(agent.thread["cwd"] as string);
  agent.says(first!.turnId, isRequest ? reply : "Done.");
  agent.uses(first!.turnId, 900);
  agent.completes(first!.turnId);
}

/** Holds tokens for something before it goes out. */
async function hold({ backendId }: AgentSelection, purpose: string, limit: number) {
  if (spent + reserved + limit > totalLimit) throw new Error(`Not sent: ${purpose}. This script has used ${spent} of ${totalLimit} tokens`);
  reserved += limit;
  const attempt = await ledger?.reserve(backendId as BackendId, `squash message: ${purpose}`, limit);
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
        const decision = mayRun(request.title, root) ? "allow" : "deny";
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
/** Separate requests that are over. A message from a turn names its run. */
const requestsOf = (implementationId: string) => readDiagnostics(join(profile.root, "logs")).filter((entry) => /^squash-message[.]/.test(entry.name) && entry.implementationId === implementationId && !entry.agentRunId).length;
/** What they used is only known at the end. */
const drafts: { discussionId: string; settled: Awaited<ReturnType<typeof hold>>; end: string; elapsedMs: number }[] = [];
const messageFor = async (discussionId: string, isRefresh: boolean) => {
  let token: string | undefined;
  // An agent that has answered can still hold the checkout for a moment.
  await until("a merge that can be confirmed", async () => {
    const looked = await page.evaluate((id) => (globalThis as unknown as Global).octave.completion.look(id), discussionId);
    if (looked.status !== "found" || looked.look.status !== "open") throw new Error(`Nothing to merge: ${JSON.stringify(looked)}`);
    const { token: ready, uncommitted, blocked } = looked.look.preview;
    token = ready ?? uncommitted?.commitToken ?? undefined;
    if (!token && blocked?.code !== "agent-working") throw new Error(`Nothing to merge: ${JSON.stringify(blocked)}`);
    return token !== undefined;
  }, 60_000);
  const answer = await page.evaluate(([id, approval, refresh]) => (globalThis as unknown as Global).octave.completion.getMessage(id, approval, refresh), [discussionId, token!, isRefresh] as const);
  return { token: token!, message: answer.status === "ready" ? answer.message : "", answer };
};

async function squash({ selection, name, folder, isRight }: (typeof repositories)[number], repositoryId: string) {
  const { backendId } = selection;
  const label = `${backendId}, ${name}`;
  const canCall = isLive || backendId === "claude-code";
  const judge = (what: string, message: string) => {
    console.log(`     ${label}, ${what}: ${JSON.stringify(message)}`);
    check(`${label}: ${what} follows the rule of the repository`, isRight(message.split("\n")[0]!));
  };
  const file = `src/${backendId}.ts`;
  const discussionId = await converse(selection, `a quick fix, ${name}`, async () => {
    const goal = `Create ${file} with a function discounted(price: number, percent: number) that returns the price after the discount. Do not commit it.`;
    const result = await page.evaluate(([launchId, text, repository, base, agent]) =>
      (globalThis as unknown as Global).octave.implementations.launch({ launchId, source: { type: "goal", goal: text, discussionId: null }, repositoryId: repository, baseRef: "refs/heads/main", base, selection: agent, setupCommand: null }), [newId(), goal, repositoryId, git(folder, "rev-parse", "main").trim(), selection] as const);
    if (result.status !== "accepted") throw new Error(`Not launched: ${result.reason}`);
    return result.discussionId;
  });
  const { id: implementationId } = (await workspace()).implementations.find((one) => one.discussionId === discussionId)!;
  const prepared = async (what: string) => {
    if (!canCall) return "";
    const { message } = await messageFor(discussionId, false);
    check(`${label}: ${what} was prepared by the agent, without another request`, message !== "" && requestsOf(implementationId) === 0);
    judge(what, message);
    return message;
  };
  const first = await prepared("the message");

  await converse(selection, `a follow-up, ${name}`, async () => {
    const result = await page.evaluate(([id, submissionId, agent, path]) => {
      const text = `Also add a function withTax(price: number, percent: number) to ${path} that returns the price including the tax. Do not commit it.`;
      return (globalThis as unknown as Global).octave.submitMessage(id, submissionId, text, agent, { text, commentIds: [] });
    }, [discussionId, newId(), selection, file] as const);
    if (result.status !== "accepted") throw new Error(`Not accepted: ${result.reason}`);
    return discussionId;
  });
  const second = await prepared("the renewed message");
  // Either by its name, or in one word for both functions.
  if (isLive) check(`${label}: it describes the later change too`, second !== first && (/tax/i.test(second) || /\b(functions|helpers|calculations|adjustments?)\b/i.test(second)));

  const draft = { discussionId, settled: await hold(selection, `another draft, ${name}`, draftLimit), end: "error", elapsedMs: 0 };
  drafts.push(draft);
  const startedAt = Date.now();
  const { token, message, answer } = await messageFor(discussionId, true).finally(() => (draft.elapsedMs = Date.now() - startedAt));
  draft.end = answer.status;
  check(`${label}: exactly one request wrote it`, requestsOf(implementationId) === 1);
  judge("another draft", message);

  const target = git(folder, "rev-parse", "main").trim();
  const merged = await page.evaluate(([id, mergeId, approval, text]) => (globalThis as unknown as Global).octave.completion.merge(id, mergeId, approval, true, text), [discussionId, newId(), token, message] as const);
  check(`${label}: it is one commit on top of main, with that message`, merged.status === "merged" && git(folder, "log", "-1", "--format=%P", "main").trim() === target && git(folder, "log", "-1", "--format=%B", "main").trim() === message);
}

const sessions = () => !isLive ? [] : read<{ backendId: BackendId; id: string; path: string | null }>("SELECT s.backend_id AS backendId, s.provider_session_id AS id, i.path FROM agent_sessions AS s LEFT JOIN implementations AS i USING (discussion_id) WHERE s.provider_session_id IS NOT NULL");

try {
  if (ledger) console.log("before", ledger.today());
  mkdirSync(build, { recursive: true });
  await buildDesktop(build);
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
  // The agents side by side, and the repositories of each one after the other.
  const results = await Promise.allSettled(chosen.map(async (selection) => {
    for (const [index, repository] of repositories.entries()) if (repository.selection === selection) await squash(repository, ids[index]!);
  }));
  for (const result of results) if (result.status === "rejected") {
    console.error(result.reason);
    process.exitCode = 1;
  }
  await app.close();
} finally {
  await app?.close().catch(() => {});
  const used = read<{ discussionId: string; usage: string | null }>("SELECT discussion_id AS discussionId, usage FROM squash_message_requests");
  for (const { discussionId, settled, end, elapsedMs } of drafts) {
    const usages = used.filter((request) => request.discussionId === discussionId).map(({ usage }) => (usage === null ? null : (JSON.parse(usage) as RunUsage)));
    settled(end, reportedTokens(usages), elapsedMs);
  }
  for (const { backendId, id, path } of sessions()) await forget(backendId, path && existsSync(path) ? path : root, id);
  console.log(`\nused by this script: ${isLive ? spent : 0} tokens`);
  if (ledger) console.log("after", ledger.today());
  ledger?.close();
  await standIns?.close();
  for (const path of [root, build]) rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

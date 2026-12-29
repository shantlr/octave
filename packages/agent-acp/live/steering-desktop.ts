import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import type { AgentAccess, Launch } from "../../../apps/desktop/src/main/launch.ts";
import { isAlive, processTree } from "../../../tests/support/processes.ts";
import { choose } from "../../../tests/support/select.ts";
import { playAlone } from "../../../tests/support/self-playing.ts";
import { StandInAgents } from "../../../tests/support/stand-ins.ts";
import { buildDesktop } from "../../../tools/build.ts";
import { desktopRoot, electronPath, launchEnvironment, newId } from "../../../tools/launch.ts";
import type { BackendId } from "../src/events.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { forget, settle } from "./agents.ts";

/** Three replies in a hidden, disposable Octave, with a message to the agent in the middle of each. Or two at the same time. */
const { values } = parseArgs({
  options: {
    /** Plays both agents instead, to try the script itself. Uses nothing. */
    rehearse: { type: "boolean", default: false },
    /** One reply of each agent, both at work at the same time. */
    together: { type: "boolean", default: false },
    screenshots: { type: "string" },
  },
});
const isLive = !values.rehearse;
const claude: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
const codex: AgentSelection = { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" };
const tokenLimit = 100_000;
type Global = { octave: OctaveBridge };

const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-live-steering-")));
const build = join(desktopRoot, "out", "live", newId());
const ledger = isLive ? new Ledger(sharedLedger) : undefined;
const standIns = isLive ? undefined : await new StandInAgents().open();
if (standIns) standIns.onAgent = (agent) => playAlone(agent, 3000);
const profile: Launch["profile"] = { id: "live", root: join(root, "live"), kind: isLive ? "development" : "test" };
const agents: AgentAccess = standIns?.access ?? { mode: "live" };
const seen = new Set<number>();
let app: ElectronApplication | undefined;
let page!: Page;

const workspace = () => page.evaluate(() => (globalThis as unknown as Global).octave.getWorkspace());
const card = (name: string) => page.getByRole("region", { name });
const pending = () => page.getByRole("group", { name: /^Message (on its way|waiting for permission)$/ });
const stop = () => page.getByRole("button", { name: "Stop", exact: true });
const newest = async (backendId: string) => (await workspace()).runs.findLast(({ agent }) => agent.backendId === backendId);

function check(what: string, isTrue: boolean) {
  console.log(`${isTrue ? "ok  " : "FAIL"} ${what}`);
  if (!isTrue) process.exitCode = 1;
}

async function shoot(name: string) {
  if (values.screenshots) await page.screenshot({ path: join(values.screenshots, `${name}.png`), animations: "disabled" });
}

async function write(text: string) {
  await page.getByLabel("Message", { exact: true }).fill(text);
  await page.keyboard.press("ControlOrMeta+Enter");
}

/** Opens a discussion for the agent, ready to write in. */
async function openDiscussion(selection: AgentSelection) {
  await page.getByRole("button", { name: "New discussion" }).first().click();
  await page.getByRole("button", { name: "Create discussion", exact: true }).click();
  await page.getByRole("dialog", { name: "New discussion" }).waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Agent for this discussion" }).click();
  await choose(page, "Agent", { value: `agent:${selection.backendId}` }, 60_000);
  if (selection.modelId) await choose(page, "Model", { value: selection.modelId }, 30_000);
  if (selection.thinkingId) await choose(page, "Thinking level", { value: selection.thinkingId });
  await page.keyboard.press("Escape");
}

/** A message that arrives late starts a second run, which used something as well. */
const tokensOf = async (discussionId: string | undefined) => reportedTokens((await workspace()).runs.filter((run) => run.discussionId === discussionId).map(({ usage }) => usage));

/** One reply in a discussion of its own, counted before it starts. */
async function converse(name: string, selection: AgentSelection, prompt: string, during: () => Promise<void>) {
  await openDiscussion(selection);
  const previous = new Set((await workspace()).runs.map(run => run.discussionId));
  const attempt = await ledger?.reserve(selection.backendId, `steering in the app: ${name}`, tokenLimit);
  const startedAt = Date.now();
  let end = "error";
  let tokens: number | null = null;
  try {
    await write(prompt);
    await stop().waitFor();
    await during();
    await stop().waitFor({ state: "hidden", timeout: 90_000 });
  } finally {
    const run = await workspace().then(({ runs }) => runs.findLast(r => !previous.has(r.discussionId) && r.agent.backendId === selection.backendId)).catch(() => undefined);
    end = run?.failure ?? run?.status ?? end;
    tokens = await tokensOf(run?.discussionId).catch(() => null);
    if (attempt !== undefined) settle(ledger!, attempt, { end, elapsedMs: Date.now() - startedAt, tokens, costUsd: run?.usage?.costUsd ?? null });
    for (const pid of processTree(app!.process().pid!)) seen.add(pid);
  }
  const { runs, entries, steers } = await workspace();
  const { discussionId } = runs.find(r => !previous.has(r.discussionId) && r.agent.backendId === selection.backendId)!;
  const own = runs.filter((run) => run.discussionId === discussionId);
  const transcript = entries.filter((entry) => entry.discussionId === discussionId);
  console.log(`\n${name}: ${end}, ${own.length} run(s), ${tokens ?? "unknown"} tokens, ${Date.now() - startedAt} ms`);
  for (const { role, text } of transcript) console.log(`  ${role === "user" ? ">" : "<"} ${JSON.stringify(text.slice(0, 160))}`);
  return { transcript, runs: own, steers: steers.filter((steer) => steer.discussionId === discussionId) };
}

/** Three replies, one after the other. */
async function converseInTurn() {
  const maple = "Also add the word maple at the end of your answer.";
  const asked = await converse("Claude Code, during a permission request", claude, "Ask to fetch https://example.com with WebFetch, then tell me the heading of the page in one short sentence.", async () => {
    const allow = page.getByRole("button", { name: "Allow once" }).last();
    await allow.waitFor({ timeout: 60_000 });
    await write(maple);
    await pending().waitFor();
    await wait(2000);
    check("the message does not answer the request", (await newest("claude-code"))?.status === "waiting");
    await shoot("live-1-permission");
    await allow.click();
  });
  const isPart = ({ transcript, steers }: Awaited<ReturnType<typeof converse>>) => transcript.filter(({ text }) => text === maple).length === 1 && steers.length === 0;
  check("Claude Code read it once, and it is part of the discussion", isPart(asked));
  if (isLive) check("Claude Code followed it", /maple/i.test(asked.transcript.at(-1)!.text));
  check("every run has its usage", asked.runs.every(({ usage }) => (usage?.totalTokens ?? 0) > 0));

  const worked = await converse("Codex, while a command runs", codex, "Run the command: sleep 8. When it is done, reply with one short sentence.", async () => {
    await wait(isLive ? 6000 : 1500);
    await write(maple);
    await pending().waitFor({ timeout: 3000 }).catch(() => console.log("     (read before it could be seen waiting)"));
    await shoot("live-2-codex");
  });
  check("Codex read it once, and it is part of the discussion", isPart(worked));
  if (isLive) check("Codex followed it", /maple/i.test(worked.transcript.at(-1)!.text));
  check("the run has its usage", worked.runs.every(({ usage }) => (usage?.totalTokens ?? 0) > 0));

  await page.getByRole("button", { name: "Agent for this discussion" }).click();
  await wait(500);
  console.log("\nsubscriptions");
  for (const name of ["Claude Code", "Codex"]) {
    const text = (await page.getByRole("group", { name: `${name} subscription` }).innerText()).split("\n").filter(Boolean);
    console.log(`  ${text.join(" · ")}`);
    check(`${name} says what is left`, text.some((line) => /left|used up/i.test(line)));
  }
  await shoot("live-3-subscriptions");
  await page.keyboard.press("Escape");

  const stopped = await converse("Codex, stopped with a message on its way", codex, "Run the command: sleep 30. When it is done, reply with the word done.", async () => {
    await wait(isLive ? 6000 : 1000);
    await write(maple);
    await wait(300);
    await stop().click();
  });
  const isOnRecord = stopped.transcript.some(({ text }) => text === maple);
  check("the run is stopped, and no other one began", stopped.runs.length === 1 && stopped.runs[0]!.status === "cancelled");
  check(`the message is in one place: ${isOnRecord ? "read" : stopped.steers[0]?.status}`, isOnRecord ? stopped.steers.length === 0 : stopped.steers.length === 1 && stopped.steers[0]!.status !== "pending");
  if (!isOnRecord) await card(stopped.steers[0]?.status === "returned" ? "Message not delivered" : "Message with unknown delivery").waitFor({ timeout: 5000 });
  await shoot("live-4-stopped");
}

/** Both agents work at once, and each gets a message that only it may read. */
async function converseTogether() {
  const isLiveRun = (run: { status: string } | undefined) => run !== undefined && ["streaming", "waiting"].includes(run.status);
  const both = ["claude-code", "codex"] as const;
  const attempts = await ledger?.reserveTogether([...both], "steering in the app: both at once", tokenLimit) ?? [];
  const startedAt = Date.now();
  const begin = async (selection: AgentSelection, prompt: string) => {
    await openDiscussion(selection);
    await write(prompt);
    await stop().waitFor();
  };
  try {
    await begin(claude, "Ask to fetch https://example.com with WebFetch, then tell me the heading of the page in one short sentence.");
    const allow = page.getByRole("button", { name: "Allow once" }).last();
    await allow.waitFor({ timeout: 60_000 });
    const draft = "A newer thought";
    await page.getByLabel("Message", { exact: true }).fill(draft);

    await begin(codex, "Run the command: sleep 15. When it is done, reply with one short sentence.");
    await wait(isLive ? 5000 : 1000);
    await write("Also add the word birch at the end of your answer.");
    check("both agents are at work", isLiveRun(await newest("claude-code")) && isLiveRun(await newest("codex")));
    await shoot("live-5-both");

    await page.getByRole("button", { name: /^Ask to fetch/ }).first().click();
    const field = page.getByLabel("Message", { exact: true });
    check("the draft waited in its discussion", (await field.inputValue()) === draft);
    await write("Also add the word maple at the end of your answer.");
    await pending().waitFor();
    check("the request is still open, and Codex still works", (await newest("claude-code"))?.status === "waiting" && isLiveRun(await newest("codex")));
    await allow.click();
    for (const deadline = Date.now() + 90_000; isLiveRun(await newest("claude-code")) || isLiveRun(await newest("codex")) || (await workspace()).steers.some(({ status }) => status === "pending"); await wait(200)) {
      if (Date.now() > deadline) throw new Error("The replies took too long");
    }
  } finally {
    for (const [index, id] of attempts.entries()) {
      const run = await newest(both[index]!).catch(() => undefined);
      settle(ledger!, id, { end: run?.failure ?? run?.status ?? "error", elapsedMs: Date.now() - startedAt, tokens: await tokensOf(run?.discussionId).catch(() => null), costUsd: run?.usage?.costUsd ?? null });
    }
    for (const pid of processTree(app!.process().pid!)) seen.add(pid);
  }

  const { runs, entries, steers } = await workspace();
  for (const [backendId, own, other] of [["claude-code", "maple", "birch"], ["codex", "birch", "maple"]] as const) {
    const mine = runs.filter(({ agent }) => agent.backendId === backendId);
    const transcript = entries.filter(({ runId }) => mine.some(({ id }) => id === runId));
    console.log(`\n${backendId}: ${mine.map(({ status, usage }) => `${status}, ${usage?.totalTokens ?? "unknown"} tokens`).join(" and ")}`);
    for (const { role, text } of transcript) console.log(`  ${role === "user" ? ">" : "<"} ${JSON.stringify(text.slice(0, 160))}`);
    check(`${backendId} finished with its own usage`, mine.length > 0 && mine.every(({ status, usage }) => status === "completed" && (usage?.totalTokens ?? 0) > 0));
    check(`${backendId} read its message once`, transcript.filter(({ role, text }) => role === "user" && text.includes(own)).length === 1);
    check(`${backendId} heard nothing of the other one`, !transcript.some(({ text }) => text.includes(other)));
    if (isLive) check(`${backendId} followed it`, new RegExp(own, "i").test(transcript.at(-1)!.text));
  }
  check("no message is left over", steers.length === 0);
  await shoot("live-6-both-done");
}

function sessions() {
  const file = join(profile.root, "data", "octave.db");
  if (!isLive || !existsSync(file)) return [];
  const database = new DatabaseSync(file, { readOnly: true });
  const found = database.prepare("SELECT backend_id AS backendId, provider_session_id AS sessionId FROM agent_sessions WHERE provider_session_id IS NOT NULL").all() as unknown as { backendId: BackendId; sessionId: string }[];
  database.close();
  return found;
}

try {
  mkdirSync(build, { recursive: true });
  await buildDesktop(build);
  const launch: Launch = { profile, launchId: newId(), branch: "live", scenario: "busy-workspace", hidden: true, agents };
  app = await _electron.launch({ executablePath: electronPath({ hidden: true }), args: [join(build, "main.js")], env: launchEnvironment(launch) });
  page = await app.firstWindow();
  await page.getByTestId("profile").waitFor();

  if (values.together) await converseTogether();
  else await converseInTurn();

  await app.close();
  for (const end = Date.now() + 7000; [...seen].some(isAlive) && Date.now() < end;) await wait(100);
  check(`none of ${seen.size} processes is left`, ![...seen].some(isAlive));
} finally {
  await app?.close().catch(() => {});
  for (const { backendId, sessionId } of sessions()) await forget(backendId, root, sessionId);
  if (ledger) console.log("today", ledger.today());
  ledger?.close();
  await standIns?.close();
  for (const path of [root, build]) rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

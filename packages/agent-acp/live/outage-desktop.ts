import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import type { AgentSelection, OctaveBridge, RunUsage } from "@octave/contracts";
import type { AgentRun, SteerableMessage } from "@octave/core";
import type { Launch } from "../../../apps/desktop/src/main/launch.ts";
import { isAlive, processTree } from "../../../tests/support/processes.ts";
import { choose } from "../../../tests/support/select.ts";
import { StandInAgents } from "../../../tests/support/stand-ins.ts";
import { buildDesktop } from "../../../tools/build.ts";
import { desktopRoot, electronPath, launchEnvironment, newId } from "../../../tools/launch.ts";
import { AcpConnector } from "../src/connector.ts";
import { startAgent } from "../src/launch.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { startStandIn } from "../src/stand-in.ts";
import { FakeClaude } from "../test/steering/fake-claude.ts";
import type { FakeCodex } from "../test/steering/fake-codex.ts";
import { forget, settle } from "./agents.ts";
import { openCutProxy } from "./cut-proxy.ts";

/**
 * Both agents lose their provider for a while, behind a proxy that only they use, and go on with the same turn. Then both are ended
 * in a hidden, disposable Octave, Claude Code while it waits for a permission and Codex during a command. Octave has to go on with the rest. The computer stays online.
 */
const { values } = parseArgs({
  options: {
    /** Plays both agents instead, to try the script itself. Uses nothing. */
    rehearse: { type: "boolean", default: false },
    /** `outage` or `exit`. */
    only: { type: "string" },
    screenshots: { type: "string" },
  },
});
const isLive = !values.rehearse;
const claude: AgentSelection & { backendId: "claude-code" } = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
const codex: AgentSelection & { backendId: "codex" } = { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" };
const both = [claude, codex] as const;
const tokenLimit = 60_000;
type Global = { octave: OctaveBridge };

const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-live-outage-")));
const build = join(desktopRoot, "out", "live", newId());
const profile: Launch["profile"] = { id: "live", root: join(root, "live"), kind: isLive ? "development" : "test" };
const ledger = isLive ? new Ledger(sharedLedger) : undefined;
const standIns = isLive ? undefined : await new StandInAgents().open();
/** One for each, because they do not get to their command at the same time. */
const proxies = { "claude-code": await openCutProxy(), codex: await openCutProxy() };
const known = new Map<string, "claude-code" | "codex">();
const seen = new Set<number>();
let app: ElectronApplication | undefined;

function check(what: string, isTrue: boolean) {
  console.log(`${isTrue ? "ok  " : "FAIL"} ${what}`);
  if (!isTrue) process.exitCode = 1;
}

async function until(what: string, isDone: () => boolean | Promise<boolean>, time: number) {
  for (const end = Date.now() + time; !(await isDone()); await wait(100)) if (Date.now() > end) throw new Error(`Waited too long until ${what}`);
}

const command = (seconds: number) => `sleep ${isLive ? seconds : 2}`;

/** One turn that needs its provider again after the command. */
async function loseConnection(selection: (typeof both)[number]) {
  const { backendId } = selection;
  const proxy = proxies[backendId];
  const folder = join(root, `cut-${backendId}`);
  mkdirSync(folder);
  const messages: SteerableMessage[] = [];
  const connector = new AcpConnector({
    folder,
    source: isLive ? "live" : "replay",
    start: (provider, cwd) => (standIns ? startStandIn(provider, import.meta.url, cwd, standIns.access) : startAgent(provider, import.meta.url, cwd, proxy.env)),
    reach: () => Promise.resolve(!proxy.isCut),
    limits: { tokens: tokenLimit, ...(!isLive && { quiet: 500, recheck: 200 }) },
  });
  const run: AgentRun = {
    runId: "run", discussionId: "discussion", submissionId: newId(), origin: "user", selection, session: { id: "row", providerSessionId: null }, handoff: null, workspace: { path: folder, gitFolders: [] },
    prompt: `Run exactly this command: ${command(8)}. After it, reply with the single word maple. Use no other tool.`,
  };
  const connection = connector.connectSteerable(run, (message) => {
    messages.push(message);
    if (message.type === "permission") connection.answer(message.requestId, "allow");
    if (message.type === "session" && message.providerSessionId) known.set(message.providerSessionId, backendId);
  });
  const has = (type: SteerableMessage["type"], state?: string) => messages.some((message) => message.type === type && (!state || (message.type === "connection" && message.state === state)));
  const isOver = () => ["completed", "failed", "disconnected", "cancelled"].some((type) => has(type as "completed"));
  try {
    await until(`${backendId} runs the command`, () => isOver() || has("activity"), 90_000);
    proxy.cut();
    await until(`${backendId} is seen as lost`, () => isOver() || has("connection", "lost"), 60_000);
    // Longer than the first tries of each agent.
    await wait(isLive ? 15_000 : 500);
    proxy.restore();
    return { messages, isOver, finish: () => until(`${backendId} finishes`, isOver, 120_000), close: () => connector.closeAll() };
  } catch (error) {
    await connector.closeAll();
    throw error;
  }
}

async function passThroughOutage() {
  if (standIns) standIns.onAgent = (agent) => void (agent instanceof FakeClaude ? playClaude(agent, true) : playCodex(agent, true));
  const attempts = await ledger?.reserveTogether(both.map(({ backendId }) => backendId), "outage behind a proxy", tokenLimit) ?? [];
  const startedAt = Date.now();
  const runs = await Promise.allSettled(both.map(loseConnection));
  for (const [index, run] of runs.entries()) {
    const { backendId } = both[index]!;
    let end = "error";
    let tokens: number | null = null;
    if (run.status === "fulfilled") {
      await run.value.finish().catch((error: Error) => console.log(error.message));
      await run.value.close();
      const { messages } = run.value;
      const text = messages.map((message) => (message.type === "text" ? message.text : "")).join("");
      const states = messages.flatMap((message) => (message.type === "connection" ? [message.state] : []));
      const usage = messages.findLast((message) => message.type === "usage") as { usage: RunUsage } | undefined;
      const last = messages.findLast(({ type }) => ["completed", "failed", "disconnected", "cancelled"].includes(type));
      end = last?.type === "failed" ? last.code : last?.type ?? end;
      tokens = reportedTokens([usage?.usage]);
      console.log(`\n${backendId}: ${end}, ${states.join(", ")}, ${tokens ?? "unknown"} tokens, ${JSON.stringify(text)}`);
      check(`${backendId} lost its connection and got it back`, states[0] === "lost" && states.at(-1) === "connected");
      check(`${backendId} finished the same turn`, end === "completed" && /maple/i.test(text));
    } else check(`${backendId}: ${(run.reason as Error).message}`, false);
    if (attempts[index] !== undefined) settle(ledger!, attempts[index], { end, elapsedMs: Date.now() - startedAt, tokens, costUsd: null });
  }
  for (const [name, { refused }] of Object.entries(proxies)) if (isLive) check(`${name} tried ${refused} times without a connection`, refused > 0);
}

/** The program of the agent itself, below its adapter. */
function endAgent(backendId: string, pids: number[]) {
  const lines = execFileSync("/bin/ps", ["-ww", "-o", "pid=,command=", "-p", pids.join(",")], { encoding: "utf8" }).trim().split("\n");
  const agents = lines.filter((line) => (backendId === "codex" ? /codex\S* .*app-server/ : /claude\S* .*--(session-id|resume|output-format)/).test(line) && !/-acp/.test(line));
  const own = agents.map((line) => Number(line.trim().split(/\s+/)[0]));
  for (const pid of own) process.kill(pid, "SIGKILL");
  return own.length;
}

/** Claude Code has no shell in a Brainstorm. Codex takes a first word as the whole answer, so it gets none to say. */
const steps = {
  "claude-code": { prompt: "First reply with the single word birch. Then use WebFetch to read https://example.com. After it, reply only with the heading of that page.", expected: /example domain|maple/i, first: isLive },
  codex: { prompt: `Run exactly this command: ${command(20)}. After it, reply only with the single word maple.`, expected: /maple/i, first: false },
};

async function goOnAfterExit() {
  if (standIns) standIns.onAgent = (agent) => void (agent instanceof FakeClaude ? playClaude(agent, false) : playCodex(agent, false));
  mkdirSync(build, { recursive: true });
  await buildDesktop(build);
  const launch: Launch = { profile, launchId: newId(), branch: "live", scenario: "busy-workspace", hidden: true, agents: standIns?.access ?? { mode: "live" } };
  app = await _electron.launch({ executablePath: electronPath({ hidden: true }), args: [join(build, "main.js")], env: launchEnvironment(launch) });
  const page: Page = await app.firstWindow();
  await page.getByTestId("profile").waitFor();
  const workspace = () => page.evaluate(() => (globalThis as unknown as Global).octave.getWorkspace());
  const samples = new Set((await workspace()).runs.map(({ id }) => id));
  const runOf = async (backendId: string) => (await workspace()).runs.find((run) => !samples.has(run.id) && run.agent.backendId === backendId);

  for (const { backendId, modelId, thinkingId } of both) {
    const attempt = await ledger?.reserve(backendId, "agent that ends in the app", tokenLimit);
    const startedAt = Date.now();
    try {
      await page.getByRole("button", { name: "New discussion" }).first().click();
      await page.getByRole("button", { name: "Create discussion", exact: true }).click();
      await page.getByRole("dialog", { name: "New discussion" }).waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "Agent for this discussion" }).click();
      await choose(page, "Agent", { value: `agent:${backendId}` }, 60_000);
      await choose(page, "Model", { value: modelId! }, 30_000);
      if (thinkingId) await choose(page, "Thinking level", { value: thinkingId });
      await page.keyboard.press("Escape");
      const before = new Set(processTree(process.pid));
      const { prompt, expected, first } = steps[backendId];
      const allow = page.getByRole("button", { name: "Allow once" }).last();
      await page.getByLabel("Message", { exact: true }).fill(prompt);
      await page.keyboard.press("ControlOrMeta+Enter");
      let runId = "";
      await until(`${backendId} is in the middle`, async () => {
        const run = await runOf(backendId);
        runId = run?.id ?? "";
        if (run && ["failed", "interrupted", "completed"].includes(run.status)) throw new Error(`${backendId} ended too early: ${run.failure ?? run.status}, ${JSON.stringify([run.activity, (await workspace()).entries.filter((entry) => entry.runId === runId).map(({ text }) => text)])}`);
        if (backendId === "claude-code" && isLive) return allow.isVisible();
        return !!run?.activity?.some(({ title, status }) => title.includes("sleep") && status === "running");
      }, 90_000);
      // The supervisor looks every second for what the agent started.
      await wait(2500);
      const jobs = runnerPids();
      const pids = [...new Set(jobs.flatMap(processTree))].filter((pid) => !before.has(pid));
      for (const pid of pids) seen.add(pid);
      if (isLive) check(`${backendId}: its program was ended`, endAgent(backendId, pids) > 0);
      if (values.screenshots) await page.screenshot({ path: join(values.screenshots, `live-outage-${backendId}.png`), animations: "disabled" });
      await until(`${backendId} finishes`, async () => {
        if (await allow.isVisible()) await allow.click();
        for (const pid of runnerPids().flatMap(processTree)) seen.add(pid);
        return !["streaming", "waiting", "stopping"].includes((await runOf(backendId))?.status ?? "");
      }, 90_000);
      const { runs, entries } = await workspace();
      const run = runs.find(({ id }) => id === runId)!;
      const own = entries.filter((entry) => entry.runId === runId);
      const reply = own.filter(({ role }) => role === "agent").map(({ text }) => text);
      console.log(`\n${backendId}: ${run.failure ?? run.pause?.reason ?? run.status}, ${JSON.stringify(reply)}`);
      check(`${backendId} finished in the same run`, run.status === "completed" && runs.filter((other) => other.discussionId === run.discussionId).length === 1);
      check(`${backendId} got the message once`, own.filter(({ role }) => role === "user").length === 1);
      check(`${backendId} did the rest, and did not start over`, expected.test(reply.at(-1) ?? "") && (!first || reply.join(" ").match(/birch/gi)?.length === 1));
    } finally {
      // The program that was ended never said what it used, so this counts as its whole limit.
      if (attempt !== undefined) settle(ledger!, attempt, { end: "ended on purpose", elapsedMs: Date.now() - startedAt, tokens: null, costUsd: null });
    }
  }
  await app.close();
  await until("no process is left", () => ![...seen].some(isAlive), 10_000).catch(() => {});
  const left = [...seen].filter(isAlive);
  if (left.length) console.log(execFileSync("/bin/ps", ["-ww", "-o", "pid=,ppid=,etime=,command=", "-p", left.join(",")], { encoding: "utf8" }));
  check(`none of ${seen.size} processes is left`, left.length === 0);
}

function runnerPids() {
  const lines = execFileSync("/bin/ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8" }).split("\n");
  return lines.filter((line) => line.includes(`runner.js execute ${join(profile.root, "data", "runners")}`)).map((line) => Number(line.trim().split(/\s+/)[0]));
}

/** Octave also starts agents that it only asks what they offer. */
const gets = (has: () => boolean) => until("a message", has, 30_000).then(() => true, () => false);

async function playClaude(agent: FakeClaude, isOutage: boolean) {
  if (!(await gets(() => agent.received.length > 0))) return;
  const first = agent.received[0]!;
  agent.takes(first);
  agent.init();
  if (!first.text.includes("Your last turn ended early")) {
    if (!isOutage) agent.says("birch");
    agent.usesTool("sleep", { name: "Bash", input: { command: command(8) } });
    if (!isOutage) return void setTimeout(() => agent.crash(), 2000);
    await until("the outage", () => proxies["claude-code"].isCut, 30_000);
    agent.toolEnds("sleep");
    await until("the connection", () => !proxies["claude-code"].isCut, 30_000);
  }
  agent.says("maple");
  agent.result([first], 100);
  agent.idle();
}

async function playCodex(agent: FakeCodex, isOutage: boolean) {
  if (!(await gets(() => agent.starts.length > 0))) return;
  const first = agent.starts[0]!;
  const { turnId } = first;
  agent.records(first);
  if (!first.text.includes("Your last turn ended early")) {
    if (!isOutage) agent.says(turnId, "birch");
    agent.runsCommand(turnId, "sleep", command(8));
    if (!isOutage) return void setTimeout(() => agent.crash(), 2000);
    await until("the outage", () => proxies.codex.isCut, 30_000);
    agent.commandEnds(turnId, "sleep", command(8));
    agent.reconnects(turnId);
    await until("the connection", () => !proxies.codex.isCut, 30_000);
  }
  agent.says(turnId, "maple");
  agent.uses(turnId, 100);
  agent.completes(turnId);
}

function sessions() {
  const file = join(profile.root, "data", "octave.db");
  if (!isLive || !existsSync(file)) return [];
  const database = new DatabaseSync(file, { readOnly: true });
  const found = database.prepare("SELECT backend_id AS backendId, provider_session_id AS sessionId FROM agent_sessions WHERE provider_session_id IS NOT NULL").all() as unknown as { backendId: "claude-code" | "codex"; sessionId: string }[];
  database.close();
  return found;
}

try {
  if (values.only !== "exit") await passThroughOutage();
  if (values.only !== "outage") await goOnAfterExit();
} finally {
  await app?.close().catch(() => {});
  for (const { backendId, sessionId } of sessions()) known.set(sessionId, backendId);
  if (isLive) for (const [sessionId, backendId] of known) await forget(backendId, root, sessionId);
  if (ledger) console.log("today", ledger.today());
  ledger?.close();
  for (const proxy of Object.values(proxies)) proxy.close();
  await standIns?.close();
  for (const path of [root, build]) rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
// A rehearsed agent that nobody wrote to still waits.
process.exit();

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { _electron, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import type { AgentAccess, Launch } from "../../../apps/desktop/src/main/launch.ts";
import { createRepository } from "../../../packages/core/test/support/repository.ts";
import { isAlive, processTree } from "../../../tests/support/processes.ts";
import { field } from "../../../tests/support/select.ts";
import { StandInAgents } from "../../../tests/support/stand-ins.ts";
import { buildDesktop } from "../../../tools/build.ts";
import { desktopRoot, electronPath, launchEnvironment, newId } from "../../../tools/launch.ts";
import type { BackendId } from "../src/events.ts";
import { suppliedSkills } from "../src/instructions.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { FakeCodex } from "../test/steering/fake-codex.ts";
import type { FakeClaude } from "../test/steering/fake-claude.ts";
import { forget, settle } from "./agents.ts";

/**
 * Both agents in both roles, in a hidden, disposable Octave. Each one uses a tool from the list of its session and names what else it has,
 * and that is compared with the list beside the composer. Four short messages.
 */
const { values } = parseArgs({
  options: {
    /** Plays both agents instead, to try the script itself. Uses nothing. */
    rehearse: { type: "boolean", default: false },
  },
});
const isLive = !values.rehearse;
const tokenLimit = 120_000;
const question = "Change no files. First call the tool search_sessions of the MCP server octave once with the query basil. Then reply with exactly two lines and nothing else. Line 1: TOOLS: and the exact names of all tools you can call, separated by commas. Line 2: SKILLS: and the names of all skills that your instructions describe or list, separated by commas, or none.";
const selections: [AgentSelection, AgentSelection] = [
  { backendId: "claude-code", modelId: "haiku", thinkingId: null },
  { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" },
];
type Global = { octave: OctaveBridge };

const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-live-inventory-")));
const build = join(desktopRoot, "out", "live", newId());
const ledger = isLive ? new Ledger(sharedLedger) : undefined;
const standIns = isLive ? undefined : await new StandInAgents().open();
if (standIns) standIns.onAgent = (agent) => void answerAlone(agent);
const profile: Launch["profile"] = { id: "live", root: join(root, "live"), kind: isLive ? "development" : "test" };
const agents: AgentAccess = standIns?.access ?? { mode: "live" };
const seen = new Set<number>();
let app: ElectronApplication | undefined;
let page!: Page;

/** Loads the tools of Octave like a real one, and answers once. */
async function answerAlone(agent: FakeClaude | FakeCodex) {
  const reply = "TOOLS: exec\nSKILLS: none";
  if (agent instanceof FakeCodex) {
    Object.assign(agent, { loadsTools: true, skills: ["tidy-notes"] });
    while (agent.starts.length === 0) await wait(50, undefined, { ref: false });
    const [first] = agent.starts;
    agent.records(first!);
    agent.says(first!.turnId, reply);
    agent.uses(first!.turnId, 100);
    return agent.completes(first!.turnId);
  }
  while (agent.received.length === 0) await wait(50, undefined, { ref: false });
  const [first] = agent.received;
  agent.takes(first!);
  agent.init();
  await agent.loaded();
  agent.says(reply);
  agent.result([first!], 100);
  agent.idle();
}

const workspace = () => page.evaluate(() => (globalThis as unknown as Global).octave.getWorkspace());

function check(what: string, isTrue: boolean) {
  console.log(`${isTrue ? "ok  " : "FAIL"} ${what}`);
  if (!isTrue) process.exitCode = 1;
}

async function until(what: string, isDone: () => Promise<boolean>, time = isLive ? 60_000 : 15_000) {
  for (const deadline = Date.now() + time; !(await isDone()); await wait(100)) if (Date.now() > deadline) throw new Error(`Too long: ${what}`);
}

const answered: { label: string; runId: string }[] = [];

/** The history of a run knows this for both roles. Nobody else can read it while Octave is open. */
function checkUse(tool: string) {
  const database = new DatabaseSync(join(profile.root, "data", "octave.db"), { readOnly: true });
  for (const { label, runId } of answered) {
    const events = database.prepare("SELECT detail FROM run_events WHERE run_id = ? AND kind = 'tool'").all(runId).map(({ detail }) => String(detail));
    check(`${label}: it could use ${tool} from the list`, events.some((detail) => detail.includes(tool) && detail.includes("completed")));
  }
  database.close();
}

const nameOf = (backendId: string) => (backendId === "codex" ? "Codex" : "Claude Code");
const namesIn = (reply: string, label: string) => (new RegExp(`${label}:([^\\n]*)`).exec(reply)?.[1] ?? "").split(",").map((name) => name.trim().replaceAll("`", "")).filter((name) => name !== "" && !/^none\.?$/i.test(name));

/** Compares the list with what the agent did and said. The numbers in the window have to be those of the list. */
async function compare(selection: AgentSelection, role: "brainstorm" | "implementation", { runs, reply }: Awaited<ReturnType<typeof answerTo>>) {
  const { discussionId, id: runId } = runs[0]!;
  const label = `${selection.backendId} ${role}`;
  const answer = await page.evaluate(([id, agent]) => (globalThis as unknown as Global).octave.getInventory(id!, agent!), [discussionId, selection.backendId]);
  check(`${label}: the session told what it has`, answer.status === "loaded");
  if (answer.status !== "loaded") return;
  const { tools, skills } = answer.inventory;
  console.log(`     tools ${JSON.stringify({ items: tools.items.map(({ name }) => name), gaps: tools.gaps })}`);
  console.log(`     skills ${JSON.stringify({ items: skills.items.map(({ name }) => name), gaps: skills.gaps })}`);
  const isCodex = selection.backendId === "codex";
  check(`${label}: the tools are marked as incomplete for the right reason only`, tools.gaps.join() === (isCodex ? "built-in-unreported" : "built-in-configured"));
  check(`${label}: the skills are those of the role`, skills.items.map(({ name }) => name).join() === suppliedSkills[role].map(({ name }) => name).join() && skills.gaps.join() === (isCodex ? "skills-unconfirmed" : ""));

  await page.getByRole("button", { name: "Tools & skills", exact: true }).click();
  const popover = page.getByRole("dialog", { name: "Tools & skills" });
  await popover.getByRole("radiogroup").waitFor();
  const text = await popover.innerText();
  check(`${label}: the window shows it`, text.includes(`Available to ${nameOf(selection.backendId)} in “`) && text.includes(`Tools · ${tools.items.length} known`) && text.includes(`Skills · ${skills.items.length}${isCodex ? " known" : ""}`));
  await page.keyboard.press("Escape");
  if (!isLive) return;

  check(`${label}: search_sessions is in the list`, tools.items.some(({ name }) => name === "search_sessions"));
  answered.push({ label, runId });
  // What an agent says about itself is no proof, but a name that the list does not have would be a reason to look closer.
  const known = new Set(tools.items.map(({ name }) => name));
  const own = namesIn(reply, "TOOLS").map((name) => name.split(/__|\./).at(-1)!);
  const unlisted = own.filter((name) => !known.has(name));
  console.log(`     it names ${own.length} tools, not in the list: ${unlisted.join(", ") || "none"}; skills it names: ${namesIn(reply, "SKILLS").join(", ") || "none"}`);
  if (isCodex) check(`${label}: it has tools of its own that the list says are missing`, unlisted.length > 0);
}

async function brainstorm(selection: AgentSelection) {
  await page.evaluate((agent) => (globalThis as unknown as Global).octave.saveDefaultAgent(agent), selection);
  await page.locator(".new-discussion").click();
  await page.getByLabel("First message").fill(question);
  const send = page.getByRole("button", { name: "Create and send" });
  await send.waitFor({ timeout: 30_000 });
  await compare(selection, "brainstorm", await answerTo(send, selection.backendId as BackendId, "brainstorm"));
}

async function implement(selection: AgentSelection, isFirst: boolean) {
  if (isFirst) {
    const repository = createRepository(join(root, "shop"), { "README.md": "# Shop\n" });
    await app!.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
    }, repository);
  }
  await page.evaluate((agent) => (globalThis as unknown as Global).octave.saveDefaultAgent(agent), selection);
  await page.locator(".new-discussion").click();
  await page.getByRole("group", { name: "Mode" }).getByRole("button", { name: "Implementation" }).click();
  await page.getByLabel("Implementation goal").fill(question);
  if (isFirst) await page.getByRole("button", { name: "Choose repository…" }).click();
  await until("the branches", async () => (await field(page, "Starting branch").textContent())?.includes("main") ?? false, 10_000);
  await compare(selection, "implementation", await answerTo(page.getByRole("button", { name: "Start implementation" }), selection.backendId as BackendId, "implementation"));
}

async function answerTo(send: Locator, backendId: BackendId, purpose: string) {
  const previous = (await workspace()).discussions.map(({ id }) => id);
  const attempt = await ledger?.reserve(backendId, `inventory: ${purpose}`, tokenLimit);
  const startedAt = Date.now();
  const own = async () => {
    const { discussions, runs } = await workspace();
    const discussion = discussions.find((candidate) => !previous.includes(candidate.id));
    return runs.filter(({ discussionId }) => discussionId === discussion?.id);
  };
  try {
    await send.click();
    await until("the run to begin", async () => (await own()).length > 0, 20_000);
    await until("the reply", async () => (await own()).every(({ status }) => !["streaming", "waiting", "stopping"].includes(status)));
  } finally {
    const runs = await own().catch(() => []);
    const last = runs.at(-1);
    if (attempt !== undefined) settle(ledger!, attempt, { end: last?.failure ?? last?.status ?? "error", elapsedMs: Date.now() - startedAt, tokens: reportedTokens(runs.map(({ usage }) => usage)), costUsd: last?.usage?.costUsd ?? null });
    for (const pid of processTree(app!.process().pid!)) seen.add(pid);
  }
  const runs = await own();
  const entries = (await workspace()).entries.filter(({ runId }) => runId === runs[0]!.id);
  const reply = entries.filter(({ role }) => role === "agent").map(({ text }) => text).join("\n");
  console.log(`\n${backendId}: ${runs[0]!.failure ?? runs[0]!.status}, ${runs[0]!.usage?.totalTokens ?? "unknown"} tokens, ${Date.now() - startedAt} ms, ${JSON.stringify(reply)}`);
  return { runs, entries, reply };
}

function sessions() {
  const file = join(profile.root, "data", "octave.db");
  if (!isLive || !existsSync(file)) return [];
  const database = new DatabaseSync(file, { readOnly: true });
  const found = database.prepare("SELECT backend_id AS backendId, provider_session_id AS sessionId, path FROM agent_sessions LEFT JOIN implementations USING (discussion_id) WHERE provider_session_id IS NOT NULL").all() as unknown as { backendId: BackendId; sessionId: string; path: string | null }[];
  database.close();
  return found;
}

try {
  mkdirSync(build, { recursive: true });
  await buildDesktop(build);
  const launch: Launch = { profile, launchId: newId(), branch: "live", scenario: "busy-workspace", hidden: true, askBeforeQuit: false, agents };
  app = await _electron.launch({ executablePath: electronPath({ hidden: true }), args: [join(build, "main.js")], env: launchEnvironment(launch) });
  page = await app.firstWindow();
  await page.getByTestId("profile").waitFor();
  for (const selection of selections) await brainstorm(selection);
  for (const [index, selection] of selections.entries()) await implement(selection, index === 0);
  await app.close();
  await wait(500);
  if (isLive) checkUse("search_sessions");
  check(`none of ${seen.size} processes is left`, ![...seen].some(isAlive));
} finally {
  await app?.close().catch(() => {});
  for (const { backendId, sessionId, path } of sessions()) await forget(backendId, path ?? root, sessionId);
  if (ledger) console.log("today", ledger.today());
  ledger?.close();
  await standIns?.close();
  for (const path of [root, build]) rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

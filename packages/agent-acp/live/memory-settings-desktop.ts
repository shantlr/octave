import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import type { AgentAccess, Launch } from "../../../apps/desktop/src/main/launch.ts";
import { isAlive, processTree } from "../../../tests/support/processes.ts";
import { choose } from "../../../tests/support/select.ts";
import { copyPackagedApp } from "../../../tests/support/packaged.ts";
import { playAlone } from "../../../tests/support/self-playing.ts";
import { StandInAgents } from "../../../tests/support/stand-ins.ts";
import { buildDesktop } from "../../../tools/build.ts";
import { desktopRoot, electronPath, launchEnvironment, newId } from "../../../tools/launch.ts";
import type { BackendId } from "../src/events.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { forget, settle } from "./agents.ts";

/**
 * The memory as it is after an installation, in a hidden, disposable Octave that nobody told anything about it: both agents hear a rule, the other
 * discussion knows both, and what is said after switching it off stays unknown, also after a restart. Five short messages, each counted before it is sent.
 * With --packaged, a disposable copy of the app from pnpm package:mac does it, which opens an empty profile as after a first installation.
 */
const { values } = parseArgs({
  options: {
    /** Plays both agents instead, to try the script itself. Uses nothing, and they never report anything. */
    rehearse: { type: "boolean", default: false },
    screenshots: { type: "string" },
    packaged: { type: "boolean", default: false },
    /** Starts from a copy of this database, to see what an update makes of it. It needs the project and the discussion that a new one gets here. */
    database: { type: "string" },
  },
});
const isLive = !values.rehearse;
if (values.packaged && !isLive) throw new Error("The packaged app knows only the real agents");
const claude: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
const codex: AgentSelection = { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" };
const tokenLimit = 100_000;
type Global = { octave: OctaveBridge };

const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-live-settings-")));
const build = join(desktopRoot, "out", "live", newId());
const ledger = isLive ? new Ledger(sharedLedger) : undefined;
const standIns = isLive ? undefined : await new StandInAgents().open();
if (standIns) standIns.onAgent = (agent) => playAlone(agent, 200);
const packaged = values.packaged ? copyPackagedApp(root) : undefined;
const profile: Launch["profile"] = { id: "live", root: packaged?.profileRoot ?? join(root, "live"), kind: isLive ? "development" : "test" };
const agents: AgentAccess = standIns?.access ?? { mode: "live" };
const seen = new Set<number>();
let app: ElectronApplication | undefined;
let page!: Page;

const workspace = () => page.evaluate(() => (globalThis as unknown as Global).octave.getWorkspace());
const usage = () => page.evaluate(() => (globalThis as unknown as Global).octave.memory.getUsage());
const known = async (discussionId: string) => {
  const result = await page.evaluate((id) => (globalThis as unknown as Global).octave.memory.preview(id, "How are exports, the archive and dates?", null), discussionId);
  if (result.status !== "loaded") throw new Error(result.reason);
  return result.preview.used.map(({ item }) => item.text);
};

function check(what: string, isTrue: boolean) {
  console.log(`${isTrue ? "ok  " : "FAIL"} ${what}`);
  if (!isTrue) process.exitCode = 1;
}
/** Only a real agent can be right or wrong. */
const checkAnswer = (what: string, isTrue: boolean) => void (isLive && check(what, isTrue));

async function open() {
  const launch: Launch = { profile, launchId: newId(), branch: "live", scenario: "busy-workspace", hidden: true, agents };
  app = await _electron.launch(packaged ? { executablePath: packaged.executable } : { executablePath: electronPath({ hidden: true }), args: [join(build, "main.js")], env: launchEnvironment(launch) });
  if (packaged) check("the copy is a packaged app with a data folder of its own", await app.evaluate(({ app: running }, folder) => running.isPackaged && running.getPath("userData").startsWith(folder), root));
  page = await app.firstWindow();
  await page.getByRole("button", { name: /^New discussion/ }).first().waitFor();
  if (!(await workspace()).discussions.some(({ id }) => id === fixtureIds.diagnostics)) {
    await page.evaluate(async ({ octave, diagnostics }) => {
      const { octave: bridge } = globalThis as unknown as Global;
      await bridge.createProject({ id: octave, name: "Octave", color: "#6759c5", agentOverride: null }, `${diagnostics}-first`);
      await bridge.createDiscussion(diagnostics, octave, "Agent diagnostics");
    }, fixtureIds);
  }
  await page.getByRole("button", { name: /^Agent diagnostics/ }).first().click();
}

async function shoot(name: string) {
  if (values.screenshots) await page.screenshot({ path: join(values.screenshots, `${name}.png`), animations: "disabled" });
}

async function chooseAgent({ backendId, modelId, thinkingId }: AgentSelection) {
  await page.getByRole("button", { name: "Agent for this discussion" }).click();
  await choose(page, "Agent", { value: `agent:${backendId}` }, 60_000);
  if (modelId) await choose(page, "Model", { value: modelId }, 30_000);
  if (thinkingId) await choose(page, "Thinking level", { value: thinkingId });
  await page.keyboard.press("Escape");
}

async function openSettings() {
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Memory" }).click();
  await dialog.getByRole("region", { name: "Last 24 hours" }).waitFor();
  return { remember: dialog.getByRole("checkbox", { name: /^Remember what I settle/ }), close: () => page.keyboard.press("Escape") };
}

/** Counted before it goes out, and settled whatever happens. */
async function send(purpose: string, selection: AgentSelection, text: string) {
  await chooseAgent(selection);
  const { backendId } = selection;
  const before = new Set((await workspace()).runs.map(({ id }) => id));
  const newest = async () => (await workspace()).runs.find(({ id }) => !before.has(id));
  const attempt = await ledger?.reserve(backendId, `memory settings: ${purpose}`, tokenLimit);
  const startedAt = Date.now();
  try {
    await page.getByLabel("Message", { exact: true }).fill(text);
    await page.keyboard.press("ControlOrMeta+Enter");
    for (const deadline = startedAt + 90_000; ; await wait(100)) {
      for (const pid of processTree(app!.process().pid!)) seen.add(pid);
      const run = await newest();
      if (run && !["streaming", "waiting", "stopping"].includes(run.status)) break;
      if (Date.now() > deadline) throw new Error(`Too long: ${purpose}`);
    }
  } finally {
    const run = await newest().catch(() => undefined);
    const tokens = reportedTokens([run?.usage]);
    if (attempt !== undefined) settle(ledger!, attempt, { end: run?.failure ?? run?.status ?? "error", elapsedMs: Date.now() - startedAt, tokens, costUsd: run?.usage?.costUsd ?? null });
    console.log(`\n${purpose}: ${backendId}, ${run?.failure ?? run?.status}, ${tokens ?? "unknown"} tokens, ${Date.now() - startedAt} ms`);
  }
  const run = (await newest())!;
  const reply = (await workspace()).entries.filter(({ runId, role }) => runId === run.id && role === "agent").map((part) => part.text).join("\n");
  console.log(`  > ${JSON.stringify(text)}\n  < ${JSON.stringify(reply)}`);
  check("it completed without a question", run.status === "completed" && reply !== "" && (await workspace()).requests.length === 0);
  return reply;
}

/** Octave keeps its database to itself while it runs. */
function read<Row>(sql: string) {
  const file = join(profile.root, "data", "octave.db");
  if (!existsSync(file)) return [];
  const database = new DatabaseSync(file, { readOnly: true });
  const rows = database.prepare(sql).all() as unknown as Row[];
  database.close();
  return rows;
}

/** Without the sample reply, which is under way when the memory goes off and so counts as off as well. */
const countDeliveries = (mark = "0") => read<{ marked: number; total: number }>(`SELECT coalesce(sum(${mark}), 0) AS marked, count(*) AS total FROM memory_deliveries WHERE discussion_id <> '${fixtureIds.checkout}'`)[0]!;
const readSessions = () => read<{ backendId: BackendId; sessionId: string }>("SELECT backend_id AS backendId, provider_session_id AS sessionId FROM agent_sessions WHERE provider_session_id IS NOT NULL");
/** Of the database that was brought along. They belong to someone else, so they stay in the history of the agents. */
const olderSessions = new Set<string>();
/** Messages in the database that was brought along. */
let olderCount = 0;
const another = "discussion-another";

async function converse() {
  const { memorySettings } = await workspace();
  check("a new profile remembers, and allows nothing in the background", memorySettings.isCapturing && memorySettings.backgroundTokens === 0);
  if (!(await workspace()).discussions.some(({ id }) => id === another)) await page.evaluate(([id, projectId]) => (globalThis as unknown as Global).octave.createDiscussion(id, projectId), [another, fixtureIds.octave] as const);
  await page.getByRole("button", { name: /^Agent diagnostics/ }).first().click();

  await send("Claude Code hears a rule", claude, "In this app, exports are always Markdown files. That is settled. Do not look at any files. Answer in one short sentence.");
  checkAnswer("another discussion knows it", (await known(another)).some((text) => /markdown/i.test(text)));
  await send("Codex hears a rule", codex, "In this app, the archive always stays reachable from the main sidebar. That is settled. Do not look at any files. Answer in one short sentence.");
  checkAnswer("another discussion knows that too", (await known(another)).some((text) => /archive/i.test(text)));

  const { replies, background } = await usage();
  console.log(`     ${JSON.stringify(replies)}`);
  if (isLive) check("both reports are counted", replies.replies === 2 && replies.reports === 2 && replies.savedCount >= 2);
  check("nothing ran in the background", background.requests === 0 && background.countedTokens === 0);

  const settings = await openSettings();
  await shoot("live-settings-1");
  await settings.remember.click();
  await settings.close();
  const count = (await known(another)).length;
  await send("a rule while it is off", claude, "In this app, dates are always written like 31 Dec 2026. That is settled. Do not look at any files. Answer in one short sentence.");
  check("nobody was asked to report it, and it is not known elsewhere", (await known(another)).length === count && !(await known(another)).some((text) => /dates/i.test(text)));

  await app!.close();
  await open();
  check("it is still off after a restart", !(await workspace()).memorySettings.isCapturing);
  await page.getByRole("button", { name: /^New discussion/ }).nth(1).click();
  const answer = await send("what the other discussion knows", codex, "Three questions about this app, one short line each. 1. Which format do exports have? 2. From where is the archive reachable? 3. How are dates written? Write only the word unknown for anything that you were not told. Do not use any tool.");
  checkAnswer("Codex knows what was settled while it was on, and not the rest", /markdown/i.test(answer) && /sidebar/i.test(answer) && /unknown/i.test(answer) && !/31 Dec/i.test(answer));

  const again = await openSettings();
  await again.remember.click();
  await again.close();
  await page.getByRole("button", { name: /^Agent diagnostics/ }).first().click();
  await send("a word after it is on again", claude, "Thanks. What is two plus two? Answer with one word.");
  check("what was said while it was off stays out", !(await known(another)).some((text) => /dates/i.test(text)));
}

try {
  if (values.screenshots) mkdirSync(values.screenshots, { recursive: true });
  if (!packaged) {
    mkdirSync(build, { recursive: true });
    await buildDesktop(build);
  }
  await open();
  if (values.database) {
    // The first start makes the folder, and only the app may do that.
    await app!.close();
    for (const end of ["", "-wal", "-shm"]) rmSync(join(profile.root, "data", `octave.db${end}`), { force: true });
    copyFileSync(values.database, join(profile.root, "data", "octave.db"));
    olderCount = countDeliveries().total;
    for (const { sessionId } of readSessions()) olderSessions.add(sessionId);
    await open();
    console.log(`     after the update, the other discussion gets ${JSON.stringify(await known(another))}, and ${(await usage()).waitingMessages} messages wait`);
    check("nothing from before the update waits to be read", (await usage()).waitingMessages === 0);
  }
  await converse();
  await app!.close();
  await wait(500);
  const { marked, total } = countDeliveries("was_off");
  check(`only the messages from while it was off are marked, ${marked} of ${total}, with ${olderCount} from before`, marked === 2 + olderCount);
  check(`none of ${seen.size} processes is left`, ![...seen].some(isAlive));
} finally {
  await app?.close().catch(() => {});
  if (isLive) for (const { backendId, sessionId } of readSessions()) if (!olderSessions.has(sessionId)) await forget(backendId, root, sessionId);
  if (ledger) console.log("today", ledger.today());
  ledger?.close();
  await standIns?.close();
  for (const path of [root, build]) rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

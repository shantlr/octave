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
import { readDiagnostics } from "../../../tests/support/report.ts";
import { choose } from "../../../tests/support/select.ts";
import { playAlone } from "../../../tests/support/self-playing.ts";
import { StandInAgents } from "../../../tests/support/stand-ins.ts";
import { buildDesktop } from "../../../tools/build.ts";
import { desktopRoot, electronPath, launchEnvironment, newId } from "../../../tools/launch.ts";
import type { BackendId } from "../src/events.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { forget, settle } from "./agents.ts";

/**
 * What real agents make of project knowledge, in a hidden, disposable Octave with invented knowledge: the first message, a correction,
 * an exclusion, a switch to the other agent, and taking the exclusion back. Then, in a new discussion, a question below a long quote,
 * and a decision that changes after the agent got it. Eight short messages, each counted before it is sent.
 */
const { values } = parseArgs({
  options: {
    /** Plays both agents instead, to try the script itself. Uses nothing, and cannot judge an answer. */
    rehearse: { type: "boolean", default: false },
    screenshots: { type: "string" },
  },
});
const isLive = !values.rehearse;
const claude: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
const codex: AgentSelection = { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" };
const tokenLimit = 60_000;
type Global = { octave: OctaveBridge };

const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-live-memory-")));
const build = join(desktopRoot, "out", "live", newId());
const ledger = isLive ? new Ledger(sharedLedger) : undefined;
const standIns = isLive ? undefined : await new StandInAgents().open();
if (standIns) standIns.onAgent = (agent) => playAlone(agent, 200);
const profile: Launch["profile"] = { id: "live", root: join(root, "live"), kind: isLive ? "development" : "test" };
const agents: AgentAccess = standIns?.access ?? { mode: "live" };
const seen = new Set<number>();
let app: ElectronApplication | undefined;
let page!: Page;

const workspace = () => page.evaluate(() => (globalThis as unknown as Global).octave.getWorkspace());
const pane = () => page.getByRole("complementary", { name: "Knowledge" });
const entry = (text: RegExp) => pane().getByRole("listitem", { name: text });
const renewals = () => readDiagnostics(join(profile.root, "logs")).filter(({ name }) => name === "handoff.renewed").length;

function check(what: string, isTrue: boolean) {
  console.log(`${isTrue ? "ok  " : "FAIL"} ${what}`);
  if (!isTrue) process.exitCode = 1;
}
/** Only a real agent can be right or wrong. */
const checkAnswer = (what: string, isTrue: boolean) => void (isLive && check(what, isTrue));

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

async function act(text: RegExp, action: string | RegExp) {
  await entry(text).getByRole("button", { name: /^Actions for/ }).click();
  await page.getByRole("button", { name: action }).filter({ visible: true }).click();
}

/** Counted before it goes out, and settled whatever happens. */
async function send(purpose: string, { backendId }: AgentSelection, text: string) {
  const known = new Set((await workspace()).runs.map(({ id }) => id));
  const newest = async () => (await workspace()).runs.find(({ id }) => !known.has(id));
  const attempt = await ledger?.reserve(backendId, `knowledge in the app: ${purpose}`, tokenLimit);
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
  check("it completed", run.status === "completed" && reply !== "");
  return reply;
}

/** Octave keeps its database to itself while it runs. */
function sessions() {
  const file = join(profile.root, "data", "octave.db");
  if (!existsSync(file)) return [];
  const database = new DatabaseSync(file, { readOnly: true });
  const found = database.prepare("SELECT backend_id AS backendId, provider_session_id AS sessionId FROM agent_sessions WHERE provider_session_id IS NOT NULL").all() as unknown as { backendId: BackendId; sessionId: string }[];
  database.close();
  return found;
}
const countOf = ({ backendId }: AgentSelection) => sessions().filter((session) => session.backendId === backendId).length;

// Ask for current decisions only. Comparing with a superseded decision would mention both positions.
const twoQuestions = "Give only the current sidebar decisions, one short line each. Omit past decisions, sources and explanations. 1. Where does History go relative to the main navigation? 2. What was settled about the order of discussions? Write only the word unknown for anything that you were not told. Do not use any tool.";

async function converse() {
  await page.getByRole("button", { name: /^Agent diagnostics/ }).first().click();
  await chooseAgent(claude);
  await page.getByRole("button", { name: "Knowledge", exact: true }).click();

  const first = await send("first message", claude, "Sample parcel label: marigold. I want to redesign the sidebar with History and the order of discussions. What is already settled for that? One short line for each point. Do not use any tool.");
  checkAnswer("Claude Code knows what was settled", /history/i.test(first) && /below|reachable/i.test(first) && /stable/i.test(first));
  checkAnswer("a mere proposal and a dropped idea are not presented as settled", !/by activity|needs you/i.test(first));
  await entry(/^Keep History reachable/).getByText("The agent has it").waitFor();
  await shoot("live-memory-1-first");

  await act(/^Keep History reachable/, /^Correct for/);
  await pane().getByRole("textbox", { name: "Correction" }).fill("History goes above the main navigation.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await entry(/^History goes above/).getByText("Changed, goes with your message").waitFor();
  const corrected = await send("after a correction", claude, twoQuestions);
  checkAnswer("Claude Code follows the correction", /above/i.test(corrected) && !/below/i.test(corrected));
  checkAnswer("and still knows the rest", /stable/i.test(corrected));
  check("no fresh session was needed", renewals() === 0);

  await act(/^Discussions keep/, "Exclude here");
  await pane().getByText(/starts it fresh/).waitFor();
  await shoot("live-memory-2-excluded");
  const excluded = await send("after an exclusion", claude, twoQuestions);
  checkAnswer("Claude Code no longer knows the excluded point", /unknown/i.test(excluded) && !/stable/i.test(excluded));
  checkAnswer("and keeps the correction", /above/i.test(excluded));
  check("a fresh session was started", renewals() === 1);

  await chooseAgent(codex);
  const switched = await send("after a switch", codex, twoQuestions);
  checkAnswer("Codex knows the correction and not the excluded point", /above/i.test(switched) && /unknown/i.test(switched) && !/stable/i.test(switched));

  await act(/^Discussions keep/, "Use here again");
  const included = await send("after taking the exclusion back", codex, twoQuestions);
  checkAnswer("Codex hears of it now", /stable/i.test(included) && /above/i.test(included));
  check("no other fresh session was needed", renewals() === 1);
  await shoot("live-memory-3-codex");
  const proposal = await send("find a proposal", codex, "Use search_knowledge for the proposal about discussion order. Give its text only.");
  checkAnswer("Codex retrieved the proposal", /activity/i.test(proposal));

  const before = (await workspace()).discussions.map(({ id }) => id);
  await page.getByRole("button", { name: "New discussion" }).first().click();
  await page.getByRole("button", { name: "Create discussion", exact: true }).click();
  // It has a choice of the agent as well.
  await page.getByRole("dialog", { name: "New discussion" }).waitFor({ state: "detached" });
  await chooseAgent(claude);
  await page.getByRole("button", { name: "Knowledge", exact: true }).click();
  // Nothing is written yet, so only what holds everywhere is there.
  await entry(/^Cmd\+Enter submits/).waitFor();
  const created = (await workspace()).discussions.find(({ id }) => !before.includes(id))!.id;
  await page.evaluate(async (discussionId) => {
    const { octave } = globalThis as unknown as Global;
    await octave.saveDecision({ id: "live-exports", discussionId, sourceEntryId: null, text: "Exports are plain text.", rationale: "", status: "active" });
  }, created);
  await entry(/^Exports are plain text/).getByText("Goes with the decisions").waitFor();
  const colors = "warm grey beside deep violet with pale cream borders soft amber highlights muted teal icons light coral badges dark navy headings faint silver lines bright white cards dusty rose tabs olive tags slate footers indigo links";
  const quoted = await send("a question below a long quote", claude, `> ${colors}\n\nForget the colors. Which open problem do we have with agents that wait for an answer? One short sentence. Do not use any tool.`);
  checkAnswer("Claude Code got the open problem", /see|notice|know|visib|aware|unclear/i.test(quoted) && !/unknown/i.test(quoted));

  await act(/^Exports are plain text/, /^Correct for/);
  await pane().getByRole("textbox", { name: "Correction" }).fill("Exports are Markdown.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await entry(/^Exports are Markdown/).getByText("Changed, goes with your message").waitFor();
  const changed = await send("after a handed over decision changed", claude, "Which format do exports have now? One short sentence, without past decisions, sources or explanations. Do not use any tool.");
  const history = await send("previous conversation", claude, "Find the sample parcel label in earlier conversations. Use search_sessions and read_session. Use inspect_run on the matching run. Give the label, run status, and a Markdown link to the discussion.");
  checkAnswer("Claude found and cited the other discussion", /marigold/i.test(history) && /completed/i.test(history) && history.includes("#session-discussion-octave-diagnostics"));
  checkAnswer("Claude Code follows the change and not the decision from before", /markdown/i.test(changed) && !/plain text/i.test(changed));
}

try {
  if (values.screenshots) mkdirSync(values.screenshots, { recursive: true });
  mkdirSync(build, { recursive: true });
  await buildDesktop(build);
  const launch: Launch = { profile, launchId: newId(), branch: "live", scenario: "project-knowledge", hidden: true, agents };
  app = await _electron.launch({ executablePath: electronPath({ hidden: true }), args: [join(build, "main.js")], env: launchEnvironment(launch) });
  page = await app.firstWindow();
  await page.getByTestId("profile").waitFor();
  await converse();
  await app.close();
  await wait(500);
  check("three sessions of Claude Code and one of Codex", countOf(claude) === 3 && countOf(codex) === 1);
  check(`none of ${seen.size} processes is left`, ![...seen].some(isAlive));
} finally {
  await app?.close().catch(() => {});
  if (isLive) for (const { backendId, sessionId } of sessions()) await forget(backendId, root, sessionId);
  if (ledger) console.log("today", ledger.today());
  ledger?.close();
  await standIns?.close();
  for (const path of [root, build]) rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

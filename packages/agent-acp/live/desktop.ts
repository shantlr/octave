import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import type { AgentSelection, OctaveBridge, Run } from "@octave/contracts";
import type { Launch } from "../../../apps/desktop/src/main/launch.ts";
import { isAlive, processTree } from "../../../tests/support/processes.ts";
import { readDiagnostics } from "../../../tests/support/report.ts";
import { choose } from "../../../tests/support/select.ts";
import { buildDesktop } from "../../../tools/build.ts";
import { desktopRoot, electronPath, launchEnvironment, newId } from "../../../tools/launch.ts";
import type { BackendId } from "../src/events.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { forget, settle } from "./agents.ts";

/** One short conversation with both agents in a hidden, disposable Octave. Four messages, each counted before it is sent. */
const claude: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
const codex: AgentSelection = { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" };
const tokenLimit = 60_000;
type Global = { octave: OctaveBridge };

const id = newId();
const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-live-desktop-")));
const build = join(desktopRoot, "out", "live", id);
const ledger = new Ledger(sharedLedger);
const profile: Launch["profile"] = { id: "live", root: join(root, "live"), kind: "development" };
const seen = new Set<number>();
let app!: ElectronApplication;
let page!: Page;

async function open() {
  const launch: Launch = { profile, launchId: newId(), branch: "live", scenario: "busy-workspace", hidden: true, agents: { mode: "live" } };
  app = await _electron.launch({ executablePath: electronPath({ hidden: true }), args: [join(build, "main.js")], env: launchEnvironment(launch) });
  page = await app.firstWindow();
  await page.getByTestId("profile").waitFor();
  await page.getByRole("button", { name: /^Agent diagnostics/ }).first().click();
}

/** Uses the window like a person does. */
async function chooseAgent({ backendId, modelId, thinkingId }: AgentSelection) {
  await page.getByRole("button", { name: "Agent for this discussion" }).click();
  await choose(page, "Agent", { value: `agent:${backendId}` }, 60_000);
  if (modelId) await choose(page, "Model", { value: modelId }, 30_000);
  if (thinkingId) await choose(page, "Thinking level", { value: thinkingId });
  await page.keyboard.press("Escape");
}

const workspace = () => page.evaluate(() => (globalThis as unknown as Global).octave.getWorkspace());
const collect = () => processTree(app.process().pid!).forEach((pid) => seen.add(pid));

async function send(purpose: string, text: string, selection: AgentSelection, whileRunning?: (run: Run, reply: string) => Promise<unknown>) {
  await chooseAgent(selection);
  const attempt = await ledger.reserve(selection.backendId, `desktop: ${purpose}`, tokenLimit);
  const startedAt = Date.now();
  const known = (await workspace()).runs.map((run) => run.id);
  await page.getByLabel("Message", { exact: true }).fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  while (Date.now() - startedAt < 60_000) {
    await wait(50);
    collect();
    const { runs, entries } = await workspace();
    const run = runs.find((candidate) => !known.includes(candidate.id));
    if (!run) continue;
    const transcript = entries.filter((entry) => entry.runId === run.id);
    const reply = transcript.findLast((entry) => entry.role === "agent")?.text ?? "";
    if (["streaming", "waiting", "stopping"].includes(run.status)) {
      await whileRunning?.(run, reply);
      continue;
    }
    settle(ledger, attempt, { end: run.failure ?? run.status, elapsedMs: Date.now() - startedAt, tokens: reportedTokens([run.usage]), costUsd: run.usage?.costUsd ?? null });
    const rows = page.locator(`article[data-run="${run.id}"] [data-message]`);
    await rows.nth(transcript.length - 1).waitFor();
    const ids = await rows.evaluateAll((elements) => elements.map((element) => element.getAttribute("data-message")));
    expect(`${purpose} displays every message in transcript order`, ids.length === transcript.length && transcript.every((entry, i) => entry.id === ids[i]));
    console.log(`${purpose}: ${run.status}${run.failure ? ` (${run.failure})` : ""}, ${Date.now() - startedAt} ms, ${run.usage?.totalTokens ?? "unknown"} tokens, ${JSON.stringify(run.effectiveAgent)}\n  ${JSON.stringify(reply.slice(0, 120))}`);
    return { run, reply };
  }
  throw new Error("The reply took too long");
}

function sessions() {
  const file = join(profile.root, "data", "octave.db");
  if (!existsSync(file)) return [];
  const database = new DatabaseSync(file, { readOnly: true });
  const found = database.prepare("SELECT backend_id AS backendId, provider_session_id AS sessionId FROM agent_sessions WHERE provider_session_id IS NOT NULL").all() as unknown as { backendId: BackendId; sessionId: string }[];
  database.close();
  return found;
}

function expect(what: string, isTrue: boolean) {
  console.log(`${isTrue ? "ok  " : "FAIL"} ${what}`);
  if (!isTrue) process.exitCode = 1;
}

try {
  mkdirSync(build, { recursive: true });
  await buildDesktop(build);
  await open();
  let originalRun: string | undefined;
  const first = await send("remember", "Remember the word maple. Reply with one word: ok.", claude, async run => {
    if (originalRun) return;
    originalRun = run.id;
    await app.close();
    await open();
  });
  expect("the original run survives a core restart", originalRun === first.run.id);
  expect("Claude Code answers", first.run.status === "completed" && first.reply !== "");
  await app.close();

  await open();
  await wait(2000);
  const reopened = await workspace();
  expect("reopening shows the reply and starts nothing", reopened.entries.some(({ text }) => text === first.reply) && !readDiagnostics(join(profile.root, "logs")).some(({ name, at }) => name === "run.started" && Date.parse(at) > Date.now() - 2000));

  const second = await send("resume", "Which word should you remember? Reply with that word only.", claude);
  expect("Claude Code remembers after a restart", /maple/i.test(second.reply));
  const third = await send("hand over", "Which word came up in this discussion? Reply with that word only.", codex);
  expect("Codex knows it from the handoff", /maple/i.test(third.reply));

  let isCancelled = false;
  const fourth = await send("stop", "Write about 600 words on how a calm sidebar helps people concentrate. Do not use any tool.", claude, async (_run, reply) => {
    if (isCancelled || reply.length < 100) return;
    isCancelled = true;
    await page.getByRole("button", { name: "Stop", exact: true }).click();
  });
  expect("stopping keeps the text so far", fourth.run.status === "cancelled" && fourth.reply.length >= 100);
  await page.getByText("Stopped. What arrived until then is kept.").waitFor();
  await page.screenshot({ path: "/tmp/octave-live-desktop.png" });
  collect();
  await app.close();
  await wait(500);
  expect(`none of ${seen.size} processes is left`, ![...seen].some(isAlive));
  for (const event of readDiagnostics(join(profile.root, "logs")).filter(({ name }) => /^adapter|^run\.(completed|cancelled|failed)/.test(name))) {
    const { name, backendId, startMs, firstTextMs, durationMs, eventCount, duplicateCount, bytesWritten, reason } = event as unknown as Record<string, unknown>;
    console.log(JSON.stringify({ name, backendId, startMs, firstTextMs, durationMs, eventCount, duplicateCount, bytesWritten, reason }));
  }
} finally {
  await app?.close().catch(() => {});
  for (const { backendId, sessionId } of sessions()) await forget(backendId, root, sessionId);
  ledger.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  rmSync(build, { recursive: true, force: true });
}

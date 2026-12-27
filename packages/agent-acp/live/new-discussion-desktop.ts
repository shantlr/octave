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
import { playAlone } from "../../../tests/support/self-playing.ts";
import { StandInAgents } from "../../../tests/support/stand-ins.ts";
import { buildDesktop } from "../../../tools/build.ts";
import { desktopRoot, electronPath, launchEnvironment, newId } from "../../../tools/launch.ts";
import type { BackendId } from "../src/events.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { forget, settle } from "./agents.ts";

/** The first prompt goes out from the New discussion dialog with an attached note, in a hidden, disposable Octave. One short message for each agent. */
const { values } = parseArgs({
  options: {
    /** Plays both agents instead, to try the script itself. Uses nothing. */
    rehearse: { type: "boolean", default: false },
  },
});
const isLive = !values.rehearse;
const tokenLimit = 60_000;
const prompt = "Suggest one short tip for growing basil indoors. End with the code word from the attached note.";
const note = { name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("The code word is saffron.") };
const selections: AgentSelection[] = [
  { backendId: "claude-code", modelId: "haiku", thinkingId: null },
  { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" },
];
type Global = { octave: OctaveBridge };

const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-live-new-discussion-")));
const build = join(desktopRoot, "out", "live", newId());
const ledger = isLive ? new Ledger(sharedLedger) : undefined;
const standIns = isLive ? undefined : await new StandInAgents().open();
if (standIns) standIns.onAgent = (agent) => playAlone(agent, 200, "[[octave-title:Growing basil indoors]]\nGive basil plenty of light. Saffron.");
const profile: Launch["profile"] = { id: "live", root: join(root, "live"), kind: isLive ? "development" : "test" };
const agents: AgentAccess = standIns?.access ?? { mode: "live" };
const seen = new Set<number>();
let app: ElectronApplication | undefined;
let page!: Page;

const workspace = () => page.evaluate(() => (globalThis as unknown as Global).octave.getWorkspace());

function check(what: string, isTrue: boolean) {
  console.log(`${isTrue ? "ok  " : "FAIL"} ${what}`);
  if (!isTrue) process.exitCode = 1;
}

async function until(what: string, isDone: () => Promise<boolean>, time = 60_000) {
  for (const deadline = Date.now() + time; !(await isDone()); await wait(100)) if (Date.now() > deadline) throw new Error(`Too long: ${what}`);
}

async function start(selection: AgentSelection) {
  const { backendId } = selection;
  const previous = (await workspace()).discussions.map(({ id }) => id);
  await page.evaluate((agent) => (globalThis as unknown as Global).octave.saveDefaultAgent(agent), selection);
  await page.locator(".new-discussion").click();
  await page.getByLabel("First message").fill(prompt);
  await page.locator("dialog input[type=file]").setInputFiles(note);
  await page.getByRole("button", { name: `Remove ${note.name}` }).waitFor();
  // Nobody asked the agents yet, so the dialog has to do it.
  const send = page.getByRole("button", { name: "Create and send" });
  await send.waitFor({ timeout: 30_000 });

  const attempt = await ledger?.reserve(backendId, "new discussion: first prompt", tokenLimit);
  const startedAt = Date.now();
  const own = async () => {
    const { discussions, runs } = await workspace();
    const discussion = discussions.find((candidate) => !previous.includes(candidate.id));
    return runs.filter(({ discussionId }) => discussionId === discussion?.id);
  };
  try {
    await send.click();
    await until("the run to begin", async () => (await own()).length > 0, 10_000);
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
  check(`${backendId} got the prompt once and answered`, runs.length === 1 && runs[0]!.status === "completed" && entries.filter(({ role, text }) => role === "user" && text.startsWith(`${prompt}\nAttachment: `)).length === 1 && reply !== "" && !reply.includes("octave-title"));
  check(`${backendId} read the attached note`, /saffron/i.test(reply));
  const title = (await workspace()).discussions.find(({ id }) => id === runs[0]!.discussionId)?.title ?? "";
  check(`short generated sidebar title ${JSON.stringify(title)}`, /basil/i.test(title) && title !== prompt && title.length <= 60);
  check("the message box is empty and there is no warning", (await page.getByLabel("Message", { exact: true }).inputValue()) === "" && (await page.locator(".conversation > header [role=alert]").count()) === 0);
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
  const launch: Launch = { profile, launchId: newId(), branch: "live", scenario: "busy-workspace", hidden: true, askBeforeQuit: false, agents };
  app = await _electron.launch({ executablePath: electronPath({ hidden: true }), args: [join(build, "main.js")], env: launchEnvironment(launch) });
  page = await app.firstWindow();
  await page.getByTestId("profile").waitFor();
  for (const selection of selections) await start(selection);
  await app.close();
  await wait(500);
  check(`none of ${seen.size} processes is left`, ![...seen].some(isAlive));
} finally {
  await app?.close().catch(() => {});
  for (const { backendId, sessionId } of sessions()) await forget(backendId, root, sessionId);
  if (ledger) console.log("today", ledger.today());
  ledger?.close();
  await standIns?.close();
  for (const path of [root, build]) rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

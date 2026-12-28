import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import type { AgentAccess, Launch } from "../../../apps/desktop/src/main/launch.ts";
import { fingerprint } from "../../../packages/core/test/support/repository.ts";
import { isAlive, processTree } from "../../../tests/support/processes.ts";
import { createApp } from "../../../tests/support/review-demo.ts";
import { choose } from "../../../tests/support/select.ts";
import { playAlone } from "../../../tests/support/self-playing.ts";
import { StandInAgents } from "../../../tests/support/stand-ins.ts";
import { buildDesktop } from "../../../tools/build.ts";
import { desktopRoot, electronPath, launchEnvironment, newId } from "../../../tools/launch.ts";
import type { BackendId } from "../src/events.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { forget, settle } from "./agents.ts";

/** Comments on code reach both agents in a hidden, disposable Octave: two with a message, and one while the agent works. Two messages for each agent. */
const { values } = parseArgs({
  options: {
    /** Plays both agents instead, to try the script itself. Uses nothing. */
    rehearse: { type: "boolean", default: false },
    screenshots: { type: "string" },
  },
});
const isLive = !values.rehearse;
const tokenLimit = 100_000;
type Global = { octave: OctaveBridge };

interface Case {
  selection: AgentSelection;
  /** Keeps the agent at work until the comment is there. */
  busy: string;
  asksFirst: boolean;
}
const cases: Case[] = [
  { selection: { backendId: "claude-code", modelId: "haiku", thinkingId: null }, busy: "Ask to fetch https://example.com with WebFetch, then tell me the heading of the page in one short sentence.", asksFirst: true },
  { selection: { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" }, busy: "Run the command: sleep 15. When it is done, reply with one short sentence.", asksFirst: false },
];

const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-live-review-")));
const build = join(desktopRoot, "out", "live", newId());
const repository = createApp(join(root, "shop"));
const before = fingerprint(repository);
const ledger = isLive ? new Ledger(sharedLedger) : undefined;
const standIns = isLive ? undefined : await new StandInAgents().open();
if (standIns) standIns.onAgent = (agent) => playAlone(agent, 5000, "src/components/ApprovalCard.tsx and ![Logo](logo.png)");
const profile: Launch["profile"] = { id: "live", root: join(root, "live"), kind: isLive ? "development" : "test" };
const agents: AgentAccess = standIns?.access ?? { mode: "live" };
const seen = new Set<number>();
let app: ElectronApplication | undefined;
let page!: Page;

const workspace = () => page.evaluate(() => (globalThis as unknown as Global).octave.getWorkspace());
const stop = () => page.getByRole("button", { name: "Stop", exact: true });
const chips = () => page.getByRole("list", { name: "Comments in this draft" }).getByRole("listitem");

function check(what: string, isTrue: boolean) {
  console.log(`${isTrue ? "ok  " : "FAIL"} ${what}`);
  if (!isTrue) process.exitCode = 1;
}

async function shoot(target: Page, name: string) {
  if (values.screenshots) await target.screenshot({ path: join(values.screenshots, `${name}.png`), animations: "disabled" });
}

async function until(what: string, isDone: () => Promise<boolean>, time = 90_000) {
  for (const deadline = Date.now() + time; !(await isDone()); await wait(100)) if (Date.now() > deadline) throw new Error(`Too long: ${what}`);
}

async function write(text: string) {
  await page.getByLabel("Message", { exact: true }).fill(text);
  await page.keyboard.press("ControlOrMeta+Enter");
}

async function openDiscussion({ backendId, modelId, thinkingId }: AgentSelection) {
  const known = (await workspace()).discussions.map(({ id }) => id);
  await page.getByRole("button", { name: "New discussion" }).first().click();
  await page.getByRole("button", { name: "Create discussion", exact: true }).click();
  await until("the new discussion", async () => (await workspace()).discussions.length > known.length, 5000);
  const discussion = (await workspace()).discussions.find(({ id }) => !known.includes(id))!;
  await page.getByRole("button", { name: "Agent for this discussion" }).click();
  await choose(page, "Agent", { value: `agent:${backendId}` }, 60_000);
  if (modelId) await choose(page, "Model", { value: modelId }, 30_000);
  if (thinkingId) await choose(page, "Thinking level", { value: thinkingId });
  await page.keyboard.press("Escape");
  return discussion;
}

/** With a click on the number of the line, like a person does. */
async function comment(review: Page, line: string, note: string, count: number) {
  await review.locator("[data-row]").filter({ has: review.getByText(line, { exact: true }) }).first().locator(".number").last().click();
  await review.getByRole("textbox", { name: "Comment", exact: true }).fill(note);
  await review.keyboard.press("ControlOrMeta+Enter");
  await chips().nth(count - 1).waitFor();
}

/** One message, counted before it is sent. */
async function converse(discussionId: string, backendId: string, purpose: string, text: string, during?: () => Promise<void>) {
  const attempt = await ledger?.reserve(backendId, `review in the app: ${purpose}`, tokenLimit);
  const startedAt = Date.now();
  const known = (await workspace()).runs.map(({ id }) => id);
  const own = async () => (await workspace()).runs.filter((run) => run.discussionId === discussionId && !known.includes(run.id));
  let end = "error";
  let tokens: number | null = null;
  try {
    await write(text);
    await until("the run to begin", async () => (await own()).length > 0, 10_000);
    await during?.();
    await until("the reply", async () => (await own()).every(({ status }) => !["streaming", "waiting", "stopping"].includes(status)) && !(await workspace()).steers.some(({ status }) => status === "pending"));
  } finally {
    const runs = await own().catch(() => []);
    end = runs.find(({ status }) => status !== "completed")?.failure ?? runs.at(-1)?.status ?? end;
    tokens = reportedTokens(runs.map(({ usage }) => usage));
    if (attempt !== undefined) settle(ledger!, attempt, { end, elapsedMs: Date.now() - startedAt, tokens, costUsd: runs.at(-1)?.usage?.costUsd ?? null });
    for (const pid of processTree(app!.process().pid!)) seen.add(pid);
  }
  const runs = await own();
  const transcript = (await workspace()).entries.filter(({ runId }) => runs.some(({ id }) => id === runId));
  console.log(`\n${backendId}, ${purpose}: ${end}, ${runs.length} run(s), ${tokens ?? "unknown"} tokens, ${Date.now() - startedAt} ms`);
  for (const { role, text: words } of transcript) console.log(words.replace(/^/gm, role === "user" ? "  > " : "  < "));
  return { end, transcript, reply: transcript.filter(({ role }) => role === "agent").map(({ text: words }) => words).join("\n") };
}

async function review({ selection, busy, asksFirst }: Case) {
  const { backendId } = selection;
  const { id, homeProjectId } = await openDiscussion(selection);
  // Octave only takes a folder that came from its dialog.
  await app!.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
  }, repository);
  await page.evaluate(async ([project, path]) => {
    const { octave } = globalThis as unknown as Global;
    await octave.review.chooseRepository();
    await octave.review.saveRepositories(project!, [path!]);
  }, [homeProjectId, repository]);
  await page.getByRole("button", { name: "Review code" }).click();
  await page.getByRole("navigation", { name: "Changed files" }).getByRole("button", { name: /^ApprovalCard\.tsx/ }).click();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Unified" }).click();

  await comment(page, "  const expired = isExpired(request.expiresAt);", "Which function is called here?", 1);
  await comment(page, "      <Action request={request} onReply={onReply} />", "Which two props does this line pass?", 2);
  await shoot(page, `live-review-${backendId}-1-comments`);
  const first = await converse(id, backendId, "two comments with a message", "Answer both comments on code. One line for each, in this form: src/components/ApprovalCard.tsx | line number | original or current | answer. Then append ![Logo](logo.png) exactly. Do not use a tool.");
  await shoot(page, `live-review-${backendId}-2-reply`);
  check(`${backendId} answered`, first.end === "completed" && first.reply !== "");
  check("the comments went out once and left the draft", (await chips().count()) === 0 && (await workspace()).codeComments.length === 0);
  if (isLive) {
    const answer = (words: RegExp[]) => first.reply.split("\n").some((line) => words.every((word) => word.test(line)));
    check(`${backendId} placed the new line`, answer([/ApprovalCard\.tsx/, /\b6\b/, /current/i, /isExpired/]));
    check(`${backendId} knew that the deleted line is the original`, answer([/ApprovalCard\.tsx/, /\b9\b/, /original/i, /request/, /onReply/]));
  }

  const reply = page.getByTestId("reply-text");
  await reply.getByRole("button", { name: "Enlarge logo.png" }).first().click({ timeout: 5000 });
  const image = page.getByRole("dialog", { name: "Image preview" }).locator("img");
  await until("the enlarged logo", async () => image.evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth === 160), 5000);
  await page.keyboard.press("Escape");
  await reply.getByRole("button", { name: /ApprovalCard\.tsx/ }).first().click({ timeout: 5000 });
  const pane = page.getByRole("complementary", { name: "File preview" });
  await pane.getByText(/const expired = isExpired/).first().waitFor({ timeout: 5000 });
  check(`${backendId} linked the file and picture`, true);
  await page.getByRole("button", { name: "Review code" }).click();
  const steer = "Also do what the comment on code says.";
  const second = await converse(id, backendId, "a comment while it works", busy, async () => {
    const allow = page.getByRole("button", { name: "Allow once" }).last();
    if (isLive && asksFirst) await allow.waitFor({ timeout: 60_000 });
    await comment(page, "      <ProjectName id={request.projectId} />", "End your answer with the name of this component.", 1);
    check(`${backendId} was still at work`, await stop().isVisible());
    await write(steer);
    await until("the message to leave", async () => (await chips().count()) === 0, 10_000);
    await shoot(page, `live-review-${backendId}-3-while-it-works`);
    if (!asksFirst) return;
    await wait(2000);
    if (await allow.isVisible()) await allow.click();
  });
  const received = second.transcript.filter(({ role, text }) => role === "user" && text.includes(steer));
  check(`${backendId} read the comment once, with its place`, received.length === 1 && /ApprovalCard\.tsx`, line 10 of the current version/.test(received[0]!.text));
  check("nothing is left over", !(await workspace()).steers.some(({ discussionId }) => discussionId === id) && (await workspace()).codeComments.length === 0);
  if (isLive) check(`${backendId} followed it`, second.end === "completed" && /ProjectName/.test(second.reply));
  await page.getByRole("button", { name: "Close review" }).click();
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
  for (const one of cases) await review(one);
  await app.close();
  await wait(500);
  console.log("");
  check("the repository is exactly as it was", isDeepStrictEqual(fingerprint(repository), before));
  check(`none of ${seen.size} processes is left`, ![...seen].some(isAlive));
} finally {
  await app?.close().catch(() => {});
  for (const { backendId, sessionId } of sessions()) await forget(backendId, root, sessionId);
  if (ledger) console.log("today", ledger.today());
  ledger?.close();
  await standIns?.close();
  for (const path of [root, build]) rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

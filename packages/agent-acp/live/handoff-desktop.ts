import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import type { Launch } from "../../../apps/desktop/src/main/launch.ts";
import { isAlive, processTree } from "../../../tests/support/processes.ts";
import { openCard } from "../../../tests/support/studio.ts";
import { choose } from "../../../tests/support/select.ts";
import { buildDesktop } from "../../../tools/build.ts";
import { desktopRoot, electronPath, launchEnvironment, newId } from "../../../tools/launch.ts";
import type { BackendId } from "../src/events.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { forget, settle } from "./agents.ts";

/**
 * From a request in the Studio to a folder, in a hidden, disposable Octave. Claude Code draws three directions, changes one and drafts the brief,
 * and Codex draws three directions. Four requests, each counted before it goes out. `--save` keeps the replies and pictures in a folder.
 */
const { values } = parseArgs({ options: { save: { type: "string" }, only: { type: "string" } } });
const tokenLimit = 150_000;
const claude: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
const codex: AgentSelection = { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" };
type Global = { octave: OctaveBridge };
const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-live-handoff-")));
const build = join(desktopRoot, "out", "live", newId());
const profile: Launch["profile"] = { id: "live", root: join(root, "live"), kind: "development" };
const ledger = new Ledger(sharedLedger);
const seen = new Set<number>();
let app: ElectronApplication | undefined;
let page!: Page;

function check(what: string, isTrue: boolean) {
  console.log(`${isTrue ? "ok  " : "FAIL"} ${what}`);
  if (!isTrue) process.exitCode = 1;
}
const workspace = () => page.evaluate(() => (globalThis as unknown as Global).octave.getWorkspace());
const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
const studio = () => page.getByRole("complementary", { name: "Design Studio" });
const collect = () => processTree(app!.process().pid!).forEach((pid) => seen.add(pid));
const keep = (name: string, text: string) => void (values.save && writeFileSync(join(values.save, name), text));
async function shoot(name: string, target = page) {
  await wait(400);
  if (values.save) await target.screenshot({ path: join(values.save, `${name}.png`), animations: "disabled" });
}

async function open() {
  const launch: Launch = { profile, launchId: newId(), branch: "live", scenario: "busy-workspace", hidden: true, askBeforeQuit: false, agents: { mode: "live" } };
  app = await _electron.launch({ executablePath: electronPath({ hidden: true }), args: [join(build, "main.js")], env: launchEnvironment(launch) });
  page = await app.firstWindow();
  await page.getByTestId("profile").waitFor();
}

async function until(what: string, isDone: () => Promise<boolean>, time = 240_000) {
  for (const deadline = Date.now() + time; !(await isDone()); await wait(150)) {
    collect();
    if (Date.now() > deadline) throw new Error(`Too long: ${what}`);
  }
}

async function startDiscussion({ backendId, modelId, thinkingId }: AgentSelection) {
  await button("New discussion").first().click();
  await button("Create discussion").click();
  await button("Create discussion").waitFor({ state: "hidden" });
  await button("Agent for this discussion").click();
  await choose(page, "Agent", { value: `agent:${backendId}` }, 60_000);
  if (modelId) await choose(page, "Model", { value: modelId }, 30_000);
  if (thinkingId) await choose(page, "Thinking level", { value: thinkingId });
  await page.keyboard.press("Escape");
  await page.getByRole("group", { name: "Beside the discussion" }).getByRole("button", { name: "Design Studio" }).click();
}

/** Sends the draft that the Studio wrote. A permission request means that the agent does more than answer, so it is stopped. */
async function send(purpose: string, { backendId }: AgentSelection) {
  const known = new Set((await workspace()).runs.map(({ id }) => id));
  const attempt = await ledger.reserve(backendId, `studio in the app: ${purpose}`, tokenLimit);
  const startedAt = Date.now();
  const newest = async () => (await workspace()).runs.find(({ id }) => !known.has(id));
  let hasAsked = false;
  try {
    await page.getByLabel("Message", { exact: true }).press("ControlOrMeta+Enter");
    await until(purpose, async () => {
      const run = await newest();
      if (run?.status === "waiting" && !hasAsked) {
        hasAsked = true;
        await page.evaluate((id) => (globalThis as unknown as Global).octave.cancelRun(id), run.id);
      }
      return run !== undefined && !["streaming", "waiting", "stopping"].includes(run.status);
    });
  } finally {
    const run = await newest().catch(() => undefined);
    settle(ledger, attempt, { end: run?.failure ?? run?.status ?? "error", elapsedMs: Date.now() - startedAt, tokens: reportedTokens([run?.usage]), costUsd: run?.usage?.costUsd ?? null });
    console.log(`     ${purpose}: ${run?.status}${run?.failure ? ` (${run.failure})` : ""}, ${JSON.stringify(run?.effectiveAgent)}, ${reportedTokens([run?.usage]) ?? "unknown"} tokens, ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
  }
  const run = (await newest())!;
  const reply = (await workspace()).entries.filter(({ runId, role }) => runId === run.id && role === "agent").map(({ text }) => text).join("\n");
  keep(`${backendId}-${purpose.replaceAll(" ", "-")}.md`, reply);
  check(`${purpose}: it completed, and asked for no permission`, run.status === "completed" && !hasAsked);
  return { run, reply };
}

const designIds = async () => new Set((await workspace()).designs.revisions.map(({ id }) => id));

/** What a page would lose, and whether it is a page at all. `known` are the designs from before the request. */
async function describe(known: Set<string>, count: number) {
  const pages: string[] = [];
  for (const { id, studio: files } of (await workspace()).designs.revisions) {
    if (known.has(id) || !files) continue;
    const result = await page.evaluate((revisionId) => (globalThis as unknown as Global).octave.designs.get(revisionId), id);
    if (result.status === "loaded") pages.push(result.design.html);
  }
  check(`${count === 1 ? "one workspace design" : `${count} workspace designs`}, got ${pages.length}`, pages.length === count);
  for (const html of pages) {
    const has = (pattern: RegExp) => (html.match(pattern) ?? []).length;
    console.log(`     ${html.length} characters, "${/<title>([^<]*)/i.exec(html)?.[1] ?? "no title"}", scripts ${has(/<script/gi)}, event attributes ${has(/\son[a-z]+\s*=/gi)}, outside files ${has(/(?:src|href)\s*=\s*["']https?:|url\(\s*["']?https?:|@import/gi)}`);
  }
  check("each is a whole document with a title of its own", pages.every((html) => /<\/html>\s*$/i.test(html) && /<title>/i.test(html)) && new Set(pages.map((html) => /<title>([^<]*)/i.exec(html)?.[1])).size === pages.length);
  return pages;
}

const idea = "A screen that shows what the agents did in the last week. Each run has a name, an agent, a result and a time. Failed runs must be easy to spot. No charts, I dropped that idea. Export can come later.";

async function threeDirections(who: string, selection: AgentSelection) {
  await startDiscussion(selection);
  await page.getByLabel("Message", { exact: true }).fill(idea);
  await studio().getByRole("button", { name: "Ask for three directions" }).click();
  const known = await designIds();
  const { run } = await send("three directions", selection);
  const pages = await describe(known, 3);
  await shoot(`${who}-1-reply`);
  if (pages.length > 0) await shoot(`${who}-2-directions`);
  return { discussionId: run.discussionId, pages };
}

async function claudeToFolder() {
  const { discussionId, pages } = await threeDirections("claude", claude);
  if (pages.length !== 3) return;
  await openCard({ page }, "A1");
  await shoot("claude-3-a1");
  await studio().getByRole("button", { name: "Approve A1", exact: true }).click();
  await page.getByLabel("Message", { exact: true }).fill("Change the mockup in a new version: use a dark background and put failed runs first");
  const known = await designIds();
  await send("a change", claude);
  const changed = await describe(known, 1);
  if (changed.length === 1) {
    await button("Go to A2, the newest").click();
    await shoot("claude-4-a2");
  }

  await button("Discussion menu").click();
  await button("Decisions & brief history").click();
  const design = page.getByRole("group", { name: "Design", exact: true });
  await design.getByText(/A1 ·/).waitFor();
  const attempt = await ledger.reserve("claude-code", "studio in the app: brief beside designs", tokenLimit);
  const startedAt = Date.now();
  const latest = async () => (await workspace()).briefWork.drafts.findLast((draft) => draft.discussionId === discussionId);
  try {
    await button("Draft with agent").click();
    await until("the draft", async () => !["running", "stopping"].includes((await latest())?.status ?? "running"));
  } finally {
    const draft = await latest().catch(() => undefined);
    settle(ledger, attempt, { end: draft?.failure ?? draft?.status ?? "error", elapsedMs: Date.now() - startedAt, tokens: reportedTokens([draft?.usage]), costUsd: draft?.usage?.costUsd ?? null });
    console.log(`     draft: ${draft?.status}${draft?.failure ? ` (${draft.failure})` : ""}, ${reportedTokens([draft?.usage]) ?? "unknown"} tokens, ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
  }
  const draft = (await latest())!;
  const written = (await workspace()).entries.filter((entry) => entry.discussionId === discussionId).reduce((sum, { text }) => sum + text.length, 0);
  const sent = draft.input.sources.map(({ text }) => text).join("\n");
  console.log(`     the discussion has ${written} characters, the agent got ${sent.length}`);
  check("no page went to the agent that drafts", !/<!doctype|<html[\s>]|<\/(?:style|div|body)>/i.test(sent));
  check("nor what the Studio asks for around the words of the person", !/web fonts|HTML document/i.test(draft.input.sources.filter(({ role }) => role === "user").map(({ text }) => text).join()));
  check("the draft is there", draft.status === "completed" && draft.proposal !== null);
  for (const [section, items] of Object.entries(draft.proposal ?? {})) for (const { text } of items) console.log(`     ${section.padEnd(16)} ${text}`);
  await page.getByLabel("Brief preview").waitFor();
  await shoot("claude-5-preview");
  if (!draft.proposal?.goal.length) {
    await button("Edit brief").click();
    await page.getByRole("textbox", { name: "Goal" }).fill("Show the runs of the last week.");
  }
  await button("Approve & implement").click();
  await page.getByRole("dialog", { name: "Implement now" }).waitFor();
  await page.keyboard.press("Escape");
  // The handoff can stay open below it, and both fade out.
  await until("the dialogs to close", async () => {
    await wait(400);
    if ((await page.getByRole("dialog").count()) === 0) return true;
    await page.keyboard.press("Escape");
    return false;
  }, 10_000);
  await button("Discussion menu").click();
  await button("Decisions & brief history").click();
  await button("Ready").click();
  const frozen = await page.getByLabel("Approved Markdown").textContent();
  await page.keyboard.press("Escape");
  if (changed.length === 1) await studio().getByRole("button", { name: "Approve A2", exact: true }).click();
  await until("the approval", async () => (await workspace()).designs.approvals.length === (changed.length === 1 ? 2 : 1), 5000);
  const { title } = (await workspace()).discussions.find(({ id }) => id === discussionId)!;
  await app!.close();

  await open();
  await button(title).first().click();
  await button("Discussion menu").click();
  await button("Decisions & brief history").click();
  if (changed.length === 1) check("the working brief uses A2", (await page.getByLabel("Brief preview").textContent())?.includes("- A2 (design") === true);
  await button("Ready").click();
  await app!.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
  }, root);
  await button("Export folder…").click();
  await page.getByText("Saved in the folder octave-handoff").waitFor({ timeout: 5000 });
  await shoot("claude-6-exported");
  const moved = join(root, "moved");
  renameSync(join(root, "octave-handoff"), moved);
  check("the folder has the frozen text", readdirSync(moved).length === 3 && readFileSync(join(moved, "brief.md"), "utf8") === frozen);

  const opened = app!.waitForEvent("window");
  await app!.evaluate(async ({ BrowserWindow, session }, address) => {
    const apart = session.fromPartition("reader");
    const global = globalThis as unknown as { outside: string[] };
    global.outside = [];
    apart.webRequest.onBeforeRequest(({ url }, answer) => {
      const isOutside = !/^(file|devtools|data):/.test(url);
      if (isOutside) global.outside.push(url);
      answer({ cancel: isOutside });
    });
    await new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: { session: apart, sandbox: true } }).loadURL(address);
  }, pathToFileURL(join(moved, "index.html")).href);
  const reader = await opened;
  await reader.getByRole("link", { name: "Design" }).click();
  await reader.waitForURL(/design\.html$/);
  const wanted = /<title>([^<]*)/i.exec(pages[0]!)![1]!.trim();
  check(`the moved folder opens A1 ("${wanted}") without a network`, (await reader.title()) === (await reader.evaluate((text) => new (globalThis as any).DOMParser().parseFromString(text, "text/html").body.textContent.trim(), wanted)) && (await app!.evaluate(() => (globalThis as unknown as { outside: string[] }).outside.length)) === 0);
  await shoot("claude-7-folder-design", reader);
  await reader.close();
  await app!.close();
}

try {
  if (values.save) mkdirSync(values.save, { recursive: true });
  console.log("before", ledger.today());
  mkdirSync(build, { recursive: true });
  await buildDesktop(build);
  if (values.only !== "codex") {
    await open();
    await claudeToFolder();
    await app!.close().catch(() => {});
  }
  if (values.only !== "claude") {
    await open();
    await threeDirections("codex", codex);
    await app!.close();
  }
  // The runner of a reply ends a moment after the window.
  for (const end = Date.now() + 7000; [...seen].some(isAlive) && Date.now() < end;) await wait(100);
  const left = [...seen].filter(isAlive);
  if (left.length > 0) console.log(spawnSync("ps", ["-o", "pid,ppid,etime,command", "-p", left.join()], { encoding: "utf8" }).stdout.slice(0, 1500));
  check(`none of ${seen.size} processes is left`, left.length === 0);
} finally {
  await app?.close().catch(() => {});
  const file = join(profile.root, "data", "octave.db");
  if (existsSync(file)) {
    const database = new DatabaseSync(file, { readOnly: true });
    const found = database.prepare("SELECT backend_id AS backendId, provider_session_id AS id FROM agent_sessions WHERE provider_session_id IS NOT NULL").all() as { backendId: BackendId; id: string }[];
    database.close();
    for (const { backendId, id } of found) await forget(backendId, root, id);
  }
  console.log("after", ledger.today());
  ledger.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  rmSync(build, { recursive: true, force: true });
}

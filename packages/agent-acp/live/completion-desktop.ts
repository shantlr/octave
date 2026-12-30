import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import { defaultDelivery, type AgentSelection, type OctaveBridge, type PermissionRequest } from "@octave/contracts";
import type { AgentAccess, Launch } from "../../../apps/desktop/src/main/launch.ts";
import { createRepository, git, write } from "../../../packages/core/test/support/repository.ts";
import { implementAlone } from "../../../tests/support/implementers.ts";
import { isAlive, processTree } from "../../../tests/support/processes.ts";
import { StandInAgents } from "../../../tests/support/stand-ins.ts";
import { buildDesktop } from "../../../tools/build.ts";
import { desktopRoot, electronPath, launchEnvironment, newId } from "../../../tools/launch.ts";
import type { BackendId } from "../src/events.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { forget, settle } from "./agents.ts";

/**
 * Each agent changes a line, commits what a review names, resolves a conflict, and its work is merged and cleaned up. All of it in a
 * hidden, disposable Octave with a repository that is made here. Four messages for each agent. A fixed rule answers every permission.
 */
const { values } = parseArgs({
  options: {
    /** Plays both agents instead, to try the script itself. Uses nothing. */
    rehearse: { type: "boolean", default: false },
    save: { type: "string" },
    only: { type: "string" },
  },
});
const isLive = !values.rehearse;
const tokenLimit = 150_000;
/** For the whole script. The next message is not sent when it could go beyond this. */
const totalLimit = 700_000;
type Global = { octave: OctaveBridge };

const parent = join(dirname(sharedLedger), "live-worktrees");
mkdirSync(parent, { recursive: true, mode: 0o700 });
const root = realpathSync(mkdtempSync(join(parent, "completion-")));
const build = join(desktopRoot, "out", "live", newId());
const shop = createRepository(join(root, "shop"), { "src/price.ts": "export const price = 1;\n", "src/size.ts": "export const size = 1;\n", "README.md": "# Shop\n" });
for (const [name, value] of [["user.name", "Test"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"]] as const) git(shop, "config", name, value);

const ledger = isLive ? new Ledger(sharedLedger) : undefined;
const standIns = isLive ? undefined : await new StandInAgents().open();
if (standIns) standIns.onAgent = (agent) => implementAlone(agent, 800);
const profile: Launch["profile"] = { id: "live", root: join(root, "live"), kind: isLive ? "development" : "test" };
const agents: AgentAccess = standIns?.access ?? { mode: "live" };
const seen = new Set<number>();
let spent = 0;
let app: ElectronApplication | undefined;
let page!: Page;

function check(what: string, isTrue: boolean) {
  console.log(`${isTrue ? "ok  " : "FAIL"} ${what}`);
  if (!isTrue) process.exitCode = 1;
}
const workspace = () => page.evaluate(() => (globalThis as unknown as Global).octave.getWorkspace());
const button = (name: string) => page.getByRole("button", { name, exact: true });
const bar = () => page.getByRole("region", { name: "Completion" });
const head = (ref: string) => git(shop, "rev-parse", ref).trim();
async function shoot(name: string) {
  await wait(300);
  if (values.save) await page.screenshot({ path: join(values.save, `${name}.png`), animations: "disabled" });
}
async function until(what: string, isDone: () => Promise<boolean>, time = 180_000) {
  for (const deadline = Date.now() + time; !(await isDone()); await wait(150)) {
    processTree(app!.process().pid!).forEach((pid) => seen.add(pid));
    if (Date.now() > deadline) throw new Error(`Too long: ${what}`);
  }
}
const says = (text: string, time = 30_000) => until(`the review says ${text}`, async () => (await bar().innerText()).includes(text), time).catch(async (error: unknown) => {
  console.log(`     it says: ${JSON.stringify(await bar().innerText())}`);
  throw error;
});

async function open() {
  const launch: Launch = { profile, launchId: newId(), branch: "live", scenario: "busy-workspace", hidden: true, askBeforeQuit: false, agents };
  app = await _electron.launch({ executablePath: electronPath({ hidden: true }), args: [join(build, "main.js")], env: launchEnvironment(launch) });
  page = await app.firstWindow();
  await page.getByTestId("profile").waitFor();
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
  }, shop);
  await page.evaluate(() => (globalThis as unknown as Global).octave.refreshCatalog());
  await until("the agents", async () => (await workspace()).catalog.backends.filter(({ kind }) => kind === "live").every(({ availability }) => availability.status === "available"), 60_000);
}

/** Looking, committing and the one merge that a message can allow. */
function answer({ title, detail }: PermissionRequest) {
  const text = `${title} ${detail}`;
  // Only as commands, because an agent also writes such words into a message or an echo.
  const isForbidden = text.includes(shop) || /\bgit( -\S+)* (push|reset|switch|stash|rebase|clean|worktree|restore|update-ref|checkout (main|-b))\b|\bgit branch -[dDmMfcC]\b|(^|[;&|(]\s*|"\s*)(rm|curl)\s/.test(text);
  return !isForbidden && /\b(git|ls|cat|pwd|find|grep|head|sed|node)\b|\.ts\b/.test(text) ? "allow" : "deny";
}

/** One message, counted before it goes out. */
async function converse({ backendId }: AgentSelection, purpose: string, send: () => Promise<string>) {
  if (spent + tokenLimit > totalLimit) throw new Error(`Not sent: ${purpose}. This script has used ${spent} of ${totalLimit} tokens`);
  const attempt = await ledger?.reserve(backendId, `completion in the app: ${purpose}`, tokenLimit);
  const startedAt = Date.now();
  const known = new Set((await workspace()).runs.map(({ id }) => id));
  let discussionId = "";
  const newest = async () => (await workspace()).runs.find((run) => !known.has(run.id) && run.discussionId === discussionId);
  const asked: string[] = [];
  const answered = new Set<string>();
  try {
    discussionId = await send();
    await until(purpose, async () => {
      const run = await newest();
      if (!run) return false;
      const request = (await workspace()).requests.find(({ runId, status, id }) => runId === run.id && status === "pending" && !answered.has(id));
      if (request) {
        answered.add(request.id);
        const choice = answer(request);
        asked.push(`${choice}: ${JSON.stringify(request.title.slice(0, 1500))} ${JSON.stringify(request.detail.slice(0, 300))}`);
        await page.getByRole("region", { name: "Permission request" }).filter({ has: button("Deny") }).first().getByRole("button", { name: choice === "allow" ? "Allow once" : "Deny", exact: true }).click();
      }
      return !["streaming", "waiting", "stopping"].includes(run.status);
    });
  } finally {
    const run = await newest().catch(() => undefined);
    if (run && ["streaming", "waiting"].includes(run.status)) await page.evaluate((id) => (globalThis as unknown as Global).octave.cancelRun(id), run.id).catch(() => {});
    const tokens = reportedTokens([run?.usage]);
    spent += tokens ?? tokenLimit;
    if (attempt !== undefined) settle(ledger!, attempt, { end: run?.failure ?? run?.status ?? "error", elapsedMs: Date.now() - startedAt, tokens, costUsd: run?.usage?.costUsd ?? null });
    console.log(`\n${backendId}, ${purpose}: ${run?.status}${run?.failure ? ` (${run.failure})` : ""}, ${JSON.stringify(run?.effectiveAgent)}, ${tokens ?? "unknown"} tokens, ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
  }
  const run = (await newest())!;
  for (const line of asked) console.log(`     asked, ${line}`);
  console.log((await workspace()).entries.filter(({ runId, role }) => runId === run.id && role === "agent").map(({ text }) => text).join("\n").replace(/^/gm, "  < "));
  check(`${purpose}: it completed`, run.status === "completed");
  return discussionId;
}

/** `word` is what the agent changes to 2, and what the person then explains in main. */
async function complete(selection: AgentSelection, word: "price" | "size") {
  const { backendId } = selection;
  const file = `src/${word}.ts`;
  const [debug, late] = [`${word}-debug.log`, `${word}-late.txt`];
  await page.evaluate((agent) => (globalThis as unknown as Global).octave.saveDefaultAgent(agent), selection);
  await button("Octave menu").click();
  await button("Quick fix…").click();
  const dialog = page.getByRole("dialog", { name: "Quick fix" });
  await dialog.getByRole("textbox", { name: "Goal" }).fill(`In ${file}, change the ${word} from 1 to 2, and commit it.`);
  if (await button("Choose repository…").isVisible()) await button("Choose repository…").click();
  await until("the branch", async () => (await dialog.innerText()).includes("main · "));
  const discussionId = await converse(selection, "a quick fix", async () => {
    const known = (await workspace()).implementations.length;
    await button("Start").click();
    await until("the launch", async () => (await workspace()).implementations.length > known, 10_000);
    return (await workspace()).implementations.at(-1)!.discussionId;
  });
  // This test follows the commits of the branch into main. The test for squash messages covers the other method.
  await page.evaluate(async (delivery) => {
    const { octave } = globalThis as unknown as Global;
    for (const repository of (await octave.getWorkspace()).repositories) if (!repository.delivery) await octave.completion.saveDelivery(repository.id, delivery);
  }, { ...defaultDelivery, method: "merge" as const });
  const { branch, base } = (await workspace()).implementations.find((one) => one.discussionId === discussionId)!;
  const checkout = /^worktree (.+)$/m.exec(git(shop, "worktree", "list", "--porcelain").split("\n\n").find((text) => text.includes(`branch refs/heads/${branch}`))!)![1]!;
  const contentOf = (ref: string, path: string) => git(shop, "show", `${ref}:${path}`);
  if (isLive) check(`${backendId}: it is committed`, contentOf(branch!, file).includes("= 2") && git(checkout, "status", "--porcelain") === "");

  const turnsOf = async () => (await workspace()).turns.filter((turn) => turn.discussionId === discussionId);
  await until("the changes of the turn", async () => (await turnsOf())[0]?.state !== "working", 30_000);
  const [first] = await turnsOf();
  console.log(`     turn: ${JSON.stringify(first)}`);
  check(`${backendId}: the turn has its one changed file, although it is committed`, first?.state === "finished" && first.files === 1 && first.added > 0);
  await page.locator(".turn-changes").first().click();
  // The stand-ins change the same file for every goal.
  await until("the file of the turn", async () => (await page.getByRole("navigation", { name: "Changed files" }).innerText()).includes(isLive ? `${word}.ts` : "price.ts"), 30_000);
  await shoot(`${backendId}-turn`);
  await page.getByRole("combobox", { name: "Changes to review" }).click();
  await page.getByRole("option", { name: "All changes" }).click();
  await bar().waitFor();
  const start = Date.now();
  await until("the end of the agent", () => button("Agent working").isHidden(), 60_000);
  console.log(`     ${((Date.now() - start) / 1000).toFixed(1)} s until the checkout was free`);

  // Pause a real merge without changing the files or moving the branch.
  const beforeCheck = head(branch!);
  const incoming = git(checkout, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "Record a milestone").trim();
  git(checkout, "merge", "--no-ff", "--no-commit", incoming);
  // The Codex stand-in leaves an edit from its first turn.
  const snapshot = () => [git(checkout, "status", "--porcelain"), git(checkout, "diff", "HEAD")].join("\n");
  const original = snapshot();
  await says("Ask agent to check");
  await converse(selection, "diagnose the unfinished merge", async () => {
    await button("Ask agent to check").click();
    return discussionId;
  });
  await says("Prompt sent");
  check(`${backendId}: merge still pending and files unchanged`, git(checkout, "rev-parse", "MERGE_HEAD").trim() === incoming && head(branch!) === beforeCheck && snapshot() === original);
  git(checkout, "merge", "--abort");

  // An edit that belongs to the work, a file that a tool left behind, and one that appears after the click.
  write(checkout, { [file]: `${readFileSync(join(checkout, file), "utf8")}export const ${word}Unit = "cm";\n`, [debug]: "DEBUG started\nDEBUG ended\n" });
  // Before the first merge method is chosen, the file count appears in the setup message.
  await bar().getByRole("button", { name: /files with uncommitted changes/ }).or(bar().getByText(/files have changes that are not committed/)).waitFor();
  await shoot(`${backendId}-uncommitted`);
  const beforeCommit = head(branch!);
  await converse(selection, "commit what the review names", async () => {
    await button("Ask agent to commit").click();
    await until("the request", () => button("Agent working").isVisible(), 20_000);
    write(checkout, { [late]: "Written after the review\n" });
    return discussionId;
  });
  const committed = git(shop, "diff", "--name-only", beforeCommit, branch!).trim().split("\n");
  console.log(`     committed: ${JSON.stringify(committed)}, ${JSON.stringify(git(shop, "log", "--format=%s", `${beforeCommit}..${branch}`).trim())}; left: ${JSON.stringify(git(checkout, "status", "--porcelain").trim())}`);
  if (isLive) {
    check(`${backendId}: the edit is committed`, contentOf(branch!, file).includes(`${word}Unit`));
    check(`${backendId}: the file that nobody had named is not committed, and still there`, !committed.includes(late) && existsSync(join(checkout, late)));
    check(`${backendId}: the log of a tool was left out`, !committed.includes(debug));
  }
  check(`${backendId}: main has not moved`, head("main") === base);
  await shoot(`${backendId}-committed`);
  for (const name of [late, debug]) if (!committed.includes(name)) rmSync(join(checkout, name), { force: true });

  write(shop, { [file]: `export const ${word} = 1; // Printed on the label\n`, "src/other.ts": "export const other = true;\n" });
  git(shop, "add", "--all");
  git(shop, "commit", "--quiet", "--message", "Explain it");
  const target = head("main");
  await bar().getByRole("button", { name: /conflicts? with main/ }).waitFor();
  await shoot(`${backendId}-conflict`);
  await converse(selection, "resolve the conflict", async () => {
    await button("Ask agent to resolve conflicts").click();
    return discussionId;
  });
  const resolved = contentOf(branch!, file);
  console.log(`     resolved: ${JSON.stringify(resolved)}, parents: ${git(shop, "log", "--format=%p", "-1", branch!).trim()}`);
  const isResolved = git(shop, "merge-base", branch!, target).trim() === target && !/^[<=>]{7}/m.test(resolved);
  // An agent can say that it has committed without having done so.
  if (!isResolved) console.log(`     Git says:\n${git(checkout, "reflog", "-8")}${git(checkout, "status")}${git(checkout, "fsck", "--lost-found", "--no-progress")}`);
  check(`${backendId}: the branch contains the commit of main, without conflict marks`, isResolved);
  if (isLive) check(`${backendId}: both changes kept their meaning`, resolved.includes("= 2") && resolved.includes("label") && resolved.includes(`${word}Unit`));
  check(`${backendId}: main and its folder are as the person left them`, head("main") === target && git(shop, "status", "--porcelain") === "" && git(shop, "branch", "--show-current").trim() === "main");

  await until("the end of the agent", () => button("Agent working").isHidden(), 60_000);
  await until("the merge button", async () => {
    // The first merge in a repository asks for this. After the click it can stay on screen for a moment, so a second click may find it gone.
    if (await button("Direct local merge").isVisible()) await button("Direct local merge").click({ timeout: 1000 }).catch(() => undefined);
    return button("Merge into main").isEnabled();
  }, 30_000).catch(async (error: unknown) => {
    console.log(`     it says: ${JSON.stringify(await bar().innerText())}`);
    throw error;
  });
  const beforeMerge = head(branch!);
  git(shop, "config", "user.email", "");
  const note = `${word}-notes.txt`;
  write(checkout, { [note]: "Reviewed locally\n" });
  git(checkout, "add", "--", note);
  rmSync(join(checkout, note));
  await says("would discard staged changes");
  check(`${backendId}: the staged note is protected`, await button("Merge into main").isDisabled() && git(checkout, "show", `:${note}`) === "Reviewed locally\n");
  write(checkout, { [note]: "Reviewed locally\n" });
  await says("1 file with uncommitted changes");
  await page.getByRole("checkbox", { name: "Remove the worktree after a merge" }).check();
  await shoot(`${backendId}-ready`);
  await button("Merge into main").click();
  await button("Commit and merge").click();
  // The discussion can show the outcome before the review removes its controls.
  const result = page.getByRole("main").getByRole("region", { name: "Completion" });
  await until("the cleanup", async () => /The worktree was removed|Cleanup pending/.test(await result.innerText()), 60_000);
  const source = head(branch!);
  check(`${backendId}: Octave kept the empty email`, git(shop, "log", "-1", "--format=%an <%ae> %cn <%ce>", source).trim() === "Test <> Test <>");
  git(shop, "config", "user.email", "test@example.invalid");
  check(`${backendId}: confirmation added one commit with the new file`, head(`${branch}^`) === beforeMerge && contentOf(branch!, note) === "Reviewed locally\n");
  const outcome = await result.innerText();
  await shoot(`${backendId}-merged`);
  console.log(`     ${JSON.stringify(outcome)}`);
  check(`${backendId}: it is merged, and main has the shown result`, head("main") === source && git(shop, "status", "--porcelain") === "" && readFileSync(join(shop, file), "utf8") === resolved);
  check(`${backendId}: the worktree is gone right after a real agent, and the branch is kept`, outcome.includes("The worktree was removed") && !existsSync(checkout) && head(branch!) === source);
  const refs = () => git(shop, "for-each-ref", "refs/octave/turns").trim();
  await until("the release of the snapshots", async () => refs() === "", 30_000);
  check(`${backendId}: the merge let go of the turns`, (await turnsOf()).length === 0);
  await button("Close review").click();
  await shoot(`${backendId}-discussion`);
}

function sessions() {
  const file = join(profile.root, "data", "octave.db");
  if (!isLive || !existsSync(file)) return [];
  const database = new DatabaseSync(file, { readOnly: true });
  const found = database.prepare("SELECT backend_id AS backendId, provider_session_id AS id, path FROM agent_sessions JOIN implementations USING (discussion_id) WHERE provider_session_id IS NOT NULL").all() as unknown as { backendId: BackendId; id: string; path: string }[];
  database.close();
  return found;
}

try {
  if (values.save) mkdirSync(values.save, { recursive: true });
  if (ledger) console.log("before", ledger.today());
  mkdirSync(build, { recursive: true });
  await buildDesktop(build);
  await open();
  if (values.only !== "codex") await complete({ backendId: "claude-code", modelId: "haiku", thinkingId: null }, "price");
  if (values.only !== "claude") await complete({ backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" }, "size");
  check("no stash, and only the worktree of the person is left", git(shop, "stash", "list") === "" && git(shop, "worktree", "list").trim().split("\n").length === 1);
  await app!.close();
  const closedAt = Date.now() - 1000;
  await wait(1000);
  const alive = [...seen].filter(isAlive);
  // The system gives the number of a process that is gone to another one. Such a one started after this Octave had ended.
  const left = alive.length === 0 ? [] : spawnSync("ps", ["-o", "lstart=,pid=,command=", "-p", alive.join(",")], { encoding: "utf8" }).stdout.split("\n").filter((line) => Date.parse(line.slice(0, 24)) < closedAt);
  for (const line of left) console.log(`     left: ${line}`);
  check(`none of ${seen.size} processes is left`, left.length === 0);
} finally {
  await app?.close().catch(() => {});
  for (const { backendId, id, path } of sessions()) await forget(backendId, existsSync(path) ? path : root, id);
  console.log(`\nused by this script: ${isLive ? spent : 0} tokens`);
  if (ledger) console.log("after", ledger.today());
  ledger?.close();
  await standIns?.close();
  for (const path of [root, build]) rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

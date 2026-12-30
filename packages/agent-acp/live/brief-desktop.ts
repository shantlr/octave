import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import type { OctaveBridge } from "@octave/contracts";
import type { Launch } from "../../../apps/desktop/src/main/launch.ts";
import { isAlive, processTree } from "../../../tests/support/processes.ts";
import { choose } from "../../../tests/support/select.ts";
import { buildDesktop } from "../../../tools/build.ts";
import { desktopRoot, electronPath, launchEnvironment, newId } from "../../../tools/launch.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { forget, settle } from "./agents.ts";

/** A brief in a hidden, disposable Octave: two messages and one draft, with the draft in the middle of the second reply. All three are counted before the first one goes out. */
const { values } = parseArgs({ options: { screenshots: { type: "string" } } });
const tokenLimit = 60_000;
type Global = { octave: OctaveBridge };
const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-live-brief-")));
const build = join(desktopRoot, "out", "live", newId());
const profile: Launch["profile"] = { id: "live", root: join(root, "live"), kind: "development" };
const seen = new Set<number>();
let app: ElectronApplication | undefined;
let page!: Page;

function check(what: string, isTrue: boolean) {
  console.log(`${isTrue ? "ok  " : "FAIL"} ${what}`);
  if (!isTrue) process.exitCode = 1;
}
const workspace = () => page.evaluate(() => (globalThis as unknown as Global).octave.getWorkspace());
const button = (name: string) => page.getByRole("button", { name, exact: true });
const openHistory = async () => {
  await button("Discussion menu").click();
  await button("Decisions & brief history").click();
};
const collect = () => processTree(app!.process().pid!).forEach((pid) => seen.add(pid));
const shoot = async (name: string) => void (values.screenshots && (await page.screenshot({ path: join(values.screenshots, `${name}.png`), animations: "disabled" })));
const ownRuns = async () => (await workspace()).runs.filter(({ agent }) => agent.backendId === "claude-code");
const latestDraft = async () => (await workspace()).briefWork.drafts.at(-1);

async function open() {
  const launch: Launch = { profile, launchId: newId(), branch: "live", scenario: "busy-workspace", hidden: true, askBeforeQuit: false, agents: { mode: "live" } };
  app = await _electron.launch({ executablePath: electronPath({ hidden: true }), args: [join(build, "main.js")], env: launchEnvironment(launch) });
  page = await app.firstWindow();
  await page.getByTestId("profile").waitFor();
}

async function until(what: string, isDone: () => Promise<boolean>, time = 90_000) {
  for (const deadline = Date.now() + time; !(await isDone()); await wait(100)) if (Date.now() > deadline) throw new Error(`Too long: ${what}`);
}

async function write(text: string) {
  await page.getByLabel("Message", { exact: true }).fill(text);
  await page.keyboard.press("ControlOrMeta+Enter");
}

async function saveAs(name: string) {
  const path = join(root, name);
  await app!.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath });
  }, path);
  await button("Save as…").click();
  await until("the file", () => Promise.resolve(existsSync(path)), 5000);
  return readFileSync(path);
}

const ledger = new Ledger(sharedLedger);
try {
  mkdirSync(build, { recursive: true });
  await buildDesktop(build);
  await open();
  await button("New discussion").first().click();
  await page.getByRole("button", { name: "Create discussion", exact: true }).click();
  await button("Agent for this discussion").click();
  await choose(page, "Agent", { value: "agent:claude-code" }, 60_000);
  await choose(page, "Model", { value: "haiku" }, 30_000);
  await page.keyboard.press("Escape");

  const attempts = await ledger.reserveTogether(["claude-code", "claude-code", "codex"], "brief in the app: draft beside a reply", tokenLimit);
  const startedAt = Date.now();
  try {
    await write("The runs screen should show every run of the last week. The result must be readable without opening a run. No charts, I dropped that idea. Export can come later. Reply with one short sentence and no question. Do not use a tool.");
    await until("the first reply", async () => (await ownRuns())[0]?.status === "completed");
    await write("Write about 900 words on how a calm list helps people find things. Do not use any tool.");
    await until("the second reply to begin", async () => {
      const run = (await ownRuns())[1];
      return (await workspace()).entries.some(({ runId, role, text }) => runId === run?.id && role === "agent" && text.length > 60);
    });

    await openHistory();
    await page.getByText("Reads 2 messages").waitFor();
    await button("Agent for the draft").click();
    await choose(page, "Agent", { value: "agent:codex" }, 60_000);
    await choose(page, "Model", { value: "gpt-6-luna" }, 30_000);
    await choose(page, "Thinking level", { value: "low" });
    await page.keyboard.press("Escape");
    await button("Draft with agent").click();
    await button("Stop drafting").waitFor();
    await button("Edit brief").click();
    await page.getByRole("textbox", { name: "Goal" }).fill("Typed while two agents work.");
    collect();
    await until("the draft", async () => !["running", "stopping"].includes((await latestDraft())?.status ?? "running"));
    const draft = (await latestDraft())!;
    const second = (await ownRuns())[1]!;
    console.log(`     draft ${draft.status}${draft.failure ? ` (${draft.failure})` : ""}, reply beside it ${second.status}`);
    check("Codex drafted the brief", draft.agent.backendId === "codex");
    check("the draft is there", draft.status === "completed" && draft.proposal !== null);
    check("the English goal stays in English", /\bruns?\b/i.test(draft.proposal?.goal[0]?.text ?? ""));
    check("it was made while the other agent wrote", second.status === "streaming");
    console.log(`     read ${draft.input.sources.length}, left out ${JSON.stringify(draft.input.omitted)}`);
    check("the reply that is still written is not in it", draft.input.sources.length === 2 && draft.input.omitted.unfinishedMessages === 2);
    check("the typed goal stayed", (await page.getByRole("textbox", { name: "Goal" }).inputValue()) === "Typed while two agents work.");
    for (const [section, items] of Object.entries(draft.proposal ?? {})) for (const { text } of items) console.log(`     ${section.padEnd(16)} ${text}`);
    await button("Review suggestions").click();
    await shoot("live-brief-1-suggestions");
    await button("Add all").click();
    await until("the second reply", async () => (await ownRuns())[1]!.status !== "streaming");
  } finally {
    const runs = await ownRuns().catch(() => []);
    const draft = await latestDraft().catch(() => undefined);
    for (const [index, used] of [runs[0], runs[1], draft].entries()) {
      settle(ledger, attempts[index]!, { end: used?.failure ?? used?.status ?? "error", elapsedMs: Date.now() - startedAt, tokens: reportedTokens([used?.usage]), costUsd: used?.usage?.costUsd ?? null });
      console.log(`     ${["first reply", "second reply", "draft"][index]}: ${JSON.stringify(used?.effectiveAgent)}, ${reportedTokens([used?.usage]) ?? "unknown"} tokens`);
    }
    collect();
  }
  const [, second] = await ownRuns();
  check("the reply beside it ended as usual, as one run", second!.status === "completed" && (await ownRuns()).length === 2);

  await button("Preview").click();
  await button("Approve & implement").click();
  await page.getByRole("dialog", { name: "Implement now" }).waitFor();
  await page.keyboard.press("Escape");
  await page.locator("dialog").waitFor({ state: "detached" });
  await openHistory();
  await button("Ready").click();
  const approved = await saveAs("approved.md");
  await shoot("live-brief-2-ready");
  await button("Edit brief").click();
  await page.getByRole("textbox", { name: "Goal" }).fill("Changed afterwards.");
  const { discussionId } = second!;
  check("the discussion stayed on Claude Code", (await workspace()).discussions.find(({ id }) => id === discussionId)?.agent?.backendId === "claude-code");
  await app!.close();

  await open();
  const { discussions } = await workspace();
  await page.getByRole("button", { name: discussions.find(({ id }) => id === discussionId)!.title }).first().click();
  await openHistory();
  await button("Ready").click();
  check("the approved brief is the same after a restart, byte for byte", (await saveAs("again.md")).equals(approved));
  console.log(`\n${approved.toString("utf8")}`);
  await app!.close();
  await wait(1000);
  check(`none of ${seen.size} processes is left`, ![...seen].some(isAlive));
  const folders = join(profile.root, "data");
  check("no folder of a draft is left", !readdirSync(folders, { recursive: true }).some((path) => String(path).includes("draft-")));
} finally {
  await app?.close().catch(() => {});
  const file = join(profile.root, "data", "octave.db");
  if (existsSync(file)) {
    const database = new DatabaseSync(file, { readOnly: true });
    const found = database.prepare("SELECT provider_session_id AS id FROM agent_sessions WHERE backend_id = 'claude-code' AND provider_session_id IS NOT NULL").all() as { id: string }[];
    database.close();
    for (const { id } of found) await forget("claude-code", root, id);
  }
  console.log("today", ledger.today());
  ledger.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  rmSync(build, { recursive: true, force: true });
}

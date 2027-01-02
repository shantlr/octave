import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import { designFlows, fencedHtml, readSelectedDesign, type AgentSelection, type OctaveBridge } from "@octave/contracts";
import type { Launch } from "../../../apps/desktop/src/main/launch.ts";
import { readDiagnostics } from "../../../tests/support/report.ts";
import { isAlive, processTree } from "../../../tests/support/processes.ts";
import { choose, chooseAgent } from "../../../tests/support/select.ts";
import { branch, cards, circlePreview, mapDrawn, openCard, startPaste, toMap } from "../../../tests/support/studio.ts";
import { changedPages, firstPages, plannedScreens, writeMap } from "../../../tests/support/map-pages.ts";
import { conflictFlow } from "../../../tests/support/flow-pages.ts";
import { separatePages } from "../../../tests/support/variant-pages.ts";
import { electronPath, launchEnvironment, newId } from "../../../tools/launch.ts";
import { acquireBuild } from "../../../tools/test-build.ts";
import type { BackendId } from "../src/events.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { forget, settle } from "./agents.ts";

/**
 * The map of the Studio with pages of real agents, in a hidden, disposable Octave. Three requests for each agent, each counted before it goes out:
 * three directions, a new version of A1 while someone uses the map, and a change to a pasted page, which goes along with the message.
 * `--comments` has one page made, comments on one part of a card, and checks that the agent finds and changes exactly that part.
 * A second comment goes to a side thread, whose own session has to find the same file, while Main stays on screen.
 * `--aside` has three start pages and only talks about them, and checks which of them the agent sets aside by itself, and which it leaves.
 * `--pasted` selects a page that has no file, asks for a change without naming it, and then asks about it again without sending it twice.
 * `--map` has a small feature designed with a branch, and then changes two of its screens in one message. The map and the review get what they show from the files of the agent. The answer to its question goes out from the expanded Studio.
 * `--walkthrough` asks for a whole flow with one change in it, in words that name no role. Only the change may count for review and approval. The second request proposes nothing, and then nothing may.
 * `--rehearse` does the same with the scripted agent and uses nothing. `--save` keeps the replies and pictures in a folder.
 */
const { values } = parseArgs({ options: { map: { type: "boolean" }, walkthrough: { type: "boolean" }, flows: { type: "boolean" }, alternatives: { type: "boolean" }, quick: { type: "boolean" }, brainstorm: { type: "boolean" }, comments: { type: "boolean" }, aside: { type: "boolean" }, pasted: { type: "boolean" }, save: { type: "string" }, only: { type: "string" }, rehearse: { type: "boolean", default: false } } });
const tokenLimit = 150_000;
const agents: Record<string, AgentSelection> = values.rehearse
  ? { sample: { backendId: "sample", modelId: null, thinkingId: null } }
  : { claude: { backendId: "claude-code", modelId: "haiku", thinkingId: null }, codex: { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" } };
const chosen = Object.entries(agents).filter(([name]) => values.only === undefined || values.only === name);
if (chosen.length === 0) throw new Error(`Unknown agent: ${values.only}`);
type Global = { octave: OctaveBridge };
const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-live-canvas-")));
let build: string;
const profile: Launch["profile"] = { id: "live", root: join(root, "live"), kind: "development" };
const ledger = values.rehearse ? undefined : new Ledger(sharedLedger);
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
const inStudio = (name: string | RegExp) => studio().getByRole("button", { name, exact: true });
const message = () => page.getByLabel("Message", { exact: true });
const camera = () => page.evaluate<number[]>("(() => { const { a, e, f } = new DOMMatrix(getComputedStyle(document.querySelector('.world')).transform); return [a, e, f]; })()");
const collect = () => processTree(app!.process().pid!).forEach((pid) => seen.add(pid));
async function shoot(name: string) {
  await wait(500);
  if (values.save) await page.screenshot({ path: join(values.save, `${name}.png`), animations: "disabled" });
}

async function open() {
  const launch: Launch = { profile, launchId: newId(), branch: "live", scenario: "busy-workspace", hidden: true, askBeforeQuit: false, ...(values.rehearse ? { stepDelay: 400 } : { agents: { mode: "live" as const } }) };
  app = await _electron.launch({ executablePath: electronPath({ hidden: true }), args: [join(build, "main.js")], env: launchEnvironment(launch) });
  page = await app.firstWindow();
  page.setDefaultTimeout(12_000);
  await page.getByTestId("profile").waitFor();
}

async function until(what: string, isDone: () => Promise<boolean>, time = 240_000) {
  for (const deadline = Date.now() + time; !(await isDone()); await wait(150)) {
    collect();
    if (Date.now() > deadline) throw new Error(`Too long: ${what}`);
  }
}

/** Sends the draft that the Studio wrote. A permission request means that the agent does more than answer, so it is stopped. */
async function send(who: string, purpose: string, { backendId }: AgentSelection, meanwhile?: (discussionId: string) => Promise<void>, submit?: () => Promise<void>) {
  const known = new Set((await workspace()).runs.map(({ id }) => id));
  const attempt = await ledger?.reserve(backendId as BackendId, `canvas in the app: ${purpose}`, tokenLimit);
  const startedAt = Date.now();
  const newest = async () => (await workspace()).runs.find(({ id }) => !known.has(id));
  let hasAsked = false;
  const logged = new Set<string>();
  try {
    if (submit) await submit();
    else if (values.brainstorm) await button("Send").click({ timeout: 8000 });
    else await message().press("ControlOrMeta+Enter");
    await until("the start", async () => (await newest()) !== undefined, 30_000);
    await meanwhile?.((await newest())!.discussionId);
    await until(purpose, async () => {
      const run = await newest();
      if (values.brainstorm || values.quick) for (const step of run?.activity ?? []) {
        const key = step.id + step.status;
        if (!logged.has(key)) console.log("     activity", step.status, step.title.slice(0, 130));
        logged.add(key);
      }
      if (run?.status === "waiting" && !hasAsked) {
        hasAsked = true;
        await page.evaluate((id) => (globalThis as unknown as Global).octave.cancelRun(id), run.id);
      }
      return run !== undefined && !["streaming", "waiting", "stopping"].includes(run.status);
    });
  } finally {
    const run = await newest().catch(() => undefined);
    if (!run) console.log("No run started", await page.getByRole("alert").allTextContents(), "draft length", (await message().inputValue().catch(() => "")).length);
    const tokens = reportedTokens([run?.usage]);
    if (ledger && attempt !== undefined) settle(ledger, attempt, { end: run?.failure ?? run?.status ?? "error", elapsedMs: Date.now() - startedAt, tokens, costUsd: run?.usage?.costUsd ?? null });
    console.log(`     ${purpose}: ${run?.status}${run?.failure ? ` (${run.failure})` : ""}, ${JSON.stringify(run?.effectiveAgent)}, ${tokens ?? "unknown"} tokens, ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
  }
  const run = (await newest())!;
  const reply = (await workspace()).entries.filter(({ runId, role }) => runId === run.id && role === "agent").map(({ text }) => text).join("\n");
  if (values.save) writeFileSync(join(values.save, `${who}-${purpose.replaceAll(" ", "-")}.md`), reply);
  check(`${purpose}: it completed, and asked for no permission`, run.status === "completed" && !hasAsked);
  if (values.flows || values.alternatives || values.quick || values.brainstorm || values.comments || values.pasted || values.aside || values.map || values.walkthrough) console.log("     reply", reply.slice(-400));
  return { run };
}

const lastRequest = async (discussionId: string) => (await workspace()).entries.findLast((entry) => entry.discussionId === discussionId && entry.role === "user")!.text;

/** The words and the styles of each version by its label, whether it is on the map or an earlier one. A change of colors alone is a change too. */
async function pictures() {
  await mapDrawn({ page });
  const { designs } = await workspace();
  const shown = await cards({ page }).first().getAttribute("data-revision");
  const own = designs.revisions.find(({ id }) => id === shown)!;
  const directions = designs.directions.filter(({ discussionId }) => discussionId === own.discussionId).sort((one, other) => one.position - other.position);
  const texts: Record<string, string> = {};
  for (const { id, directionId, number } of designs.revisions.filter(({ discussionId }) => discussionId === own.discussionId)) {
    const result = await page.evaluate((revision) => (globalThis as unknown as Global).octave.designs.get(revision), id);
    const label = `${String.fromCharCode(65 + directions.findIndex((direction) => direction.id === directionId))}${number}`;
    texts[label] = result.status === "loaded" ? result.design.html.replace(/\s+/g, " ").trim() : "";
  }
  return Object.fromEntries(Object.entries(texts).sort(([one], [other]) => one.localeCompare(other, "en", { numeric: true })));
}

/** The label of the one card that was not there before. */
function added(before: Record<string, string>, after: Record<string, string>) {
  const fresh = Object.keys(after).filter((label) => !(label in before));
  return fresh.length === 1 ? fresh[0] : undefined;
}

const idea = "A screen that shows what the agents did in the last week. Each run has a name, an agent, a result and a time. Failed runs must be easy to spot. No charts.";

async function run(who: string, selection: AgentSelection) {
  console.log(`--- ${who}`);
  await button("New discussion").first().click();
  await button("Create discussion").click();
  await button("Create discussion").waitFor({ state: "hidden" });
  if (!values.rehearse) {
    await chooseAgent(page, "Model for this discussion", selection);
  }
  if (values.flows || values.alternatives) {
    await message().fill(values.flows
      ? "Design the delivery journey. Start on an address form, then review the address on a second screen and confirm it to see a receipt on the final screen. Keep it very small."
      : "What could an interactive reading queue look like? I want to open a book and mark it read. Keep examples tiny.");
    const { run } = await send(who, values.flows ? "delivery flow" : "reading queue", selection, async id => {
      if (!values.rehearse) return;
      const discussion = (await workspace()).discussions.find(d => d.id === id)!;
      const pages = values.flows ? ["address", "review", "receipt"] : ["shelf", "list"];
      for (const [order, title] of pages.entries()) {
        const dir = join(profile.root, "projects", discussion.homeProjectId, "discussions", id, "workspace", "studio", title, "v1");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "index.html"), '<button onclick="this.textContent=1">0</button>');
        const metadata = values.flows ? { flows: [{ name: "Delivery", order, action: "Continue", change: "Next step opens." }] } : { parent: order ? "shelf/v1" : undefined };
        writeFileSync(join(dir, "design.json"), JSON.stringify({ title, ...metadata }));
      }
    });
    const { flows, screens, approved } = designFlows((await workspace()).designs, run.discussionId);
    console.log("     organization", JSON.stringify(flows.map(f => [f.name, f.steps.map(s => [s.options.map(r => r.title), s.action, s.change])])));
    check("only the user approves", approved.length === 0);
    if (values.flows) {
      check("three separate screens with transitions in one flow", flows.some(f => f.steps.length === 3 && f.steps.slice(0, 2).every(s => !!s.action && !!s.change)));
    } else {
      check("two or three alternatives grouped together", screens.length === 1 && [2,3].includes(screens[0]!.options.length));
    }
    return;
  }
  if (values.quick) {
    await message().fill("Could we add a button to this warning so the agent can check what went wrong? The warning says ‘Couldn’t load changes. Git couldn’t find the base branch.’ Recommend wording for me to confirm. Keep it short.");
    const { run } = await send(who, "warning", selection);
    check("offered a quick reply", !!run.quickReplies?.length);
    console.log("     choices", run.quickReplies);
    const state = await workspace();
    const discussion = state.discussions.find(d => d.id === run.discussionId)!;
    const dir = join(profile.root, "projects", discussion.homeProjectId, "discussions", discussion.id, "workspace", "studio");
    console.log("     Studio files", existsSync(dir) ? readdirSync(dir, { recursive: true }) : []);
    await page.locator(".reply-designs button").first().click({ timeout: 8000 });
    const frame = studio().frameLocator("iframe");
    const action = frame.getByRole("button").first();
    const before = await frame.locator("body").innerText();
    await action.click({ timeout: 8000 });
    await until("the button does something", async () => await frame.locator("body").innerText() !== before, 8000);
    await message().fill("Text only. What does git status do? One short sentence.");
    const next = await send(who, "technical answer", selection);
    check("a technical answer brings no new design", !(await workspace()).designs.replyDesigns?.some(item => item.runId === next.run.id));
    return;
  }
  if (values.map) return feature(who, selection);
  if (values.walkthrough) return walkthrough(who, selection);
  if (values.comments) return comments(who, selection);
  if (values.aside) return setAside(who, selection);
  if (values.pasted) return pastedPage(who, selection);
  if (values.brainstorm) {
    await message().fill("Can you make an actual interactive mockup of a counter? Just one button labeled 0. Clicking it changes its label to 1. Use vanilla HTML and JavaScript. Keep the reply short. If a write fails, report the exact error.");
    const first = await send(who, "counter", selection, async discussionId => {
      if (!values.rehearse) return;
      const state = await workspace();
      const discussion = state.discussions.find(d => d.id === discussionId)!;
      const dir = join(profile.root, "projects", discussion.homeProjectId, "discussions", discussion.id, "workspace", "studio", "counter", "v1");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "index.html"), '<button onclick="this.textContent=1">0</button>');
      writeFileSync(join(dir, "design.json"), '{"title":"Counter"}');
    });
    const revision = (await workspace()).designs.revisions.find(r => r.discussionId === first.run.discussionId && r.studio);
    check("conversational request produced a workspace design", !!revision);
    if (!revision) {
      for (const event of readDiagnostics(join(profile.root, "logs"))) {
        if (event.name === "adapter.finished" || event.name === "studio.scan-failed") console.log("     diagnostic", event);
      }
      return;
    }
    await page.locator(".reply-designs button").first().click();
    // A descriptive aria-label can differ from the visible number.
    const counter = studio().frameLocator("iframe").getByRole("button");
    try {
      await counter.waitFor({ timeout: 8000 });
      console.log("     counter", await counter.evaluate(element => element.outerHTML.slice(0, 300)));
      check("initial label is 0", (await counter.innerText()).trim() === "0");
      // A click right after a frame appears only gives it the focus.
      await wait(500);
      await counter.click({ timeout: 8000 });
      check("JavaScript changed the label", (await counter.innerText()).trim() === "1");
    } catch (error) {
      console.log("     Studio", await studio().count(), "frames", page.frames().map(frame => frame.url().split(":")[0]));
      const result = await page.evaluate(id => (globalThis as unknown as Global).octave.designs.get(id), revision.id);
      if (result.status === "loaded") console.log("     markup", result.design.html.slice(-900));
      throw error;
    }
    await branch({ page }, "A1");
    await inStudio("Approve B1").waitFor({ timeout: 8000 });
    const state = await workspace();
    const copy = state.designs.revisions.find(item => item.parentId === revision.id);
    if (!copy?.studio) throw new Error("Missing file-backed branch");
    check("branch started at 0", (await counter.innerText()).trim() === "0");
    await wait(500);
    await counter.click();
    check("branch kept its script", (await counter.innerText()).trim() === "1");
    // The message names no revision, so only the selection says which one is meant.
    await message().fill("Change the button to go from 0 to 2 on click. Edit in place. Keep your reply short.");
    await send(who, "edit branch", selection, async () => {
      if (!values.rehearse) return;
      const discussion = state.discussions.find(d => d.id === revision.discussionId)!;
      const dir = join(profile.root, "projects", discussion.homeProjectId, "discussions", discussion.id, "workspace", "studio", copy.studio!.path);
      writeFileSync(join(dir, "index.html"), '<button onclick="this.textContent=2">0</button>');
    });
    check("the message names the branch", (await lastRequest(revision.discussionId)).includes(`(./studio/${copy.studio.path}/index.html)`));
    await counter.click({ timeout: 8000 });
    check("branch changed independently", (await counter.innerText()).trim() === "2" &&
      (await workspace()).designs.revisions.find(item => item.id === revision.id)?.studio?.digest === revision.studio?.digest);
    return;
  }
  await page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();
  await message().fill(idea);
  await inStudio("Ask for three directions").click();
  const first = await send(who, "three directions", selection);
  const { discussionId } = first.run;
  const designs = async () => {
    const all = (await workspace()).designs;
    const own = <Item extends { discussionId: string }>(items: Item[]) => items.filter((item) => item.discussionId === discussionId);
    return { directions: own(all.directions), revisions: own(all.revisions), approvals: own(all.approvals) };
  };
  const made = (await designs()).revisions;
  check(`three workspace designs, got ${made.length}`, made.length === 3 && made.every(({ studio: files }) => files !== undefined));
  if (made.length !== 3) return;
  const shown = await pictures();
  check("the map shows all three, and each looks different", Object.keys(shown).join() === "A1,B1,C1" && Object.values(shown).every((text) => text !== "") && (values.rehearse || new Set(Object.values(shown)).size === 3));
  await shoot(`${who}-1-canvas`);

  await openCard({ page }, "A1");
  await inStudio("Approve A1").click();
  await message().fill("Change the mockup in a new version: use a dark background and put failed runs first");
  await send(who, "a change to A1", selection, async () => {
    // The composer has the focus after sending, and a V there would be text.
    await message().fill("Written while the agent works");
    await toMap({ page });
    const before = await camera();
    const { x, y, width, height } = (await cards({ page }).first().locator("img.picture").boundingBox())!;
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + 40, y + height / 2 + 30, { steps: 8 });
    await page.mouse.up();
    const after = await camera();
    const isWorking = (await workspace()).runs.some((one) => one.discussionId === discussionId && one.status === "streaming");
    check(`the map moves while the agent works${isWorking ? "" : " (it had already ended)"}`, Math.abs(after[1]! - before[1]! - 40) < 1 && Math.abs(after[2]! - before[2]! - 30) < 1);
    await shoot(`${who}-2-while-working`);
  });
  check("the map and the draft stayed", (await studio().getByRole("region", { name: "Map of the feature" }).isVisible()) && (await message().inputValue()) === "Written while the agent works");
  const changed = (await designs()).revisions.length;
  check(`one more design, got ${changed - 3}`, changed === 4);
  if (changed !== 4) return;
  const both = await pictures();
  // An agent may put the new version beside A1 or into a folder of its own that comes from A1.
  const version = added(shown, both);
  console.log(`     cards ${Object.keys(both).join()}, the new version is ${version}`);
  check("A1 stays as it was beside its new version", version !== undefined && both["A1"] === shown["A1"] && both[version] !== both["A1"]);
  check("the new version comes from A1", (await designs()).revisions.at(-1)!.parentId === (await designs()).approvals[0]!.revisionId);
  await openCard({ page }, "A1");
  await branch({ page }, "A1");
  await until("the branch", async () => (await designs()).revisions.length === 5, 10_000);
  await toMap({ page });
  const branched = await pictures();
  const copy = added(both, branched);
  check("the branch is a copy of A1", copy !== undefined && branched[copy] === shown["A1"] && (await designs()).revisions.at(-1)!.parentId === (await designs()).approvals[0]!.revisionId);
  await shoot(`${who}-3-branch`);

  // A pasted page has no file, so it goes along with the request, and the answer is a file.
  await startPaste({ page });
  await studio().getByRole("textbox", { name: "HTML" }).fill("<!doctype html><html><head><title>Run list</title></head><body><h1>Run list</h1><ul><li>Nightly check, failed</li></ul></body></html>");
  await studio().getByRole("radio", { name: "New direction on its own" }).check();
  await inStudio("Open preview").click();
  await message().fill("");
  await toMap({ page });
  const withPaste = await pictures();
  const pasted = added(branched, withPaste);
  await openCard({ page }, pasted!);
  await message().fill("Change the mockup: add a column for the duration");
  await send(who, "a change to a pasted page", selection);
  const request = await lastRequest(discussionId);
  check("the pasted page went along with the message", readSelectedDesign(request)?.design.title === "Run list" && fencedHtml(request).length === 1);
  const total = (await designs()).revisions;
  // An agent may also keep the pasted page as a first version, and put the change into the next one.
  const answers = total.slice(6);
  for (const { title, studio: files, parentId } of answers) console.log(`     made ${files?.path}, "${title}", from ${total.find(({ id }) => id === parentId)?.studio?.path ?? "nothing"}`);
  const isLinked = answers.length === 1 || (answers.length === 2 && answers[1]!.parentId === answers[0]!.id);
  check(`the change arrived as a file, got ${answers.length}`, isLinked && answers.every(({ studio: files }) => files !== undefined));
  if (!isLinked) return;
  await toMap({ page });
  const last = await pictures();
  const answer = Object.keys(last).filter((label) => !(label in withPaste)).at(-1);
  console.log(`     ${answer} has a duration: ${/duration/i.test(last[answer ?? ""] ?? "")}`);
  check("the answer stands beside the pasted page", pasted !== undefined && answer !== undefined && last[pasted] === withPaste[pasted] && last[answer] !== last[pasted]);
  await shoot(`${who}-4-changed-paste`);

  const { directions, revisions, approvals } = await designs();
  const approved = approvals[0]?.revisionId;
  // Agents name the first of three alternatives as the parent of the others.
  check("only A1 is approved, and two designs come from it", revisions.length === total.length && approvals.length === 1 && revisions.filter(({ id, parentId }) => parentId === approved && !made.some((first) => first.id === id)).length === 2);
  // Both agents get the same idea, so both discussions would have the same name.
  const title = `Canvas with ${who}`;
  await page.evaluate(([id, name]) => (globalThis as unknown as Global).octave.renameDiscussion(id!, name!), [discussionId, title]);
  await app!.close();
  await open();
  check("after a restart, all of it is the same", JSON.stringify(await designs()) === JSON.stringify({ directions, revisions, approvals }));
  await page.locator(".sidebar").getByRole("button", { name: title }).first().click();
  await page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();
  check("and the map shows it", JSON.stringify(await pictures()) === JSON.stringify(last));
}

/** A page with two cards that look alike, so the words of a comment alone do not say which one is meant. */
async function comments(who: string, selection: AgentSelection) {
  const make = (first: string, second = "$300") => `<!doctype html><title>Balances</title><style>div{padding:20px;margin:12px;background:#eef}b{display:block;width:max-content}</style><div data-label="Savings card">Savings<b>${first}</b></div><div data-label="Checking card">Checking<b>${second}</b></div>`;
  const rehearse = async (discussionId: string, html: string) => {
    if (!values.rehearse) return;
    const { homeProjectId } = (await workspace()).discussions.find(({ id }) => id === discussionId)!;
    const dir = join(profile.root, "projects", homeProjectId, "discussions", discussionId, "workspace", "studio", "balances", "v1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.html"), html);
    writeFileSync(join(dir, "design.json"), '{"title":"Balances"}');
  };
  await message().fill("Make a small mockup in the Studio with exactly two cards, a Savings card with the amount $300 and a Checking card with the amount $300. Each amount is a <b> element of its own. Plain HTML, no JavaScript. Keep the reply short.");
  const first = await send(who, "two cards", selection, (id) => rehearse(id, make("$300")));
  const { discussionId } = first.run;
  const revision = async () => (await workspace()).designs.revisions.find((revision) => revision.discussionId === discussionId && revision.studio);
  const before = await revision();
  check("the agent made a page", before !== undefined);
  if (!before) return;
  await page.locator(".reply-designs button").first().click();
  const amounts = studio().frameLocator("iframe").locator("b").filter({ hasText: "$300" });
  await amounts.first().waitFor({ timeout: 8000 });
  check(`two amounts, got ${await amounts.count()}`, (await amounts.count()) === 2);
  await inStudio("Comment").click();
  await circlePreview(page, (await amounts.first().boundingBox())!);
  await studio().getByRole("textbox", { name: "Comment on element" }).fill("Change this amount to $450. Edit in place. Keep the reply short.");
  await shoot(`${who}-comment`);
  await send(who, "a comment on one amount", selection, (id) => rehearse(id, make("$450")), () => inStudio(/^Send comment/).click());
  const request = (await workspace()).entries.filter((entry) => entry.discussionId === discussionId && entry.role === "user").at(-1)!.text;
  console.log(`     the agent got\n${request.replace(/^/gm, "       | ")}`);
  check("the comment went out with the file and the element", request.includes(`./studio/${before.studio!.path}/index.html`) && request.includes("Likely circled:") && request.includes("$300") && request.includes("<polyline points="));
  const all = studio().frameLocator("iframe").locator("b");
  await until("the new page", async () => (await revision())?.studio?.digest !== before.studio!.digest, 15_000).catch(() => {});
  await wait(500);
  const shown = (await all.allTextContents()).map((text) => text.trim());
  console.log(`     amounts now: ${shown.join(", ")}`);
  const { homeProjectId } = (await workspace()).discussions.find(({ id }) => id === discussionId)!;
  const file = join(profile.root, "projects", homeProjectId, "discussions", discussionId, "workspace", "studio", before.studio!.path, "index.html");
  console.log(`     in the file: ${readFileSync(file, "utf8").match(/\$\d+/g)?.join(", ")}, seen by the Studio: ${(await revision())?.studio?.digest !== before.studio!.digest}`);
  for (const step of (await workspace()).runs.findLast((one) => one.discussionId === discussionId)?.activity ?? []) console.log(`     step ${step.status} ${step.title.slice(0, 200)}`);
  check("only the amount with the comment changed", shown.join() === "$450,$300");
  check("no comment is left, and there is still one revision", (await workspace()).designComments.length === 0 && (await workspace()).designs.revisions.filter((revision) => revision.discussionId === discussionId).length === 1);
  await shoot(`${who}-changed`);

  const threadId = `discussion-${newId()}`;
  await page.evaluate(([mainId, projectId, id]) => (globalThis as unknown as Global).octave.createDiscussion(id, projectId, "Checking amount", { mainId, question: "Which amount belongs to checking?" }), [discussionId, homeProjectId, threadId] as const);
  await clickAt(all.first());
  await studio().getByRole("textbox", { name: "Comment on element" }).waitFor();
  await clickAt(all.nth(1));
  await studio().getByText("2 targets", { exact: true }).waitFor();
  await studio().getByRole("textbox", { name: "Comment on element" }).fill("Keep the first selected amount unchanged. Change the second to $120. Edit in place. Keep the reply short.");
  await choose(studio(), "Send to", "Checking amount");
  await shoot(`${who}-thread`);
  const inMain = async () => { const { runs, entries } = await workspace(); return JSON.stringify([runs.filter((one) => one.discussionId === discussionId), entries.filter((one) => one.discussionId === discussionId)]); };
  const untouched = await inMain();
  const digest = (await revision())?.studio?.digest;
  const aside = await send(who, "a comment for a side thread", selection, () => rehearse(discussionId, make("$450", "$120")), () => inStudio(/^Send comment/).click());
  // Both agents can choose the same file name in their separate discussions.
  const deliveries = (await workspace()).entries.filter(entry => entry.discussionId === threadId && entry.role === "user" && entry.text.includes("Change the second to $120"));
  const body = deliveries[0]?.text ?? "";
  check("the side thread got it once, with the file and both elements", aside.run.discussionId === threadId && deliveries.length === 1 && body.includes(`./studio/${before.studio!.path}/index.html`) && body.includes("$450") && body.includes("$300"));
  check("Main got nothing, and stays on screen", (await inMain()) === untouched && (await button("Main").getAttribute("aria-pressed")) === "true");
  await until("the page from the side thread", async () => (await revision())?.studio?.digest !== digest, 15_000).catch(() => {});
  await wait(500);
  const files = readdirSync(join(file, "../../.."), { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith("index.html"));
  console.log(`     in the file: ${readFileSync(file, "utf8").match(/\$\d+/g)?.join(", ")}, seen by the Studio: ${(await revision())?.studio?.digest !== digest}, pages: ${files.join(", ")}`);
  for (const step of (await workspace()).runs.findLast((one) => one.discussionId === threadId)?.activity ?? []) console.log(`     step ${step.status} ${step.title.slice(0, 200)}`);
  const last = (await all.allTextContents()).map((text) => text.trim());
  console.log(`     amounts now: ${last.join(", ")}`);
  check("the side thread changed only its amount in the shared mockup", last.join() === "$450,$120");
}
/** Nobody mentions the tool or its words to the agent, except to drop a page. */
async function setAside(who: string, selection: AgentSelection) {
  const { discussions } = await workspace();
  const { id: discussionId, homeProjectId } = discussions.find(({ isTitleProvisional }) => isTitleProvisional)!;
  for (const { path, html, title } of separatePages) {
    const folder = join(profile.root, "projects", homeProjectId, "discussions", discussionId, "workspace", "studio", path);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "index.html"), html);
    writeFileSync(join(folder, "design.json"), JSON.stringify({ title, ...(path !== separatePages[0]!.path && { parent: separatePages[0]!.path }) }));
  }
  const designs = async () => (await workspace()).designs;
  const aside = async () => (await designs()).revisions.filter((revision) => revision.discussionId === discussionId && revision.isSetAside).map(({ title }) => title).sort();
  const idOf = async (title: string) => (await designs()).revisions.find((revision) => revision.discussionId === discussionId && revision.title === title)!.id;
  const choose = async (title: string, isAside: boolean) => page.evaluate(([id, value]) => (globalThis as unknown as Global).octave.designs.setAside(id, value), [await idOf(title), isAside] as const);
  /** The rehearsal does what is expected of the agent. */
  const turn = async (purpose: string, text: string, expected: string[], rehearsed: () => Promise<unknown> = async () => {}) => {
    await message().fill(text);
    const { run } = await send(who, purpose, selection);
    if (values.rehearse) await rehearsed();
    const now = await aside();
    for (const step of run.activity ?? []) console.log(`     step ${step.status} ${step.title.slice(0, 160)}`);
    check(`${purpose}: set aside is [${expected.join(", ")}], got [${now.join(", ")}]`, now.join() === expected.join());
    await shoot(`${who}-aside-${purpose.replaceAll(" ", "-")}`);
  };
  await turn("a start", "Three start pages are in the Studio already. Only say hello, and make nothing.", []);
  const [a, b, c] = separatePages.map(({ title }) => title) as [string, string, string];
  await page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();
  await turn("still comparing", "I like the picture in B, but I cannot decide between the three yet. Which one suits a small phone best? Answer in one sentence and change no files.", []);
  await turn("keep B and drop A", "Keep B and drop A. Change no files. One short sentence.", [a], () => choose(a, true));
  await choose(a, false);
  await turn("refine B", "Let's go on with B. Make its heading a little larger, in place. One short sentence.", [c], () => choose(c, true));
  await turn("A is out", "I looked at A again, and it is out after all. Change no files. One short sentence.", [c, a].sort(), () => choose(a, true));
  await turn("C is back", "Hm, I want to consider C again. Change no files. One short sentence.", [a], () => choose(c, false));
  const { revisions, approvals } = await designs();
  check(`three designs and no approval, got ${revisions.filter((revision) => revision.discussionId === discussionId).map(({ title }) => title).join(", ")}`, revisions.filter((revision) => revision.discussionId === discussionId).length === 3 && approvals.every((approval) => approval.discussionId !== discussionId));
  check(`${b} is still there`, revisions.some(({ title }) => title === b));
}
/** The request says nothing about files or fields, so whatever the map and the review show comes from the instructions. */
async function feature(who: string, selection: AgentSelection) {
  const folderOf = async (discussionId: string) => {
    const { homeProjectId } = (await workspace()).discussions.find(({ id }) => id === discussionId)!;
    return join(profile.root, "projects", homeProjectId, "discussions", discussionId, "workspace", "studio");
  };
  const own = async (discussionId: string) => {
    const { designs } = await workspace();
    return { revisions: designs.revisions.filter((revision) => revision.discussionId === discussionId), planned: designs.maps?.[discussionId]?.planned ?? [] };
  };
  await message().fill("Design how someone books a table in a small app for restaurants: a list of free tables, a form for the booking, and a confirmation. If the table is taken in the meantime, the form leads to a screen with other times. Only plan that last screen, without a page for now. Keep every page tiny and plain, and the reply short.");
  const { run: { discussionId } } = await send(who, "a feature", selection, async (id) => {
    if (values.rehearse) writeMap(await folderOf(id), firstPages, plannedScreens);
  });
  const first = await own(discussionId);
  for (const { studio: files, title, about, flows } of first.revisions) console.log(`     ${files?.path} "${title}"`, JSON.stringify({ screen: about?.screen, purpose: about?.purpose, flows }));
  for (const { studio: files, flows } of first.revisions) if (!flows) console.log(`     ${files?.path} has no flow that Octave can read:`, readFileSync(join(await folderOf(discussionId), files!.path, "design.json"), "utf8").slice(0, 1500));
  check("each of them is in a flow", first.revisions.every(({ flows }) => flows));
  console.log("     planned", JSON.stringify(first.planned));
  check(`three screens or more, each with its name and purpose, got ${first.revisions.length}`, first.revisions.length >= 3 && first.revisions.every(({ about }) => about?.screen && about.purpose));
  check("the screen without a page is planned, and says where it branches off", first.planned.length > 0 && first.planned.every(({ purpose }) => purpose) && first.planned.some(({ flows }) => flows.some(({ after, via }) => after && via)));
  await page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();
  await mapDrawn({ page });
  await shoot(`${who}-map-1`);
  const pages = first.revisions.map(({ id, studio: files }) => ({ revisionId: id, digest: files!.digest }));
  await page.evaluate((seen) => (globalThis as unknown as Global).octave.designs.review(seen), pages);

  await message().fill("Two changes, both in place: the list of tables shows the number of seats at each table, and the booking form asks for the number of guests. I am not sure whether guests may bring a dog, so ask me about it at the right screen. Short reply.");
  await send(who, "changes on two screens", selection, async () => {
    if (values.rehearse) writeMap(await folderOf(discussionId), changedPages, plannedScreens);
  });
  const { revisions } = await own(discussionId);
  const seen = new Set(pages.map(({ revisionId, digest }) => `${revisionId} ${digest}`));
  const changed = revisions.filter(({ id, studio: files }) => !seen.has(`${id} ${files!.digest}`));
  for (const { studio: files, named, about } of changed) console.log(`     changed ${files?.path}`, JSON.stringify({ named, question: about?.review?.question }));
  check(`at least two screens changed, and each says why, got ${changed.length}`, changed.length >= 2 && changed.every(({ named, about }) => named?.some(({ reason, changes }) => reason && changes.length > 0) || about?.review?.tradeoff));
  check("the question stands at a screen, with options", revisions.some(({ about }) => (about?.review?.question?.options.length ?? 0) >= 2));
  await until("the new pictures", async () => (await inStudio(/^Show me what changed/).count()) > 0, 15_000);
  await mapDrawn({ page });
  await shoot(`${who}-map-2`);
  await inStudio(/^Show me what changed/).click();
  await wait(2500);
  await shoot(`${who}-map-3-review`);
  console.log("     the review says\n" + (await studio().locator(".review-panel").innerText()).replace(/^/gm, "       | "));
  const labels = changed.flatMap(({ named }) => named?.flatMap(({ changes }) => changes.map(({ part }) => part)) ?? []);
  const htmls = (await Promise.all(changed.map(({ id }) => page.evaluate((revision) => (globalThis as unknown as Global).octave.designs.get(revision), id)))).map((result) => (result.status === "loaded" ? result.design.html : "")).join();
  console.log(`     parts ${labels.map((part) => `${part}: ${htmls.includes(`data-label="${part}"`)}`).join(", ")}`);

  // The answer goes out from the expanded Studio, and the message that someone started stays where it is.
  const asking = changed.concat(revisions).find(({ about }) => about?.review?.question)?.about?.review?.question;
  if (!asking) return;
  await inStudio("Close Design Studio").click();
  await message().fill("An unfinished thought");
  await page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();
  const review = studio().getByRole("region", { name: "Review", exact: true });
  await review.getByText(asking.text, { exact: true }).last().waitFor();
  await inStudio("Expand Studio").click();
  const option = asking.options.at(-1)!;
  await review.locator(".review-options button").filter({ hasText: option }).last().click();
  await shoot(`${who}-map-4-answered`);
  await send(who, "an answer from the expanded Studio", selection, async () => {
    if (values.rehearse) return;
    await inStudio("Conversation").locator(".working").waitFor({ timeout: 8000 });
  }, () => studio().locator(".map-header").getByRole("button", { name: /^Send \d/ }).click());
  const answered = await lastRequest(discussionId);
  check(`the answer went out without the unfinished message: ${JSON.stringify(answered.slice(0, 300))}`, answered.includes(option) && !answered.includes("unfinished"));
  console.log("     conversation button:", await inStudio("Conversation").getAttribute("title"));
  await inStudio("Conversation").click();
  check("the unfinished message is still there", (await message().inputValue()) === "An unfinished thought");
  await shoot(`${who}-map-5-back`);
}
/** Each of the two requests has a discussion of its own, so the second answer owes nothing to the first. */
async function walkthrough(who: string, selection: AgentSelection) {
  const ask = async (purpose: string, text: string, rehearsed: typeof conflictFlow) => {
    await message().fill(text);
    const { run: { discussionId } } = await send(who, purpose, selection, async (id) => {
      if (!values.rehearse) return;
      const { homeProjectId } = (await workspace()).discussions.find((discussion) => discussion.id === id)!;
      writeMap(join(profile.root, "projects", homeProjectId, "discussions", id, "workspace", "studio"), rehearsed);
    });
    const { designs } = await workspace();
    const { screens, proposals } = designFlows(designs, discussionId);
    const planned = designs.maps?.[discussionId]?.planned ?? [];
    for (const { root: { studio: files, about }, isContext, steps } of screens) console.log(`     ${files?.path} ${isContext ? "context" : "DESIGN"}`, JSON.stringify({ screen: about?.screen, review: about?.review, steps: steps.map(({ name, order, action }) => [name, order, action]) }));
    console.log("     planned", JSON.stringify(planned));
    const htmls = await Promise.all(screens.map(({ current }) => page.evaluate((id) => (globalThis as unknown as Global).octave.designs.get(id), current.id)));
    const links = htmls.flatMap((result) => (result.status === "loaded" ? [...result.design.html.matchAll(/data-goes-to="([^"]+)"/g)].map(([, to]) => to!.split("/")[0]!) : []));
    const folders = new Set([...screens.flatMap(({ options }) => options.map(({ studio: files }) => files!.path.split("/")[0]!)), ...planned.map(({ id }) => id)]);
    console.log(`     actions lead to ${links.join(", ")}`);
    check(`${purpose}: every step is there, got ${screens.length}`, screens.length >= 3 && new Set(screens.flatMap(({ steps }) => steps.map(({ name }) => name))).size === 1);
    check(`${purpose}: the actions lead to screens that exist`, links.length > 0 && links.every((to) => folders.has(to)));
    if (!(await studio().count())) await page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();
    await mapDrawn({ page });
    await shoot(`${who}-${purpose.replaceAll(" ", "-")}`);
    return { screens, proposals };
  };
  const steps = "A reader borrows a book in a small library app: the page of the book, the basket, the pickup time, and the receipt.";
  const one = await ask("one change in a flow", `${steps} All of that exists already. I want the page of the book to say how many copies are left. Show me the whole flow, so that I can picture where this sits. Keep every page tiny and plain, and the reply short.`, conflictFlow);
  check(`one design, and the rest is context, got ${one.proposals.length} of ${one.screens.length}`, one.proposals.length === 1);
  // A question opens the review by itself, and its only stop is also the last one.
  check("the review has one screen", (await inStudio("Show me what changed · 1 screen").count()) + (await inStudio("Finish review").count()) === 1);

  await button("New discussion").first().click();
  await button("Create discussion").click();
  await button("Create discussion").waitFor({ state: "hidden" });
  if (!values.rehearse) await chooseAgent(page, "Model for this discussion", selection);
  const none = await ask("a flow as it is", `${steps} All of that exists already and nothing should change. I only want to picture the whole flow from beginning to end. Keep every page tiny and plain, and the reply short.`, conflictFlow.map((each) => ({ ...each, design: { ...each.design, role: "context" } })));
  check(`no design at all, got ${none.proposals.length} of ${none.screens.length}`, none.proposals.length === 0);
  check("nothing to review", (await inStudio("Nothing new").count()) === 1);
}
/** The page goes along once, and the change arrives as a file. */
async function pastedPage(who: string, selection: AgentSelection) {
  await page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();
  await inStudio("Paste HTML").click();
  await studio().getByRole("textbox", { name: "HTML" }).fill("<!doctype html><html><head><title>Run list</title></head><body><h1>Run list</h1><ul><li>Nightly check, failed</li></ul></body></html>");
  await inStudio("Open preview").click();
  await studio().frameLocator("iframe").getByRole("heading", { name: "Run list" }).waitFor({ timeout: 8000 });
  await message().fill("Change the mockup: add the duration, 4 minutes, to the run. Keep the reply short.");
  const { run: { discussionId } } = await send(who, "a change to a pasted page", selection);
  const first = await lastRequest(discussionId);
  check("the page went along", readSelectedDesign(first)?.design.title === "Run list" && fencedHtml(first).length === 1);
  const { homeProjectId } = (await workspace()).discussions.find(({ id }) => id === discussionId)!;
  const folder = join(profile.root, "projects", homeProjectId, "discussions", discussionId, "workspace", "studio");
  console.log(`     files: ${existsSync(folder) ? readdirSync(folder, { recursive: true }).join(", ") : "none"}`);
  const made = async () => (await workspace()).designs.revisions.filter((revision) => revision.discussionId === discussionId && revision.studio);
  await until("the changed page", async () => (await made()).length > 0, 15_000).catch(() => {});
  check(`the change arrived as a file, got ${(await made()).length}`, (await made()).length > 0);
  await message().fill("Which check is in the selected mockup? Answer with its name only.");
  await send(who, "a question about it", selection);
  const second = await lastRequest(discussionId);
  check("the page did not go twice", readSelectedDesign(second)?.design.title === "Run list" && fencedHtml(second).length === 0);
  const answer = (await workspace()).entries.findLast((entry) => entry.discussionId === discussionId && entry.role === "agent")!.text;
  check("the agent still knows it", values.rehearse || /nightly check/i.test(answer));
}
/** The layer for comments covers the page, so the click goes to a place and not to the element. */
async function clickAt(element: ReturnType<Page["locator"]>) {
  const { x, y, width, height } = (await element.boundingBox())!;
  await page.mouse.click(x + width / 2, y + height / 2);
}

try {
  if (values.save) mkdirSync(values.save, { recursive: true });
  if (ledger) console.log("before", ledger.today());
  ({ path: build } = await acquireBuild());
  for (const [who, selection] of chosen) {
    await open();
    await run(who, selection);
    await app!.close().catch(() => {});
  }
  for (let i = 0; i < 10 && [...seen].some(isAlive); i++) await wait(500);
  const left = [...seen].filter(isAlive);
  if (left.length > 0) console.log(spawnSync("ps", ["-o", "pid,ppid,etime,command", "-p", left.join()], { encoding: "utf8" }).stdout.slice(0, 1500));
  check(`none of ${seen.size} processes is left`, left.length === 0);
} finally {
  await app?.close().catch(() => {});
  const file = join(profile.root, "data", "octave.db");
  if (ledger && existsSync(file)) {
    const database = new DatabaseSync(file, { readOnly: true });
    const found = database.prepare("SELECT backend_id AS backendId, provider_session_id AS id FROM agent_sessions WHERE provider_session_id IS NOT NULL").all() as { backendId: BackendId; id: string }[];
    database.close();
    for (const { backendId, id } of found) await forget(backendId, root, id);
  }
  if (ledger) console.log("after", ledger.today());
  ledger?.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

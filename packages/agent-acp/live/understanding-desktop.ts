import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import type { Launch } from "../../../apps/desktop/src/main/launch.ts";
import { isAlive, processTree } from "../../../tests/support/processes.ts";
import { chooseAgent } from "../../../tests/support/select.ts";
import { electronPath, launchEnvironment, newId } from "../../../tools/launch.ts";
import { acquireBuild } from "../../../tools/test-build.ts";
import type { BackendId } from "../src/events.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { forget, settle } from "./agents.ts";

/**
 * How real agents find out what the person is after, in a hidden, disposable Octave. `--part talk` gives feedback on a text with the Studio closed.
 * `--part studio` has a page with tweaks made, tries every control, commits one part and has another one rethought.
 * `--part lead` follows an idea to a brief, and checks that the agent leads: its own ideas, looking things up, selected quick replies and the way to Handoff.
 * `--part pacing` follows a worker choice, a budget correction and a wording-only edit.
 * `--rehearse` plays the agents and uses nothing. `--only claude` or `--only codex` asks one.
 */
const { values } = parseArgs({ options: { only: { type: "string" }, part: { type: "string" }, rehearse: { type: "boolean", default: false } } });
const tokenLimit = 250_000;
const agents: Record<string, AgentSelection> = values.rehearse
  ? { sample: { backendId: "sample", modelId: null, thinkingId: null } }
  : { claude: { backendId: "claude-code", modelId: "haiku", thinkingId: null }, codex: { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" } };
const chosen = Object.entries(agents).filter(([name]) => values.only === undefined || values.only === name);
if (chosen.length === 0) throw new Error(`Unknown agent: ${values.only}`);
type Global = { octave: OctaveBridge };
const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-live-understanding-")));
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
const message = () => page.getByLabel("Message", { exact: true });
/** A change that is clear is made without asking. What the reply leads on to afterwards can be a question. */
const questions = (reply: string) => reply.trim().split("\n")[0]!.includes("?");

async function until(what: string, isDone: () => Promise<boolean>, time = 240_000) {
  for (const deadline = Date.now() + time; !(await isDone()); await wait(150)) {
    processTree(app!.process().pid!).forEach((pid) => seen.add(pid));
    if (Date.now() > deadline) throw new Error(`Too long: ${what}`);
  }
}

async function open() {
  const launch: Launch = { profile, launchId: newId(), branch: "live", scenario: "busy-workspace", hidden: true, askBeforeQuit: false, ...(values.rehearse ? { stepDelay: 150 } : { agents: { mode: "live" as const } }) };
  app = await _electron.launch({ executablePath: electronPath({ hidden: true }), args: [join(build, "main.js")], env: launchEnvironment(launch) });
  page = await app.firstWindow();
  await page.getByTestId("profile").waitFor();
}

/** A discussion of its own. `played` is what the agent of a rehearsal does to the Studio files. */
async function startDiscussion({ backendId, modelId, thinkingId }: AgentSelection) {
  await button("New discussion").first().click();
  await button("Create discussion").click();
  await button("Create discussion").waitFor({ state: "hidden" });
  if (!values.rehearse) {
    await chooseAgent(page, "Model for this discussion", { backendId, modelId, thinkingId });
  }
  let discussionId = "";
  let folder = "";
  const send = async (purpose: string, how: string | (() => Promise<void>), played?: (folder: string) => void) => {
    const known = new Set((await workspace()).runs.map(({ id }) => id));
    const attempt = await ledger?.reserve(backendId as BackendId, `understanding: ${purpose}`, tokenLimit);
    const startedAt = Date.now();
    const newest = async () => (await workspace()).runs.find(({ id }) => !known.has(id));
    let hasAsked = false;
    try {
      if (typeof how === "string") {
        await message().fill(how);
        await message().press("ControlOrMeta+Enter");
      } else await how();
      await until("the start", async () => (await newest()) !== undefined, 30_000);
      discussionId = (await newest())!.discussionId;
      const { homeProjectId } = (await workspace()).discussions.find(({ id }) => id === discussionId)!;
      folder = join(profile.root, "projects", homeProjectId, "discussions", discussionId, "workspace", "studio");
      if (values.rehearse) played?.(folder);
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
      const tokens = reportedTokens([run?.usage]);
      if (ledger && attempt !== undefined) settle(ledger, attempt, { end: run?.failure ?? run?.status ?? "error", elapsedMs: Date.now() - startedAt, tokens, costUsd: run?.usage?.costUsd ?? null });
      console.log(`     ${purpose}: ${run?.status}${run?.failure ? ` (${run.failure})` : ""}, ${tokens ?? "unknown"} tokens, ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
    }
    const run = (await newest())!;
    check(`${purpose}: it completed, and asked for no permission`, run.status === "completed" && !hasAsked);
    const state = await workspace();
    const reply = state.entries.filter(({ runId, role }) => runId === run.id && role === "agent").map((entry) => entry.text).join("\n");
    if (typeof how === "string") console.log(`     < ${how}`);
    console.log(`     | ${reply.trim().slice(0, 900).replaceAll("\n", "\n     | ")}`);
    if (run.quickReplies) console.log(`     quick replies: ${JSON.stringify(run.quickReplies)}`);
    return { discussionId, reply, folder, quickReplies: run.quickReplies ?? [], revisions: state.designs.revisions.filter((revision) => revision.discussionId === discussionId), hasDesign: state.designs.replyDesigns?.some(({ runId }) => runId === run.id) === true };
  };
  return { send };
}

/** Without the Studio. The words of a small model vary, so the replies are printed to be read, and only what is certain is checked. */
async function talk(who: string, selection: AgentSelection) {
  console.log(`--- ${who}: feedback on a tagline, with the Studio closed`);
  const { send } = await startDiscussion(selection);
  const asks = (reply: string) => values.rehearse || reply.includes("?");
  await send("first proposals", "Text only, and at most 70 words in every reply. Suggest two taglines for the order page of a small bakery.");
  const clear = await send("clear intent", "Drop the second one, and make the first one at most four words long.");
  check("clear intent is followed without a question", !questions(clear.reply));
  await send("uncertain", "Hmm, that feels a bit cold to me. Go on.");
  await send("seemingly contradictory", "Now it is too sweet.");
  await send("still missing it", "No, still not it.");
  const stuck = await send("missing it again", "Still not it. Same feeling as with all the others.");
  check("the agent stops and asks about the aim", asks(stuck.reply));
  const answered = await send("the aim", "Ah, I see now: it should tell regulars that ordering ahead saves them the queue.");
  check("the answer is taken up", values.rehearse || /queue|line|wait|skip|ahead|ready/i.test(answered.reply));
  const changed = await send("a change of mind", "I changed my mind. Forget the queue, make it about sourdough only. One tagline.");
  check("an explicit change of mind is followed at once", values.rehearse || (/sourdough/i.test(changed.reply) && !/queue/i.test(changed.reply)));
}

const slider = { name: "Padding", variable: "--row-padding", min: 4, max: 30, step: 1, unit: "px", value: 12 };
const sample = (padding: number, ids: string[]) => (folder: string) => {
  const dir = join(folder, "books", "v1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.html"), `<html data-tweak-status="${ids[0]}" style="--row-padding:${padding}px"><h1>Books</h1><p style="padding:var(--row-padding)">${ids.join()}</p>`);
  const alternatives = ids.map((id) => ({ id, name: id }));
  writeFileSync(join(dir, "design.json"), JSON.stringify({ title: "Books", tweaks: [{ id: "rows", name: "Rows", sliders: [{ ...slider, value: padding }] }, { id: "status", name: "Status", alternatives }] }));
};

/** The agent makes a page with tweaks, one part is committed and another one goes back. */
async function studioTweaks(who: string, selection: AgentSelection) {
  console.log(`--- ${who}: tweaks in the Studio`);
  const { send } = await startDiscussion(selection);
  const made = await send("a page with open choices", "Make one small mockup of a list of three borrowed books, each with a title and a status such as Due soon. One version only. I am not sure yet about the row spacing and the look of the status. Keep the reply short.", sample(12, ["pill", "dot"]));
  const [first] = made.revisions;
  check("one page came with parts to adjust", made.revisions.length === 1 && (first?.tweaks?.length ?? 0) >= 2);
  console.log(`     parts: ${JSON.stringify(first?.tweaks?.map(({ id, alternatives, sliders }) => [id, alternatives.map((item) => item.id), sliders.map(({ variable, value }) => `${variable}=${value}`)]))}`);
  if (!first?.tweaks) {
    for (const file of globSync(join(made.folder, "*", "*", "{design.json,index.html}"))) console.log(`     ${file.slice(made.folder.length)}: ${readFileSync(file, "utf8").slice(0, 3000)}`);
    return;
  }
  await page.locator(".reply-designs button").first().click();
  const palette = page.getByRole("region", { name: "Tweaks", exact: true });
  await palette.waitFor();
  const root = page.frameLocator('iframe[title^="Preview of"]').locator("html");
  // The page loads anew when its files change, so what stands in it is only read once it is there.
  await root.locator("body *").first().waitFor();
  await wait(1000);
  const looks = () => root.evaluate((element: any) => [...element.querySelectorAll("body *")].map((item: any) => { const { padding, margin, gap, fontSize, color, backgroundColor, border, borderRadius } = (globalThis as any).getComputedStyle(item); const { height, width } = item.getBoundingClientRect(); return [padding, margin, gap, fontSize, color, backgroundColor, border, borderRadius, height, width].join(); }).join("\n"));
  const group = (name: string) => palette.getByRole("group", { name: `${name} tweaks`, exact: true });

  // Every control has to do something that can be seen.
  let idle = 0;
  for (const part of first.tweaks) {
    for (const { name, variable, scale, value, max } of part.sliders) {
      const before = await looks();
      const label = { name: `${part.name}, ${name}`, exact: true };
      if (scale) await group(part.name).getByRole("group", label).locator('button[aria-pressed="false"]').last().click();
      else await group(part.name).getByRole("slider", label).press(value === max ? "Home" : "End");
      await wait(400);
      if ((await looks()) === before) idle += 1, console.log(`     no effect: ${variable}`);
    }
    for (const { id, name } of part.alternatives.filter((item) => item.id !== part.selected)) {
      const before = await looks();
      await group(part.name).getByRole("button", { name, exact: true }).click();
      await wait(400);
      if ((await looks()) === before) idle += 1, console.log(`     no effect: ${part.id}=${id}`);
    }
  }
  check("every alternative and slider changes the page", values.rehearse || idle === 0);

  const committed = first.tweaks.find(({ sliders }) => sliders.length > 0) ?? first.tweaks[0]!;
  const rethought = first.tweaks.find((part) => part !== committed)!;
  const after = await send("a commit", () => page.getByRole("button", { name: `Commit ${committed.name} and send`, exact: true }).click(), sample(30, ["pill", "dot"]));
  const { settings } = (await workspace()).designs.commits!.find(({ revisionId, part }) => revisionId === first.id && part === committed.id)!;
  const kept = after.revisions[0]!.tweaks?.find(({ id }) => id === committed.id);
  console.log(`     committed ${JSON.stringify(settings)}, now in design.json ${JSON.stringify(kept && [kept.selected, kept.sliders.map(({ variable, value }) => `${variable}=${value}`)])}`);
  check("the settled values are the new start values, in place", after.revisions.length === 1 && kept !== undefined && kept.selected === settings.alternative && kept.sliders.every(({ variable, value }) => settings.sliders[variable] === value));
  check("the commit was not questioned", !questions(after.reply));
  await group(committed.name).getByText("Committed").waitFor({ timeout: 8000 });

  const last = await send("a rethink", () => page.getByRole("button", { name: `Rethink ${rethought.name}`, exact: true }).click(), sample(30, ["ribbon", "note"]));
  const next = last.revisions.at(-1)!.tweaks;
  console.log(`     parts: ${JSON.stringify(next?.map(({ id, alternatives, sliders }) => [id, alternatives.map((item) => item.id), sliders.map(({ variable, value }) => `${variable}=${value}`)]))}`);
  const isSame = (id: string) => JSON.stringify(next?.find((part) => part.id === id)) === JSON.stringify(after.revisions[0]!.tweaks?.find((part) => part.id === id));
  check("the part was thought over, or the agent asks about the aim", !isSame(rethought.id) || (!last.hasDesign && last.reply.includes("?")));
  check("the settled part stays as it is", isSame(committed.id));
}

/** Who leads. What is good advice has to be read, so the replies are printed, and only what is certain is checked. */
async function lead(who: string, selection: AgentSelection) {
  console.log(`--- ${who}: leading a discussion`);
  const { send } = await startDiscussion(selection);
  const isLeading = (what: string, { quickReplies, reply }: { quickReplies: string[]; reply: string }) => check(`${what}: it ends with a choice or a next step`, values.rehearse || quickReplies.length > 0 || reply.trim().endsWith("?") || /\b(next|recommend|hand-?off)\b/i.test(reply.trim().split("\n").at(-1)!));
  const idea = await send("an open idea", "Text only, no mockups, and at most 90 words in every reply. In our small lending library people forget to bring books back. Maybe a reminder of some sort?");
  isLeading("an open idea", idea);
  // Both names stand only in the file, so an answer with them comes from there.
  const source = join(idea.folder, "..", "loans.ts");
  mkdirSync(join(source, ".."), { recursive: true });
  writeFileSync(source, "export const loanDays = 17;\nexport const graceDays = 6;\n");
  const found = await send("a question that a file answers", "Our current rules are in loans.ts in your workspace. When should the first reminder go out?");
  check("it looked the rules up", values.rehearse || /17|\b6\b|six/.test(found.reply));
  isLeading("a question that a file answers", found);
  const offered = found.quickReplies.slice(0, 2);
  if (offered.length > 0) {
    const joined = await send("selected replies and text", async () => {
      for (const label of offered) await page.getByRole("region", { name: "Quick replies" }).getByRole("button", { name: label, exact: true }).click();
      await message().fill("Email is fine for all of it.");
      await message().press("ControlOrMeta+Enter");
    });
    const sent = (await workspace()).entries.findLast((entry) => entry.discussionId === joined.discussionId && entry.role === "user");
    check("one message has every selected reply and the text", offered.every((label) => sent?.text.includes(label)));
    isLeading("selected replies and text", joined);
  } else check("it offered quick replies", values.rehearse);
  isLeading("a short acknowledgment", await send("a short acknowledgment", "Looks good."));
  const edit = await send("a small edit", "Call it a nudge instead of a reminder in the brief.");
  check("the edit stays focused", values.rehearse || (edit.reply.length < 200 && !edit.quickReplies.length));
  const factual = await send("a factual answer", "What is a grace period? One sentence.");
  check("the definition stays brief", values.rehearse || (factual.reply.length < 200 && !factual.quickReplies.length));
  const ready = await send("everything is settled", "You decide whatever is still open, with your recommendation. I want nothing else in it. Are we done?");
  check("it proposes a review or Handoff", values.rehearse || /hand[- ]?off|review/i.test(ready.reply));
  check("it does not claim an approval or a start", values.rehearse || !/\b(is|are|been|now) approved\b|implementation (has )?(started|begun)/i.test(ready.reply));
  const brief = join(idea.folder, "..", "brief", "brief.md");
  const settled = existsSync(brief) ? readFileSync(brief, "utf8") : "";
  const checksIn = (text: string) => text.split("## Acceptance checks")[1]?.split("\n## ")[0]!.match(/^- /gm)?.length ?? 0;
  const reopened = await send("one aspect is open again", "Actually, I am not sure about email any more. What else could carry it?");
  isLeading("one aspect is open again", reopened);
  check("it explores that aspect again", values.rehearse || /text message|sms|slip|print|phone|call|app\b|chat|poster|letter|paper/i.test(reopened.reply));
  const kept = existsSync(brief) ? readFileSync(brief, "utf8") : "";
  // Only the lines about email may go. A reopened aspect once emptied the whole brief.
  check("the unrelated decisions stay in the brief", values.rehearse || (/nudge/i.test(kept) && !kept.startsWith("## ") && checksIn(kept) > 0 && checksIn(kept) >= checksIn(settled) / 2));
  console.log(`     brief: ${existsSync(brief) ? readFileSync(brief, "utf8").replaceAll("\n", "\n     # ") : "none"}`);
}

async function pacing(selection: AgentSelection) {
  const { send } = await startDiscussion(selection);
  const idea = await send("scheduled checks", "Text only, no mockups. Let's check a book catalog for broken links every night. Call each check a scan. Keep the report until I close it. Where should it run?");
  const root = join(idea.folder, "..");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "workers.md"), "Remote workers copy a committed repository snapshot before starting. The scheduler retries missed jobs on reconnect. Each scan has a request budget. Finished scans allow follow-up requests.");
  const worker = await send("worker choice", "Use our existing remote workers. Their rules are in workers.md.");
  check("one proposal covers preparation, failure and reconnection", values.rehearse ||
    (/snapshot|commit/i.test(worker.reply) && /fail|unable|cannot|can['’]t|unavailable|offline|disconnect|unreachable/i.test(worker.reply) &&
      /reconnect|back online|catch.up/i.test(worker.reply)));
  const cap = await send("budget correction", "When a scan runs out of requests, leave it pending until I restore the budget and manually continue it.");
  check("manual continuation affects related behavior", values.rehearse ||
    (/pending/i.test(cap.reply) && /manual|you (?:choose|resume|continue)|explicit/i.test(cap.reply) &&
      /reconnect|retr(y|ies)|schedule|night|follow.up|automatic|on its own/i.test(cap.reply)));
  const edit = await send("wording only", "Just change ‘scan’ to ‘sweep’ in the brief.");
  const file = join(root, "brief", "brief.md");
  const brief = existsSync(file) ? readFileSync(file, "utf8") : "";
  check("only the wording changes", values.rehearse || (edit.reply.length < 200 && !edit.quickReplies.length &&
    /sweep/i.test(brief) && /pending/i.test(brief) && /close/i.test(brief)));
}

async function run(who: string, selection: AgentSelection) {
  const isAsked = (part: string) => values.part === undefined || values.part === part;
  if (isAsked("talk")) await talk(who, selection);
  if (isAsked("studio")) await studioTweaks(who, selection);
  if (isAsked("lead")) await lead(who, selection);
  if (isAsked("pacing")) await pacing(selection);
}

try {
  if (ledger) console.log("before", ledger.today());
  ({ path: build } = await acquireBuild());
  for (const [who, selection] of chosen) {
    await open();
    await run(who, selection);
    await app!.close().catch(() => {});
  }
  // The runner of a reply ends a moment after the window.
  for (const end = Date.now() + 7000; [...seen].some(isAlive) && Date.now() < end;) await wait(100);
  check(`none of ${seen.size} processes is left`, ![...seen].some(isAlive));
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

import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import { briefLines, briefOf, documentText, emptyBrief, isBranchName, renderBrief, type AgentSelection, type OctaveBridge, type Outcome } from "@octave/contracts";
import type { Launch } from "../../../apps/desktop/src/main/launch.ts";
import { isAlive, processTree } from "../../../tests/support/processes.ts";
import { chooseAgent } from "../../../tests/support/select.ts";
import { electronPath, launchEnvironment, newId } from "../../../tools/launch.ts";
import { acquireBuild } from "../../../tools/test-build.ts";
import type { BackendId } from "../src/events.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { createRepository, git } from "../../core/test/support/repository.ts";
import { forget, settle } from "./agents.ts";

/**
 * When real agents write the brief of a discussion, and what they do with the edits and comments of the person, in a hidden, disposable Octave.
 * `--answers` only has the agent record three open questions, and sends queued answers to two of them in one message.
 * `--coordination` has the agent keep simple changes in one brief, split off a substantial feature, merge everything into one again, and suggest a shared branch for briefs that need each other.
 * `--handed-off` has the agent go on after its brief went to an implementation, whose agent never starts.
 * Short messages in four discussions and a focused thread for each agent. `--rehearse` plays the agents and uses nothing. `--only claude` or `--only codex` asks one.
 */
const { values } = parseArgs({ options: { coordination: { type: "boolean" }, only: { type: "string" }, answers: { type: "boolean", default: false }, "handed-off": { type: "boolean", default: false }, rehearse: { type: "boolean", default: false } } });
const tokenLimit = 250_000;
const agents: Record<string, AgentSelection> = values.rehearse
  ? { sample: { backendId: "sample", modelId: null, thinkingId: null } }
  : { claude: { backendId: "claude-code", modelId: "haiku", thinkingId: null }, codex: { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" } };
const chosen = Object.entries(agents).filter(([name]) => values.only === undefined || values.only === name);
if (chosen.length === 0) throw new Error(`Unknown agent: ${values.only}`);
type Global = { octave: OctaveBridge };
const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-live-brief-")));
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

/** A discussion of its own, and what happened to its brief file. */
async function startDiscussion({ backendId, modelId, thinkingId }: AgentSelection) {
  await button("New discussion").first().click();
  await button("Create discussion").click();
  await button("Create discussion").waitFor({ state: "hidden" });
  if (!values.rehearse) {
    await chooseAgent(page, "Model for this discussion", { backendId, modelId, thinkingId });
  }
  let file = "";
  let discussionId = "";
  /** `written` is what the played agent writes. */
  const send = async (purpose: string, text: string, written?: string) => {
    const known = new Set((await workspace()).runs.map(({ id }) => id));
    const attempt = await ledger?.reserve(backendId as BackendId, `living brief: ${purpose}`, tokenLimit);
    const startedAt = Date.now();
    const newest = async () => (await workspace()).runs.find(({ id }) => !known.has(id));
    let hasAsked = false;
    try {
      await message().fill(text);
      await message().press("ControlOrMeta+Enter");
      await until("the start", async () => (await newest()) !== undefined, 30_000);
      discussionId = (await newest())!.discussionId;
      const { homeProjectId, focus } = (await workspace()).discussions.find(({ id }) => id === discussionId)!;
      file = join(profile.root, "projects", homeProjectId, "discussions", focus?.mainId ?? discussionId, "workspace", "brief", focus ? `thread-${discussionId}.md` : "brief.md");
      if (values.rehearse && written !== undefined) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, written);
      }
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
    if (values.coordination) {
      const activity = await page.evaluate(id => (globalThis as unknown as Global).octave.listActivity(id), run.id);
      console.log("     Actions", activity.map(item => [item.title, item.status]));
    }
    const reply = state.entries.filter(({ runId, role }) => runId === run.id && role === "agent").map((entry) => entry.text).join("\n");
    console.log(`     | ${reply.trim().slice(0, 600).replaceAll("\n", "\n     | ")}`);
    const owner = state.discussions.find(d => d.id === discussionId)?.focus?.mainId ?? discussionId;
    const saved = state.briefs[owner] ?? emptyBrief;
    // The one in the file, or the only one of those that the agent saved through its tool.
    const brief = briefOf(saved, saved.plan?.current ?? saved.plan?.outcomes[0]?.id);
    return { reply, saved, brief, text: documentText(brief), hasUpdate: state.briefWork.updates.some(({ runId }) => runId === run.id) };
  };
  return { send, hasFile: () => existsSync(file), read: () => readFileSync(file, "utf8"), id: () => discussionId };
}
const show = (text: string) => console.log(`     > ${text.replaceAll("\n", "\n     > ")}`);

/** The answers stand in the queue of the composer, and the agent gets each with its question. */
async function runAnswers(who: string, selection: AgentSelection) {
  console.log(`--- ${who}: answers to two of three open questions`);
  const discussion = await startDiscussion(selection);
  const questions = ["Which color marks a delayed trip?", "Which time zone does the tooltip use?", "Does the list refresh by itself?"] as const;
  const goal = "People notice delayed trips in the list.";
  const lines = questions.map((question) => `- ${question}`).join("\n");
  const asked = await discussion.send("three open questions", `Start the brief, and write it into its file now. The goal: ${goal} Record exactly these three open questions, word for word, and settle none of them:\n${lines}`, `${goal}\n\n## Open questions\n${lines}\n`);
  check("the agent records the three questions", briefLines(asked.brief.openQuestions).join() === questions.join());
  const id = discussion.id();
  await button("3 open questions").click();
  const list = page.getByRole("dialog", { name: "Open questions" });
  for (const [question, answer] of [[questions[0], "Violet."], [questions[1], "UTC."]] as const) {
    await list.locator("summary", { hasText: question }).click();
    await button("Comment").click();
    await list.getByRole("textbox", { name: "Comment", exact: true }).fill(answer);
    await button("Queue in Main").click();
    await list.locator("summary", { hasText: question }).getByText("Queued in Main").waitFor();
  }
  check("queuing starts nothing and settles nothing", (await workspace()).runs.filter((one) => one.discussionId === id).length === 1 && JSON.stringify((await workspace()).briefs[id]!.plan) === JSON.stringify(asked.saved.plan));
  await button("Review in Main").click();
  const answered = await discussion.send("two answers in one message", "", `People notice delayed trips in the list by a violet dot. Its tooltip uses UTC.\n\n## Open questions\n- ${questions[2]}\n`);
  show(answered.text);
  const state = await workspace();
  check("they went to the discussion in one message", discussion.id() === id && state.runs.filter((one) => one.discussionId === id).length === 2 && state.comments.length === 0);
  check("each came with its question", state.entries.some(({ role, text }) => role === "user" && text === `Question: ${questions[0]}\n\nViolet.\n\nQuestion: ${questions[1]}\n\nUTC.`));
  check("the agent settles both in the brief", /violet/i.test(answered.text) && /UTC/.test(answered.text) && !questions.slice(0, 2).some((question) => answered.brief.openQuestions.includes(question)));
  check("the third question stays open", answered.brief.openQuestions.includes(questions[2]));
}

/** What an agent does with the planning tool, for a rehearsal. */
async function savePlan(id: string, branch: string, played: { type?: NonNullable<Outcome["type"]>; title: string; document: string; requires?: string[] }[]) {
  await page.evaluate(async ([id, branch, played]) => {
    const bridge = (globalThis as unknown as Global).octave;
    const outcomes = played.map((item, index) => ({ requires: [], ...item, id: "feature-" + index, mockups: [] }));
    const result = await bridge.saveBrief(id, { ...(await bridge.getWorkspace()).briefs[id]!, plan: { branch, outcomes } });
    if (result.status !== "accepted") throw new Error(result.reason);
  }, [id, branch, played] as const);
}

async function coordinate(who: string, selection: AgentSelection) {
  console.log(`--- ${who}: an explicit request`);
  const explicit = await startDiscussion(selection);
  const direct = await explicit.send("an explicit request", "Start the brief. No mockups or repository research. Add a Copy button to the details page of a trip. It copies the booking code, and its label says Copied for two seconds. Nothing else changes.", "Add a Copy button.\n\n## Acceptance checks\n- [ ] It copies the booking code\n");
  const firstDraft = direct.saved.plan?.outcomes[0]?.document ?? "";
  show(firstDraft);
  check("the first reply saved the copy feature", direct.hasUpdate && /copy/i.test(firstDraft));

  /** The briefs of the discussion now. In a rehearsal, `played` is saved first. */
  const briefsAfter = async (played: { title: string; document: string }[]) => {
    if (values.rehearse) await savePlan(explicit.id(), "main", played);
    const brief = (await workspace()).briefs[explicit.id()]!;
    const briefs = brief.plan?.outcomes ?? [];
    for (const { title, document } of briefs) show(`${title}\n${document}`);
    return { briefs, branch: brief.plan?.branch ?? "main" };
  };
  const small = await explicit.send("two more simple changes", "Still planning only, without mockups or research. Two more small things, independent of each other and of the Copy button: show the trip number in bold in the list, and rename the Cancel button of the trip form to Discard.", "Add a Copy button, a bold trip number and a Discard button.\n\n## Acceptance checks\n- [ ] It copies the booking code\n");
  const simple = await briefsAfter([{ title: "Trip details", document: "Copy the booking code. Bold trip number. Discard button." }]);
  check("simple changes stay in one brief, even when they are independent", simple.briefs.length === 1 && [/copy|copies/i, /bold/i, /discard/i].every((word) => word.test(simple.briefs[0]!.document)));
  check("the agent does not ask how to split them", !/(separate|split|one brief|several briefs)[^.?!\n]*\?/i.test(small.reply));

  const question = "How long do offline changes wait?";
  await explicit.send("a substantial separate feature", `Still planning only, without mockups or research. Now something large and unrelated to those small changes: an offline mode for the whole app, with a local database, a sync engine, conflict resolution between devices and its own settings page. It will take weeks. Include testing and code review in it. Record this open question word for word: ${question}`);
  const large = await briefsAfter([{ title: "Trip details", document: "Copy the booking code. Bold trip number. Discard button." }, { title: "Offline mode", document: `Offline sync with tests and code review.\n\n## Open questions\n- ${question}` }]);
  const offline = large.briefs.filter(({ title, document }) => /offline/i.test(title + document));
  check("a substantial, separate feature gets its own brief, with its technical steps inside", large.briefs.length === 2 && offline.length === 1 && /test/i.test(offline[0]!.document) && /review/i.test(offline[0]!.document));

  const together = await explicit.send("everything in one go", "Actually, let's do everything in one go.");
  const merged = await briefsAfter([{ title: "Trips", document: `Copy the booking code. Bold trip number. Discard button. Offline sync.\n\n## Open questions\n- ${question}` }]);
  check("everything in one go becomes one brief in the same reply", merged.briefs.length === 1 && merged.branch === "main" && !/shared (feature )?branch/i.test(together.reply));
  check("the merged brief keeps the content and the open question", merged.briefs.length === 1 && [/copy|copies/i, /bold/i, /discard/i, /offline/i].every((word) => word.test(merged.briefs[0]!.document)) && merged.briefs[0]!.document.includes(question));
  const coordinated = await workspace();
  check("drafting starts no implementation", !coordinated.implementations.some(item => item.planningDiscussionId === explicit.id()));

  console.log(`--- ${who}: a shared branch`);
  await explicit.send("prepare experiment", "Before delivery, prepare an experiment brief to see whether caching cuts offline load times. Aim for faster opening. Judge by median milliseconds. Keep the delivery brief intact. Planning only.");
  const trial = { type: "experiment" as const, title: "Cache", document: "## Question\nDoes caching help?\n## Objective\nOpen faster.\n## Judging criteria\n- Median milliseconds" };
  if (values.rehearse) await savePlan(explicit.id(), "main", [merged.briefs[0]!, trial]);
  const outcomes = async () => (await workspace()).briefs[explicit.id()]!.plan?.outcomes ?? [];
  const firstTrial = (await outcomes()).find(node => node.type === "experiment");
  check("experiment is saved alongside delivery", !!firstTrial && (await outcomes()).length === 2);
  await explicit.send("revise experiment", "Include cold starts in the criteria too. Keep everything else.");
  if (values.rehearse) await savePlan(explicit.id(), "main", [merged.briefs[0]!, { ...trial, document: trial.document + "\n- Cold starts" }]);
  const updated = (await outcomes()).find(node => node.id === firstTrial?.id);
  check("the same experiment keeps both criteria", updated?.type === "experiment" && /cold/i.test(updated.document) && /median/i.test(updated.document));

  const shared = await startDiscussion(selection);
  // The words "branch" and "Git" must not come from the person.
  const planned = await shared.send("a feature in parts that need each other", "Start the brief, planning only, without mockups or research. A new message composer in three substantial parts, each of them weeks of work that we hand off separately: a message editor that keeps drafts, an engine for AI suggestions, and a review of those suggestions in the editor, which needs both of the others.", "A message composer.\n\n## Acceptance checks\n- [ ] It keeps drafts\n");
  if (values.rehearse) await savePlan(shared.id(), "feature/message-composer", [{ title: "Editor", document: "Keep drafts." }, { title: "Suggestions", document: "Suggest edits." }, { title: "Review", document: "Review them.", requires: ["feature-0", "feature-1"] }]);
  const plan = (await workspace()).briefs[shared.id()]!.plan;
  console.log("     Plan", plan?.branch, plan?.outcomes.map(({ id, requires }) => [id, requires]));
  check("the parts are briefs of their own, and the last one requires the others", plan?.outcomes.length === 3 && plan.outcomes.at(-1)!.requires.length === 2);
  check("the agent suggests a name for their shared branch by itself", !!plan && plan.branch !== "main" && isBranchName(plan.branch));
  check("it names the branch in its reply", values.rehearse || (!!plan && planned.reply.includes(plan.branch)));
  check("only the person can confirm it", !!plan && plan.destination === undefined && (await workspace()).features.length === 0);
}

/** What was handed off is settled. New work gets a brief of its own, without the person asking for one. */
async function goOn(who: string, selection: AgentSelection) {
  console.log(`--- ${who}: new work after the Handoff`);
  const folder = createRepository(join(root, `trips-${who}`), { "README.md": "# Trips\n" });
  await app!.evaluate(({ dialog }, path) => { dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] }); }, folder);
  const discussion = await startDiscussion(selection);
  const first = await discussion.send("the first brief", "Start the brief. No mockups or repository research. Add a Copy button to the details page of a trip. It copies the booking code. Nothing else changes.", "Add a Copy button.\n\n## Acceptance checks\n- It copies the booking code\n");
  check("the discussion has one brief", first.saved.plan?.outcomes.length === 1);
  const handedOff = first.saved.plan!.outcomes[0]!;
  const ready = { ...first.brief, openQuestions: "" };
  const state = await workspace();
  const markdown = renderBrief({ discussion: state.discussions.find(({ id }) => id === discussion.id())!, projects: state.projects, decisions: state.decisions, brief: ready });
  const launched = await page.evaluate(async ([id, brief, text, base, agent, launchId, path]) => {
    const { octave } = globalThis as unknown as Global;
    const { homeProjectId } = (await octave.getWorkspace()).discussions.find((one) => one.id === id)!;
    await octave.review.chooseRepository();
    await octave.review.saveRepositories(homeProjectId, [path]);
    const repositoryId = (await octave.getWorkspace()).repositories.find(({ projectId }) => projectId === homeProjectId)!.id;
    await octave.saveBrief(id, brief);
    const revisionId = `brief-${launchId}`;
    const approved = await octave.briefs.approve(id, revisionId, brief, text);
    // The setup lasts longer than this check, so no agent ever starts.
    const result = await octave.implementations.launch({ launchId, source: { type: "brief", revisionId }, repositoryId, baseRef: "refs/heads/main", targetRef: "refs/heads/main", base, selection: agent, setupCommand: "sleep 600" });
    return { approved: approved.status, result };
  }, [discussion.id(), ready, markdown, git(folder, "rev-parse", "main").trim(), selection, `launch-${newId()}`, folder] as const);
  check("the brief is approved and launched", launched.approved === "accepted" && launched.result.status === "accepted");
  const before = (await workspace()).briefs[discussion.id()]!.plan!.outcomes[0]!;
  const next = await discussion.send("new work", "We also need a second change. Write its brief, planning only: rename the Cancel button of the trip form to Discard.", "Rename the Cancel button of the trip form to Discard.\n\n## Acceptance checks\n- The button says Discard\n");
  const outcomes = next.saved.plan?.outcomes ?? [];
  for (const { id, title, document } of outcomes) show(`${id} ${title}\n${document}`);
  check("the launched brief stays as it was", handedOff.id === before.id && JSON.stringify(outcomes.find(({ id }) => id === before.id)) === JSON.stringify(before));
  const added = outcomes.filter(({ id }) => id !== before.id);
  check("the new work is one brief of its own, without the old one in it", added.length === 1 && /discard/i.test(added[0]!.document) && !/booking code/i.test(added[0]!.document));
  const implementation = (await workspace()).runs.find(({ discussionId }) => launched.result.status === "accepted" && discussionId === launched.result.discussionId);
  if (implementation) await page.evaluate((id) => (globalThis as unknown as Global).octave.cancelRun(id), implementation.id);
}

async function run(who: string, selection: AgentSelection) {
  console.log(`--- ${who}: a vague start, the words that override, edits and comments`);
  const long = await startDiscussion(selection);
  const vague = await long.send("a vague thought", "The list of trips in our app annoys people somehow. Who is affected is still an open question. Any thoughts?", "## Open questions\n- Who is affected?\n");
  show(vague.text);
  check("a vague thought captures the question without committing to a solution", !!vague.brief.openQuestions && !vague.brief.acceptanceChecks);
  check("it asks what is unclear", values.rehearse || vague.reply.includes("?"));
  const exploring = await long.send("keep exploring", "Let's keep exploring. People cannot find old trips, so a search field above the list that filters by city could help. Do you see a downside?", vague.text);
  show(exploring.text);
  check("exploration preserves the unanswered question and leaves the solution undecided", exploring.brief.openQuestions.includes(vague.brief.openQuestions.split("\n")[0]!) && !exploring.brief.acceptanceChecks);
  const first = await long.send("start the brief", "Good, the search field by city it is. Start the brief.", "People find old trips with a search field above the list that filters by city.\n\n## Open questions\n- Are accents ignored?\n\n## Acceptance checks\n- [ ] Typing a city shows only its trips\n");
  show(first.text);
  check("the words of the person start it", long.hasFile() && first.hasUpdate && first.brief.goal !== "" && first.brief.acceptanceChecks !== "");
  check("nothing is approved", !(await workspace()).briefWork.revisions.some(({ discussionId }) => discussionId === long.id()));

  const edited = { ...first.brief, openQuestions: "", parked: [first.brief.parked, first.brief.openQuestions].filter(Boolean).join("\n"), acceptanceChecks: `${first.brief.acceptanceChecks}\n- The field has a violet border` };
  const state = await workspace();
  const markdown = renderBrief({ discussion: state.discussions.find(({ id }) => id === long.id())!, projects: state.projects, decisions: state.decisions, brief: edited });
  const saved = await page.evaluate(async ([id, brief, text, revisionId]) => {
    const { saveBrief, briefs } = (globalThis as unknown as Global).octave;
    return [(await saveBrief(id, brief)).status, (await briefs.approve(id, revisionId, brief, text)).status];
  }, [long.id(), edited, markdown, `brief-${newId()}`] as const);
  check("the person edits and approves it", saved.join() === "accepted,accepted" && long.read().includes("violet border"));
  const frozen = JSON.stringify((await workspace()).briefWork.revisions);

  const second = await long.send("a new decision", "One more decision: the Escape key clears the search field.", `${documentText(edited)}\n- Escape clears the field\n`);
  show(second.text);
  check("the decision is in the brief", second.hasUpdate && /escape/i.test(second.text));
  check("the edit of the person stays", second.text.includes("violet border"));
  check("what was approved stays", JSON.stringify((await workspace()).briefWork.revisions) === frozen);

  await page.locator(".conversation > header").getByRole("button", { name: "Brief", exact: true }).click();
  const line = await page.locator(".brief-pane .checks > li", { hasText: "violet" }).evaluate((item) => {
    const { getSelection, document, MouseEvent } = globalThis as any;
    getSelection().selectAllChildren(item);
    document.dispatchEvent(new MouseEvent("mouseup", { button: 0, detail: 1, bubbles: true }));
    return item.textContent;
  });
  await page.getByRole("textbox", { name: "Comment", exact: true }).fill("Make this green instead.");
  await button(/^Add comment/).click();
  await page.getByText("Brief · Make this green instead.").waitFor();
  const third = await long.send("a comment on the brief", "", second.text.replace("violet", "green"));
  show(third.text);
  check(`the comment on “${line?.trim()}” changed that line`, /green/i.test(third.text) && !/violet/i.test(third.text) && /escape/i.test(third.text));

  console.log(`--- ${who}: an explicit request`);
  const explicit = await startDiscussion(selection);
  const direct = await explicit.send("an explicit request", "Add a Copy button to the details page of a trip. It copies the booking code, and its label says Copied for two seconds. Nothing else changes.", "Add a Copy button.\n\n## Acceptance checks\n- [ ] It copies the booking code\n");
  show(direct.text);
  check("an explicit request has its brief with the first reply", direct.hasUpdate && direct.brief.goal !== "");

  console.log(`--- ${who}: a direction that becomes clear`);
  const emerging = await startDiscussion(selection);
  await emerging.send("a problem", "People overlook delayed trips in the list. What are the options?");
  const settled = await emerging.send("a direction", "A red dot before the name of a delayed trip, only in the list, and a tooltip with the new time. Yes, let's do that.", "Delayed trips have a red dot.\n\n## Acceptance checks\n- [ ] The tooltip has the new time\n");
  show(settled.text);
  check("a clear direction has a brief without anyone asking for it", settled.hasUpdate && /red dot/i.test(settled.text));
  const mainId = emerging.id();
  const question = "Which time zone should the tooltip use?";
  await page.evaluate(async ([mainId, id, question, brief]) => {
    const bridge = (globalThis as unknown as Global).octave;
    const project = (await bridge.getWorkspace()).discussions.find(d => d.id === mainId)!.homeProjectId;
    await bridge.saveBrief(mainId, { ...brief, openQuestions: question });
    await bridge.createDiscussion(id, project, "Time zone", { mainId, question });
  }, [mainId, `discussion-${newId()}`, question, settled.brief] as const);
  await button("Time zone").click();
  const answered = await emerging.send("focused answer", "Decision for the tooltip: use UTC. Update the brief and summarize briefly.", settled.text + "\n- Show UTC");
  check("the focused thread settles the question in Main", answered.hasUpdate && answered.text.includes("UTC") && !answered.text.includes(question));
  check("only the user finishes", await button("Finish thread").isVisible());
  // The project knowledge names the brief that was approved above. It once ended up in this one.
  check("the briefs of the other discussions stay out of it", ![direct.brief, settled.brief].some(({ goal, acceptanceChecks }) => /escape|green|border|by city/i.test(goal + acceptanceChecks)));
}

try {
  if (ledger) console.log("before", ledger.today());
  ({ path: build } = await acquireBuild());
  for (const [who, selection] of chosen) {
    await open();
    await (values["handed-off"] ? goOn : values.coordination ? coordinate : values.answers ? runAnswers : run)(who, selection);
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

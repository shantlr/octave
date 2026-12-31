import { readFileSync } from "node:fs";
import { join } from "node:path";
import { briefSections, emptyBrief, type Brief, type OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import type { Locator } from "@playwright/test";
import type { FakeClaude } from "../../packages/agent-acp/test/steering/fake-claude.ts";
import { expect, test as base, type Instance } from "../support/lab.ts";
import { openHandoff } from "../support/handoff.ts";
import { delayNextComment } from "../support/comment-save.ts";
import { choose, chooseModel, field as select, modelPicker } from "../support/select.ts";
import { StandInAgents } from "../support/stand-ins.ts";

/** The sample agent drafts by fixed rules. In one test, the real adapter of Claude Code does, above an agent that the test plays. */
const test = base.extend<{ agents: StandInAgents }>({
  agents: async ({}, use) => {
    const agents = await new StandInAgents().open();
    try {
      await use(agents);
    } finally {
      await agents.close();
    }
  },
});

type Window = { octave: OctaveBridge };
type Box = { x: number; y: number; width: number; height: number };
const { diagnostics } = fixtureIds;
const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const button = (octave: Instance, name: string | RegExp) => octave.page.getByRole("button", { name, exact: true });
const field = (octave: Instance, name: string) => octave.page.getByRole("textbox", { name, exact: true });
const preview = (octave: Instance) => octave.page.getByLabel("Brief preview");
const bar = (octave: Instance) => octave.page.getByRole("region", { name: "Draft with agent" });
const suggestion = (octave: Instance, name: string) => octave.page.getByRole("region", { name: `Suggestion for ${name}` });
const tab = (octave: Instance, name: RegExp) => octave.page.getByRole("group", { name: "Show" }).getByRole("button", { name });
const prompt = async (octave: Instance) => (await octave.controlAgent({ type: "stats" })).lastDraftPrompt!;
const latestDraft = async (octave: Instance) => (await workspace(octave)).briefWork.drafts.at(-1)!;

async function openRecords(octave: Instance) {
  await button(octave, "Discussion menu").click();
  await button(octave, "Decisions & brief history").click();
}

async function openDiagnostics(octave: Instance) {
  await octave.row("Octave", "Agent diagnostics").click();
}

/** One message, and the reply of the sample agent. */
async function say(octave: Instance, text: string) {
  await octave.message.fill(text);
  await octave.message.press("ControlOrMeta+Enter");
  await expect(octave.page.locator(".bubble").last()).toHaveText(text);
  await octave.finishLatest(4);
  await expect(octave.reply.last()).toContainText("nothing left this computer");
}

const decide = (octave: Instance, id: string, text: string, sourceEntryId: string | null = null) =>
  octave.page.evaluate(([decisionId, words, source, discussionId]) => (globalThis as unknown as Window).octave.saveDecision({ id: decisionId, discussionId, sourceEntryId: source, text: words, rationale: "", status: "active" }), [id, text, sourceEntryId, diagnostics] as const);

/** Plays the sample agent's answer, in two steps. */
async function answer(octave: Instance, steps = 2) {
  const { id } = await latestDraft(octave);
  for (let step = 0; step < steps; step += 1) await octave.controlAgent({ type: "deliver", runId: id });
}

async function saveTo(octave: Instance, target: string) {
  await octave.app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath });
  }, target);
  await button(octave, "Save as…").click();
  await expect(octave.page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  return readFileSync(target);
}

const words = {
  goal: "The diagnostics screen shows why an agent stopped.",
  check: "A lost connection must name the last event.",
  open: "Should the log be searchable?",
  ruledOut: "I dropped the idea of a live chart.",
  parked: "Exports can come later.",
};

test("a discussion becomes a drafted, checked, approved and exported brief", async ({ lab }) => {
  const octave = await lab.open("whole");
  const { page } = octave;
  await openDiagnostics(octave);
  await say(octave, Object.values(words).join(" "));
  await say(octave, "The customer Zanzibar must stay unnamed.");
  const { entries } = await workspace(octave);
  const secret = entries.findLast(({ role }) => role === "user")!;
  await decide(octave, "decision-kept", "Keep the last 40 events.");
  await decide(octave, "decision-secret", "Hide Zanzibar everywhere.", secret.id);
  await octave.message.fill("An unsent thought");

  await openRecords(octave);
  await expect(button(octave, "Approve & implement")).toBeDisabled();
  await page.getByRole("checkbox", { name: "Hide Zanzibar everywhere." }).uncheck();
  await expect(bar(octave)).toContainText("Reads 3 messages and 1 decision");
  await octave.screenshot("70-handoff-start");

  await test.step("the window shows what goes out, and exactly that goes out", async () => {
    await expect(tab(octave, /^Sources/)).toHaveCount(0);
    await expect(field(octave, "Goal")).toHaveCount(0);
    await button(octave, "Draft with agent").click();
    await expect(button(octave, "Stop drafting")).toBeVisible();
    const sent = await prompt(octave);
    for (const present of [words.goal, "Keep the last 40 events."]) expect(sent).toContain(present);
    for (const absent of ["Zanzibar", "An unsent thought", "passenger", "/Users"]) expect(sent).not.toContain(absent);
  });

  await test.step("the generated preview needs no field entry or suggestion choices", async () => {
    const skeleton = page.getByRole("status", { name: "Generating brief" });
    await expect(skeleton).toBeVisible();
    await expect(skeleton.locator("div").first()).toHaveCSS("animation-name", "brief-pulse");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(skeleton.locator("div").first()).toHaveCSS("animation-name", "none");
    await page.keyboard.press("Meta+Enter");
    expect((await workspace(octave)).briefWork.revisions).toHaveLength(0);
    await answer(octave);
    await expect(skeleton).toBeHidden();
    for (const text of Object.values(words)) await expect(preview(octave)).toContainText(text);
  });

  await expect(page.getByRole("dialog", { name: "Handoff" })).toBeFocused();
  await expect(button(octave, "Approve & implement")).toBeDisabled();
  await button(octave, "Park all for later").click();
  const shown = await preview(octave).textContent();
  await page.keyboard.press("Meta+Enter");
  await page.getByRole("dialog", { name: "Implement now" }).waitFor();
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog")).toHaveCount(0);
  await openRecords(octave);
  await button(octave, "Ready").click();
  const approved = page.getByLabel("Approved Markdown");
  await expect(approved).toHaveText(shown!, { useInnerText: false });
  await octave.screenshot("74-ready");
  const saved = await saveTo(octave, join(lab.root, "approved.md"));
  expect(saved.toString("utf8")).toBe(shown);
  for (const absent of ["Zanzibar", "Noted.", "An unsent thought", "/Users"]) expect(shown).not.toContain(absent);

  await test.step("later edits stay out of it", async () => {
    await octave.page.getByRole("button", { name: "Edit brief" }).click();
    await field(octave, "Goal").fill("Something else entirely.");
    await page.getByRole("checkbox", { name: "Keep the last 40 events." }).uncheck();
    await expect(page.getByText("Changed since Ready 1, which stays as it was.")).toBeVisible();
    await expect(preview(octave)).toContainText("Something else entirely.");
    await tab(octave, /^Ready/).click();
    await expect(approved).toHaveText(shown!);
  });
  await octave.quit();

  const again = await lab.open("whole");
  await openDiagnostics(again);
  await openRecords(again);
  await again.page.getByRole("button", { name: "Edit brief" }).click();
  await expect(field(again, "Goal")).toHaveValue("Something else entirely.");
  await tab(again, /^Ready/).click();
  expect((await saveTo(again, join(lab.root, "again.md"))).equals(saved)).toBe(true);
  const { runs } = await workspace(again);
  expect(runs.filter(({ discussionId }) => discussionId === diagnostics)).toHaveLength(2);

  await expect(again.page.getByText("Sources when it was approved")).toHaveCount(0);
  await again.quit();
});

for (const kind of ["decision", "note"] as const) {
  test(`unchecking a ${kind} during generation keeps its proposal out of the brief`, async ({ lab }) => {
    const octave = await lab.open("selection");
    await openDiagnostics(octave);
    const text = "Use blue tiles.";
    if (kind === "decision") await decide(octave, "tiles", text);
    else await octave.page.evaluate(
      ([project, body, discussionId]) => (globalThis as unknown as Window).octave.ideas.save("tiles", project, body, { discussionId, entryId: null, quote: "", start: null }),
      [fixtureIds.octave, text, diagnostics] as const,
    );
    await openRecords(octave);
    const selected = octave.page.getByRole("checkbox", { name: text });
    await selected.check();
    const proposal = { goal: { text, sources: [kind === "decision" ? "d1" : "n1"] }, openQuestions: [], acceptanceChecks: [], ruledOut: [], parked: [] };
    await octave.controlAgent({ type: "set-next-draft", steps: [{ type: "text", text: JSON.stringify(proposal) }, { type: "completed" }] });
    await button(octave, "Draft with agent").click();
    await expect(button(octave, "Stop drafting")).toBeVisible();
    await selected.uncheck();
    await answer(octave);
    await expect(button(octave, "Review suggestions")).toBeVisible();
    await expect(preview(octave)).not.toContainText(text);
    await expect(button(octave, "Approve & implement")).toBeDisabled();
    await octave.quit();
  });
}

test("editing from Ready and pressing Command+Enter submits the new revision", async ({ lab }) => {
  const octave = await lab.open("revision");
  await openDiagnostics(octave);
  await openRecords(octave);
  await button(octave, "Edit brief").click();
  await field(octave, "Goal").fill("Use blue tiles.");
  await button(octave, "Approve & implement").click();
  const launch = octave.page.getByRole("dialog", { name: "Implement now" });
  await expect(launch).toContainText("Ready 1");
  await octave.page.keyboard.press("Escape");
  await expect(octave.page.locator("dialog")).toHaveCount(0);
  await openRecords(octave);
  await button(octave, "Ready").click();
  await button(octave, "Edit brief").click();
  await field(octave, "Goal").fill("Use green tiles.");
  await expect(preview(octave)).toContainText("Use green tiles.");
  await field(octave, "Goal").press("Meta+Enter");
  await expect(launch).toContainText("Ready 2");
  const { revisions } = (await workspace(octave)).briefWork;
  expect(revisions[0]?.markdown).toContain("Use blue tiles.");
  expect(revisions[1]?.markdown).toContain("Use green tiles.");
  await octave.quit();
});

test("a goal is enough for a brief, and no agent is needed", async ({ lab }) => {
  const octave = await lab.open("goal", { scenario: "empty" });
  await octave.page.evaluate(() => (globalThis as unknown as Window).octave.createProject({ id: "p", name: "Octave", color: "#6d5bd0", agentOverride: null }, "d"));
  await octave.row("Octave", "New discussion").click();
  await openRecords(octave);
  await expect(bar(octave)).toContainText("There is nothing to read yet.");
  await expect(button(octave, "Draft with agent")).toBeDisabled();
  await octave.page.getByRole("button", { name: "Edit brief" }).click();
  await field(octave, "Goal").fill("Show why an agent stopped.");
  const expected = "# New discussion\n\nProject: Octave\n\n## Goal\n\nShow why an agent stopped.\n";
  expect((await saveTo(octave, join(lab.root, "draft.md"))).toString("utf8")).toBe(expected);
  await button(octave, "Approve & implement").click();
  await octave.page.getByRole("dialog", { name: "Implement now" }).waitFor();
  await octave.page.keyboard.press("Escape");
  await expect(octave.page.locator("dialog")).toHaveCount(0);
  await openRecords(octave);
  await button(octave, "Ready").click();
  expect((await saveTo(octave, join(lab.root, "ready.md"))).toString("utf8")).toBe(expected);
  expect((await octave.controlAgent({ type: "stats" })).connections).toBe(0);
  await test.step("a discussion with an approved brief is never an unused placeholder", async () => {
    await octave.page.keyboard.press("Escape");
    const project = (await workspace(octave)).projects[0]!;
    await octave.page.evaluate((id) => (globalThis as unknown as Window).octave.createDiscussion("second", id, "Second project"), project.id);
    await octave.row(project.name, "Second project").click();
    await octave.page.locator(".new-discussion").click();
    await button(octave, "Create discussion").click();
    await expect(octave.page.locator("dialog")).toHaveCount(0);
    const snapshot = await workspace(octave);
    expect(snapshot.discussions).toMatchObject([
      { title: "New discussion" },
      { title: "Second project" },
      { id: "d", title: "New discussion" },
    ]);
    expect(snapshot.briefs["d"]?.goal).toBe("Show why an agent stopped.");
    expect(snapshot.briefWork.revisions).toMatchObject([{ discussionId: "d" }]);
  });
  await octave.quit();
});

test("a reply that comes late overwrites nothing, and each section has its own choice", async ({ lab }) => {
  const octave = await lab.open("late");
  const { page } = octave;
  await openDiagnostics(octave);
  await say(octave, Object.values(words).join(" "));
  await openRecords(octave);
  await octave.page.getByRole("button", { name: "Edit brief" }).click();
  await field(octave, "Parked for later").fill("My own parked work");
  await field(octave, "Open questions").fill("My first question?");
  await button(octave, "Draft with agent").click();
  await field(octave, "Goal").fill("Typed while the agent worked.");

  await test.step("the discussion can change its agent and go on meanwhile", async () => {
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.evaluate((id) => (globalThis as unknown as Window).octave.chooseAgent(id, { backendId: "sample-plain", modelId: null, thinkingId: null }), diagnostics);
    await octave.row("OES", "Passenger types").click();
    await openDiagnostics(octave);
    await openRecords(octave);
    await expect(button(octave, "Stop drafting")).toBeVisible();
  });
  // The dialog has finished opening.
  await page.getByRole("dialog").evaluate((element) => Promise.all((element as unknown as { getAnimations(): { finished: Promise<unknown> }[] }).getAnimations().map(({ finished }) => finished)).then(() => undefined));
  await octave.page.getByRole("button", { name: "Edit brief" }).click();
  const place = await field(octave, "Goal").boundingBox();
  await answer(octave);
  await expect(bar(octave)).toContainText("5 sections to review");
  await expect(field(octave, "Goal")).toHaveValue("Typed while the agent worked.");
  expect(await field(octave, "Goal").boundingBox()).toEqual(place);

  await button(octave, "Review suggestions").click();
  const goal = suggestion(octave, "Goal");
  await expect(goal).toContainText("You changed this section after the draft started.");
  await octave.screenshot("75-late-reply");
  await goal.getByRole("button", { name: "Keep mine" }).click();
  await expect(goal).toContainText("Kept yours");
  await suggestion(octave, "Parked for later").getByRole("button", { name: "Replace mine" }).click();
  await expect(field(octave, "Parked for later")).toHaveValue(words.parked);
  await suggestion(octave, "Parked for later").getByRole("button", { name: "Undo" }).click();
  await expect(field(octave, "Parked for later")).toHaveValue("My own parked work");
  await suggestion(octave, "Parked for later").getByRole("button", { name: "Replace mine" }).click();
  await button(octave, "Add all").click();
  const mine = { goal: "Typed while the agent worked.", openQuestions: `My first question?\n${words.open}`, acceptanceChecks: words.check, ruledOut: words.ruledOut, parked: words.parked };
  await expect(field(octave, "Open questions")).toHaveValue(mine.openQuestions);
  // What was replaced is changed by hand, so an undo would lose those words.
  await field(octave, "Parked for later").fill(`${words.parked}\nMore`);
  await expect(suggestion(octave, "Parked for later").getByRole("button", { name: "Undo" })).toHaveCount(0);
  await octave.quit();

  const again = await lab.open("late");
  await openDiagnostics(again);
  const { briefs, briefWork } = await workspace(again);
  expect(Object.fromEntries(briefSections.map((section) => [section, briefs[diagnostics]![section]]))).toEqual({ ...mine, parked: `${words.parked}\nMore` });
  expect(briefWork.drafts[0]!.choices).toEqual({ goal: "kept", parked: "replaced", openQuestions: "added", acceptanceChecks: "added", ruledOut: "added" });
  await openRecords(again);
  await expect(bar(again)).toContainText("This agent cannot work without tools");
  await again.quit();
});

test("a draft that fails, stops or gets lost leaves the brief usable, and is never sent twice", async ({ lab }) => {
  const octave = await lab.open("failed");
  const { page } = octave;
  await openDiagnostics(octave);
  await say(octave, Object.values(words).join(" "));
  await openRecords(octave);
  await octave.page.getByRole("button", { name: "Edit brief" }).click();
  await field(octave, "Goal").fill("My goal.");
  const { connections } = await octave.controlAgent({ type: "stats" });

  await octave.controlAgent({ type: "set-next-draft", steps: [{ type: "text", text: "Sure, here is your brief!" }, { type: "completed" }] });
  await button(octave, "Draft with agent").click();
  await answer(octave);
  await expect(bar(octave)).toContainText("The reply was not a brief that Octave can read. Your brief did not change.");
  await octave.screenshot("76-unreadable-reply");
  await test.step("a small window has room for it", async () => {
    const resize = (width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(size[0]!, size[1]!), [width, height] as const);
    await resize(760, 480);
    await expect.poll(() => page.getByRole("dialog").evaluate((element: any) => element.getBoundingClientRect().right <= 760 && [...element.querySelectorAll("footer button, .brief-tabs button, .draft-actions button")].every((child: any) => child.getBoundingClientRect().right <= element.getBoundingClientRect().right && child.scrollWidth <= child.clientWidth) && [...element.querySelectorAll(".brief-preview, .brief-side")].every((part: any) => part.scrollWidth <= part.clientWidth))).toBe(true);
    await octave.screenshot("79-small-window");
    await resize(1340, 840);
  });

  await octave.controlAgent({ type: "set-next-draft", steps: [{ type: "text", text: JSON.stringify({ goal: { text: "Invented", sources: ["m99"] }, openQuestions: [], acceptanceChecks: [], ruledOut: [], parked: [] }) }, { type: "completed" }] });
  await button(octave, "Draft with agent").click();
  await answer(octave);
  await expect(bar(octave)).toContainText("Nothing in the reply had a source in this discussion.");
  await expect(page.getByText("Invented")).toHaveCount(0);

  await button(octave, "Draft with agent").click();
  await button(octave, "Stop drafting").click();
  await expect(bar(octave)).toContainText("Stopped. Your brief did not change.");

  await button(octave, "Draft with agent").click();
  await expect(button(octave, "Stop drafting")).toBeVisible();
  await octave.controlAgent({ type: "disconnect", runId: (await latestDraft(octave)).id });
  await expect(bar(octave)).toContainText("The connection to the agent was lost.");
  await expect(field(octave, "Goal")).toHaveValue("My goal.");
  expect((await octave.controlAgent({ type: "stats" })).connections).toBe(connections + 4);

  await test.step("an agent that cannot work without tools is refused before anything is sent", async () => {
    await chooseModel(page, "Model for the draft", "Sample without options");
    await expect(bar(octave)).toContainText("This agent cannot work without tools, so it cannot draft.");
    await expect(button(octave, "Draft with agent")).toBeDisabled();
    await octave.screenshot("77-unsupported-agent");
    await chooseModel(page, "Model for the draft", "Sample agent default");
  });

  await button(octave, "Draft with agent").click();
  await expect(button(octave, "Stop drafting")).toBeVisible();
  await octave.crash();
  const again = await lab.open("failed");
  await openDiagnostics(again);
  await openRecords(again);
  await expect(bar(again)).toContainText("Octave closed before the reply was complete.");
  expect((await again.controlAgent({ type: "stats" })).connections).toBe(0);
  expect((await saveTo(again, join(lab.root, "after.md"))).toString("utf8")).toBe("# Agent diagnostics\n\nProject: Octave\n\n## Goal\n\nMy goal.\n");
  expect(JSON.stringify(again.diagnostics())).not.toMatch(/Invented|My goal|searchable/);
  await again.quit();
});

test("Claude Code gets the chosen records and research tools, and the planning agent hears nothing", async ({ lab, agents }) => {
  const octave = await lab.open("payload", { agents: agents.access });
  const { page } = octave;
  await page.evaluate(async (id) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.refreshCatalog();
    await bridge.chooseAgent(id, { backendId: "claude-code", modelId: "haiku", thinkingId: null });
    await bridge.saveDraft(id, "");
  }, diagnostics);
  await expect.poll(async () => (await workspace(octave)).catalog.backends.filter(({ kind }) => kind === "live").map(({ availability }) => availability.status), { timeout: 15_000 }).toEqual(["available", "available"]);
  await page.reload();
  await openDiagnostics(octave);

  const ask = async (text: string) => {
    await octave.message.fill(text);
    await octave.message.press("ControlOrMeta+Enter");
    const claude = await agents.claude(text);
    const message = await claude.message(1);
    claude.takes(message);
    claude.init();
    return { claude, message };
  };
  const end = async (claude: FakeClaude, message: FakeClaude["received"][number], reply: string) => {
    claude.says(reply);
    claude.result([message], 700);
    await expect(octave.reply.last()).toHaveText(reply);
    await expect.poll(async () => (await workspace(octave)).runs.findLast(({ discussionId }) => discussionId === diagnostics)?.status).toBe("completed");
  };
  const first = await ask("Show why an agent stopped.");
  await end(first.claude, first.message, "I could also draw a live chart.");
  const second = await ask("The customer Zanzibar must stay unnamed.");
  await end(second.claude, second.message, "Understood.");
  const { entries } = await workspace(octave);
  await decide(octave, "decision-kept", "Keep the last 40 events.");
  await decide(octave, "decision-secret", "Hide the big customer.", entries.findLast(({ role }) => role === "user")!.id);
  const saveNote = (ideaId: string, text: string) => page.evaluate(([id, body, project, source]) => (globalThis as unknown as Window).octave.ideas.save(id, project, body, source), [ideaId, text, fixtureIds.octave, { discussionId: diagnostics, entryId: null, quote: "", start: null }] as const);
  await saveNote("idea-in", "Included note about colours");
  await saveNote("idea-out", "Private note about salaries");

  // The agent that plans is in the middle of a reply.
  const planning = await ask("Think about it for a while.");
  planning.claude.says("Half a thought");
  await expect(octave.reply.last()).toHaveText("Half a thought");

  await openRecords(octave);
  await page.getByRole("checkbox", { name: "Hide the big customer." }).uncheck();
  await page.getByRole("checkbox", { name: "Included note about colours" }).check();
  await expect(page.getByRole("checkbox", { name: "Private note about salaries" })).not.toBeChecked();
  await expect(bar(octave)).toContainText("Reads 3 messages, 1 decision and 1 note");
  await button(octave, "Draft with agent").click();
  await expect(button(octave, "Stop drafting")).toBeVisible();
  let drafting!: FakeClaude;
  await expect.poll(() => (drafting = agents.claudes.find(({ received }) => received[0]?.text.startsWith("Turn the records"))!) !== undefined, { timeout: 15_000 }).toBe(true);

  const [message] = drafting.received;
  const sent = message!.text;
  for (const present of ["Show why an agent stopped.", "I could also draw a live chart.", "Keep the last 40 events.", "Included note about colours"]) expect(sent).toContain(present);
  for (const absent of ["Zanzibar", "Hide the big customer.", "Private note", "Half a thought", "Think about it", "passenger", lab.root, "/Users"]) expect(sent).not.toContain(absent);
  const { argv } = drafting;
  for (const setting of ["--tools=Read,Glob,Grep,WebSearch,WebFetch,Agent", "--setting-sources=", "--strict-mcp-config"]) expect(argv).toContain(setting);
  expect(argv).toContain("--no-session-persistence");
  expect(argv.join(" ")).not.toContain("--resume");

  drafting.takes(message!);
  drafting.init();
  const labelOf = (text: string) => JSON.parse(sent.split("\n").find((line) => line.startsWith("{") && line.includes(text))!).id as string;
  drafting.says(JSON.stringify({ goal: { text: "Show why an agent stopped.", sources: [labelOf("Show why")] }, openQuestions: [{ text: "Is a live chart wanted?", sources: [labelOf("live chart")] }, { text: "Made up?", sources: ["m42"] }], acceptanceChecks: [], ruledOut: [], parked: [] }));
  drafting.result([message!], 1500);
  await expect(preview(octave)).toContainText("Is a live chart wanted?");
  await tab(octave, /^Suggestions/).click();
  await expect(suggestion(octave, "Open questions")).toContainText("Only the agent said this");
  await expect(page.getByRole("group", { name: "Suggestions" })).toContainText("1 suggestion was dropped, because the source does not exist.");
  await button(octave, "Draft details").click();
  await expect(page.getByRole("dialog", { name: "Draft details" })).toContainText("1,500 tokens");
  await octave.screenshot("78-claude-draft");
  await page.keyboard.press("Escape");

  await test.step("choosing Codex alone starts nothing", async () => {
    const started = agents.codexes.filter(({ starts }) => starts.length > 0).length;
    await chooseModel(page, "Model for the draft", "Codex default");
    await expect(button(octave, "Draft with agent")).toBeEnabled();
    expect(agents.codexes.filter(({ starts }) => starts.length > 0)).toHaveLength(started);
  });

  // One message, and still in the same reply.
  expect(planning.claude.received).toHaveLength(1);
  expect(planning.claude.interrupts).toHaveLength(0);
  await page.keyboard.press("Escape");
  planning.claude.says(", and the rest.");
  planning.claude.result([planning.message], 900);
  await expect.poll(async () => (await workspace(octave)).runs.findLast(({ discussionId }) => discussionId === diagnostics)?.status).toBe("completed");
  const { id, effectiveAgent } = await latestDraft(octave);
  expect(effectiveAgent).toEqual({ backendId: "claude-code", modelId: "haiku", thinkingId: null });
  expect(await page.evaluate((draftId) => (globalThis as unknown as Window).octave.getUsage(draftId), id)).toMatchObject({ status: "loaded", usage: { totalTokens: 1500 } });
  await octave.quit();
});

test("Codex researches in a fresh read-only draft and returns only the final proposal", async ({ lab, agents }) => {
  const octave = await lab.open("codex-handoff", { agents: agents.access });
  await octave.page.evaluate(async (id) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.refreshCatalog();
    await bridge.chooseAgent(id, { backendId: "codex", modelId: null, thinkingId: null });
  }, diagnostics);
  await openDiagnostics(octave);
  await decide(octave, "keep-list", "Keep the list compact.");
  await openRecords(octave);
  await expect(select(octave.page, "Model for the draft")).toHaveAttribute("title", /^Model for the draft: Codex · /);
  expect(await latestDraft(octave)).toBeUndefined();
  await button(octave, "Draft with agent").click();
  await expect.poll(() => agents.codexes.some(({ starts }) => starts.length > 0)).toBe(true);
  const codex = agents.codexes.find(({ starts }) => starts.length > 0)!;
  const first = await codex.started(1);
  expect(codex.thread["ephemeral"]).toBe(true);
  expect(first.text).toContain("Keep the list compact.");
  codex.records(first);
  codex.says(first.turnId, "Checking the layout.");
  codex.runsCommand(first.turnId, "inspect");
  expect(await codex.asks(first.turnId, "inspect")).toMatchObject({ decision: "cancel" });
  codex.commandEnds(first.turnId, "inspect");
  codex.says(first.turnId, JSON.stringify({ goal: { text: "Keep the list compact.", sources: ["d1"] }, openQuestions: [], acceptanceChecks: [], ruledOut: [], parked: [] }));
  codex.uses(first.turnId, 1200);
  codex.completes(first.turnId);
  await expect.poll(async () => (await latestDraft(octave)).status).toBe("completed");
  await expect(bar(octave)).toContainText("Some research was blocked or failed");
  expect((await latestDraft(octave)).agent.backendId).toBe("codex");
  expect((await workspace(octave)).discussions.find(({ id }) => id === diagnostics)?.agent?.backendId).toBe("codex");
  await octave.quit();
});

test("compact handoff keeps its lists in view in a narrow window, and locks an open one when the core stops", async ({ lab }) => {
  const octave = await lab.open("compact-lock");
  const { page } = octave;
  await openDiagnostics(octave);
  await say(octave, Object.values(words).join(" "));
  await openHandoff(octave.page);
  await octave.app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((each) => !each.webContents.isOffscreen());
    // The room that the smallest window has left at 150%.
    window!.setMinimumSize(1, 1);
    window!.setSize(507, 320);
  });
  await expect.poll(() => page.evaluate(() => (globalThis as unknown as { innerWidth: number }).innerWidth)).toBe(507);
  for (const label of ["Implementation model", "Thinking", "Project permissions"]) {
    await select(page, label).click();
    const list = label === "Implementation model" ? modelPicker(page, label) : page.getByRole("listbox", { name: label, exact: true });
    await expect(list).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("End");
    await expect(list.locator(label === "Implementation model" ? ":focus" : "[data-active]")).toBeInViewport({ ratio: 0.98 });
    await octave.screenshot(`compact-small-${label.split(" ").at(-1)!.toLowerCase()}`);
    await page.keyboard.press("Escape");
  }

  const model = select(page, "Implementation model");
  const before = await model.textContent();
  await model.click();
  const list = modelPicker(page, "Implementation model");
  await expect(list).toBeVisible();
  const core = await octave.app.evaluate(({ app }) => app.getAppMetrics().find(({ name }) => name === "Octave Core")!.pid);
  process.kill(core, "SIGKILL");
  await expect(model).toBeDisabled();
  await expect(model).toHaveCSS("opacity", "0.45");
  await expect(list).toBeHidden();
  for (const label of ["Thinking", "Project permissions"]) await expect(select(page, label)).toBeDisabled();
  await expect(model).toHaveText(before!);
  await octave.screenshot("compact-locked");
  await octave.quit();
});

test("compact handoff generates, previews and edits one document", async ({ lab }) => {
  const octave = await lab.open("compact");
  const { page } = octave;
  await openDiagnostics(octave);
  await say(octave, Object.values(words).join(" "));
  await page.evaluate(async (discussionId) => {
    const { designs } = (globalThis as unknown as Window).octave;
    await designs.add({ revisionId: "card", discussionId, title: "Event card", html: "<h1>Recent events</h1>", source: { kind: "paste" }, place: { type: "separate" } });
    await designs.approve("approve-card", "card");
  }, diagnostics);
  await openHandoff(octave.page);
  await button(octave, "Generate handoff").click();
  const skeleton = page.getByRole("status", { name: "Generating brief" });
  await expect(skeleton).toHaveCSS("animation-name", "brief-pulse");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(skeleton).toHaveCSS("animation-name", "none");
  await octave.screenshot("compact-loading");
  await page.keyboard.press("Meta+Enter");
  await answer(octave);
  await expect(preview(octave)).toContainText(words.goal);
  await expect(page.getByRole("dialog", { name: "Handoff" })).toBeFocused();
  await octave.screenshot("compact-review");
  const permissions = select(page, "Project permissions");
  await permissions.click();
  await octave.screenshot("compact-permissions");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await choose(page, "Project permissions", { value: "auto" });
  await button(octave, "Edit brief").click();
  const editor = field(octave, "Brief");
  const edited = (await editor.inputValue()).replace(words.goal, "Explain each stop.");
  await editor.fill(edited);
  await octave.screenshot("compact-edit");
  await button(octave, /Approved mockup Event card · A1/).click();
  await expect(button(octave, "Back to brief Esc")).toBeVisible();
  await expect(page.frameLocator('iframe[title="Event card"]').getByText("Recent events")).toBeVisible();
  await octave.screenshot("compact-preview");
  await page.keyboard.press("Escape");
  await expect(editor).toHaveValue(edited);
  await page.keyboard.press("Meta+Enter");
  await expect(preview(octave)).toContainText("Explain each stop.");
  await expect(permissions).toHaveText("Auto");
  // An open question blocks approval.
  await expect(page.getByText("1 open question blocks approval.")).toBeVisible();
  await button(octave, "Park for later").click();
  await expect(page.getByText("1 open question blocks approval.")).toHaveCount(0);
  await choose(page, "Project permissions", "Standard");
  await select(page, "Implementation model").click();
  await octave.screenshot("compact-model");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Meta+Enter");
  await expect(page.getByRole("dialog", { name: "Implement now" })).toBeVisible();
  await expect.poll(async () => (await workspace(octave)).briefWork.revisions.at(-1)?.markdown).toContain("revision card");
});

test("a new discussion and a handoff share one model picker and its pins", async ({ lab }) => {
  const octave = await lab.open("model-pins");
  const { page } = octave;
  const { defaultAgent } = await workspace(octave);
  const line = (list: Locator, name: string | RegExp) => list.getByRole("button", { name, exact: true });
  const pinned = (list: Locator) => list.getByRole("group", { name: "Pinned models" });
  const all = (list: Locator) => list.getByText("All models", { exact: true });
  const first = modelPicker(page, "Model");
  const second = modelPicker(page, "Implementation model");

  await test.step("the first pin moves up, keeps the focus and leaves the list open and the default alone", async () => {
    await page.keyboard.press("ControlOrMeta+n");
    await field(octave, "First message").press("ControlOrMeta+Shift+m");
    await expect(pinned(first)).toHaveCount(0);
    await line(first, "Pin Brief").focus();
    await page.keyboard.press("Enter");
    await expect(line(pinned(first), "Unpin Brief")).toBeFocused();
    await expect(line(first, "Sample agent default")).toBeVisible();
    await expect(first.getByText("Brief", { exact: true })).toHaveCount(1);
    expect(await workspace(octave)).toMatchObject({ defaultAgent, pinnedModels: [{ backendId: "sample", modelId: "sample-brief" }] });
    await expect(line(first, /^Project default/)).toHaveAttribute("aria-pressed", "true");
    await octave.screenshot("model-picker-first-pin");
  });

  await test.step("with a pin the full list starts collapsed, and opens in motion", async () => {
    await page.keyboard.press("Escape");
    await select(page, "Model").click();
    await expect(line(first, "Detailed")).toBeHidden();
    await octave.screenshot("model-picker-discussion");
    const height = () => first.locator("details").evaluate((element) => element.getBoundingClientRect().height);
    const collapsed = await height();
    /** The heights from the click on, one for each frame. */
    const heights = () => all(first).evaluate(async (summary: any) => {
      const seen: number[] = [];
      summary.click();
      for (let frame = 0; frame < 30; frame += 1) {
        await new Promise((next) => (globalThis as any).requestAnimationFrame(next));
        seen.push(Math.round(summary.parentElement.getBoundingClientRect().height));
      }
      return new Set(seen).size;
    });
    expect(await heights()).toBeGreaterThan(3);
    expect(await height()).toBeGreaterThan(collapsed + 60);
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await heights()).toBe(1);
    expect(await height()).toBe(collapsed);
    await all(first).click();
    await page.emulateMedia({ reducedMotion: null });
    await octave.screenshot("model-picker-discussion-expanded");
  });

  await test.step("a chosen model that is not pinned stays in view", async () => {
    await line(first, "Detailed").click();
    await expect(field(octave, "First message")).toBeFocused();
    await select(page, "Model").click();
    await expect(line(first.getByRole("group", { name: "Current model" }), /^Detailed/)).toBeFocused();
    await expect(line(first, "Sample agent default")).toBeHidden();
    await octave.screenshot("model-picker-current");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog")).toHaveCount(0);
  });

  await test.step("the handoff shows the same pins and has no project default", async () => {
    await openDiagnostics(octave);
    await openHandoff(octave.page);
    await expect(page.getByRole("dialog", { name: "Handoff" })).toBeVisible();
    await select(page, "Implementation model").click();
    await expect(line(pinned(second), /^Brief/)).toBeVisible();
    await expect(second).not.toContainText("Project default");
    await expect(line(second, /^Sample agent default/)).toBeFocused();
    await octave.screenshot("model-picker-handoff");
    await line(pinned(second), /^Brief/).click();
    await expect(select(page, "Implementation model")).toContainText("Brief");
    await expect(second).toBeHidden();
  });

  await test.step("a pin made here is there in the next new discussion, also after a restart of the window", async () => {
    await select(page, "Implementation model").click();
    await all(second).click();
    await line(second, "Pin Detailed").click();
    await expect(line(pinned(second), "Unpin Detailed")).toBeVisible();
    await line(second, "Unpin Brief").click();
    await expect(line(second.getByRole("group", { name: "Current model" }), "Pin Brief")).toBeVisible();
    await octave.screenshot("model-picker-handoff-current");
    await page.reload();
    await expect(octave.message).toBeVisible();
    await page.keyboard.press("ControlOrMeta+n");
    await select(page, "Model").click();
    await expect(pinned(first).locator(".model")).toHaveText(["Detailed" + "Sample agent"]);
    expect((await workspace(octave)).defaultAgent).toEqual(defaultAgent);
  });

  await test.step("leaving the list with Tab closes it, and a click on its button does too", async () => {
    await page.keyboard.press("End");
    await page.keyboard.press("Tab");
    await expect(first).toBeHidden();
    await select(page, "Model").click();
    await expect(first).toBeVisible();
    await select(page, "Model").click();
    await expect(first).toBeHidden();
  });

  await test.step("without a default the picker says so and offers nothing in its place", async () => {
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog")).toHaveCount(0);
    await page.evaluate(() => (globalThis as unknown as Window).octave.saveDefaultAgent(null));
    await page.keyboard.press("ControlOrMeta+n");
    await expect(select(page, "Model")).toContainText("Choose model");
    await field(octave, "First message").fill("Where do we start?");
    await expect(button(octave, "Create with draft")).toBeVisible();
    await select(page, "Model").click();
    await expect(line(first, "Project default · Not set")).toBeDisabled();
    await expect(line(first, /^Detailed/)).toBeFocused();
    await octave.screenshot("model-picker-no-default");
    await page.keyboard.press("Enter");
    await expect(button(octave, "Create and send")).toBeVisible();
  });
  await octave.quit();
});

test("the model list stays where the user scrolls it, and follows only the keys", async ({ lab }) => {
  const octave = await lab.open("model-scroll");
  const { page } = octave;
  const list = modelPicker(page, "Model");
  const line = (name: string | RegExp) => list.getByRole("button", { name, exact: true });
  const last = line("Sample without options");
  const top = () => list.evaluate((element) => element.scrollTop);
  /** Runs an action, and waits until a fade of the button has ended and the list had two frames to react. */
  const afterFade = async (name: string, action: () => Promise<void>) => {
    const ended = await line(name).evaluateHandle((element: any) => ({
      fade: new Promise<void>((resolve) => element.addEventListener("transitionend", () => {
        const next = (globalThis as any).requestAnimationFrame;
        next(() => next(() => resolve()));
      }, { once: true })),
    }));
    await action();
    await ended.evaluate(({ fade }) => fade);
  };
  // Low enough that the few sample models do not fit.
  await page.setViewportSize({ width: 1280, height: 360 });
  await page.keyboard.press("ControlOrMeta+n");
  await select(page, "Model").click();
  await last.click();

  await test.step("opening reveals the chosen model below the first screen", async () => {
    await select(page, "Model").click();
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport({ ratio: 1 });
    expect(await top()).toBeGreaterThan(0);
    await octave.screenshot("model-scroll-opened");
  });

  await test.step("at the top, passing over the pins does not pull the list back", async () => {
    await list.hover();
    await page.mouse.wheel(0, -2000);
    await expect.poll(top).toBe(0);
    await expect(last).not.toBeInViewport();
    await afterFade("Pin Brief", () => line("Pin Brief").hover());
    expect(await top()).toBe(0);
    await octave.screenshot("model-scroll-top-hover");
    await afterFade("Pin Brief", () => page.mouse.move(2, 2));
    expect(await top()).toBe(0);
    await expect(last).toBeFocused();
    await expect(line(/^Project default/)).toBeInViewport({ ratio: 1 });
  });

  await test.step("the keys bring the focused line into view, also while the list expands", async () => {
    await page.keyboard.press("ArrowUp");
    await expect(line("Detailed")).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowDown");
    const all = list.getByText("All models", { exact: true });
    await expect(all).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(last).toBeHidden();
    // A few frames after the list starts to grow. The line can take the focus by then, but is still cut off.
    await all.evaluate(async (summary: any) => {
      summary.click();
      for (let frame = 0; frame < 3; frame += 1) await new Promise((next) => (globalThis as any).requestAnimationFrame(next));
      summary.dispatchEvent(new (globalThis as any).KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
    });
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport({ ratio: 1 });
    expect(await top()).toBeGreaterThan(0);
    await octave.screenshot("model-scroll-expanded-by-keys");
  });
  await octave.quit();
});

test("a pin that cannot be saved says so in the list", async ({ lab }) => {
  const octave = await lab.open("model-pin-failure");
  const { page } = octave;
  await page.keyboard.press("ControlOrMeta+n");
  await select(page, "Model").click();
  const core = await octave.app.evaluate(({ app }) => app.getAppMetrics().find(({ name }) => name === "Octave Core")!.pid);
  process.kill(core, "SIGKILL");
  await expect.poll(() => octave.app.evaluate(({ app }) => app.getAppMetrics().some(({ name }) => name === "Octave Core"))).toBe(false);
  const list = modelPicker(page, "Model");
  await list.getByRole("button", { name: "Pin Brief", exact: true }).click();
  await expect(list.getByRole("alert")).toHaveText("Brief was not pinned. Try again.");
  await octave.screenshot("model-picker-pin-failed");
  await octave.app.close();
});

test("open questions support simultaneous threads beside Studio", async ({ lab }) => {
  const octave = await lab.open("questions");
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(1340, 808));
  const { page } = octave;
  await openDiagnostics(octave);
  await openRecords(octave);
  await button(octave, "Edit brief").click();
  await field(octave, "Goal").fill("Choose how the planner works.");
  await field(octave, "Open questions").fill("Should reminders repeat?\nWhat happens when a template changes?\nWho chooses the icon?");
  await page.keyboard.press("Escape");
  await button(octave, "Studio").click();
  await button(octave, "Ask for three directions").click();
  await octave.message.press("ControlOrMeta+Enter");
  await expect(page.locator(".bubble")).toHaveCount(1);
  await octave.finishLatest(3);
  // Each thread keeps the screen that someone moved close to.
  const shown = page.getByRole("complementary", { name: "Design Studio" }).getByRole("heading", { level: 2 });
  const closer = async (name: string) => {
    if (await button(octave, "Fit all").isVisible()) await button(octave, "Fit all").click();
    await page.getByRole("region", { name: "Map of the feature" }).getByRole("group", { name, exact: true }).getByRole("button", { name, exact: true }).click();
  };
  await closer("Calm list");
  await expect(shown).toHaveText("Calm list");
  const tray = button(octave, "3 open questions");
  const list = page.getByRole("dialog", { name: "Open questions" });
  const rows = page.locator(".question-panel summary");
  const box = async (locator: Locator) => (await locator.boundingBox())!;
  const places = async () => [await box(page.locator(".composer")), await box(page.getByTestId("thread"))];

  await test.step("the count stands in the action row, and its list lies over the conversation", async () => {
    const composer = await box(page.locator(".composer"));
    const count = await box(tray);
    const save = await box(button(octave, "Save idea"));
    expect(count.x + count.width).toBeCloseTo(composer.x + composer.width, 0);
    expect(count.y + count.height / 2).toBeCloseTo(save.y + save.height / 2, 0);
    expect(composer.y - count.y - count.height).toBeLessThan(6);
    await page.screenshot({ path: "test-reports/screenshots/questions-collapsed.png", animations: "disabled" });
    const before = await places();
    await tray.click();
    await expect(list).toBeVisible();
    await expect(list).toHaveCSS("opacity", "1");
    expect(await places()).toEqual(before);
    const panel = await box(list);
    expect(panel.y + panel.height).toBeLessThanOrEqual(count.y);
    expect(panel.x + panel.width).toBeCloseTo(count.x + count.width, 0);
    await page.keyboard.press("Escape");
    await expect(list).toBeHidden();
    expect(await places()).toEqual(before);
    await tray.click();
  });

  await test.step("the narrowest conversation has room for the count beside a receipt", async () => {
    const resize = (...size: [number, number]) => octave.app.evaluate(({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(width, height), size);
    await page.keyboard.press("Escape");
    await resize(1060, 700);
    // The window takes its new size in more than one step.
    const clear = () => expect(async () => {
      const [save, count, composer] = [await box(button(octave, "Save idea")), await box(tray), await box(page.locator(".composer"))];
      expect(count.x).toBeGreaterThanOrEqual(save.x + save.width);
      expect(count.x + count.width).toBeCloseTo(composer.x + composer.width, 0);
    }).toPass({ timeout: 3000 });
    await expect.poll(async () => (await box(page.locator(".conversation"))).width).toBe(320);
    await clear();
    await page.screenshot({ path: "test-reports/screenshots/questions-narrow.png", animations: "disabled" });
    await resize(1290, 700);
    await button(octave, "Save idea").click();
    await page.getByRole("dialog", { name: "New idea" }).getByRole("textbox").fill("Group the reminders.");
    await page.getByRole("dialog", { name: "New idea" }).getByRole("button", { name: "Save idea" }).click();
    await expect(page.getByText("Saved to Ideas.")).toBeVisible();
    await clear();
    await button(octave, "Undo").click({ trial: true, timeout: 3000 });
    await page.screenshot({ path: "test-reports/screenshots/questions-receipt.png", animations: "disabled" });
    await resize(1060, 700);
    await expect.poll(async () => (await box(page.locator(".conversation"))).width).toBe(320);
    await clear();
    await resize(1290, 700);
    await button(octave, "Undo").click();
    await resize(1060, 700);
    await expect.poll(async () => (await box(page.locator(".conversation"))).width).toBe(320);
    await tray.click();
    const panel = await box(list);
    expect(panel.x).toBeGreaterThanOrEqual((await box(page.locator(".conversation"))).x);
    expect(panel.y).toBeGreaterThanOrEqual(0);
    await page.screenshot({ path: "test-reports/screenshots/questions-narrow-open.png", animations: "disabled" });
    await resize(1340, 808);
  });

  await test.step("questions expand and collapse smoothly, and at once with reduced motion", async () => {
    // The heights of the first two questions in each frame after a press on one of them.
    const heights = (press: number) => page.locator(".question-panel details").evaluateAll(async (all, index) => {
      const items = all.slice(0, 2) as any[];
      const frames: number[][] = [items.map(item => item.offsetHeight)];
      items[index].querySelector("summary").click();
      const start = performance.now();
      while (performance.now() - start < 350) {
        await new Promise((next) => (globalThis as any).requestAnimationFrame(next));
        frames.push(items.map(item => item.offsetHeight));
      }
      return frames;
    }, press);
    const between = (frames: number[][], item: number) => {
      const [from, to] = [frames[0]![item]!, frames.at(-1)![item]!];
      expect(from).not.toBe(to);
      return frames.filter(frame => frame[item]! > Math.min(from, to) && frame[item]! < Math.max(from, to)).length;
    };
    expect(between(await heights(0), 0)).toBeGreaterThan(2);
    const change = await heights(1);
    for (const item of [0, 1]) expect(between(change, item)).toBeGreaterThan(2);
    await expect(list.getByRole("button", { name: "Comment", exact: true })).toHaveCount(1);
    expect(between(await heights(1), 1)).toBeGreaterThan(2);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await heights(0);
    const still = await heights(1);
    for (const item of [0, 1]) expect(between(still, item)).toBe(0);
    await heights(1);
    await expect(list.getByRole("button", { name: "Comment", exact: true })).toHaveCount(0);
    await page.emulateMedia({ reducedMotion: null });
  });

  await rows.first().click();
  await list.getByRole("button", { name: "Comment", exact: true }).click();
  await field(octave, "Comment").fill("Weekly");
  await page.keyboard.press("Escape");
  await expect(field(octave, "Comment")).toBeHidden();
  await expect(list).toBeVisible();
  const before = (await workspace(octave)).runs.length;
  await list.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(field(octave, "Comment")).toHaveValue("Weekly");
  await button(octave, "Cancel").click();
  expect((await workspace(octave)).runs.length).toBe(before);
  await button(octave, "Start thread").click();
  await expect(page.locator(".focus-tabs button")).toHaveCount(2);
  await tray.click();
  await rows.nth(1).click();
  await button(octave, "Start thread").click();
  await expect(page.locator(".focus-tabs i[data-state=Thinking]")).toHaveCount(2);
  await closer("Bold cards");
  await button(octave, "Main").click();
  await expect(shown).toHaveText("Calm list");
  await button(octave, "Template").click();
  await expect(shown).toHaveText("Bold cards");
  await octave.finishLatest(4);
  await tray.click();
  await rows.first().click();
  await expect.poll(() => page.locator(".question-panel").evaluate(panel => panel.getAnimations({ subtree: true }).length)).toBe(0);
  await page.screenshot({ path: "test-reports/screenshots/questions.png", animations: "disabled" });
  await list.getByRole("button", { name: "Comment", exact: true }).click();
  await field(octave, "Comment").fill("Could we use a weekly reminder?");
  await page.screenshot({ path: "test-reports/screenshots/question-comment.png", animations: "disabled" });
  await octave.finishLatest(4);
  await button(octave, "Queue in Reminders").click();
  await button(octave, "Review in Reminders").click();
  await expect(octave.message).toBeFocused();
  await octave.message.press("ControlOrMeta+Enter");
  await expect(page.locator(".bubble").last()).toContainText("Question: Should reminders repeat?");
  await button(octave, "Main").click();
  await expect(page.locator(".bubble")).toHaveCount(1);
  await octave.finishLatest(4);
  await button(octave, "Reminders").click();
  await expect(octave.reply.last()).toContainText("nothing left this computer");
  await tray.click();
  await rows.first().click();
  await button(octave, "Park for later").click();
  await button(octave, "2 open questions").click();
  await button(octave, "Keep discussing").click();
  await expect(octave.message).toBeFocused();
  await page.screenshot({ path: "test-reports/screenshots/question-settled.png", animations: "disabled" });
  await button(octave, "Finish thread").click();
  await expect(page.locator(".thread-digest")).toContainText("Reminders · Finished");
  await octave.finishLatest(4);
  await page.getByText("Read thread", { exact: true }).click();
  await expect(page.locator(".thread-digest")).toContainText("Could we use a weekly reminder?");
  await page.screenshot({ path: "test-reports/screenshots/question-summary.png", animations: "disabled" });
});

test("answers to several open questions go out in one message, each from the thread of its question", async ({ lab }) => {
  const octave = await lab.open("answers");
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(1060, 808));
  const { page } = octave;
  await openDiagnostics(octave);
  await openRecords(octave);
  await button(octave, "Edit brief").click();
  await field(octave, "Goal").fill("Choose how the planner works.");
  const questions = ["Should reminders repeat?", "What happens when a template changes?", "Who chooses the icon?", "Is the outline on by default?"];
  await field(octave, "Open questions").fill(questions.join("\n"));
  await page.keyboard.press("Escape");
  const list = page.getByRole("dialog", { name: "Open questions" });
  const row = (index: number) => list.locator("details").filter({ hasText: questions[index]! });
  const chips = page.getByRole("list", { name: "Comments in this draft" }).getByRole("listitem");
  const footer = list.locator("footer");
  const shot = async (name: string) => {
    await expect.poll(() => list.evaluate(panel => panel.getAnimations({ subtree: true }).length)).toBe(0);
    await page.screenshot({ path: `test-reports/screenshots/${name}.png`, animations: "disabled" });
  };
  const comment = async (index: number, text: string, home: string) => {
    await row(index).locator("summary").click();
    await button(octave, "Comment").click();
    await field(octave, "Comment").fill(text);
    await button(octave, `Queue in ${home}`).click();
    await expect(row(index)).toContainText(`Queued in ${home}`);
    await expect(list).toBeVisible();
  };
  await octave.message.fill("");
  const runs = (await workspace(octave)).runs.length;
  await button(octave, "4 open questions").click();
  await expect(button(octave, "Done")).toBeVisible();

  await test.step("a failed save keeps the words", async () => {
    await row(0).locator("summary").click();
    await button(octave, "Comment").click();
    await field(octave, "Comment").fill("Weekly.");
    await shot("answers-editor");
    const failSave = await delayNextComment(octave);
    await button(octave, "Queue in Main").click();
    await expect(field(octave, "Comment")).toBeDisabled();
    await failSave();
    await expect(list.getByRole("alert")).toContainText("Your comment was not queued.");
    await expect(field(octave, "Comment")).toHaveValue("Weekly.");
    await field(octave, "Comment").press("ControlOrMeta+Enter");
    await expect(row(0)).toContainText("Queued in Main");
    await expect(row(0)).not.toHaveAttribute("open");
    await expect(row(0).locator("summary")).toBeFocused();
    await expect(list.getByRole("alert")).toHaveCount(0);
  });

  await test.step("two answers wait in Main, and nothing is sent or settled", async () => {
    await comment(1, "Ask once.\nThen remember.", "Main");
    await expect(footer).toContainText("2 queued");
    await row(1).locator("summary").click();
    for (const name of ["Edit comment", "Remove", "Start thread", "Discuss in Main", "Park for later"]) await expect(row(1).getByRole("button", { name, exact: true })).toBeVisible();
    await shot("answers-queued");
    await expect(chips).toHaveCount(2);
    expect((await workspace(octave)).runs).toHaveLength(runs);
    await expect(page.locator(".question-toggle")).toHaveAccessibleName("4 open questions");
  });

  await test.step("a thread takes the answer of its question along, and leaves the others", async () => {
    await comment(2, "The author.", "Main");
    await row(2).locator("summary").click();
    await row(2).getByRole("button", { name: "Start thread", exact: true }).click();
    await expect(chips).toHaveText(["Icon · The author."]);
    await expect(page.locator(".focus-tabs")).toContainText("Main · 2");
    await octave.finishLatest(4);
    await page.locator(".question-toggle").click();
    await row(2).locator("summary").click();
    await expect(row(2).getByRole("button", { name: "Resume thread", exact: true })).toBeVisible();
    await shot("answers-thread");
    await button(octave, "Review in Icon").click();
    await expect(octave.message).toBeFocused();
    await page.screenshot({ path: "test-reports/screenshots/answers-thread-composer.png", animations: "disabled" });
  });

  await test.step("an answer opens from the queue, and stays there when its question is parked", async () => {
    await button(octave, "Main, 2 queued").click();
    await button(octave, "Edit comment: Weekly.").click();
    await expect(field(octave, "Comment")).toBeFocused();
    await field(octave, "Comment").fill("Every week.");
    await button(octave, "Update comment").click();
    await comment(3, "On.", "Main");
    await row(3).locator("summary").click();
    await row(3).getByRole("button", { name: "Park for later", exact: true }).click();
    await expect(row(3)).toContainText("Parked for later · Queued in Main");
    await expect(row(3).getByRole("button")).toHaveText(["Edit comment", "Remove"]);
    await shot("answers-parked");
    await row(3).getByRole("button", { name: "Remove", exact: true }).click();
    await expect(row(3)).toHaveCount(0);
  });

  await test.step("Main sends its two answers together, and the thread keeps its own", async () => {
    await button(octave, "Review in Main").click();
    await expect(list).toBeHidden();
    await expect(octave.message).toBeFocused();
    await page.screenshot({ path: "test-reports/screenshots/answers-composer.png", animations: "disabled" });
    await expect(page.locator(".actions > [role=status]")).toContainText("Sends 2 comments");
    const before = (await workspace(octave)).runs.length;
    await octave.message.press("ControlOrMeta+Enter");
    await expect(page.locator(".bubble").last()).toHaveText(`Question: ${questions[0]}\n\nEvery week.\n\nQuestion: ${questions[1]}\n\nAsk once.\nThen remember.`);
    await expect(chips).toHaveCount(0);
    const { runs: sent, comments } = await workspace(octave);
    expect(sent).toHaveLength(before + 1);
    expect(comments.map(({ text }) => text)).toEqual(["The author."]);
    await expect(page.locator(".question-toggle")).toHaveAccessibleName("3 open questions");
    await octave.finishLatest(4);
    await page.screenshot({ path: "test-reports/screenshots/answers-sent.png", animations: "disabled" });
  });

  await test.step("the thread sends its answer, and Main keeps what waits there", async () => {
    await page.locator(".question-toggle").click();
    await comment(0, "Or daily.", "Main");
    await page.keyboard.press("Escape");
    await button(octave, "Icon, 1 queued").click();
    await octave.message.press("ControlOrMeta+Enter");
    await expect(page.locator(".bubble").last()).toHaveText(`Question: ${questions[2]}\n\nThe author.`);
    expect((await workspace(octave)).comments.map(({ text }) => text)).toEqual(["Or daily."]);
    await octave.finishLatest(4);
  });
});

test("with several briefs, the open questions are those of each brief under its title", async ({ lab }) => {
  let octave = await lab.open("brief-questions");
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(1440, 900));
  await openDiagnostics(octave);
  const save = (brief: Brief) => octave.page.evaluate(([id, next]) => (globalThis as unknown as Window).octave.saveBrief(id, next), [diagnostics, brief] as const);
  const saved = async () => (await workspace(octave)).briefs[diagnostics]!;
  const titles = ["Retry the account check automatically", "Fewer background agent checks", "Clearer wording for errors"];
  const questions = [["How many retries before Octave shows the error?", "What wording should people see while it retries?", "Should the cause appear in the run details?"], ["How long can an agent check be reused?"], []];
  const documentOf = (open: string[]) => `A goal.\n\n${open.length ? `## Open questions\n${open.map((question) => `- ${question}`).join("\n")}\n\n` : ""}## Acceptance checks\n- [ ] It works.`;
  const splitInto = async (open: string[][]) => save({ ...await saved(), plan: { branch: "main", outcomes: open.map((own, i) => ({ id: `brief-${i}`, title: titles[i]!, document: documentOf(own), requires: [], mockups: [] })) } });
  const documents = async () => (await saved()).plan!.outcomes.map(({ document }) => document);
  const count = () => octave.page.locator(".question-toggle");
  const list = () => octave.page.getByRole("dialog", { name: "Open questions" });
  const section = (index: number) => list().getByRole("region", { name: titles[index]! });
  const row = (question: string) => list().locator("details").filter({ hasText: question });
  const inRow = (question: string, name: string) => row(question).getByRole("button", { name, exact: true });
  const shot = async (name: string) => {
    await expect.poll(() => list().evaluate((panel) => panel.getAnimations({ subtree: true }).length)).toBe(0);
    await octave.page.screenshot({ path: `test-reports/screenshots/${name}.png`, animations: "disabled" });
  };

  await test.step("one brief has no bands, and the split leaves its old questions behind", async () => {
    await save({ ...emptyBrief, goal: "Both.", openQuestions: questions.flat().join("\n") });
    await octave.page.reload();
    await openDiagnostics(octave);
    await count().click({ timeout: 5000 });
    await expect(count()).toHaveAccessibleName("4 open questions");
    await expect(list().locator("details")).toHaveCount(4);
    await expect(list().getByRole("heading")).toHaveCount(0);
    await shot("brief-questions-single");
    await octave.page.keyboard.press("Escape");
    expect((await splitInto([[], []])).status).toBe("accepted");
    await expect(count()).toHaveCount(0);
    expect((await saved()).openQuestions).toContain(questions[0]![0]);
    await octave.page.screenshot({ path: "test-reports/screenshots/brief-questions-none.png", animations: "disabled" });
  });

  await test.step("new questions of all briefs show at once, below one band per brief", async () => {
    await splitInto(questions);
    await expect(count()).toHaveAccessibleName("4 open questions");
    await button(octave, "Brief").click();
    await count().click();
    await expect(list().getByRole("heading")).toHaveText([`${titles[0]}3`, `${titles[1]}1`]);
    await expect(section(0).locator("details")).toHaveCount(3);
    await expect(section(1).locator("details")).toHaveCount(1);
    await expect(section(1)).toContainText(questions[1]![0]!);
    await shot("brief-questions-bands");
    const [panel, band, first, second] = await Promise.all([list(), section(0).getByRole("heading"), section(0), section(1)].map(async (part) => (await part.boundingBox())!)) as [Box, Box, Box, Box];
    // Edge to edge, inside of the border.
    expect(band.x - panel.x).toBeCloseTo(1, 0);
    expect(panel.width - band.width).toBeCloseTo(2, 0);
    expect(second.y).toBeCloseTo(first.y + first.height, 0);
  });

  await test.step("the band stays at the top while its questions scroll, until the next one takes its place", async () => {
    await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(1440, 700));
    await row(questions[0]![0]!).locator("summary").click();
    await inRow(questions[0]![0]!, "Comment").click();
    const top = (index: number) => section(index).getByRole("heading").evaluate((band: any) => Math.round(band.getBoundingClientRect().top - band.closest(".question-panel").getBoundingClientRect().top));
    await expect.poll(() => list().evaluate((panel: any) => panel.scrollHeight - panel.clientHeight)).toBeGreaterThan(80);
    await list().evaluate((panel: any) => panel.scrollTo(0, 70));
    expect(await top(0)).toBe(1);
    await expect(section(0).getByRole("heading")).toBeInViewport({ ratio: 1 });
    await shot("brief-questions-scrolled");
    await octave.page.keyboard.press("Escape");
    await row(questions[0]![0]!).locator("summary").click();
    await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(1440, 900));
  });

  await test.step("a queued comment and a parked question stay with their brief", async () => {
    const [question, other] = [questions[0]![2]!, questions[1]![0]!];
    await row(question).locator("summary").click();
    await inRow(question, "Comment").click();
    await field(octave, "Comment").fill("Yes, in the details.");
    await button(octave, "Queue in Main").click();
    await expect(row(question)).toContainText("Queued in Main");
    await row(other).locator("summary").click();
    await shot("brief-questions-queued");
    const before = await documents();
    await inRow(other, "Park for later").click();
    await expect(count()).toHaveAccessibleName("3 open questions");
    await expect(section(1)).toHaveCount(0);
    expect(await documents()).toEqual([before[0], `A goal.\n\n## Acceptance checks\n- [ ] It works.\n\n## Parked for later\n- ${other}`, before[2]]);
    await expect(list().getByRole("alert")).toHaveCount(0);
    await shot("brief-questions-parked");
  });

  await test.step("an answer whose question is parked keeps a row of its own", async () => {
    const question = questions[0]![2]!;
    await row(question).locator("summary").click();
    await inRow(question, "Park for later").click();
    const left = list().getByRole("region", { name: "No longer open" });
    await expect(left).toContainText("Parked for later · Queued in Main");
    await expect(count()).toHaveAccessibleName("2 open questions");
    await shot("brief-questions-left");
    await left.locator("summary").click();
    await left.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(left).toHaveCount(0);
  });

  await test.step("a thread starts from a question, and offers to finish once its brief has settled it", async () => {
    const question = questions[0]![0]!;
    await row(question).locator("summary").click();
    await inRow(question, "Start thread").click();
    await expect(octave.page.locator(".focus-tabs button")).toHaveCount(2);
    await octave.finishLatest(4);
    await expect(octave.page.getByTestId("thread").getByTestId("reply-text").last()).toContainText("nothing left this computer");
    await expect(button(octave, "Finish thread")).toHaveCount(0);
    const brief = await saved();
    const outcomes = brief.plan!.outcomes.map((outcome, i) => i ? outcome : { ...outcome, document: documentOf([questions[0]![1]!]) });
    expect((await save({ ...brief, plan: { ...brief.plan!, outcomes } })).status).toBe("accepted");
    await expect(button(octave, "Finish thread")).toBeVisible();
    await expect(count()).toHaveAccessibleName("1 open question");
    await octave.page.screenshot({ path: "test-reports/screenshots/brief-questions-thread.png", animations: "disabled" });
    await button(octave, "Finish thread").click();
    await expect(octave.page.locator(".thread-digest")).toContainText("Finished");
  });

  await test.step("everything holds after a restart", async () => {
    const before = await documents();
    await octave.app.close();
    octave = await lab.open("brief-questions");
    await openDiagnostics(octave);
    await expect(count()).toHaveAccessibleName("1 open question");
    expect(await documents()).toEqual(before);
    await count().click();
    await expect(list().getByRole("heading")).toHaveText([`${titles[0]}1`]);
  });
});

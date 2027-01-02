import { join } from "node:path";
import type { Locator } from "@playwright/test";
import { emptyBrief } from "@octave/contracts";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { delayNextComment } from "../support/comment-save.ts";
import { expectPrimary, expectWaiting } from "../support/button-colors.ts";
import { holdLaunches } from "../support/held-launches.ts";
import { createShop, mergeWork, openLegacyExperiment } from "../support/implementers.ts";
import { expect, test as base, type Instance, type Lab } from "../support/lab.ts";
import { openPane, paneSettled } from "../support/right-pane.ts";
import { git, write } from "../../packages/core/test/support/repository.ts";
import { StandInAgents, withoutNote } from "../support/stand-ins.ts";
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
const claudeCode: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
const fence = "```";

const question = "Where does the time of a kite flight go, and what makes it **faster without a new sail**?";
const criteria = "- Seconds saved in a full flight\n- Behavior beside another kite";
const findings = `**A full flight can take 296 instead of 427 seconds, 31% less, without a new sail.** Most of that comes from two causes that weren't on your list. With another kite in the air at the same time, it's 554 instead of 834 seconds.

## Where the time goes

Each turn takes about 5.9 s of wind:

| Part | Seconds |
| --- | --- |
| The turn itself, much of it waiting for wind | 4.4 |
| Lifting off | 0.7 |
| Landing | 0.4 |

The rest is preparing and cleaning up, see README.md.

## Worth keeping

- **Tail timer (surprise):** it waits for the *second* gust.
  - Only with a long tail
- **Soft edges:** see [the wind table](https://example.com/wind).

${fence}ts
const tail = "a very long line of code that cannot fit into the narrow pane of an experiment, so it scrolls inside";

const sail = tail;
${fence}

| Kite | Wind | Height | Rope | Remarks about this particular flight |
| --- | --- | --- | --- | --- |
| Diamondshaped | Northwesterly | Extraordinarily | Unbreakable | Uninterruptedly |
`;

/** How many lines of its text a part shows. */
const shownLines = (part: Locator) => part.evaluate((node: any) => node.getBoundingClientRect().height / parseFloat(node.ownerDocument.defaultView.getComputedStyle(node).lineHeight));
const pane = (octave: Instance) => octave.page.locator(".experiment-pane");
const document = (octave: Instance) => pane(octave).locator(".experiment-findings");
const thread = (octave: Instance) => octave.page.getByTestId("thread");
const card = (octave: Instance) => octave.page.getByRole("dialog", { name: "Passage comment" });
const field = (octave: Instance) => octave.page.getByRole("textbox", { name: "Comment", exact: true });
const chips = (octave: Instance) => octave.page.getByRole("list", { name: "Comments in this draft" }).getByRole("listitem");
const button = (octave: Instance, name: string) => octave.page.getByRole("button", { name, exact: true });
const shot = (octave: Instance, name: string) => octave.page.screenshot({ path: `test-reports/screenshots/experiment-${name}.png`, animations: "disabled", scale: "css" });
const resize = async (octave: Instance, width: number, height: number) => {
  await octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size[0]!, size[1]!), [width, height]);
  await expect.poll(() => octave.page.evaluate(() => (globalThis as any).innerWidth)).toBe(width);
};
const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());

/** The words of one highlight inside of one part of the page. */
const marked = (part: Locator, layer = "comment") =>
  part.evaluate((element, name) => [...((globalThis as any).CSS.highlights.get(name) ?? [])].filter((range: any) => element.contains(range.startContainer)).map(String), layer);

/** Where words are on the screen. */
const locate = (part: Locator, words: string) => part.evaluate((element, text) => {
  const page = globalThis as any;
  const walker = page.document.createTreeWalker(element, 4);
  while (walker.nextNode()) {
    const at = walker.currentNode.data.indexOf(text);
    if (at === -1) continue;
    const range = page.document.createRange();
    range.setStart(walker.currentNode, at);
    range.setEnd(walker.currentNode, at + text.length);
    const { left, right, top, height } = range.getBoundingClientRect();
    return { left, right, y: top + height / 2 };
  }
  throw new Error(`Not on the page: ${text}`);
}, words);

/** With the mouse, from the first letter of some words to the last letter of others. */
async function select(octave: Instance, part: Locator, from: string, to = from) {
  await part.getByText(from).last().scrollIntoViewIfNeeded();
  const [start, end] = [await locate(part, from), await locate(part, to)];
  const { mouse } = octave.page;
  await mouse.move(start.left + 0.5, start.y);
  await mouse.down();
  await mouse.move((start.left + end.right) / 2, end.y, { steps: 3 });
  await mouse.move(end.right, end.y, { steps: 3 });
  await mouse.up();
  await expect(field(octave)).toBeFocused();
}

async function comment(octave: Instance, text: string) {
  await field(octave).fill(text);
  await field(octave).press("ControlOrMeta+Enter");
  await expect(card(octave)).toBeHidden();
}

/** An experiment whose agent has its first message and has not answered yet. */
async function prepare(lab: Lab, agents: StandInAgents, profile: string) {
  const octave = await lab.open(profile, { agents: agents.access });
  if (await button(octave, "Stop").isVisible()) await button(octave, "Stop").click();
  await octave.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, createShop(join(lab.root, profile)));
  await octave.page.evaluate(async ([projectId, discussionId, agent, path]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.refreshCatalog();
    await bridge.chooseAgent(discussionId, agent);
    await bridge.review.chooseRepository();
    await bridge.review.saveRepositories(projectId, [path]);
  }, [fixtureIds.octave, fixtureIds.diagnostics, claudeCode, join(lab.root, profile)] as const);
  await octave.row("Octave", "Agent diagnostics").click();
  return octave;
}

test("experiment brief with existing delivery waits for receipt", async ({ lab, agents }) => {
  const octave = await prepare(lab, agents, "experiment-plan");
  const { page } = octave;
  const id = fixtureIds.diagnostics;
  const saved = (await workspace(octave)).briefs[id] ?? emptyBrief;
  const delivery = { id: "flight", title: "Improve flight time", document: "Keep the original sail.", requires: ["trial"], mockups: [] };
  const trial = { id: "trial", title: "Compare kite tails in changing wind", type: "experiment" as const, document: "## Question\nWhich tail is fastest?\n\n## Objective\nShorten the flight.\n\n## Judging criteria\n- Seconds saved", requires: [], mockups: [] };
  const plan = { branch: "main", outcomes: [trial, delivery, { ...delivery, id: "label", title: "Label the reel", document: "Add the size.", requires: [] }] };
  expect((await page.evaluate(([id, brief]) => (globalThis as unknown as Window).octave.saveBrief(id, brief), [id, { ...saved, plan }] as const)).status).toBe("accepted");
  await resize(octave, 1360, 900);
  if (!await page.locator(".brief-plan").isVisible()) await button(octave, "Brief").click();
  const tree = page.getByLabel("Dependency lanes", { exact: true });
  await tree.getByText(trial.title).click();
  await expect(tree).toContainText("Not started");
  await page.locator('.session-toggle[aria-description="Agent diagnostics"]').click();
  const experiment = page.locator(".draft-brief").filter({ hasText: trial.title });
  const implementation = page.locator(".draft-brief").filter({ hasText: delivery.title });
  await expect(experiment.locator('[data-icon="experiment"]')).toBeVisible();
  await expect(implementation.locator('[data-icon="brief"]')).toBeVisible();
  await expect(experiment).toHaveAttribute("aria-pressed", "true");
  await shot(octave, "creation");
  await implementation.click();
  await expect(experiment).toHaveAttribute("aria-pressed", "false");
  await expect(experiment.locator('[data-icon="experiment"]')).toBeVisible();
  await expect(implementation).toHaveAttribute("aria-pressed", "true");
  await shot(octave, "implementation-selected");
  await expect(button(octave, "Review handoff")).toBeDisabled();
  await tree.getByText(trial.title).click();
  await button(octave, "Edit").click();
  const kind = page.getByRole("combobox", { name: "Brief type" });
  await kind.click();
  await page.getByRole("option", { name: "Implementation" }).click();
  await expect(page.getByLabel("Edit brief")).toHaveValue(trial.document);
  await kind.click();
  await page.getByRole("option", { name: "Experiment" }).click();
  await page.getByLabel("Edit brief").fill(trial.document + "\n- Stability in gusts");
  await button(octave, "Save").click();
  await expect(page.locator(".plan-page")).toContainText("Stability in gusts");
  await button(octave, "Changes").click();
  await shot(octave, "revision");
  await button(octave, "Changes").click();
  await button(octave, "Review handoff").click();
  const dialog = page.getByRole("dialog", { name: "Handoff" });
  await expect(dialog).toContainText("Stability in gusts");
  await expect(button(octave, "Approve & start")).toBeEnabled();
  await shot(octave, "handoff");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(button(octave, "Edit")).toBeVisible();
  await button(octave, "Review handoff").click();
  const start = dialog.locator("footer .primary");
  await expectPrimary(start, (state) => shot(octave, `start-${state}`));
  const launches = await holdLaunches(octave);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expectWaiting(start);
  await shot(octave, "start-waiting");
  await page.keyboard.press("ControlOrMeta+Enter");
  expect(await launches.asked()).toBe(1);
  await launches.fail();
  await expect(dialog.locator("footer [role=alert]")).toHaveText("Nothing was started. Try again.");
  await expectPrimary(start);
  await shot(octave, "start-failed");
  await launches.release();
  await start.click();
  const claude = await agents.claude(text => text.includes("Run only the experiment"));
  const message = await claude.message(1);
  claude.takes(message);
  claude.init();
  claude.says("Neither tail saved time.");
  claude.result([message], 100);
  claude.idle();
  await octave.row("Octave", "Agent diagnostics").click();
  if (!await page.locator(".brief-plan").isVisible()) await button(octave, "Brief").click();
  await tree.getByText(trial.title).click();
  await expect(button(octave, "Edit")).toHaveCount(0);
  await expect(button(octave, "Submit findings")).toBeEnabled();
  await expect(tree).toContainText("Findings ready");
  await shot(octave, "submit");
  await page.keyboard.press("Meta+Enter");
  await expect(tree).toContainText("✓ Done");
  await tree.getByText(delivery.title).click();
  await expect(button(octave, "Review handoff")).toBeEnabled();
  await expect(page.locator(".plan-page")).toContainText(delivery.document);
  expect((await workspace(octave)).implementations).toHaveLength(1);
});

test("a finished experiment stands out from running, unshared and merged briefs", async ({ lab, agents }) => {
  test.setTimeout(240_000);
  const octave = await prepare(lab, agents, "experiment-done");
  // Octave merges into main only while nothing there is uncommitted.
  const shop = join(lab.root, "experiment-done");
  git(shop, "reset", "--quiet", "--hard");
  git(shop, "clean", "--quiet", "--force", "notes.txt");
  const { page } = octave;
  const id = fixtureIds.diagnostics;
  const brief = (id: string, title: string, requires: string[] = []) => ({ id, title, document: `Build ${id}.`, requires, mockups: [] });
  const trial = (id: string, title: string) => ({ ...brief(id, title), type: "experiment" as const, document: `## Question\nWhat about ${id}?\n\n## Objective\nShorten the flight.\n\n## Judging criteria\n- Seconds saved` });
  const tails = trial("tails", "Compare kite tails in changing wind");
  const delivery = brief("delivery", "Improve the flight time", ["tails"]);
  const label = brief("label", "Label the reel");
  const lines = trial("lines", "Test lightweight braided lines across several kites and unusually strong winds");
  const frames = trial("frames", "Measure flexible frames");
  const reels = trial("reels", "Try larger reels");
  const outcomes = [tails, delivery, label, lines, frames, reels];
  await page.evaluate(async ([id, brief]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.completion.saveDelivery((await bridge.getWorkspace()).repositories[0]!.id, { mode: "local", targetRef: "refs/heads/main", removesCheckout: false, method: "squash" });
    await bridge.saveBrief(id, brief);
  }, [id, { ...((await workspace(octave)).briefs[id] ?? emptyBrief), plan: { branch: "main", outcomes } }] as const);
  await resize(octave, 1360, 900);

  const tree = page.getByLabel("Dependency lanes", { exact: true });
  const row = ({ title }: { title: string }) => tree.getByRole("button", { name: title });
  const badge = (item: { title: string }) => row(item).locator("small");
  const shown = page.locator(".plan-page");
  const discuss = async () => {
    await octave.openRow("Octave", "Agent diagnostics");
    if (!await page.locator(".brief-plan").isVisible()) await button(octave, "Brief").click();
  };
  /** The next program that gets this, and its answer when the test wants it. */
  const agent = async (words: string) => {
    const claude = await agents.claude(text => text.includes(words));
    const message = await claude.message(1);
    claude.takes(message);
    claude.init();
    return { folder: claude.folder, answer(text: string) { claude.says(text); claude.result([message], 100); claude.idle(); } };
  };
  const launch = async (item: typeof tails | typeof label) => {
    await discuss();
    await row(item).click();
    await button(octave, "Review handoff").click();
    const dialog = page.getByRole("dialog");
    const start = dialog.getByRole("button", { name: /^(Approve & start|Start)/ });
    await expect(start).toBeEnabled();
    await start.click();
    await expect(dialog).toHaveCount(0);
    const work = await agent(`${"type" in item ? "Run only the experiment" : "Implement the approved brief"} “${item.title}”`);
    await discuss();
    return work;
  };
  /** Discussion answers what it got, so that it can take the next findings. */
  const share = async (item: typeof tails, report: string) => {
    await row(item).click();
    await button(octave, "Submit findings").click();
    await expect(badge(item)).toHaveText("✓ Done");
    (await agent(`\n\n${report}\n\nUse this as evidence only.`)).answer("Noted.");
    await expect(button(octave, "Stop")).toBeHidden();
  };
  const merge = async (item: typeof label) => {
    const { folder, answer } = await launch(item);
    write(folder, { [`src/${item.id}.ts`]: "export const done = true;\n" });
    git(folder, "add", "--all");
    git(folder, "commit", "--quiet", "--message", item.title);
    answer("Built.");
    const { discussionId } = (await workspace(octave)).implementations.at(-1)!;
    await expect.poll(async () => (await workspace(octave)).runs.find(run => run.discussionId === discussionId)?.status).toBe("completed");
    await mergeWork(octave, discussionId, item.title);
    await expect(badge(item)).toHaveText("Merged into main");
  };
  const experiment = async ({ title }: { title: string }) => (await workspace(octave)).implementations.find(({ scope }) => scope.title === title)!;
  const runsOf = async (item: { title: string }) => {
    const { discussionId } = await experiment(item);
    return (await workspace(octave)).runs.filter(run => run.discussionId === discussionId).length;
  };

  await test.step("a refused submission keeps the findings, and a retry needs no new run", async () => {
    const work = await launch(tails);
    await expect(badge(tails)).toHaveText("Running");
    await expect(button(octave, "Submit findings")).toHaveCount(0);
    await octave.message.fill("Look at the wind first.");
    await octave.message.press("ControlOrMeta+Enter");
    const busy = await agent("Look at the wind first.");
    work.answer("Neither tail saved time.");
    await expect(badge(tails)).toHaveText("Findings ready");
    await button(octave, "Submit findings").click();
    await expect(shown.getByRole("alert")).toContainText("Could not submit findings.");
    await expect(badge(tails)).toHaveText("Findings ready");
    await expect(shown).toContainText("Neither tail saved time.");
    expect((await experiment(tails)).scope.experiment!.shares).toHaveLength(0);
    await shot(octave, "done-refused");
    busy.answer("It is steady.");
    await expect(button(octave, "Stop")).toBeHidden();
    await share(tails, "Neither tail saved time.");
    await expect(shown.getByRole("alert")).toHaveCount(0);
    expect(await runsOf(tails)).toBe(1);
  });

  await merge(delivery);
  await merge(label);
  (await launch(lines)).answer("Braided lines hold.");
  await share(lines, "Braided lines hold.");
  (await launch(frames)).answer("The frame bends.");
  await launch(reels);

  await test.step("every state has its own words at the default width", async () => {
    await expect(tree.locator(".plan-row small")).toHaveText(["✓ Done", "Merged into main", "Merged into main", "✓ Done", "Findings ready", "Running"]);
    await expect(tree.locator('.plan-row [data-icon="experiment"]')).toHaveCount(4);
    expect(await tree.evaluate((node: any) => node.getBoundingClientRect().width)).toBe(205);
    for (const [item, name] of [[tails, "dependent"], [lines, "independent"], [frames, "ready"], [reels, "running"], [delivery, "merged"]] as const) {
      await row(item).click();
      await page.mouse.move(1200, 700);
      await shot(octave, `done-${name}-selected`);
      await page.locator(".brief-plan").screenshot({ path: `test-reports/screenshots/experiment-done-${name}-pane.png`, animations: "disabled", scale: "css" });
      for (const state of await tree.locator(".plan-row small").all()) expect(await state.evaluate((node: any) => node.getBoundingClientRect().right <= node.closest("aside").getBoundingClientRect().right)).toBe(true);
    }
    await row(lines).click();
    await tree.evaluate((node: any) => { node.style.filter = "grayscale(1)"; });
    await tree.screenshot({ path: "test-reports/screenshots/experiment-done-without-color.png", animations: "disabled", scale: "css" });
    await tree.evaluate((node: any) => { node.style.filter = ""; });
  });

  await test.step("a finished experiment opens its findings and sends nothing again", async () => {
    await row(tails).click();
    await expect(shown).toContainText("Brief 1 of 6 · Experiment · Findings shared");
    await expect(shown).toContainText("Neither tail saved time.");
    await expect(button(octave, "Submit findings")).toHaveCount(0);
    await page.reload();
    await discuss();
    await expect(badge(tails)).toHaveText("✓ Done");
    await expect(tree.locator(".plan-row")).toContainText(outcomes.map(({ title }) => title));
    expect((await experiment(tails)).scope.experiment!.shares).toHaveLength(1);
  });

  await test.step("a later report has to be shared as well", async () => {
    await octave.openRow("Octave", tails.title);
    await octave.message.fill("Try a longer tail.");
    await octave.message.press("ControlOrMeta+Enter");
    const again = await agent("Try a longer tail.");
    await discuss();
    await expect(badge(tails)).toHaveText("Running");
    again.answer("The longer tail saved four seconds.");
    await expect(badge(tails)).toHaveText("Findings ready");
    await expect(badge(lines)).toHaveText("✓ Done");
    await share(tails, "The longer tail saved four seconds.");
    expect((await experiment(tails)).scope.experiment!.shares).toHaveLength(2);
  });
});

test("the sidebar tells experiments from other briefs and implementations", async ({ lab, agents }) => {
  test.setTimeout(180_000);
  const octave = await prepare(lab, agents, "experiment-sidebar");
  const { page } = octave;
  const id = fixtureIds.diagnostics;
  const brief = (id: string, title: string) => ({ id, title, document: `Build ${id}.`, requires: [], mockups: [] });
  const trial = (id: string, title: string) => ({ ...brief(id, title), type: "experiment" as const, document: `## Question\nWhat about ${id}?\n\n## Objective\nWrite faster.\n\n## Judging criteria\n- Seconds saved` });
  const [short, long, noisy] = [trial("short", "Voice input with short phrases"), trial("long", "Voice input with long phrases"), trial("noisy", "Voice input in noisy rooms")];
  const [messages, search] = [brief("messages", "Voice input for messages"), brief("search", "Voice input for search")];
  const outcomes = [short, long, noisy, messages, search];
  await page.evaluate(([id, brief]) => (globalThis as unknown as Window).octave.saveBrief(id, brief),
    [id, { ...((await workspace(octave)).briefs[id] ?? emptyBrief), plan: { branch: "main", outcomes } }] as const);
  await resize(octave, 1360, 900);

  const sidebar = page.locator(".sidebar");
  const session = (title: string, list = ".sessions") => page.locator(`${list} .discussion`).filter({ hasText: title });
  const draft = (title: string) => page.locator(".draft-brief").filter({ hasText: title });
  const sign = (row: Locator, name: string) => row.locator(`> svg[data-icon="${name}"]`);
  const picture = (name: string) => sidebar.screenshot({ path: `test-reports/screenshots/experiment-sidebar-${name}.png`, animations: "disabled", scale: "device" });
  const review = async ({ title }: { title: string }) => {
    await octave.openRow("Octave", "Agent diagnostics");
    if (!await page.locator(".brief-plan").isVisible()) await button(octave, "Brief").click();
    await page.getByLabel("Dependency lanes", { exact: true }).getByRole("button", { name: title }).click();
    await button(octave, "Review handoff").click();
    const dialog = page.getByRole("dialog");
    const start = dialog.getByRole("button", { name: /^(Approve & start|Start)/ });
    await expect(start).toBeEnabled();
    return { dialog, start };
  };
  /** Its agent, once it has the brief. */
  const agent = async (words: string) => {
    const claude = await agents.claude(text => text.includes(words));
    const message = await claude.message(1);
    claude.takes(message);
    claude.init();
    return { claude, message };
  };
  const launch = async (item: typeof short | typeof messages) => {
    const { dialog, start } = await review(item);
    await start.click();
    await expect(dialog).toHaveCount(0);
    return agent(`“${item.title}”`);
  };

  // Briefs that need nothing else are in the sidebar once the first one has a session.
  await launch(messages);
  await test.step("a Handoff that fails before there is a session leaves the outline", async () => {
    const { dialog, start } = await review(short);
    const launches = await holdLaunches(octave);
    await start.click();
    await expect.poll(() => launches.asked()).toBe(1);
    await launches.fail();
    await expect(dialog.getByRole("alert")).toHaveText("Nothing was started. Try again.");
    await launches.release();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(sign(draft(short.title), "experiment")).toBeVisible();
    await expect(sign(draft(search.title), "brief")).toBeVisible();
    await expect(page.locator('.sidebar [data-icon="experimentSession"]')).toHaveCount(0);
    await picture("before-handoff");
  });

  const asking = await launch(short);
  const failing = await launch(long);
  const push = { name: "Bash", input: { command: "git push" } };
  asking.claude.usesTool("push", push);
  void asking.claude.asks("push", push);
  await expect(session(short.title)).toContainText("Question");
  failing.claude.result([failing.message], 100, { is_error: true, result: "API Error: 500", terminal_reason: "api_error" });
  failing.claude.idle();
  await expect(session(long.title)).toContainText("Failed");

  await test.step("all four kinds of rows differ in sign and name, and keep their height", async () => {
    await expect(session(short.title)).toHaveAccessibleName(`Experiment session ${short.title} Question`);
    await expect(session(long.title)).toHaveAccessibleName(`Experiment session ${long.title} Failed`);
    await expect(session(messages.title)).toHaveAccessibleName(`Implementation ${messages.title} Working Claude Code`);
    await expect(draft(noisy.title)).toHaveAccessibleName(`Experiment brief: ${noisy.title}, Not started`);
    await expect(draft(search.title)).toHaveAccessibleName(`Brief: ${search.title}, Not started`);
    const rows = [[session(short.title), "experimentSession"], [session(long.title), "experimentSession"], [session(messages.title), "implementation"], [draft(noisy.title), "experiment"], [draft(search.title), "brief"]] as const;
    const left = (await sign(...rows[0]).boundingBox())!.x;
    for (const [row, name] of rows) {
      await expect(row.locator("> svg")).toHaveCount(1);
      expect((await sign(row, name).boundingBox())!.x).toBe(left);
      expect((await row.boundingBox())!.height).toBe(35);
    }
    await page.mouse.move(1200, 700);
    await picture("all-kinds");
  });

  await test.step("the flask stays filled in both lists while selected", async () => {
    for (const { title } of [short, long]) {
      await expect(sign(session(title, ".recent-list"), "experimentSession")).toBeVisible();
      await session(title).locator(".title").click();
      for (const list of [".sessions", ".recent-list"]) {
        await expect(session(title, list)).toHaveAttribute("aria-current", "true");
        await expect(sign(session(title, list), "experimentSession")).toBeVisible();
      }
      await page.mouse.move(1200, 700);
      await picture(title === short.title ? "question-selected" : "failed-selected");
    }
  });

  await test.step("signs, states and the keyboard work in a narrow sidebar", async () => {
    const usual: string = await sidebar.evaluate((node: any) => node.style.width);
    // As wide as the mockup, to compare them.
    await sidebar.evaluate((node: any) => { node.style.width = "310px"; });
    await picture("wide");
    await sidebar.evaluate((node: any) => { node.style.width = "200px"; });
    // In the project, the question is a button of its own beside the row.
    const ask = page.locator(".sessions .session-row").filter({ hasText: short.title }).locator(".quick-badge");
    const rows = [session(short.title), session(long.title), draft(noisy.title), draft(search.title), session(short.title, ".recent-list"), session(long.title, ".recent-list")];
    for (const [row, state] of rows.map((row, index) => [row, index ? row.locator("> small") : ask] as const)) {
      await row.scrollIntoViewIfNeeded();
      await expect(row.locator("> svg")).toBeInViewport({ ratio: 1 });
      await expect(state).toBeInViewport({ ratio: 1 });
      expect(await state.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    }
    const recent = page.locator(".recent-list .discussion");
    await recent.first().focus();
    await page.keyboard.press("ArrowDown");
    await expect(recent.nth(1)).toBeFocused();
    await draft(noisy.title).focus();
    await page.keyboard.press("Enter");
    await expect(draft(noisy.title)).toHaveAttribute("aria-pressed", "true");
    await picture("narrow");
    await session(long.title).focus();
    await page.keyboard.press("Enter");
    await expect(session(long.title)).toHaveAttribute("aria-current", "true");
    await sidebar.evaluate((node: any, width) => { node.style.width = width; }, usual);
  });

  await test.step("another try, its end and a reload keep it filled", async () => {
    await octave.message.fill("Try it once more.");
    await octave.message.press("ControlOrMeta+Enter");
    const { claude, message } = await agent("Try it once more.");
    await expect(session(long.title)).toContainText("Working");
    await expect(sign(session(long.title), "experimentSession")).toBeVisible();
    await page.mouse.move(1200, 700);
    await picture("retry");
    claude.says("Long phrases save four seconds.");
    claude.result([message], 100);
    claude.idle();
    await expect(session(long.title)).not.toContainText("Working");
    await page.reload();
    await expect(sign(session(long.title), "experimentSession")).toBeVisible();
    await expect(sign(session(messages.title), "implementation")).toBeVisible();
  });
});

async function start(lab: Lab, agents: StandInAgents, profile: string, brief = { question, criteria }) {
  const octave = await prepare(lab, agents, profile);
  await openLegacyExperiment(octave, claudeCode, brief);
  await expect.poll(async () => (await workspace(octave)).implementations.length).toBe(1);
  const work = (await workspace(octave)).implementations[0]!;
  let claude = await agents.claude(work.scope.markdown);
  let message = await claude.message(1);
  claude.takes(message);
  claude.init();
  return {
    octave, work,
    answer(text: string) {
      claude.says(text);
      claude.result([message], 100);
      claude.idle();
    },
    /** What the person sent next, taken by the agent. Each turn has a program of its own. */
    async next(words: string) {
      claude = await agents.claude((text) => withoutNote(text).endsWith(words));
      message = await claude.message(1);
      claude.takes(message);
      claude.init();
      return withoutNote(message.text);
    },
  };
}

test("an experiment shows its brief, findings and delivery brief as Markdown", async ({ lab, agents }) => {
  const { octave, answer } = await start(lab, agents, "experiment-markdown");
  const { page } = octave;
  await resize(octave, 1280, 860);

  await test.step("the whole brief before the first findings", async () => {
    await expect(pane(octave).locator("strong")).toHaveText("faster without a new sail");
    await expect(pane(octave).getByRole("listitem")).toHaveText(["Seconds saved in a full flight", "Behavior beside another kite"]);
    await expect(pane(octave).getByText("What to judge", { exact: true })).toBeVisible();
    await expect(pane(octave).getByRole("heading")).toHaveCount(0);
    await expect(button(octave, "Show all")).toHaveCount(0);
    await shot(octave, "before-findings");
  });

  answer(findings);
  await expect(document(octave).getByRole("heading")).toHaveText(["Where the time goes", "Worth keeping"]);
  await expect(button(octave, "Stop")).toBeHidden();

  await test.step("one document without symbols", async () => {
    const text = await document(octave).innerText();
    for (const symbol of ["**", "##", "| ---", fence]) expect(text).not.toContain(symbol);
    await expect(document(octave).locator("pre")).toHaveCount(1);
    await expect(document(octave).locator("pre")).toContainText("const sail = tail;");
    await expect(document(octave).locator("li li")).toHaveText("Only with a long tail");
    expect(text.split("A full flight can take").length).toBe(2);
    const style = (part: Locator) => part.evaluate((node) => {
      const { fontSize, fontWeight, borderTopWidth, whiteSpace } = (globalThis as any).getComputedStyle(node);
      return { size: parseFloat(fontSize), fontWeight, borderTopWidth, whiteSpace };
    });
    const paragraphs = document(octave).locator(".markdown > p");
    const [lead, body] = [await style(paragraphs.first()), await style(paragraphs.nth(1))];
    expect(lead.size).toBeGreaterThan(body.size);
    for (const { size, ...plain } of [lead, body]) expect(plain, `${size}px`).toEqual({ fontWeight: "400", borderTopWidth: "0px", whiteSpace: "normal" });
    await shot(octave, "findings");
  });

  await test.step("the question above them opens with the keyboard", async () => {
    const brief = pane(octave).getByRole("region", { name: "Experiment brief" });
    await expect(brief).toContainText("Where does the time of a kite flight go");
    await expect(brief).not.toContainText("What to judge");
    // Two lines, and nothing below them but the padding of the card.
    expect(await shownLines(brief.locator(".clamped-text"))).toBeCloseTo(2, 0);
    await button(octave, "Show all").focus();
    await page.keyboard.press("Enter");
    await expect(brief.getByRole("listitem")).toHaveCount(2);
    await expect(button(octave, "Show less")).toBeFocused();
    await shot(octave, "brief-open");
    await page.keyboard.press("Space");
    await expect(brief).not.toContainText("What to judge");
  });

  await test.step("wide parts scroll by themselves in the narrowest pane", async () => {
    await resize(octave, 900, 860);
    expect((await pane(octave).boundingBox())!.width).toBeLessThanOrEqual(336);
    const overflow = (part: Locator) => part.evaluate((node: any) => node.scrollWidth - node.clientWidth);
    expect(await overflow(pane(octave).locator("article"))).toBe(0);
    expect(await overflow(document(octave).locator("pre"))).toBeGreaterThan(0);
    expect(await overflow(document(octave).locator(".table").last())).toBeGreaterThan(0);
    await document(octave).locator("pre").scrollIntoViewIfNeeded();
    await shot(octave, "narrow");
    await resize(octave, 1280, 860);
  });

  await test.step("a link shows where it leads", async () => {
    await document(octave).getByRole("link", { name: "the wind table" }).click();
    const address = page.getByRole("dialog", { name: "Link address" }).filter({ visible: true });
    await expect(address).toContainText("https://example.com/wind");
    await expect(address.getByRole("button", { name: "Open in browser" })).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
  });

  await test.step("the same Markdown in Discussion, and the original text is what was shared", async () => {
    await button(octave, "Share findings").click();
    const shared = page.locator(".experiment-card");
    await expect(shared.locator("strong").first()).toContainText("A full flight can take 296");
    const [update, toggle] = [(await shared.getByText("Experiment · Update 1").boundingBox())!, (await shared.getByRole("button", { name: "Show all" }).boundingBox())!];
    expect(update.y + update.height).toBeLessThanOrEqual(toggle.y);
    const entries = (await workspace(octave)).entries;
    expect(entries.some(({ text }) => text.includes(findings.trim()))).toBe(true);
    await shot(octave, "card");
    await shared.getByRole("button", { name: "Show all" }).click();
    await expect(shared.getByRole("heading")).toHaveText(["Where the time goes", "Worth keeping"]);
    expect((await shared.innerText()).split("A full flight can take").length).toBe(2);
    await expect(shared.locator("pre")).toContainText("const sail = tail;");
    await shared.scrollIntoViewIfNeeded();
    await shot(octave, "card-open");
    // The person is rewriting this file in their own checkout. The agent wrote about the one in the experiment.
    await shared.getByRole("button", { name: "README.md" }).click();
    const preview = page.getByRole("complementary", { name: "File preview" });
    await expect(preview).toContainText("Shop");
    await expect(preview).not.toContainText("which I am rewriting");
    await page.keyboard.press("Escape");
    await expect(preview).toHaveCount(0);
    await shared.getByRole("button", { name: "Review delivery brief" }).click();
  });

  await test.step("the delivery brief is rendered, and edited as it was written", async () => {
    const delivery = "Use a **long** tail.\n\n- [ ] It turns\n- [ ] It lands";
    await button(octave, "Define delivery requirements").click();
    const source = page.getByLabel("Delivery requirements and acceptance checks");
    await source.fill(delivery);
    await button(octave, "Save revision").click();
    await expect(pane(octave).locator("strong")).toHaveText("long");
    await expect(pane(octave).getByRole("listitem")).toHaveCount(2);
    await shot(octave, "delivery");
    await button(octave, "Edit brief").click();
    await expect(source).toHaveValue(delivery);
    await button(octave, "Review latest revision").click();
    // The reply to the shared findings can still be on its way in Discussion.
    if (await button(octave, "Stop").isVisible()) await button(octave, "Stop").click();
    await pane(octave).getByRole("button", { name: "Handoff…" }).click();
    await button(octave, "Start implementation").click();
    await expect(pane(octave)).toContainText("Experiment retained");
    await pane(octave).getByText("Review experiment findings").click();
    await expect(document(octave).getByRole("heading")).toHaveText(["Where the time goes", "Worth keeping"]);
    await expect(pane(octave).locator("pre")).toContainText("const sail = tail;");
    await shot(octave, "retained");
  });
  await octave.quit();
});

test("a comment on the findings goes to the agent of the experiment once", async ({ lab, agents }) => {
  const { octave, answer, next, work } = await start(lab, agents, "experiment-comments");
  const { page } = octave;
  await resize(octave, 1400, 860);
  answer(findings);
  await expect(button(octave, "Stop")).toBeHidden();

  await select(octave, document(octave), "Lifting off", "Landing");
  await field(octave).press("ControlOrMeta+Enter");
  await expect(card(octave)).toBeVisible();
  await shot(octave, "note");
  await comment(octave, "Why so long?");
  await select(octave, document(octave), "gust");
  await comment(octave, "Which one?");

  const quotes = ["Lifting off\t0.7\nLanding", "gust"];
  const words = (texts: string[]) => texts.map((text) => text.replace(/\s/g, ""));
  for (const part of [document(octave), thread(octave)]) expect(words(await marked(part)).sort()).toEqual(words(quotes).sort());
  await expect(chips(octave)).toHaveText(["Why so long?", "Which one?"]);
  await expect(button(octave, "2 comments in your message")).toBeVisible();
  await shot(octave, "commented");

  const gust = await locate(document(octave), "gust");
  await page.mouse.click((gust.left + gust.right) / 2, gust.y);
  await expect(field(octave)).toHaveValue("Which one?");
  expect(await marked(document(octave), "comment-open")).toEqual(["gust"]);
  await field(octave).press("Escape");
  // From the message, a comment on these findings opens beside it.
  await button(octave, "Edit comment: Why so long?").click();
  await expect(document(octave).getByRole("dialog")).toBeVisible();
  await expect(field(octave)).toHaveValue("Why so long?");
  await field(octave).press("Escape");

  await button(octave, "2 comments in your message").click();
  await expect(octave.message).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Enter");
  expect(await next("Which one?")).toBe("> Lifting off\t0.7\n> Landing\n\nWhy so long?\n\n> gust\n\nWhich one?");
  await expect(chips(octave)).toHaveCount(0);
  await expect(pane(octave).locator(".pending")).toHaveCount(0);
  for (const part of [document(octave), thread(octave)]) expect(await marked(part)).toEqual([]);

  // The expanded Studio takes the whole window, and gives the pane back afterwards.
  await page.evaluate(async (discussionId) => {
    await (globalThis as unknown as Window).octave.designs.add({ revisionId: "kite", discussionId, title: "Kite", html: "<h1>Kite</h1>", source: { kind: "paste" }, place: { type: "separate" } });
  }, work.discussionId);
  await page.locator(".conversation").getByRole("button", { name: "Design Studio" }).first().click();
  await button(octave, "Expand Studio").click();
  await expect(pane(octave)).toBeHidden();
  await expect(octave.message).toBeHidden();
  await shot(octave, "studio-expanded");
  await button(octave, "Conversation").click();
  await expect(octave.message).toBeFocused();
  await expect(pane(octave)).toBeVisible();
  await octave.quit();
});

test("comments and open notes outlive newer findings, a closed pane, a failed save and sharing", async ({ lab, agents }) => {
  const { octave, answer, next, work } = await start(lab, agents, "experiment-keeps");
  await resize(octave, 1400, 860);
  answer("The flexible frame keeps the edges soft.");
  await expect(button(octave, "Stop")).toBeHidden();
  // One line is all there is, and it stands there once.
  await expect(document(octave).locator(".markdown")).toHaveText("The flexible frame keeps the edges soft.");

  await test.step("a failed save returns with its words after the pane was closed and another session was open", async () => {
    const failSave = await delayNextComment(octave);
    await select(octave, document(octave), "flexible");
    await field(octave).fill("How flexible?");
    await button(octave, "Close pane").click();
    await expect(pane(octave)).toHaveCount(0);
    await failSave();
    await button(octave, "Open latest findings").click();
    await expect(field(octave)).toHaveValue("How flexible?");
    await expect(card(octave).getByRole("alert")).toHaveText("Not saved. Try again.");
    await octave.row("OES", "Passenger types").click();
    await expect(card(octave)).toBeHidden();
    await octave.row("Octave", work.scope.title).click();
    await expect(field(octave)).toHaveValue("How flexible?");
    await field(octave).press("ControlOrMeta+Enter");
    await expect(chips(octave)).toHaveText(["How flexible?"]);
  });

  await test.step("an open note keeps its words when newer findings arrive", async () => {
    await octave.message.fill("Try a rigid one.");
    await button(octave, "Remove comment: How flexible?").click();
    await octave.message.press("ControlOrMeta+Enter");
    expect(await next("Try a rigid one.")).toBe("Try a rigid one.");
    await select(octave, document(octave), "edges");
    await field(octave).fill("All of them?");
    answer("## Rigid\n\nIt hides the wind.");
    await expect(document(octave).getByRole("heading")).toHaveText("Rigid");
    await expect(field(octave)).toHaveValue("All of them?");
    await expect(card(octave).locator("blockquote")).toHaveText("edges");
    await field(octave).press("ControlOrMeta+Enter");
    await expect(chips(octave)).toHaveText(["All of them?"]);
    await expect(octave.message).toBeFocused();
  });

  await test.step("the comment opens at its passage in the conversation", async () => {
    await button(octave, "Edit comment: All of them?").click();
    await expect(thread(octave).getByRole("dialog", { name: "Passage comment" })).toBeVisible();
    expect(await marked(thread(octave), "comment-open")).toEqual(["edges"]);
    await field(octave).press("Escape");
  });

  await test.step("sharing leaves it with the experiment", async () => {
    await expect(button(octave, "Stop")).toBeHidden();
    await button(octave, "Share findings").click();
    const shared = octave.page.locator(".experiment-card");
    await expect(shared.getByRole("heading", { name: "Rigid" })).toBeVisible();
    await expect(shared.getByRole("button", { name: "Show all" })).toHaveCount(0);
    await expect(chips(octave)).toHaveCount(0);
    const { comments, entries } = await workspace(octave);
    expect(comments).toEqual([expect.objectContaining({ discussionId: work.discussionId, text: "All of them?" })]);
    expect(entries.some(({ text }) => text.includes("All of them?"))).toBe(false);
    await octave.row("Octave", work.scope.title).click();
    await expect(chips(octave)).toHaveText(["All of them?"]);
  });
  await octave.quit();
});

test("a long question is cut to three lines, and plain text keeps its lines", async ({ lab, agents }) => {
  const long = Array.from({ length: 12 }, (_, index) => `Line ${index + 1} of the question about the kite`).join("\n");
  const { octave, answer } = await start(lab, agents, "experiment-plain", { question: long, criteria: "Keep it soft." });
  answer("First line\nSecond line\n\nThird line");
  const brief = pane(octave).getByRole("region", { name: "Experiment brief" });
  await expect(brief).toBeVisible();
  const text = brief.locator(".clamped-text");
  expect(await shownLines(text)).toBeCloseTo(3, 0);
  await shot(octave, "long-question");
  await button(octave, "Show all").click();
  await expect(brief).toContainText("Keep it soft.");
  expect(await shownLines(text)).toBeGreaterThan(11);

  await expect(document(octave).locator("p")).toHaveText(["First line\nSecond line", "Third line"], { useInnerText: true });
  const [first, second] = [(await document(octave).locator("p").first().boundingBox())!, (await document(octave).locator("p").last().boundingBox())!];
  expect((await shownLines(document(octave).locator("p").first())) / (await shownLines(document(octave).locator("p").last()))).toBeGreaterThan(1.5);
  expect(second.y).toBeGreaterThan(first.y + first.height);
  await octave.quit();
});

const divider = (octave: Instance) => pane(octave).getByRole("separator");
const widthOf = async (part: Locator) => Math.round((await part.boundingBox())!.width);
/** The pane on screen and what its divider tells are the same. */
async function expectWidth(octave: Instance, width: number) {
  await expect.poll(() => widthOf(pane(octave))).toBe(width);
  await expect(divider(octave)).toHaveAttribute("aria-valuenow", String(width));
}
const savedWidth = async (octave: Instance) => (await workspace(octave)).experimentPaneWidth;
async function grab(octave: Instance) {
  const box = (await pane(octave).boundingBox())!;
  const at = { x: box.x + 0.5, y: 400 };
  await octave.page.mouse.move(at.x, at.y);
  await octave.page.mouse.down();
  return at;
}
async function drag(octave: Instance, distance: number) {
  const { x, y } = await grab(octave);
  await octave.page.mouse.move(x - distance, y, { steps: 4 });
  await octave.page.mouse.up();
}
/** As long as the window is wide enough for it, nothing of the pane is out of reach. */
async function expectUsable(octave: Instance) {
  await expect(octave.message).toBeInViewport({ ratio: 1 });
  await expect(button(octave, "Close pane")).toBeInViewport({ ratio: 1 });
  for (const action of await pane(octave).locator("footer button").all()) await expect(action).toBeInViewport({ ratio: 1 });
  const article = pane(octave).locator("article");
  await article.evaluate((node: any) => node.scrollTo(0, node.scrollHeight));
  await expect(pane(octave).getByText("Add a note")).toBeInViewport();
  expect(await article.evaluate((node: any) => node.scrollWidth - node.clientWidth)).toBe(0);
  await article.evaluate((node: any) => node.scrollTo(0, 0));
}

test("every view of the experiment pane has the width that someone chose, also after a restart", async ({ lab, agents }) => {
  const { octave, answer, work } = await start(lab, agents, "experiment-width");
  const { page } = octave;
  await resize(octave, 1360, 900);
  await test.step("the brief follows the divider", async () => {
    await expect(pane(octave)).toHaveAccessibleName("Experiment brief");
    await expectWidth(octave, 460);
    expect(await savedWidth(octave)).toBeNull();
    await drag(octave, 60);
    await expectWidth(octave, 520);
  });
  answer(findings);
  await expect(button(octave, "Stop")).toBeHidden();

  await test.step("findings move live, with a draft and a comment that stay", async () => {
    await expect(pane(octave)).toHaveAccessibleName("Findings");
    await expectWidth(octave, 520);
    await octave.message.fill("Not sent yet");
    await select(octave, document(octave), "gust");
    await comment(octave, "Which one?");
    const { x, y } = await grab(octave);
    for (const [to, width] of [[x - 120, 640], [x + 400, 280], [x - 2000, 793], [x - 100, 620]] as const) {
      await page.mouse.move(to, y, { steps: 3 });
      await expectWidth(octave, width);
      if (width === 620) await shot(octave, "width-held");
    }
    expect(await savedWidth(octave)).toBe(520);
    await page.mouse.up();
    await expect.poll(() => savedWidth(octave)).toBe(620);
    await expect(octave.message).toHaveValue("Not sent yet");
    await expect(chips(octave)).toHaveText(["Which one?"]);
    expect(await marked(document(octave))).toEqual(["gust"]);
    await button(octave, "Edit comment: Which one?").click();
    await expect(document(octave).getByRole("dialog")).toBeVisible();
    await expect(field(octave)).toHaveValue("Which one?");
    expect(await marked(document(octave), "comment-open")).toEqual(["gust"]);
    await field(octave).press("Escape");
    await shot(octave, "width-wide");
  });

  await test.step("the delivery brief has it as well, and hands its own on", async () => {
    await button(octave, "Review delivery brief").click();
    await expect(pane(octave)).toHaveAccessibleName("Delivery brief");
    await expectWidth(octave, 620);
    await divider(octave).press("ArrowLeft");
    await expectWidth(octave, 636);
    await divider(octave).press("ArrowRight");
    await divider(octave).press("ArrowRight");
    await expectWidth(octave, 604);
    await shot(octave, "width-delivery");
    await button(octave, "Back").click();
    await expect(pane(octave)).toHaveAccessibleName("Findings");
    await expectWidth(octave, 604);
    await button(octave, "Close pane").click();
    await button(octave, "Open latest findings").click();
    await expectWidth(octave, 604);
  });
  await octave.quit();

  const again = await lab.open("experiment-width", { agents: agents.access });
  await test.step("after a restart, a narrow window only borrows from it", async () => {
    await again.row("Octave", work.scope.title).click();
    await resize(again, 900, 860);
    await expect.poll(() => widthOf(pane(again))).toBeLessThan(340);
    await expectUsable(again);
    await shot(again, "width-narrow");
    expect(await savedWidth(again)).toBe(604);
    await resize(again, 1360, 900);
    await expectWidth(again, 604);
    await expect(again.message).toHaveValue("Not sent yet");
    await expect(chips(again)).toHaveText(["Which one?"]);
    await expectUsable(again);
  });
  await test.step("the implementation has it", async () => {
    await button(again, "Review delivery brief").click();
    await button(again, "Define delivery requirements").click();
    await again.page.getByLabel("Delivery requirements and acceptance checks").fill("Use a long tail.");
    await button(again, "Save revision").click();
    await pane(again).getByRole("button", { name: "Handoff…" }).click();
    await button(again, "Start implementation").click();
    await expect(pane(again)).toHaveAccessibleName("Implementation");
    await expectWidth(again, 604);
    await drag(again, -104);
    await expectWidth(again, 500);
    await expect.poll(() => savedWidth(again)).toBe(500);
    await shot(again, "width-implementation");
  });
  const other = await lab.open("experiment-width-other");
  expect(await savedWidth(other)).toBeNull();
  await other.quit();
  await again.quit();
});

test("Enter and a double-click give the experiment pane back to the window", async ({ lab, agents }) => {
  const { octave, answer, work } = await start(lab, agents, "experiment-width-reset");
  await resize(octave, 1360, 900);
  answer(findings);
  await expect(button(octave, "Stop")).toBeHidden();
  const follows = async (app: Instance) => {
    await expect.poll(() => savedWidth(app)).toBeNull();
    await resize(app, 1100, 860);
    await expectWidth(app, 396);
    await resize(app, 1360, 900);
    await expectWidth(app, 460);
  };
  await shot(octave, "width-default");
  await divider(octave).press("ArrowLeft");
  await expectWidth(octave, 476);
  await divider(octave).press("Enter");
  await follows(octave);
  await drag(octave, 150);
  await expectWidth(octave, 610);
  await divider(octave).dblclick({ position: { x: 0, y: 400 } });
  await follows(octave);
  await button(octave, "Review delivery brief").click();
  await expectWidth(octave, 460);
  await button(octave, "Back").click();
  await octave.quit();

  const again = await lab.open("experiment-width-reset", { agents: agents.access });
  await again.row("Octave", work.scope.title).click();
  await follows(again);

  await test.step("in the smallest window, the pane lies over the conversation and leaves the message free", async () => {
    await resize(again, 760, 480);
    await expectWidth(again, 335);
    await expectUsable(again);
    await shot(again, "width-smallest");
    await divider(again).press("End");
    await expectWidth(again, 465);
    await expectUsable(again);
    await shot(again, "width-smallest-wide");
    await divider(again).press("Enter");
    await expectWidth(again, 335);
  });
  await test.step("another pane beside it leaves both dividers in place", async () => {
    await resize(again, 1700, 900);
    await expectWidth(again, 460);
    await drag(again, 240);
    await expectWidth(again, 700);
    await again.page.locator(".conversation").getByRole("button", { name: "Design Studio" }).first().click();
    await expect.poll(() => widthOf(again.page.locator(".conversation"))).toBe(320);
    await shot(again, "width-two-panes");
    expect(await savedWidth(again)).toBe(700);
    const before = await widthOf(pane(again));
    await drag(again, -40);
    await expectWidth(again, before - 40);
    await again.page.keyboard.press("Escape");
    await expectWidth(again, before - 40);
  });
  await again.quit();
});

test("Escape closes the pane of an experiment like every other pane, one at a time", async ({ lab, agents }) => {
  const { octave, answer, next, work } = await start(lab, agents, "experiment-escape");
  const { page } = octave;
  const { keyboard } = page;
  const file = page.getByRole("complementary", { name: "File preview" });
  const openFile = openPane(page);
  const article = pane(octave).locator("article");
  const reopen = async () => {
    await button(octave, "Open latest findings").click();
    await expect(pane(octave)).toBeFocused();
  };
  const showFile = async () => {
    await document(octave).getByRole("button", { name: "the price" }).click();
    // The link comes back to the pointer when the file closes, and its tooltip would take the next Escape.
    await page.mouse.move(1, 1);
    await paneSettled(page);
    await expect(file).toContainText("export const price");
  };
  await resize(octave, 1500, 860);

  await test.step("its brief closes before there are findings", async () => {
    await expect(pane(octave)).toHaveAccessibleName("Experiment brief");
    await octave.message.press("Escape");
    await expect(pane(octave)).toHaveCount(0);
    await button(octave, "Brief").click();
    await expect(pane(octave)).toHaveAccessibleName("Experiment brief");
  });
  answer("The soft edge saves four seconds, see [the price](src/price.ts).");
  await expect(button(octave, "Stop")).toBeHidden();
  await octave.message.fill("Not sent yet");

  await test.step("alone, it closes from the message and from inside", async () => {
    await shot(octave, "escape-alone-before");
    await octave.message.press("Escape");
    await shot(octave, "escape-alone-after");
    await expect(pane(octave)).toHaveCount(0);
    await expect(octave.message).toBeFocused();
    await reopen();
    await article.focus();
    await keyboard.press("Shift+Escape");
    await expect(pane(octave)).toHaveCount(1);
    await keyboard.press("Escape");
    await expect(pane(octave)).toHaveCount(0);
    // As with every other pane, the keyboard goes on where it was before.
    await expect(button(octave, "Open latest findings")).toBeFocused();
    await expect(octave.message).toHaveValue("Not sent yet");
  });

  await test.step("a comment, a menu and a tooltip take the first press, and what was written stays", async () => {
    await reopen();
    await select(octave, document(octave), "soft edge");
    await comment(octave, "How soft?");
    await select(octave, document(octave), "four");
    await keyboard.press("Escape");
    await expect(card(octave)).toBeHidden();
    await expect(pane(octave)).toHaveCount(1);
    await button(octave, "Discussion menu").click();
    await expect(page.locator(":popover-open")).toHaveCount(1);
    await keyboard.press("Escape");
    await expect(page.locator(":popover-open")).toHaveCount(0);
    await expect(pane(octave)).toHaveCount(1);
    await document(octave).getByRole("button", { name: "the price" }).hover();
    const inFinder = button(octave, "Show in Finder");
    await expect(inFinder).toBeVisible();
    await octave.message.press("Escape");
    await expect(inFinder).toBeHidden();
    await expect(pane(octave)).toHaveCount(1);
    await page.mouse.move(1, 1);
    await pane(octave).getByText("Add a note").click();
    await page.getByLabel("Optional note").fill("Only with a long tail");
    await keyboard.press("Escape");
    await expect(pane(octave)).toHaveCount(0);
    await expect(chips(octave)).toHaveText(["How soft?"]);
    await reopen();
    await expect(page.getByLabel("Optional note")).toHaveValue("Only with a long tail");
    await expect.poll(() => marked(document(octave))).toEqual(["soft edge"]);
  });

  await test.step("the pane with the keyboard closes, and the file that it opened stays", async () => {
    await showFile();
    await article.focus();
    await shot(octave, "escape-file-before");
    await keyboard.press("Escape");
    await expect(pane(octave)).toHaveCount(0);
    await expect(openFile).toHaveCount(1);
    await shot(octave, "escape-file-after");
    await octave.message.press("Escape");
    await expect(openFile).toHaveCount(0);
  });

  await test.step("from the message, the one that was opened last closes first, and a held key closes no other", async () => {
    await reopen();
    await showFile();
    await octave.message.focus();
    await keyboard.down("Escape");
    await expect(file).toHaveCount(0);
    for (let held = 0; held < 3; held += 1) await keyboard.down("Escape");
    await keyboard.up("Escape");
    await expect(pane(octave)).toHaveCount(1);
    await shot(octave, "escape-message-first");
    await keyboard.press("Escape");
    await expect(pane(octave)).toHaveCount(0);

    await reopen();
    await showFile();
    await pane(octave).getByRole("button", { name: "Close pane" }).click();
    await reopen();
    // What was opened last is still known after another discussion was on screen.
    await octave.row("OES", "Passenger types").click();
    await expect(pane(octave)).toHaveCount(0);
    await octave.row("Octave", work.scope.title).click();
    await expect(openFile).toHaveCount(1);
    await octave.message.press("Escape");
    await expect(pane(octave)).toHaveCount(0);
    await expect(openFile).toHaveCount(1);
    await reopen();
    // A click on plain text in a pane gives it the keyboard.
    await file.locator("header").first().click({ position: { x: 4, y: 4 } });
    await keyboard.press("Escape");
    await expect(openFile).toHaveCount(0);
    await expect(pane(octave)).toHaveCount(1);
  });

  await test.step("a mockup closes only the Studio, and the expanded Studio hides the pane, so Escape leaves it alone", async () => {
    await page.evaluate(async (discussionId) => {
      await (globalThis as unknown as Window).octave.designs.add({ revisionId: "kite", discussionId, title: "Kite", html: "<h1>Kite</h1>", source: { kind: "paste" }, place: { type: "separate" } });
    }, work.discussionId);
    await page.locator(".conversation").getByRole("button", { name: "Design Studio" }).first().click();
    await paneSettled(page);
    // The page of a mockup has the keyboard, although the findings were opened later.
    await pane(octave).getByRole("button", { name: "Close pane" }).click();
    await reopen();
    await expect(async () => {
      await page.frameLocator(".preview iframe").getByRole("heading", { name: "Kite" }).click();
      await expect(page.locator(".preview iframe")).toBeFocused({ timeout: 200 });
    }).toPass();
    // A page without scripts reports the key through the main process, which the keyboard of the test driver goes past.
    await octave.app.evaluate(({ BrowserWindow }) => {
      const { webContents } = BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!;
      for (const type of ["keyDown", "keyUp"] as const) webContents.sendInputEvent({ type, keyCode: "Escape" });
    });
    await expect(openFile).toHaveCount(0);
    await expect(pane(octave)).toHaveCount(1);
    await page.locator(".conversation").getByRole("button", { name: "Design Studio" }).first().click();
    await paneSettled(page);
    await pane(octave).getByRole("button", { name: "Close pane" }).click();
    await reopen();
    await button(octave, "Expand Studio").click();
    await expect(pane(octave)).toBeHidden();
    await page.evaluate(() => (globalThis as any).document.activeElement.blur());
    await keyboard.press("Escape");
    await expect(openFile).toHaveCount(0);
    await expect(pane(octave)).toBeVisible();
  });

  await test.step("a program in the terminal keeps Escape for itself", async () => {
    await button(octave, "Terminal").click();
    await paneSettled(page);
    await page.locator(".terminal-screen").click();
    await keyboard.press("Escape");
    await expect(openFile).toHaveCount(1);
    await expect(pane(octave)).toHaveCount(1);
    await octave.message.press("Escape");
    await expect(openFile).toHaveCount(0);
    await expect(pane(octave)).toHaveCount(1);
  });

  await test.step("findings that arrive while it is closed are there when it opens", async () => {
    await octave.message.fill("And with a rigid one?");
    await octave.message.press("ControlOrMeta+Enter");
    await next("And with a rigid one?");
    await octave.message.press("Escape");
    await expect(pane(octave)).toHaveCount(0);
    answer("A rigid edge costs two seconds.");
    await expect(button(octave, "Stop")).toBeHidden();
    await button(octave, "Open latest findings").last().click();
    await expect(document(octave)).toContainText("A rigid edge costs two seconds.");
  });

  await test.step("the delivery brief and the implementation close as well, and an edit survives", async () => {
    await button(octave, "Review delivery brief").click();
    await button(octave, "Define delivery requirements").click();
    const requirements = page.getByLabel("Delivery requirements and acceptance checks");
    await requirements.fill("Use a soft edge.");
    await requirements.press("Escape");
    await expect(pane(octave)).toHaveCount(0);
    await button(octave, "Open latest findings").last().click();
    await button(octave, "Review delivery brief").click();
    await expect(requirements).toHaveValue("Use a soft edge.");
    await button(octave, "Save revision").click();
    await pane(octave).getByRole("button", { name: "Handoff…" }).click();
    await button(octave, "Start implementation").click();
    await expect(pane(octave)).toHaveAccessibleName("Implementation");
    await octave.message.press("Escape");
    await expect(pane(octave)).toHaveCount(0);
    await button(octave, "Brief").click();
    await expect(pane(octave)).toHaveAccessibleName("Implementation");
    await button(octave, "Review").click();
    await expect(openFile).toHaveCount(1);
    await octave.message.press("Escape");
    await expect(openFile).toHaveCount(0);
    await expect(pane(octave)).toHaveCount(1);
    await button(octave, "Review").click();
    await article.focus();
    await keyboard.press("Escape");
    await expect(pane(octave)).toHaveCount(0);
    await expect(openFile).toHaveCount(1);
    await octave.message.press("Escape");
    await expect(openFile).toHaveCount(0);
  });
  await octave.quit();
});

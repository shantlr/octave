import { join } from "node:path";
import type { Locator } from "@playwright/test";
import { emptyBrief } from "@octave/contracts";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { delayNextComment } from "../support/comment-save.ts";
import { expectPrimary, expectWaiting } from "../support/button-colors.ts";
import { holdLaunches } from "../support/held-launches.ts";
import { createShop, openLegacyExperiment } from "../support/implementers.ts";
import { expect, test as base, type Instance, type Lab } from "../support/lab.ts";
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
  await shot(octave, "creation");
  await tree.getByText(delivery.title).click();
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
  const dialog = page.getByRole("dialog", { name: "Start experiment" });
  await expect(dialog).toContainText("Stability in gusts");
  await expect(button(octave, "Start experiment")).toBeEnabled();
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
  await expect(tree).toContainText("Findings shared");
  await tree.getByText(delivery.title).click();
  await expect(button(octave, "Review handoff")).toBeEnabled();
  await expect(page.locator(".plan-page")).toContainText(delivery.document);
  expect((await workspace(octave)).implementations).toHaveLength(1);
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

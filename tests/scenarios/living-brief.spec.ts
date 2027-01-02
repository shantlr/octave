import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { emptyBrief, type OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";
import { addRepositories, approveShown, openHandoff } from "../support/handoff.ts";
import { paneSettled } from "../support/right-pane.ts";
import { expectNear } from "../support/near.ts";

type Window = { octave: OctaveBridge };
const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const pane = (octave: Instance) => octave.page.getByRole("complementary", { name: "Brief", exact: true });
const inPane = (octave: Instance, name: string | RegExp) => pane(octave).getByRole("button", { name, exact: true });
const toggle = (octave: Instance) => octave.page.locator(".conversation > header").getByRole("button", { name: "Brief", exact: true });
const text = (octave: Instance) => pane(octave).locator("[data-brief]");
const note = (octave: Instance) => pane(octave).getByRole("textbox", { name: "Comment", exact: true });
const chips = (octave: Instance) => octave.page.getByRole("list", { name: "Comments in this draft" }).getByRole("listitem");
const editor = (octave: Instance) => pane(octave).getByRole("textbox", { name: "Edit brief" });
const handoff = (octave: Instance) => octave.page.getByRole("dialog", { name: "Handoff" });
const resize = (octave: Instance, width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(size[0]!, size[1]!), [width, height] as const);
const marked = (octave: Instance) => octave.page.evaluate(() => [...((globalThis as unknown as { CSS: { highlights: Map<string, Set<unknown>> } }).CSS.highlights.get("comment") ?? [])].map(String));

const first = `Let people widen the file tree in Review to read long paths while keeping the diff visible.

## Open questions
- Should Review remember the width?

## Acceptance checks
- [ ] Drag the divider to resize the file tree.
- [ ] Keep the diff visible at the widest setting.
`;
const second = `Let people widen the file tree in Review to read long paths while keeping the diff visible.

## Acceptance checks
- [ ] Drag the divider to resize the file tree.
- [ ] Keep the diff visible at the widest setting.
- [ ] Double-click the divider to restore the default width.

## Parked for later
- Remember the sidebar width between sessions.
`;

const fileOf = (lab: Lab, profile: string) => join(lab.root, "profiles", profile, "projects", fixtureIds.octave, "discussions", fixtureIds.diagnostics, "workspace", "brief", "brief.md");

async function start(octave: Instance, words: string) {
  const count = await octave.page.locator(".bubble").count();
  await octave.message.fill(words);
  await octave.message.press("ControlOrMeta+Enter");
  await expect(octave.page.locator(".bubble")).toHaveCount(count + 1);
}

function write(file: string, words: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, words);
}

/** One reply, in which the agent writes the brief. */
async function reply(octave: Instance, file: string, words: string, brief: string) {
  await start(octave, words);
  write(file, brief);
  await octave.finishLatest(4);
  await expect(octave.message).toHaveValue("");
}

/** With the mouse, inside of one text node of the pane. */
async function select(octave: Instance, words: string) {
  const { left, right, y } = await pane(octave).locator(".plan-page").evaluate((column, wanted) => {
    const { document } = globalThis as any;
    const walker = document.createTreeWalker(column, 4);
    while (walker.nextNode()) {
      const at = walker.currentNode.data.indexOf(wanted);
      if (at === -1) continue;
      const range = document.createRange();
      range.setStart(walker.currentNode, at);
      range.setEnd(walker.currentNode, at + wanted.length);
      const rect = range.getClientRects()[0];
      return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
    }
    throw new Error(`Not in the brief: ${wanted}`);
  }, words);
  const { mouse } = octave.page;
  await mouse.move(left + 0.5, y);
  await mouse.down();
  await mouse.move((left + right) / 2, y, { steps: 3 });
  await mouse.move(right, y, { steps: 3 });
  await mouse.up();
}

async function comment(octave: Instance, words: string, thought: string) {
  await select(octave, words);
  await expect(note(octave)).toBeFocused();
  await octave.page.keyboard.type(thought);
  await octave.page.keyboard.press("ControlOrMeta+Enter");
  await expect(note(octave)).toHaveCount(0);
}

test("the brief grows with the discussion, takes comments and edits, and is approved by the person alone", async ({ lab }) => {
  const octave = await lab.open("living-brief");
  const file = fileOf(lab, "living-brief");
  await resize(octave, 1440, 900);
  await octave.row("Octave", "Agent diagnostics").click();

  await test.step("without a brief, the pane says how one comes about", async () => {
    await toggle(octave).click();
    await expect(pane(octave)).toContainText("No brief yet");
    await expect(inPane(octave, /Review handoff/)).toHaveCount(0);
    // The agent can still draft one in Handoff.
    await inPane(octave, /Draft handoff/).click();
    await expect(octave.page.getByRole("dialog", { name: "Handoff" }).getByRole("button", { name: /^Generate handoff/ })).toBeVisible();
    await octave.page.keyboard.press("Escape");
    await expect(octave.page.locator("dialog")).toHaveCount(0);
    await octave.screenshot("brief-1-empty");
    await inPane(octave, "Close brief").click();
  });

  await test.step("the agent writes it during a reply", async () => {
    await start(octave, "Long paths are cut off in Review. Let people drag the edge of the file tree.");
    write(file, first);
    const notice = octave.page.getByRole("button", { name: "Brief written · Open" });
    // Already before the reply ends.
    await expect(notice).toBeVisible();
    await octave.finishLatest(4);
    await notice.click();
    await expect(text(octave)).toContainText("Should Review remember the width?");
    await expect(pane(octave).locator(".checks > li")).toHaveCount(2);
    await expect(inPane(octave, "Changes")).toHaveCount(0);
    expect((await workspace(octave)).briefWork.revisions).toEqual([]);
    await octave.screenshot("brief-2-written");
  });

  await test.step("a later decision changes parts of it, and the notice leads to them", async () => {
    await reply(octave, file, "Double-click to reset too. Remembering the width can wait.", second);
    await octave.page.getByRole("button", { name: "Brief updated · View changes" }).click();
    await expect(pane(octave).locator(".added")).toHaveText(["Double-click the divider to restore the default width.", "Parked for later", "Remember the sidebar width between sessions."]);
    await expect(pane(octave).locator("[data-removed]")).toHaveText(["Open questions", "Should Review remember the width?"]);
    await octave.screenshot("brief-3-changes");
  });

  await test.step("passages take comments, with the changes marked as well as without", async () => {
    await comment(octave, "restore the default width", "Which width is that?");
    await expect(chips(octave)).toHaveText(["Brief · Which width is that?"]);
    await inPane(octave, "Changes").click();
    await expect(pane(octave).locator(".added")).toHaveCount(0);
    expect(await marked(octave)).toEqual(["restore the default width"]);
    await comment(octave, "file tree in Review", "Also in Studio?");
    await expect(chips(octave)).toHaveText(["Brief · Also in Studio?", "Brief · Which width is that?"]);
    expect((await marked(octave)).sort()).toEqual(["file tree in Review", "restore the default width"]);
    await octave.screenshot("brief-4-comments");
  });

  await test.step("a message waits for a note that is still open", async () => {
    await select(octave, "Drag the divider");
    await expect(note(octave)).toBeFocused();
    await octave.page.keyboard.type("Not finished");
    await expect(octave.page.locator(".composer [role=status]")).toHaveText("Save or cancel the comment before sending.");
    await expect(octave.page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    await octave.screenshot("brief-5-note");
    await pane(octave).getByRole("button", { name: /^Cancel/ }).click();
    await expect(octave.page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  });

  await test.step("the quote stays when the brief changes before the comments are sent", async () => {
    await start(octave, "");
    const sent = octave.page.locator(".bubble").last();
    await expect(sent).toContainText("file tree in Review");
    await expect(sent).toContainText("Which width is that?");
    await expect(chips(octave)).toHaveCount(0);
    const { entries } = await workspace(octave);
    expect(entries.at(-1)!.text).toBe("> file tree in Review\n\n(From the brief)\n\nAlso in Studio?\n\n> restore the default width\n\n(From the brief)\n\nWhich width is that?");
    await comment(octave, "Drag the divider", "By how much?");
    write(file, second.replace("Drag the divider to resize", "Pull the edge to resize"));
    await octave.finishLatest(4);
    await expect(text(octave)).toContainText("Pull the edge");
    expect(await marked(octave)).toEqual([]);
    await octave.page.getByRole("button", { name: "Edit comment: By how much?" }).click();
    await expect(pane(octave).getByRole("dialog", { name: "Passage comment" }).locator("blockquote")).toHaveText("Drag the divider");
    await expect(pane(octave).getByRole("dialog", { name: "Passage comment" })).toContainText("From an earlier version of the brief.");
    await octave.screenshot("brief-6-earlier-quote");
    await octave.page.keyboard.press("Escape");
    await octave.page.getByRole("button", { name: "Remove comment: By how much?" }).click();
  });

  await test.step("an edit reaches the file, and words are not lost when the agent was faster", async () => {
    await inPane(octave, "Edit").click();
    await expect(editor(octave)).toBeFocused();
    await editor(octave).fill((await editor(octave).inputValue()).replace("Let people widen", "Let everyone widen"));
    await octave.screenshot("brief-7-edit");
    // The words outlive the pane.
    await inPane(octave, "Close brief").click();
    await toggle(octave).click();
    await editor(octave).press("ControlOrMeta+Enter");
    await expect(pane(octave)).toContainText("Edited by you");
    expect(readFileSync(file, "utf8")).toContain("Let everyone widen");

    await inPane(octave, "Edit").click();
    await editor(octave).fill("Mine.\n\n## Open questions\n- Mine?");
    await start(octave, "One more thing.");
    write(file, "Theirs.\n");
    await octave.finishLatest(4);
    await expect.poll(async () => (await workspace(octave)).briefs[fixtureIds.diagnostics]!.plan!.outcomes[0]!.document).toBe("Theirs.");
    await expect(pane(octave).getByRole("alert")).toContainText("This brief changed while you were editing.");
    await expect(pane(octave).getByRole("alert")).toContainText("Theirs.");
    await expect(editor(octave)).toHaveValue("Mine.\n\n## Open questions\n- Mine?");
    await octave.screenshot("brief-8-conflict");
    await inPane(octave, "Replace latest").click();
    await expect(text(octave)).toContainText("Mine?");
    expect(readFileSync(file, "utf8")).toBe("Mine.\n\n## Open questions\n- Mine?\n");
  });

  await test.step("an older notice shows its own change, and the way back", async () => {
    await octave.page.getByRole("button", { name: "Brief updated · View changes" }).first().click();
    await expect(pane(octave).locator(".added").first()).toContainText("Double-click");
    await expect(pane(octave)).toContainText("As of");
    await octave.screenshot("brief-9-older-change");
    await inPane(octave, "Show current").click();
    await expect(text(octave)).toContainText("Mine?");
  });

  await test.step("an approved design and the decisions stand below the text, and the design opens large", async () => {
    await octave.page.evaluate(async (discussionId) => {
      const { designs, saveDecision } = (globalThis as unknown as Window).octave;
      await designs.add({ revisionId: "tree", discussionId, title: "Review file tree", html: "<html><body style='background:#e8e8fd'><h1>File tree</h1></body></html>", source: { kind: "paste" }, place: { type: "separate" } });
      await designs.approve("approval-tree", "tree");
      await saveDecision({ id: "decision-tree", discussionId, sourceEntryId: null, text: "The divider is the drag target", rationale: "The tree stays compact", status: "active" });
    }, fixtureIds.diagnostics);
    await expect(pane(octave).getByRole("region", { name: "Decisions" })).toContainText("The divider is the drag target · The tree stays compact");
    await expect(pane(octave)).toContainText("1 open question");
    await octave.screenshot("brief-14-design");
    await inPane(octave, /Review file tree/).click();
    await expect(inPane(octave, "Close preview")).toBeVisible();
    await octave.page.keyboard.press("Escape");
    await expect(inPane(octave, "Close preview")).toBeHidden();
    await expect(pane(octave)).toBeVisible();
  });

  await test.step("the person approves, and the agent cannot change what was approved", async () => {
    await expect(inPane(octave, "Review handoff")).toBeDisabled();
    await octave.page.getByRole("button", { name: /^1 open question/ }).click();
    await octave.page.getByRole("dialog", { name: "Open questions" }).locator("summary").click();
    await octave.page.getByRole("button", { name: "Park for later", exact: true }).click();
    await expect(octave.page.getByRole("dialog", { name: "Open questions" })).toHaveCount(0);
    await expect(text(octave)).toContainText("Parked for later");
    await octave.screenshot("brief-10-parked");
    await pane(octave).getByRole("region", { name: "Brief text" }).focus();
    await octave.page.keyboard.press("ControlOrMeta+Enter");
    await expect(handoff(octave)).toContainText("Mine.");
    expect((await workspace(octave)).briefWork.revisions).toEqual([]);
    await octave.screenshot("brief-10-handoff");
    await octave.page.keyboard.press("Escape");
    await expect(octave.page.locator("dialog")).toHaveCount(0);
    await octave.page.getByRole("button", { name: "Discussion menu", exact: true }).click();
    await octave.page.getByRole("button", { name: "Decisions & brief history", exact: true }).click();
    await approveShown(octave.page, fixtureIds.diagnostics);
    await octave.page.keyboard.press("Escape");
    await expect(octave.page.locator("dialog")).toHaveCount(0);
    await expect(pane(octave)).toContainText("Ready 1 · Approved");
    await octave.screenshot("brief-11-approved");
    const { briefWork } = await workspace(octave);
    await reply(octave, file, "Let us add one thing.", "Mine, and more.\n");
    await expect(pane(octave)).toContainText("Ready for Handoff, changed since Ready 1");
    expect((await workspace(octave)).briefWork.revisions).toEqual(briefWork.revisions);
    await octave.screenshot("brief-12-after-approval");
  });

  await test.step("all of it is there after a restart, also in a small window", async () => {
    await octave.quit();
    const again = await lab.open("living-brief");
    await again.row("Octave", "Agent diagnostics").click();
    await resize(again, 820, 620);
    await toggle(again).click();
    await expect(text(again)).toHaveText("Mine, and more.");
    await expect(again.page.getByRole("button", { name: "Brief updated · View changes" })).not.toHaveCount(0);
    await paneSettled(again.page);
    const [box, conversation] = [(await pane(again).boundingBox())!, (await again.page.locator(".conversation").boundingBox())!];
    expect(conversation.width).toBeGreaterThanOrEqual(320);
    expect(box.x + box.width).toBeLessThanOrEqual(821);
    await again.screenshot("brief-13-small");
    await again.quit();
  });
});

test("a reply that writes the brief shows the skill beside the others, and one that leaves it alone does not", async ({ lab }) => {
  const octave = await lab.open("brief-skill");
  const file = fileOf(lab, "brief-skill");
  const design = join(dirname(file), "..", "studio", "file-tree", "v1");
  const chip = (name: string) => octave.page.locator("article[data-run]").last().locator(".reply-sources").getByRole("button", { name, exact: true });
  const source = octave.page.locator(".source-pane");
  await resize(octave, 1340, 840);
  await octave.row("Octave", "Agent diagnostics").click();

  await start(octave, "Let people drag the edge of the file tree, and show me how.");
  write(join(design, "index.html"), "<!doctype html><title>File tree</title><h1>File tree</h1>");
  write(join(design, "design.json"), JSON.stringify({ title: "File tree" }));
  write(file, first);
  const notice = octave.page.getByRole("button", { name: "Brief written · Open" });
  await expect(notice).toBeVisible();
  // The reply is not over yet.
  await expect(octave.page.locator(".reply-sources")).toHaveCount(0);
  await octave.finishLatest(4);
  await expect(chip("Skill · Studio")).toBeVisible();
  await chip("Skill · Brief").click();
  await expect(source.getByRole("heading", { level: 2 })).toHaveText("Brief");
  await expect(source).toContainText("Only you approve the brief.");
  await expect(source).not.toContainText(/Studio creates|Should Review remember/);
  await octave.screenshot("sources-05-brief-skill");
  // The notice still leads to the brief itself, in the same place.
  await notice.click();
  await expect(source).toHaveCount(0);
  await expect(text(octave)).toContainText("Should Review remember the width?");
  await expect(chip("Skill · Brief")).toHaveAttribute("aria-expanded", "false");

  await start(octave, "What else could it do?");
  await octave.finishLatest(4);
  await expect(octave.page.getByRole("button", { name: "Stop", exact: true })).toBeHidden();
  await expect(octave.page.getByRole("button", { name: "Skill · Brief" })).toHaveCount(1);
  await expect(chip("Skill · Brief")).toHaveCount(0);
  await octave.quit();
});

test("Handoff opens from the brief, and the brief is there again afterwards", async ({ lab }) => {
  const octave = await lab.open("brief-to-handoff");
  const { page } = octave;
  const file = fileOf(lab, "brief-to-handoff");
  const review = inPane(octave, "Review handoff");
  const launches = async () => (await workspace(octave)).implementations.length;
  await addRepositories(octave, fixtureIds.octave, [join(lab.root, "shop")]);
  await resize(octave, 1280, 800);
  await octave.row("Octave", "Agent diagnostics").click();
  await reply(octave, file, "Return to the last session.", "Return to the session that the person was last reading.\n\n## Acceptance checks\n- Reloading keeps the session selected.\n- Quitting and reopening restores the same view.\n");
  await reply(octave, file, "Restarts count too.", "Return to the session that the person was last reading.\n\n## Acceptance checks\n- Reloading keeps the session selected.\n- Quitting and reopening restores the same view.\n- A restart after an update counts too.\n");
  const started = await launches();
  await toggle(octave).click();
  await paneSettled(page);
  const divider = page.getByRole("separator", { name: "Resize brief" });
  await divider.press("ArrowLeft");
  await divider.press("ArrowLeft");
  const { width } = (await pane(octave).boundingBox())!;

  await test.step("the toolbar has one way in, at its right", async () => {
    const actions = page.locator(".conversation > header .header-action");
    await expect(actions.last()).toHaveAccessibleName("Brief");
    await expect(page.locator(".conversation > header").getByRole("button", { name: /handoff/i })).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+Shift+h");
    await expect(page.locator("dialog")).toHaveCount(0);
    await expect(pane(octave)).toContainText("Ready for Handoff");
    await octave.screenshot("handoff-1-pane");
  });

  await test.step("Review handoff is reached by the pointer and with the keyboard", async () => {
    await review.hover();
    await octave.screenshot("handoff-1-hover");
    await page.mouse.move(400, 300);
    await pane(octave).getByRole("region", { name: "Brief text" }).focus();
    await page.keyboard.press("Tab");
    await expect(review).toBeFocused();
    await expect(review).toHaveCSS("outline-style", "solid");
    await octave.screenshot("handoff-1-focus");
  });

  await test.step("the message field keeps the key for its own message", async () => {
    await octave.message.fill("");
    await octave.message.press("ControlOrMeta+Enter");
    await expect(page.locator("dialog")).toHaveCount(0);
  });

  await test.step("a held key saves, and does not go on to Handoff", async () => {
    await inPane(octave, "Edit").click();
    await expect(review).toHaveCount(0);
    await octave.screenshot("handoff-2-editing");
    await editor(octave).fill(`${await editor(octave).inputValue()}\n- A deleted thread opens the default one.`);
    await page.keyboard.down("ControlOrMeta");
    await page.keyboard.down("Enter");
    await expect(editor(octave)).toHaveCount(0);
    for (let i = 0; i < 5; i += 1) await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await page.keyboard.up("ControlOrMeta");
    await expect(text(octave)).toContainText("A deleted thread opens the default one.");
    await expect(page.locator("dialog")).toHaveCount(0);
  });

  await test.step("a held key opens Handoff, and does not go on to the start", async () => {
    await page.keyboard.down("ControlOrMeta");
    await page.keyboard.down("Enter");
    const start = handoff(octave).getByRole("button", { name: /^Approve &/ });
    await expect(start).toBeEnabled();
    for (let i = 0; i < 5; i += 1) await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await page.keyboard.up("ControlOrMeta");
    await expect(start).toBeEnabled();
    await expect(start).toHaveAccessibleDescription("Implement “Agent diagnostics”");
    expect((await workspace(octave)).briefWork.revisions).toEqual([]);
    expect(await launches()).toBe(started);
    await octave.screenshot("handoff-3-modal");
  });

  await test.step("an edit in Handoff is in the pane afterwards, at the same width, and is no new brief", async () => {
    const { plan } = (await workspace(octave)).briefs[fixtureIds.diagnostics]!;
    await handoff(octave).getByRole("button", { name: "Edit brief" }).click();
    const box = handoff(octave).getByRole("textbox", { name: "Brief" });
    await box.fill(`${await box.inputValue()}\n- The scroll position stays.`);
    await box.press("ControlOrMeta+Enter");
    await expect(box).toHaveCount(0);
    // The person wrote the change, so nobody asks them to check it.
    await expect(handoff(octave).getByRole("button", { name: /^Approve &/ })).toBeEnabled();
    await expect(handoff(octave).getByRole("button", { name: "I checked it" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog")).toHaveCount(0);
    await expect(text(octave)).toContainText("The scroll position stays.");
    await expect(pane(octave)).toContainText("Edited by you");
    expectNear((await pane(octave).boundingBox())!.width, width);
    expect((await workspace(octave)).briefs[fixtureIds.diagnostics]!.plan!.outcomes.map(({ id }) => id)).toEqual(plan!.outcomes.map(({ id }) => id));
    expect(await launches()).toBe(started);
  });

  await test.step("an older change shows its own text, and the way back", async () => {
    await page.getByRole("button", { name: "Brief updated · View changes" }).click();
    await expect(pane(octave)).toContainText("As of");
    await inPane(octave, "Show current").click();
    await expect(pane(octave)).not.toContainText("As of");
    await expect(text(octave)).toContainText("The scroll position stays.");
  });

  await test.step("the narrowest pane needs no sideways scrolling", async () => {
    await resize(octave, 760, 600);
    await divider.focus();
    for (let i = 0; i < 40; i += 1) await page.keyboard.press("ArrowRight");
    await paneSettled(page);
    expect(await pane(octave).evaluate((element) => [element, ...element.querySelectorAll(".brief-page, footer, header")].every((part) => part.scrollWidth <= part.clientWidth))).toBe(true);
    await expect(review).toBeInViewport({ ratio: 1 });
    await octave.screenshot("handoff-4-narrow");
  });
  await octave.quit();
});

test("the brief says which open questions block the approval, and leads to them", async ({ lab }) => {
  const octave = await lab.open("question-notice");
  const { page } = octave;
  const file = fileOf(lab, "question-notice");
  const checks = Array.from({ length: 14 }, (_, i) => `- [ ] Check ${i + 1} keeps the chosen event in view while the list next to it changes its width.`).join("\n");
  const questions = ["Should the list sit directly below the tabs with a simple divider?", "Should details stay visible beside the list or open on demand?", "Should the width be shared by all projects?"];
  const written = (open: string[]) => `Let people resize the event details.\n\n${open.length ? `## Open questions\n${open.map((question) => `- ${question}`).join("\n")}\n\n` : ""}## Acceptance checks\n${checks}\n`;
  await resize(octave, 1200, 800);
  await octave.row("Octave", "Agent diagnostics").click();
  await reply(octave, file, "Let people resize the event details.", written(questions));
  // This reply still runs while the brief is open.
  await start(octave, "The width is shared by all projects.");
  await toggle(octave).click();
  await paneSettled(page);

  const notice = pane(octave).getByRole("region", { name: "Question notice" });
  const approve = inPane(octave, "Review handoff");
  const heading = pane(octave).getByRole("heading", { name: "Open questions" });
  const review = notice.getByRole("button", { name: "Review questions" });
  const edit = async (change: (text: string) => string) => {
    await inPane(octave, "Edit").click();
    await editor(octave).fill(change(await editor(octave).inputValue()));
    // While editing, no question stands in the way of saving.
    await expect(notice).toHaveCount(0);
    await inPane(octave, "Save").click();
    await expect(editor(octave)).toHaveCount(0);
  };

  await test.step("the notice stays in view while the questions are not", async () => {
    await expect(notice).toContainText("3 open questions block approval.Answer them in Brainstorm or park them in the list of open questions.");
    await expect(approve).toBeDisabled();
    await expect(approve).toHaveAccessibleDescription(/3 open questions block approval/);
    await pane(octave).getByRole("region", { name: "Brief text" }).evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await expect(heading).not.toBeInViewport();
    await expect(notice).toBeInViewport({ ratio: 1 });
    await octave.screenshot("question-notice-scrolled");
  });

  await test.step("the action leads to the heading", async () => {
    await review.click();
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport({ ratio: 1 });
    await octave.screenshot("question-notice-review");
  });

  await test.step("an answer that the agent writes down changes the count, and the last one ends the notice", async () => {
    write(file, written(questions.slice(0, 2)));
    await expect(notice).toContainText("2 open questions block approval.");
    await edit((words) => words.replace(`- ${questions[1]}\n`, ""));
    await expect(notice).toContainText("1 open question blocks approval.Answer it in Brainstorm or park it in the list of open questions.");
    await octave.screenshot("question-notice-one");
    await edit((words) => words.replace(`- ${questions[0]}`, ""));
    await expect(notice).toHaveCount(0);
    await expect(approve).toBeEnabled();
  });

  await test.step("a small window keeps the notice in view as well", async () => {
    await edit((words) => words.replace("## Open questions\n", `## Open questions\n- ${questions[2]}\n`));
    await resize(octave, 760, 480);
    await paneSettled(page);
    await expect(notice).toBeInViewport({ ratio: 1 });
    await octave.screenshot("question-notice-low-window");
    await review.click();
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport({ ratio: 1 });
  });
  await octave.quit();
});

test("questions that come while Handoff is open block the start, and can be parked there", async ({ lab }) => {
  const octave = await lab.open("question-handoff");
  const { page } = octave;
  const file = fileOf(lab, "question-handoff");
  const checks = Array.from({ length: 14 }, (_, i) => `- [ ] Check ${i + 1} keeps the chosen event in view while the list next to it changes its width.`).join("\n");
  const questions = ["Should the list sit directly below the tabs with a simple divider?", "Should details stay visible beside the list or open on demand?", "Should the width be shared by all projects?"];
  const written = (open: string[]) => `Let people resize the event details.\n\n${open.length ? `## Open questions\n${open.map((question) => `- ${question}`).join("\n")}\n\n` : ""}## Acceptance checks\n${checks}\n`;
  await addRepositories(octave, fixtureIds.octave, [join(lab.root, "shop")]);
  await resize(octave, 1200, 800);
  await octave.row("Octave", "Agent diagnostics").click();
  await reply(octave, file, "Let people resize the event details.", written([]));
  // This reply still runs while Handoff is open.
  await start(octave, "The width is shared by all projects.");
  await openHandoff(page);
  await expect(handoff(octave).getByRole("button", { name: /^Approve &/ })).toBeEnabled();
  write(file, written(questions));

  const modal = handoff(octave);
  const notice = modal.getByRole("region", { name: "Question notice" });
  const approve = modal.getByRole("button", { name: /^Approve &/ });
  const heading = modal.getByRole("heading", { name: "Open questions" });
  const review = notice.getByRole("button", { name: "Review questions" });
  const park = modal.getByRole("button", { name: "Park for later" });
  const article = modal.locator("article");
  const edit = async (change: (text: string) => string) => {
    await modal.getByRole("button", { name: "Edit brief" }).click();
    const box = modal.getByRole("textbox", { name: "Brief" });
    await box.fill(change(await box.inputValue()));
    // While editing, the button saves the text, and no question stands in its way.
    await expect(notice).toHaveCount(0);
    await modal.getByRole("button", { name: /^Save changes/ }).click();
    await expect(box).toHaveCount(0);
  };

  await test.step("the notice stays in view while the questions are not", async () => {
    await expect(notice).toContainText("3 open questions block approval.Answer them in Brainstorm or park them here.");
    await expect(approve).toBeDisabled();
    await expect(approve).toHaveAccessibleDescription(/3 open questions block approval/);
    await article.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await expect(heading).not.toBeInViewport();
    await expect(notice).toBeInViewport({ ratio: 1 });
    await octave.screenshot("question-handoff-scrolled");
  });

  await test.step("the action leads to the heading", async () => {
    await review.click();
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport({ ratio: 1 });
    await octave.screenshot("question-handoff-review");
  });

  await test.step("an answer that the agent writes down changes the count", async () => {
    write(file, written(questions.slice(0, 2)));
    await expect(notice).toContainText("2 open questions block approval.");
    await octave.screenshot("question-handoff-two");
  });

  await test.step("parking from the keyboard goes on with the next question, and then with the approval", async () => {
    await park.first().focus();
    await page.keyboard.press("Enter");
    await expect(notice).toContainText("1 open question blocks approval.Answer it in Brainstorm or park it here.");
    await expect(park).toBeFocused();
    await octave.screenshot("question-handoff-one");
    await page.keyboard.press("Enter");
    await expect(notice).toHaveCount(0);
    // The agent changed the text in between, so it has to be checked first.
    await expect(modal.getByRole("button", { name: "I checked it" })).toBeFocused();
    await expect(approve).toBeDisabled();
    await page.keyboard.press("Enter");
    await expect(approve).toBeEnabled();
    await expect(approve).toBeFocused();
    await expect(approve).toHaveAccessibleDescription("Implement “Agent diagnostics”");
    await octave.screenshot("question-handoff-gone");
  });

  await test.step("an answer to the last question ends the notice too", async () => {
    await edit((words) => `${words}\n\n## Open questions\n- ${questions[2]}\n`);
    await expect(notice).toContainText("1 open question blocks approval.");
    await expect(approve).toBeDisabled();
    await edit((words) => words.replace(`- ${questions[2]}`, ""));
    await expect(notice).toHaveCount(0);
    await expect(approve).toBeEnabled();
  });

  await test.step("a low window keeps the notice in view as well", async () => {
    await edit((words) => `${words}\n\n## Open questions\n- ${questions[2]}\n`);
    await octave.app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find((each) => !each.webContents.isOffscreen());
      window!.setMinimumSize(1, 1);
      window!.setSize(507, 420);
    });
    await expect.poll(() => page.evaluate("innerWidth")).toBe(507);
    await expect(notice).toBeInViewport({ ratio: 1 });
    await octave.screenshot("question-handoff-low-window");
    await review.click();
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport({ ratio: 1 });
  });
  await octave.quit();
});

test("a brief without a goal does not blame its open questions", async ({ lab }) => {
  const octave = await lab.open("question-no-goal");
  await octave.page.evaluate(([id, brief]) => (globalThis as unknown as Window).octave.saveBrief(id, brief), [fixtureIds.diagnostics, { ...emptyBrief, openQuestions: "Should the width be shared?" }] as const);
  await octave.row("Octave", "Agent diagnostics").click();
  await toggle(octave).click();
  await expect(inPane(octave, "Review handoff")).toBeDisabled();
  await expect(pane(octave)).toContainText("Should the width be shared?");
  await expect(pane(octave)).toContainText("Add a goal");
  await expect(pane(octave).getByRole("region", { name: "Question notice" })).toHaveCount(0);
  await octave.screenshot("question-notice-other-blocker");
  await octave.quit();
});

test("brief rows grow around their badges and keep dependency dots centered", async ({ lab }) => {
  const octave = await lab.open("living-brief");
  await resize(octave, 1440, 900);
  await octave.row("Octave", "Agent diagnostics").click();
  const names = ["Shared feature branches from planning to final merge", "Message editor", "Preview", "Review changes across all linked briefs", "Cleanup", "Shortcuts"];
  const outcomes = names.map((title, i) => ({
    id: "step-" + i, title, mockups: [], document: "Support " + title + "\n\n## Acceptance checks\n- Show a preview.",
    requires: [[], [0], [0], [1, 2], [0], []][i]!.map(j => "step-" + j),
  }));
  const result = await octave.page.evaluate(([id, brief]) => (globalThis as unknown as Window).octave.saveBrief(id, brief), [fixtureIds.diagnostics, { ...emptyBrief, plan: { branch: "main", outcomes } }] as const);
  expect(result.status).toBe("accepted");
  await toggle(octave).click();
  await paneSettled(octave.page);
  const rail = octave.page.getByRole("complementary", { name: "Dependency lanes" });
  const rows = rail.locator(".plan-row");
  const destination = rail.getByRole("button", { name: "Plan destination", exact: true });
  const divider = octave.page.getByRole("separator", { name: "Resize dependency lanes" });
  await expect(divider).toHaveCSS("width", "1px");
  expect(await divider.evaluate(el => (globalThis as any).getComputedStyle(el, "::after").backgroundImage)).toBe("none");
  const plan = octave.page.locator(".brief-plan");
  await octave.page.mouse.move(0, 0);
  await plan.screenshot({ scale: "css", path: "test-reports/screenshots/brief-divider-rest.png", animations: "disabled" });
  await divider.hover();
  await plan.screenshot({ scale: "css", path: "test-reports/screenshots/brief-divider-hover.png", animations: "disabled" });
  const initial = (await rail.boundingBox())!.width;
  await divider.press("ArrowRight");
  await expect.poll(async () => (await rail.boundingBox())!.width).toBeGreaterThan(initial);
  await divider.press("ArrowLeft");
  await expect.poll(async () => (await rail.boundingBox())!.width).toBe(initial);
  // Guards against a fixed bug (507c05d2): the rows overflowed the lanes, and their marks lost their place and shape.
  const setWidth = async (width: number) => {
    const box = (await divider.boundingBox())!;
    const delta = width - (await rail.boundingBox())!.width;
    await octave.page.mouse.move(box.x + box.width / 2, box.y + 100);
    await octave.page.mouse.down();
    await octave.page.mouse.move(box.x + box.width / 2 + delta, box.y + 100);
    await octave.page.mouse.up();
    await expect.poll(async () => Math.abs((await rail.boundingBox())!.width - width)).toBeLessThanOrEqual(1);
    expect(await rail.evaluate(el => el.scrollWidth)).toBe(await rail.evaluate(el => el.clientWidth));
    // The shortcut wraps below the count, and all of its label stays inside.
    const [lanes, link, label] = [(await rail.boundingBox())!, (await destination.boundingBox())!, (await destination.locator("span").boundingBox())!];
    expect(link.x).toBeGreaterThanOrEqual(lanes.x);
    expect(link.x + link.width).toBeLessThanOrEqual(lanes.x + lanes.width);
    expect(label.x + label.width).toBeLessThanOrEqual(link.x + link.width);
    expect(await destination.locator("span").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await destination.click({ trial: true });
    for (const row of await rows.all()) {
      const bounds = (await row.boundingBox())!;
      const badge = (await row.locator("small").boundingBox())!;
      const dot = (await row.locator("circle").boundingBox())!;
      expect(badge.y + badge.height).toBeLessThan(bounds.y + bounds.height);
      expectNear(dot.width, dot.height);
      expectNear(dot.y + dot.height / 2, bounds.y + bounds.height / 2);
    }
  };
  // The lines between the briefs have their own color.
  expect(await destination.evaluate(el => {
    const style = (part: unknown) => (globalThis as any).getComputedStyle(part);
    return style(el.querySelector("path")).stroke === style(el).color;
  })).toBe(true);
  await setWidth(222);
  await expect(rows.first().locator("small")).toHaveText("Ready for Handoff");
  await rows.nth(1).hover();
  await rail.screenshot({ scale: "css", path: "test-reports/screenshots/brief-hover.png" });
  const positions = () => rows.evaluateAll(items => items.map(item => item.getBoundingClientRect().top));
  const before = await positions();
  await rows.nth(1).click();
  await expect(rows.nth(1)).toHaveAttribute("aria-pressed", "true");
  expectNear(await positions(), before);
  await setWidth(160);
  await rail.screenshot({ scale: "css", path: "test-reports/screenshots/brief-narrow.png" });
  await setWidth(270);
  await rows.first().click();
  await setWidth(120);
  await rail.screenshot({ scale: "css", path: "test-reports/screenshots/brief-narrowest.png" });
  await setWidth(270);
  await rail.screenshot({ scale: "css", path: "test-reports/screenshots/brief-wide.png" });
  await resize(octave, 760, 600);
  await paneSettled(octave.page);
  await setWidth(120);
  await divider.press("ArrowLeft");
  await expect(rail).toHaveCSS("width", "120px");
  await divider.press("ArrowRight");
  await expect.poll(async () => (await rail.boundingBox())!.width).toBeGreaterThan(120);
});

test("dependency lanes keep the selected document beside the conversation and in Handoff", async ({ lab }) => {
  const octave = await lab.open("living-brief");
  await resize(octave, 1440, 900);
  await octave.row("Octave", "Agent diagnostics").click();
  const direction = await octave.page.evaluate(async discussionId => {
    const bridge = (globalThis as unknown as Window).octave;
    await bridge.designs.add({ revisionId: "merge", discussionId, title: "Merge dialog", html: "<h1>Review message</h1><button>Merge</button>", source: { kind: "paste" }, place: { type: "separate" } });
    await bridge.designs.approve("approval-merge", "merge");
    return (await bridge.getWorkspace()).designs.revisions.find(page => page.id === "merge")!.directionId;
  }, fixtureIds.diagnostics);
  const names = ["Squash merges", "Message editor", "AI suggestions", "Review suggestions", "Commit conventions"];
  const outcomes = names.map((title, i) => ({
    id: "feature-" + i, title, mockups: [1,3].includes(i) ? [direction] : [],
    document: (i === 3 ? "Show the suggested message in the editor so people can review it before merging.\n\n## Open questions\n- Should people be able to undo a restore?" : "Support " + title) + "\n\n## Acceptance checks\n- Keep edits when the dialog reopens.\n- Show a preview before merging.",
    requires: [[], [0], [0], [1,2], []][i]!.map(j => "feature-" + j),
  }));
  const result = await octave.page.evaluate(([id, brief]) => (globalThis as unknown as Window).octave.saveBrief(id, brief), [fixtureIds.diagnostics, { ...emptyBrief, plan: { branch: "main", outcomes } }] as const);
  expect(result.status).toBe("accepted");
  await toggle(octave).click();
  await paneSettled(octave.page);
  const review = inPane(octave, /^Review handoff$/);
  await expect(review).toBeEnabled();
  await octave.screenshot("G1-ready");
  await inPane(octave, /Review suggestions/).click();
  await expect(review).toBeDisabled();
  await octave.page.keyboard.press("ControlOrMeta+Enter");
  await expect(octave.page.getByRole("dialog")).toHaveCount(0);
  await octave.screenshot("G1");
  const remoteEdit = (index: number) => octave.page.evaluate(async ([id, index]) => {
    const bridge = (globalThis as unknown as Window).octave;
    const brief = (await bridge.getWorkspace()).briefs[id]!;
    brief.plan!.outcomes[index]!.document += "\n- Verify the original message remains available.";
    return (await bridge.saveBrief(id, brief)).status;
  }, [fixtureIds.diagnostics, index] as const);
  await inPane(octave, "Edit").click();
  const local = await editor(octave).inputValue() + "\n- Restore the original suggestion.";
  await editor(octave).fill(local);
  await expect(inPane(octave, "Plan destination")).toBeDisabled();
  expect(await remoteEdit(4)).toBe("accepted");
  await octave.screenshot("G1-editing");
  await editor(octave).press("ControlOrMeta+Enter");
  await expect(editor(octave)).toHaveCount(0);
  await inPane(octave, "Edit").click();
  await editor(octave).fill(local + "\n- Preserve the cursor position.");
  expect(await remoteEdit(3)).toBe("accepted");
  await expect(pane(octave).getByRole("alert")).toContainText("Verify the original message");
  await expect(editor(octave)).toHaveValue(/Preserve the cursor/);
  await octave.screenshot("G1-conflict");
  await inPane(octave, "Replace latest").click();
  await inPane(octave, "Changes").click();
  await expect(pane(octave).locator(".added").first()).toBeVisible();
  await octave.screenshot("G1-changes");
  await pane(octave).locator("summary").filter({ hasText: "Linked mockups" }).click();
  await pane(octave).getByRole("checkbox").uncheck();
  await expect(pane(octave)).toContainText("0 approved mockups");
  await inPane(octave, /Message editor/).click();
  await expect(pane(octave)).toContainText("1 approved mockup");
  await inPane(octave, /Review suggestions/).click();
  await pane(octave).locator("summary").filter({ hasText: "Linked mockups" }).click();
  await pane(octave).getByRole("checkbox").check();
  await expect(pane(octave)).toContainText("1 approved mockup");
  const divider = octave.page.getByRole("separator", { name: "Resize dependency lanes" });
  const before = await pane(octave).boundingBox();
  const box = (await divider.boundingBox())!;
  await octave.page.mouse.move(box.x + box.width / 2, box.y + 100);
  await octave.page.mouse.down();
  await octave.page.mouse.move(box.x + box.width / 2 + 50, box.y + 100);
  await octave.page.mouse.up();
  await expect.poll(async () => (await divider.boundingBox())!.x).toBeGreaterThan(box.x + 30);
  expectNear(await pane(octave).boundingBox(), before);
  await inPane(octave, /Commit conventions/).click();
  await octave.screenshot("A1-pane");
  await review.click();
  const dialog = octave.page.getByRole("dialog", { name: "Handoff" });
  await expect(dialog).toContainText("Commit conventions");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(review).toBeFocused();
  await expect(dialog).toHaveCount(0);
  await expect(inPane(octave, /Commit conventions/)).toHaveAttribute("aria-pressed", "true");
  expectNear(await pane(octave).boundingBox(), before);
  await inPane(octave, /Squash merges/).click();
  const approvals = (await workspace(octave)).briefWork.revisions.length;
  await inPane(octave, "Edit").click();
  await editor(octave).fill(await editor(octave).inputValue() + "\n- Keep the author.");
  await octave.screenshot("A1-editing");
  await editor(octave).press("ControlOrMeta+Enter");
  await expect(editor(octave)).toHaveCount(0);
  await expect(pane(octave)).toContainText("Keep the author.");
  await expect(review).toBeEnabled();
  await expect(dialog).toHaveCount(0);
  expect((await workspace(octave)).briefWork.revisions).toHaveLength(approvals);
  // A held key opens the review, and does not start the work.
  const launches = (await workspace(octave)).implementations.length;
  await octave.page.keyboard.down("ControlOrMeta");
  await octave.page.keyboard.down("Enter");
  await expect(dialog).toContainText("Squash merges");
  for (let i = 0; i < 5; i += 1) await octave.page.keyboard.down("Enter");
  await octave.page.keyboard.up("Enter");
  await octave.page.keyboard.up("ControlOrMeta");
  expect((await workspace(octave)).briefWork.revisions).toHaveLength(approvals);
  await expect(dialog.getByRole("button", { name: "Approve & start" })).toHaveAttribute("title", "Implement “Squash merges”");
  expect((await workspace(octave)).implementations).toHaveLength(launches);
  await octave.screenshot("A1-review");
  await octave.page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await resize(octave, 760, 600);
  await octave.page.getByRole("separator", { name: "Resize brief" }).focus();
  for (let i = 0; i < 60; i += 1) await octave.page.keyboard.press("ArrowRight");
  await paneSettled(octave.page);
  expect(await pane(octave).evaluate((element) => [element, ...element.querySelectorAll(".brief-page, .plan-body, footer, header")].filter((part) => part.scrollWidth > part.clientWidth).map((part) => part.className || part.tagName))).toEqual([]);
  await octave.screenshot("A1-narrow");
});

test("merged briefs leave the pane, and what the person was writing in one stays until they discard it", async ({ lab }) => {
  const octave = await lab.open("living-brief");
  await resize(octave, 1440, 900);
  await octave.row("Octave", "Agent diagnostics").click();
  const save = (names: string[]) => octave.page.evaluate(async ([id, empty, names]) => {
    const bridge = (globalThis as unknown as Window).octave;
    const outcomes = names.map(title => ({ id: title.toLowerCase().replaceAll(" ", "-"), title, document: "Support " + title, requires: [], mockups: [] }));
    return (await bridge.saveBrief(id, { ...empty, ...(await bridge.getWorkspace()).briefs[id], plan: { branch: "main", outcomes } })).status;
  }, [fixtureIds.diagnostics, emptyBrief, names] as const);
  expect(await save(["Palette colors", "Palette sizes", "Palette reset"])).toBe("accepted");
  await toggle(octave).click();
  await paneSettled(octave.page);
  await expect(pane(octave)).toContainText("Briefs · 0/3");
  await octave.screenshot("merge-before");
  await inPane(octave, /Palette sizes/).click();
  await inPane(octave, "Edit").click();
  await editor(octave).fill("Support sizes in steps of four");
  expect(await save(["Palette"])).toBe("accepted");
  await expect(pane(octave)).toContainText("Briefs · 0/1");
  await expect(inPane(octave, /Palette (colors|sizes|reset)/)).toHaveCount(0);
  await expect(pane(octave).getByRole("heading", { name: "Palette", exact: true })).toBeVisible();
  const kept = pane(octave).getByRole("textbox", { name: "Unsaved text of the removed brief" });
  await expect(kept).toHaveValue("Support sizes in steps of four");
  await octave.screenshot("merge-unsaved");
  await inPane(octave, "Discard text").click();
  await expect(kept).toHaveCount(0);
  await octave.screenshot("merge-after");
  await octave.quit();
});

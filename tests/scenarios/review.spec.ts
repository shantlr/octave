import { openDiscussionReview } from "../support/discussion-review.ts";
import { chmodSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { createRepository, fingerprint, git, write } from "../../packages/core/test/support/repository.ts";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";
import { delayNextComment } from "../support/comment-save.ts";
import { paneSettled } from "../support/right-pane.ts";
import { cardPath, changedCard, createApp, picture } from "../support/review-demo.ts";

type Window = { octave: OctaveBridge };

/** The person picks this folder in the system dialog. */
const pick = (octave: Instance, path: string | undefined) =>
  octave.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: folder === undefined, filePaths: folder === undefined ? [] : [folder] });
  }, path);

const bridge = <Result>(page: Page, work: (octave: OctaveBridge) => Promise<Result>) => page.evaluate(`(${work})(window.octave)`) as Promise<Result>;

async function openProjectSettings({ page }: Instance, project: string) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Projects", exact: true }).click();
  await settings.getByRole("button", { name: project }).click();
  await expect(settings).toHaveCount(0);
  return page.getByRole("form", { name: "Project settings" });
}

async function addRepositories(octave: Instance, project: string, ...paths: string[]) {
  const form = await openProjectSettings(octave, project);
  for (const path of paths) {
    await pick(octave, path);
    await form.getByRole("button", { name: "Add repository" }).click();
    await expect(form.getByLabel("Repository path").last()).toHaveValue(path);
  }
  await octave.row("Octave", "Agent diagnostics").click();
}

const reviewButton = (octave: Instance) => octave.page.getByRole("button", { name: "Review code" });

async function openReview(octave: Instance, open = () => openDiscussionReview(octave.page)) {
  await open();
  const { page } = octave;
  await page.locator(".review").waitFor();
  await paneSettled(page);
  expect(octave.app.windows()).toHaveLength(1);
  const discussion = (await page.locator(".conversation").boundingBox())!;
  const pane = (await page.locator(".review-pane").boundingBox())!;
  expect(pane.x).toBeGreaterThanOrEqual(discussion.x + discussion.width);
  return page;
}

async function start(lab: Lab, profile = "review", root = createApp(join(lab.root, "app"))) {
  const octave = await lab.open(profile);
  await octave.row("Octave", "Agent diagnostics").click();
  await addRepositories(octave, "Octave", root);
  const page = await openReview(octave);
  await expect(tree(page).getByRole("button").first()).toBeVisible();
  return { octave, page, root };
}

const tree = (page: Page) => page.getByRole("navigation", { name: "Changed files" });
const viewed = (page: Page, path: string) => tree(page).getByRole("checkbox", { name: `Viewed ${path}`, exact: true });
const fileRow = (page: Page, name: string) => tree(page).getByRole("button", { name: new RegExp(`^${name.replaceAll(".", "\\.")}`) });
const code = (page: Page) => page.getByTestId("code");
const codePane = (page: Page) => page.getByRole("region", { name: "Code" });
const view = (page: Page, name: string) => page.getByRole("group", { name: "View" }).getByRole("button", { name });
const editor = (page: Page) => page.getByRole("textbox", { name: "Comment", exact: true });
const banner = (page: Page) => page.getByRole("region", { name: /./ }).getByRole("alert").filter({ hasText: "still reading" });
const chips = (octave: Instance) => octave.page.getByRole("list", { name: "Comments in this draft" }).getByRole("listitem");

async function openFile(page: Page, name: string) {
  await fileRow(page, name).click();
  await expect(fileRow(page, name)).toHaveAttribute("aria-current", "true");
  await expect(page.locator(".file-heading strong")).toContainText(name);
}

/** The place of a line on the screen. `part` is its code or its number. */
async function lineBox(page: Page, text: string, part = "code", within = "[data-row]") {
  const row = page.locator(within).filter({ has: page.getByText(text, { exact: true }) }).first();
  // A note that opens or closes moves the lines below it.
  await expect.poll(() => page.evaluate("document.querySelector('.review').getAnimations({ subtree: true }).filter(({ playState }) => playState === 'running').length")).toBe(0);
  await row.scrollIntoViewIfNeeded();
  return (await row.locator(part).last().boundingBox())!;
}

async function dragLines(page: Page, from: string, to: string, part = "code", within?: string) {
  const start = await lineBox(page, from, part, within);
  const end = await lineBox(page, to, part, within);
  await page.mouse.move(start.x + 12, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(start.x + 20, (start.y + end.y) / 2, { steps: 3 });
  await page.mouse.move(end.x + 30, end.y + end.height / 2, { steps: 3 });
  await page.mouse.up();
}

async function screenshot(page: Page, name: string) {
  const folder = process.env["OCTAVE_SCREENSHOTS"];
  if (folder) await page.screenshot({ path: join(folder, `${name}.png`), animations: "disabled" });
}

test("a repository is optional, joins a project in its settings, and is never written to", async ({ lab }) => {
  const root = createApp(join(lab.root, "app"));
  const second = createRepository(join(lab.root, "site"), { "a.txt": "a\n" });
  const before = [fingerprint(root), fingerprint(second)];
  const octave = await lab.open("associate");
  const { page } = octave;
  await octave.row("Octave", "Agent diagnostics").click();
  await expect(page.getByRole("button", { name: "Brief", exact: true })).toBeVisible();
  await expect(reviewButton(octave)).toHaveCount(0);

  await test.step("a folder without Git, a cancelled dialog and a repeated folder add nothing", async () => {
    const dialog = await openProjectSettings(octave, "Octave");
    const list = dialog.getByRole("region", { name: "Repositories" });
    const add = dialog.getByRole("button", { name: "Add repository" });
    await pick(octave, lab.root);
    await add.click();
    await expect(list.getByRole("alert")).toHaveText("This folder is not a Git working tree.");
    await pick(octave, undefined);
    await add.click();
    await expect(list.getByRole("alert")).toHaveCount(0);
    // A folder inside leads to its checkout.
    await pick(octave, join(root, "src/lib"));
    await add.click();
    await expect(list.getByLabel("Repository path")).toHaveValue(root);
    await add.click();
    await expect(list.getByRole("alert")).toHaveText("This repository is in the list already.");
    await pick(octave, second);
    await add.click();
    await expect(list.getByLabel("Repository path")).toHaveCount(2);
    await octave.screenshot("01-project-settings");
    await octave.row("Octave", "Agent diagnostics").click();
  });

  await test.step("a review looks at one of several, and names what it cannot show", async () => {
    const review = await openReview(octave);
    await expect(review.getByRole("heading", { name: "Choose a repository" })).toBeVisible();
    const select = review.getByRole("combobox", { name: "Repository" });
    await select.click();
    await review.getByRole("option", { name: "site" }).click();
    await expect(review.getByRole("heading", { name: "No changes" })).toBeVisible();
    await select.click();
    await review.getByRole("option", { name: "app" }).click();
    await expect(review.getByText("Files · 8")).toBeVisible();
    for (const [name, text] of [
      ["huge.log", "Current: Too large to show, 1.1 MB."],
      ["logo.png", "160 × 160 px"],
      ["hosts", ""],
      ["new-name.ts", "Renamed without a change of its content."],
      ["legacy.ts", ""],
    ] as const) {
      await openFile(review, name);
      if (text) await expect(codePane(review)).toContainText(text);
    }
    await expect(code(review)).toContainText("export const legacy = true;");
    await expect(review.locator(".counts")).toHaveText("+0 −1");
    await openFile(review, "hosts");
    await expect(code(review).locator("code")).toHaveText("/etc/hosts");
    await expect(review.locator(".status-name")).toHaveText(["New", "Link"]);
    await screenshot(review, "10-link");
    // Research paths belong to the adapter request and stay out of the transcript.
    expect(JSON.stringify(await bridge(octave.page, (it) => it.getWorkspace().then(({ runs, entries }) => ({ runs, entries }))))).not.toContain(root);
  });
  await octave.quit();
  expect([fingerprint(root), fingerprint(second)]).toEqual(before);
});

test("three views show the same file, with a click or with D", async ({ lab }) => {
  const { octave, page } = await start(lab, "views");
  await openFile(page, "ApprovalCard.tsx");
  await expect(view(page, "Unified")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".counts")).toHaveText("+7 −1");
  await screenshot(page, "02-unified");

  await view(page, "Side by side").click();
  await expect(page.locator(".half.old")).toHaveCount(1);
  await screenshot(page, "03-side-by-side");
  await view(page, "Current").click();
  await expect(code(page).locator("code")).toHaveText(changedCard.trimEnd().split("\n").map((line) => line || "\u200B"));
  await screenshot(page, "04-current");

  const { keyboard } = page;
  for (const [key, name] of [["d", "Unified"], ["d", "Side by side"], ["Shift+D", "Unified"], ["Shift+D", "Current"], ["Shift+D", "Side by side"]] as const) {
    await keyboard.press(key);
    await expect(view(page, name)).toHaveAttribute("aria-pressed", "true");
  }
  await view(page, "Unified").click();
  await dragLines(page, 'import { ProjectName } from "./ProjectName";', 'import { ProjectName } from "./ProjectName";', ".number");
  await keyboard.type("Dd");
  await expect(editor(page)).toHaveValue("Dd");
  await expect(view(page, "Unified")).toHaveAttribute("aria-pressed", "true");
  await keyboard.press("Escape");

  await test.step("another view keeps the place in a long file", async () => {
    await openFile(page, "long.txt");
    await expect(page.getByRole("button", { name: "Show 195 unchanged lines" })).toBeVisible();
    await page.getByRole("button", { name: "Show 195 unchanged lines" }).click();
    await lineBox(page, "line two hundred");
    const top = async () => (await page.getByText("line two hundred", { exact: true }).boundingBox())!.y;
    const before = await top();
    for (const name of ["Current", "Side by side", "Unified"]) {
      await view(page, name).click();
      await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThan(40);
    }
  });

  await test.step("the tree has a width of its own, which is kept", async () => {
    const divider = page.getByRole("separator", { name: "Resize files" });
    const box = (await divider.boundingBox())!;
    await page.mouse.move(box.x, 300);
    await page.mouse.down();
    await page.mouse.move((await page.locator(".review").boundingBox())!.x + 330, 300, { steps: 4 });
    await page.mouse.up();
    await expect(divider).toHaveAttribute("aria-valuenow", "330");
    await divider.press("ArrowLeft");
    await expect(divider).toHaveAttribute("aria-valuenow", "314");
    await page.reload();
    await octave.row("Octave", "Agent diagnostics").click();
    await openReview(octave);
    await expect(divider).toHaveAttribute("aria-valuenow", "314");
    await expect(view(page, "Unified")).toHaveAttribute("aria-pressed", "true");
    await expect(fileRow(page, "long.txt")).toHaveAttribute("aria-current", "true");
  });
  await octave.quit();
});

test("marked lines become feedback beside the draft, which stays as it is and is not sent", async ({ lab }) => {
  const { octave, page } = await start(lab, "feedback");
  const draft = "Keep the last few events\nbefore a disconnect";
  await octave.message.fill(draft);
  await openFile(page, "ApprovalCard.tsx");
  const { keyboard } = page;

  await dragLines(page, 'import { ProjectName } from "./ProjectName";', 'import { isExpired } from "../lib/expiry";');
  await expect(editor(page)).toBeFocused();
  await expect(page.getByRole("form", { name: "Comment on Current, lines 2–3" })).toBeVisible();
  await expect(page.locator(".line.marked")).toHaveCount(2);
  await keyboard.type("Double-check these imports.");
  await keyboard.press("Enter");
  await keyboard.press("Shift+Enter");
  await keyboard.type("Do we need both?");
  await screenshot(page, "05-comment-on-a-range");
  await expect(chips(octave)).toHaveCount(0);
  await keyboard.press("ControlOrMeta+Enter");
  await expect(page.getByRole("region", { name: "Comment on Current, lines 2–3" })).toContainText("In the draft");
  await expect(page.getByRole("status").filter({ hasText: "Added to the draft of “Agent diagnostics”. Nothing was sent." })).toBeVisible();

  await test.step("a deleted line is a comment on the original, and split lines stay on their side", async () => {
    await dragLines(page, "      <Action request={request} onReply={onReply} />", "      <Action request={request} onReply={onReply} />", ".number");
    await keyboard.type("Why not keep this?");
    await keyboard.press("ControlOrMeta+Enter");
    await expect(page.getByRole("region", { name: "Comment on Original, line 9" })).toBeVisible();
    await view(page, "Side by side").click();
    const start = await lineBox(page, "  const expired = isExpired(request.expiresAt);", "code", ".half");
    const end = await lineBox(page, "      <h2>{request.title}</h2>", "code", '.half[data-side="current"]');
    await page.mouse.move(start.x + 10, start.y + 8);
    await page.mouse.down();
    // Over to the other side, which must not change the side of the comment.
    await page.mouse.move((await codePane(page).boundingBox())!.x + 80, end.y + 8, { steps: 5 });
    await expect(page.locator('.half.marked[data-side="original"]')).toHaveCount(0);
    await page.mouse.up();
    await expect(page.getByRole("form", { name: "Comment on Current, lines 6–11" })).toBeVisible();
    await screenshot(page, "06-split-range");
    await keyboard.press("Escape");
    await expect(editor(page)).toHaveCount(0);
  });

  await test.step("a click on code marks nothing, and the keyboard can mark lines too", async () => {
    const box = await lineBox(page, "import { isExpired } from \"../lib/expiry\";", "code", ".half");
    await page.mouse.click(box.x + 20, box.y + 8);
    await expect(editor(page)).toHaveCount(0);
    await view(page, "Current").click();
    await codePane(page).focus();
    for (const key of ["ArrowDown", "ArrowDown", "Shift+ArrowDown", "Enter"]) await keyboard.press(key);
    await expect(page.getByRole("form", { name: "Comment on Current, lines 2–3" }).or(page.getByRole("form", { name: "Comment on Current, lines 3–4" }))).toBeVisible();
    await keyboard.press("Escape");
  });

  await expect(octave.message).toHaveValue(draft);
  await expect(chips(octave)).toHaveCount(2);
  await expect(octave.page.getByRole("status").filter({ hasText: "Sends with 2 comments" })).toBeVisible();
  expect(await bridge(octave.page, (it) => it.getWorkspace().then(({ runs }) => runs.filter(({ discussionId }) => discussionId === "discussion-octave-diagnostics").length))).toBe(0);
  await octave.screenshot("07-in-the-draft");

  await test.step("a chip leads back to its lines, also from another file and view", async () => {
    await openFile(page, "long.txt");
    await view(page, "Current").click();
    await chips(octave).filter({ hasText: "Why not keep this?" }).getByRole("button", { name: /^Open/ }).click();
    await expect(page.getByRole("form", { name: "Comment on Original, line 9" })).toBeVisible();
    await expect(editor(page)).toHaveValue("Why not keep this?");
    await expect(view(page, "Unified")).toHaveAttribute("aria-pressed", "true");
    await keyboard.press("Escape");
    await page.getByRole("button", { name: "Close review" }).click();
    await openReview(octave, () => chips(octave).filter({ hasText: "Why not keep this?" }).getByRole("button", { name: /^Open/ }).click());
    await expect(editor(page)).toHaveValue("Why not keep this?");
    await editor(page).fill("Why not keep this line?");
    await keyboard.press("ControlOrMeta+Enter");
    await expect(chips(octave).filter({ hasText: "Why not keep this line?" })).toHaveCount(1);
  });

  await test.step("opening Review normally does not repeat the last comment jump", async () => {
    await page.getByRole("button", { name: "Close review" }).click();
    await openReview(octave);
    await expect(page.getByRole("region", { name: "Comment on Original, line 9" })).toContainText("Why not keep this line?");
    await expect(editor(page)).toHaveCount(0);
  });

  await test.step("only the person's own Send sends them, with everything an agent needs", async () => {
    // Somebody still writes on one of them.
    await page.getByRole("region", { name: "Comment on Current, lines 2–3" }).getByRole("button", { name: "Edit" }).click();
    await editor(page).fill("Said too late");
    await octave.message.press("ControlOrMeta+Enter");
    await expect(chips(octave)).toHaveCount(0);
    await expect(octave.message).toHaveValue("");
    const sent = await bridge(octave.page, (it) => it.getWorkspace().then(({ entries }) => entries.findLast(({ role }) => role === "user")!.text));
    const head = git(join(lab.root, "app"), "rev-parse", "HEAD").slice(0, 10);
    const [original, current] = [git(join(lab.root, "app"), "rev-parse", `HEAD:${cardPath}`), git(join(lab.root, "app"), "hash-object", cardPath)].map((id) => id.slice(0, 10));
    expect(sent).toBe(`\`${cardPath}\`, lines 2–3 of the current version in the working tree (repository app, HEAD ${head}, blob ${current}):

\`\`\`
import { ProjectName } from "./ProjectName";
import { isExpired } from "../lib/expiry";
\`\`\`

Double-check these imports.

Do we need both?

\`${cardPath}\`, line 9 of the original version (repository app, HEAD ${head}, blob ${original}):

\`\`\`
      <Action request={request} onReply={onReply} />
\`\`\`

Why not keep this line?

---

${draft}`);

    const cards = octave.page.locator(".bubble").last().getByRole("figure");
    await expect(cards).toHaveCount(2);
    await expect(octave.page.getByRole("figure", { name: `Comment on ${cardPath}, Current, lines 2–3` })).toContainText("Double-check these imports.\n\nDo we need both?");
    await expect(octave.page.getByRole("figure", { name: `Comment on ${cardPath}, Original, line 9` })).toContainText("Why not keep this line?");
    await expect(cards.last().locator("pre")).toHaveText("<Action request={request} onReply={onReply} />", { useInnerText: true });
    await expect(octave.page.locator(".bubble").last()).toContainText(draft);
    await expect(octave.page.locator(".bubble").last()).not.toContainText(/```|blob|HEAD/);
    await octave.screenshot("19-sent-as-cards");
  });

  await test.step("words that came after the message are kept in a new note, and nothing is stuck", async () => {
    await openFile(page, "long.txt");
    await expect(page.getByRole("status").filter({ hasText: "This comment was sent already. Your change is a new note" })).toBeVisible();
    await openFile(page, "ApprovalCard.tsx");
    await expect(page.locator(".code-comment")).toHaveCount(1);
    await expect(page.getByRole("region", { name: "Comment on Current, lines 2–3" })).toContainText("Said too late");
    await expect(chips(octave)).toHaveCount(0);
  });
  await octave.quit();
});

test("closing Review after Send keeps a later edit as a separate note", async ({ lab }) => {
  const { octave, page } = await start(lab, "late-edit");
  await openFile(page, "ApprovalCard.tsx");
  const line = 'import { ProjectName } from "./ProjectName";';
  await dragLines(page, line, line);
  await editor(page).fill("Original comment");
  await editor(page).press("ControlOrMeta+Enter");
  await expect(chips(octave)).toHaveCount(1);
  await page.locator(".code-comment").getByRole("button", { name: "Edit" }).click();
  await editor(page).fill("Unsent change");
  await octave.message.fill("Check the imports");
  await octave.message.press("ControlOrMeta+Enter");
  await expect(chips(octave)).toHaveCount(0);
  await page.getByRole("button", { name: "Close review" }).click();
  await openReview(octave);
  await expect(page.locator(".code-comment.unfinished")).toContainText("Unsent change");
  await expect(chips(octave)).toHaveCount(0);
  await expect(page.locator(".sent-comment")).toContainText("Original comment");
  await octave.quit();
});

test("a file that changes while it is read stays on the screen until the person asks for more", async ({ lab }) => {
  const { octave, page, root } = await start(lab, "concurrent");
  await openFile(page, "ApprovalCard.tsx");
  await dragLines(page, "  const expired = isExpired(request.expiresAt);", "  const expired = isExpired(request.expiresAt);");
  await page.keyboard.type("Name this better.");
  await page.keyboard.press("ControlOrMeta+Enter");
  const toggle = viewed(page, cardPath);
  await fileRow(page, "long.txt").hover();
  await expect(toggle.locator("..")).toHaveCSS("opacity", "0");
  const name = fileRow(page, "ApprovalCard.tsx").locator(".name");
  const left = (await name.boundingBox())!.x;
  await fileRow(page, "ApprovalCard.tsx").hover();
  await expect(toggle.locator("..")).toHaveCSS("opacity", "1");
  expect((await name.boundingBox())!.x).toBe(left);
  await screenshot(page, "20-tree-hover");
  await toggle.hover();
  await page.mouse.down();
  await expect.poll(async () => (await toggle.locator("+ svg").boundingBox())!.width).toBeLessThan(16);
  await page.mouse.up();
  await expect(toggle).toBeChecked();
  await fileRow(page, "long.txt").hover();
  await expect(toggle.locator("..")).toHaveCSS("opacity", "1");
  expect((await name.boundingBox())!.x).toBe(left);
  await screenshot(page, "21-tree-viewed");
  await viewed(page, "long.txt").click();
  await expect(page.getByText("2/8 viewed")).toBeVisible();
  await expect(fileRow(page, "ApprovalCard.tsx")).toHaveAttribute("aria-current", "true");
  await viewed(page, "long.txt").click();
  await expect(page.getByText("1/8 viewed")).toBeVisible();
  await expect(chips(octave).filter({ hasText: "Outdated" })).toHaveCount(0);

  await test.step("an unfinished note keeps its words through all of it", async () => {
    await dragLines(page, "      <h2>{request.title}</h2>", "      <p>{request.description}</p>", ".number");
    await page.keyboard.type("Half a thou");
    write(root, { [cardPath]: `// Somebody else was here\n${changedCard.replace("const expired", "const isOver")}`, "src/lib/another.ts": "new\n" });
    await expect(banner(page)).toContainText("This file changed on disk.");
    await expect(code(page)).toContainText("const expired = isExpired");
    await expect(code(page)).not.toContainText("Somebody else");
    await expect(fileRow(page, "another.ts")).toBeVisible();
    await expect(fileRow(page, "ApprovalCard.tsx").getByRole("img", { name: "Changed since viewed" })).toBeVisible();
    await expect(toggle).toBeDisabled();
    await expect(editor(page)).toHaveValue("Half a thou");
    await expect(editor(page)).toBeFocused();
    await expect(page.getByRole("region", { name: "Comment on Current, line 6" })).toContainText("These lines moved or changed since then.");
    await screenshot(page, "08-changed-while-reading");
    await expect(chips(octave).filter({ hasText: "Outdated" })).toHaveCount(1);
    await octave.screenshot("09-outdated-chip");
  });

  await test.step("the latest version comes with a click, and old comments bring their own lines", async () => {
    await page.getByRole("button", { name: "Show the latest" }).click();
    await expect(code(page)).toContainText("// Somebody else was here");
    await expect(banner(page)).toHaveCount(0);
    await expect(toggle).toBeEnabled();
    await expect(toggle).not.toBeChecked();
    const old = page.getByRole("region", { name: "Comment on Current, line 6" });
    await expect(old.locator("pre")).toHaveText("  const expired = isExpired(request.expiresAt);");
    await expect(page.getByRole("region", { name: "Comment on Current, lines 11–12" })).toContainText("Not in the draft yet");
    await screenshot(page, "11-outdated-comments");
  });

  await test.step("content that was viewed before is viewed again, and a file can lose its changes", async () => {
    write(root, { [cardPath]: changedCard });
    await expect(toggle).toBeChecked();
    await openFile(page, "another.ts");
    unlinkSync(join(root, "src/lib/another.ts"));
    await expect(banner(page)).toContainText("This file has no changes any more.");
    await expect(code(page)).toContainText("new");
    await page.getByRole("button", { name: "Close this version" }).click();
    await expect(page.locator(".file-heading strong")).not.toContainText("another.ts");
  });

  await test.step("a repository that goes away is named, and comes back", async () => {
    await openFile(page, "ApprovalCard.tsx");
    renameSync(root, `${root}-moved`);
    await expect(page.getByRole("alert").filter({ hasText: "The folder is not there any more." })).toBeVisible();
    await expect(code(page)).toContainText("const expired = isExpired");
    renameSync(`${root}-moved`, root);
    await expect(page.getByRole("alert").filter({ hasText: "The folder is not there any more." })).toHaveCount(0);
  });
  await octave.quit();
});

test("a restart keeps the place, the marks, the draft and unfinished words", async ({ lab }) => {
  const { octave, page, root } = await start(lab, "restart");
  await octave.message.fill("My own words");
  await openFile(page, "long.txt");
  await view(page, "Side by side").click();
  const toggle = viewed(page, "long.txt");
  await toggle.click();
  await expect(toggle).toBeChecked();
  // Undo and immediately redo. The mark must also survive the restart below.
  await toggle.dblclick();
  await expect(toggle).toBeChecked();
  await dragLines(page, "line two hundred", "line 202", "code", '.half[data-side="current"]');
  await page.keyboard.type("Added before the restart");
  await page.keyboard.press("ControlOrMeta+Enter");
  // Its note closes once it is saved, and that moves the lines below.
  await expect(editor(page)).toHaveCount(0);
  await dragLines(page, "line 203", "line 204", "code", '.half[data-side="current"]');
  await page.keyboard.type("Not finished\nyet");
  await page.waitForTimeout(600);
  await octave.crash();

  const again = await lab.open("restart");
  await again.row("Octave", "Agent diagnostics").click();
  await expect(again.message).toHaveValue("My own words");
  await expect(chips(again)).toHaveCount(1);
  const next = await openReview(again);
  await expect(fileRow(next, "long.txt")).toHaveAttribute("aria-current", "true");
  await expect(view(next, "Side by side")).toHaveAttribute("aria-pressed", "true");
  await expect(viewed(next, "long.txt")).toBeChecked();
  const unfinished = next.getByRole("region", { name: "Comment on Current, lines 203–204" });
  await expect(unfinished).toContainText("Not in the draft yet");
  await unfinished.getByRole("button", { name: "Continue" }).click();
  await expect(editor(next)).toHaveValue("Not finished\nyet");
  await next.keyboard.type(", but now");
  await next.keyboard.press("ControlOrMeta+Enter");
  await expect(chips(again)).toHaveCount(2);

  // Only the platform's close shortcut should dismiss Review.
  await again.message.press(process.platform === "darwin" ? "Control+w" : "Meta+w");
  await expect(next.locator(".review-pane")).toBeVisible();

  // Closing the pane keeps its unfinished words.
  await dragLines(next, "line 205", "line 205", "code", '.half[data-side="current"]');
  await next.keyboard.type("Closed too early");
  await next.keyboard.press("ControlOrMeta+w");
  await expect(next.locator(".review-pane")).toHaveCount(0);
  await expect(again.message).toBeVisible();
  const reopened = await openReview(again);
  await expect(reopened.getByRole("region", { name: "Comment on Current, line 205" })).toContainText("Closed too early");

  // Nor does quitting lose what is being written, also on a comment that is in the draft already.
  await reopened.getByRole("region", { name: "Comment on Current, lines 201–202" }).or(reopened.getByRole("region", { name: "Comment on Current, lines 200–202" })).getByRole("button", { name: "Edit" }).click();
  await editor(reopened).fill("Changed while quitting");
  await again.quit();
  const last = await lab.open("restart");
  await last.row("Octave", "Agent diagnostics").click();
  await expect(chips(last).filter({ hasText: "Changed while quitting" })).toHaveCount(1);
  await last.quit();
  expect(git(root, "status", "--porcelain", "--untracked-files=no")).toContain("long.txt");
});

test("two projects keep their repositories, reviews and feedback apart", async ({ lab }) => {
  const octave = await lab.open("projects");
  const [app, fares] = [createApp(join(lab.root, "one/app")), createRepository(join(lab.root, "two/app"), { "fares.ts": "adult\n" })];
  write(fares, { "fares.ts": "adult\nchild\n" });
  await octave.row("Octave", "Agent diagnostics").click();
  await addRepositories(octave, "Octave", app);
  await addRepositories(octave, "OES", fares);

  const diagnostics = await openReview(octave);
  await expect(diagnostics.getByRole("combobox", { name: "Repository" })).toHaveText("app");
  await octave.row("OES", "Passenger types").click();
  // This one is at home in OES and also shown in Octave, so it reaches both.
  const checkout = await openReview(octave, () => openDiscussionReview(octave.page, fixtureIds.checkout));
  await checkout.getByRole("combobox", { name: "Repository" }).click();
  await expect(checkout.getByRole("option")).toHaveText(["two/app · OES", "one/app · Octave"]);
  await checkout.getByRole("option", { name: "two/app · OES" }).click();
  await expect(code(checkout)).toContainText("child");
  await dragLines(checkout, "child", "child", ".number");
  await checkout.keyboard.type("And seniors?");
  await checkout.keyboard.press("ControlOrMeta+Enter");
  await expect(chips(octave)).toHaveCount(1);
  await octave.row("Octave", "Agent diagnostics").click();
  await expect(chips(octave)).toHaveCount(0);
  await expect(diagnostics.locator(".code-comment")).toHaveCount(0);

  await test.step("the pane follows the discussion and rejects foreign repositories", async () => {
    await expect(diagnostics.getByRole("combobox", { name: "Repository" })).toHaveText("app");
    const ids = await octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace().then(({ repositories }) => repositories.map(({ id, projectId }) => ({ id, projectId }))));
    const foreign = ids.find(({ projectId }) => projectId === fixtureIds.oes)!.id;
    expect(await diagnostics.evaluate(([discussion, id]) => (globalThis as unknown as Window).octave.review.getFiles(discussion!, id!), [fixtureIds.diagnostics, foreign])).toEqual({ status: "rejected", reason: "unknown-repository" });
  });

  await test.step("the close button closes the pane", async () => {
    await octave.page.getByRole("button", { name: "Close review" }).click();
    await expect(octave.page.locator(".review-pane")).toHaveCount(0);
    expect(octave.app.windows()).toHaveLength(1);
  });
  await octave.quit();
});

test("pictures are shown, each side in its view", async ({ lab }) => {
  const root = createApp(join(lab.root, "app"));
  write(root, { "mark.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><script>document.title = "ran"</script><rect width="40" height="20" fill="teal"/></svg>\n', "broken.png": picture(20, [0, 0, 0]).subarray(0, 40), "fake.png": Buffer.from([1, 0, 2]) });
  const { octave, page } = await start(lab, "pictures", root);
  const pictures = page.locator(".pictures figure");
  await openFile(page, "logo.png");
  await expect(pictures).toHaveText([/Original 96 × 96 px · /, /Current 160 × 160 px · /]);
  const boxes = async () => Promise.all([0, 1].map(async (index) => (await pictures.nth(index).boundingBox())!));
  const [above, below] = await boxes();
  expect(below!.y).toBeGreaterThan(above!.y + above!.height);
  await expect(pictures.last().locator("img")).toHaveCSS("opacity", "1");
  await screenshot(page, "16-pictures-unified");
  await view(page, "Side by side").click();
  const [left, right] = await boxes();
  expect(right!.x).toBeGreaterThan(left!.x + left!.width);
  expect(right!.y).toBe(left!.y);
  await screenshot(page, "17-pictures-side-by-side");
  await view(page, "Current").click();
  await expect(pictures).toHaveText([/Current 160 × 160 px/]);

  await openFile(page, "mark.svg");
  await expect(pictures).toHaveText([/Current 40 × 20 px/]);
  await expect(code(page)).toContainText("<svg");
  expect(await page.title()).not.toBe("ran");
  await openFile(page, "broken.png");
  await expect(pictures).toContainText("This picture is damaged");
  await openFile(page, "fake.png");
  await expect(codePane(page)).toContainText("Current: Binary file, 3 B.");
  await expect(pictures).toHaveCount(0);
  await octave.quit();
});

test("a note opens and closes its space between the lines, and keeps its words in another view", async ({ lab }) => {
  const { octave, page } = await start(lab, "note-motion");
  await openFile(page, "ApprovalCard.tsx");
  // The code below the note, in each frame.
  await page.evaluate(`(() => {
    window.places = [];
    window.marks = [];
    const line = [...document.querySelectorAll('[data-row]')].find((row) => row.textContent.includes('return ('));
    const look = () => { if (line.isConnected) window.places.push(Math.round(line.getBoundingClientRect().top)); window.marks.push(document.querySelectorAll('.line.marked').length); requestAnimationFrame(look); };
    look();
  })()`);
  const take = async () => {
    await page.waitForTimeout(350);
    return page.evaluate("[window.places.splice(0), window.marks.splice(0)]") as Promise<[number[], number[]]>;
  };
  const steps = (places: number[]) => new Set(places).size;
  const imports = 'import { isExpired } from "../lib/expiry";';
  await take();
  await dragLines(page, imports, imports);
  const [opening, marks] = await take();
  expect(steps(opening)).toBeGreaterThan(5);
  expect(opening.at(-1)! - opening[0]!).toBeGreaterThan(80);
  // From the first mark on, the lines stay marked.
  expect(marks.slice(marks.findIndex((count) => count > 0)).every((count) => count === 1)).toBe(true);

  await page.keyboard.type("One two");
  await take();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.getByRole("region", { name: "Comment on Current, line 3" })).toContainText("In the draft");
  const [adding] = await take();
  // From the input to the card, without a moment in which neither is there.
  expect(Math.min(...adding)).toBeGreaterThan(opening[0]! + 40);

  await dragLines(page, "      <h2>{request.title}</h2>", "      <h2>{request.title}</h2>");
  await page.keyboard.type("Typed just now");
  await view(page, "Side by side").click();
  await expect(editor(page)).toHaveValue("Typed just now");
  await view(page, "Unified").click();
  await expect(editor(page)).toHaveValue("Typed just now");
  await editor(page).press("Escape");
  await expect(editor(page)).toHaveCount(0);
  await expect(codePane(page)).toBeVisible();
  await octave.message.press("Escape");
  await expect(octave.page.locator(".right-pane")).toHaveCount(0);
  await octave.quit();
});

test("marked lines stay marked while the pointer rests and the disk is looked at again", async ({ lab }) => {
  const { octave, page, root } = await start(lab, "resting");
  await openFile(page, "ApprovalCard.tsx");
  // With a comment in the file, which has to be placed again after each look.
  await dragLines(page, "      </article>", "      </article>");
  await page.keyboard.type("Here already");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.getByRole("region", { name: "Comment on Current, line 16" })).toContainText("In the draft");
  const from = await lineBox(page, 'import { ProjectName } from "./ProjectName";');
  const to = await lineBox(page, "  const expired = isExpired(request.expiresAt);");
  await page.mouse.move(from.x + 12, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(to.x + 30, to.y + 8, { steps: 4 });
  await expect(page.locator(".line.marked")).toHaveCount(5);
  await page.evaluate(`(() => { window.marks = []; const look = () => { window.marks.push(document.querySelectorAll('.line.marked').length); requestAnimationFrame(look); }; look(); })()`);
  await page.waitForTimeout(2500);
  // Another file changes, so this look has news as well.
  write(root, { "src/lib/later.ts": "new\n" });
  await expect(fileRow(page, "later.ts")).toBeVisible();
  await page.waitForTimeout(300);
  expect(new Set((await page.evaluate("window.marks")) as number[])).toEqual(new Set([5]));
  await page.mouse.up();
  await expect(page.getByRole("form", { name: "Comment on Current, lines 2–6" })).toBeVisible();
  await octave.quit();
});

/** How far something is in each frame after a click on a button. */
const watch = (page: Page, button: string, measure: string) =>
  page.evaluate(`new Promise((resolve) => {
    const values = [];
    const startedAt = performance.now();
    document.querySelector(${JSON.stringify(button)}).click();
    const look = () => { values.push(Math.round(${measure})); performance.now() - startedAt < 450 ? requestAnimationFrame(look) : resolve(values); };
    requestAnimationFrame(look);
  })`) as Promise<number[]>;

test("the file list and its folders slide instead of jumping", async ({ lab }) => {
  const { octave, page } = await start(lab, "motion");
  await openFile(page, "ApprovalCard.tsx");
  const edge = "document.querySelector('.file-pane').getBoundingClientRect().left - document.querySelector('.review').getBoundingClientRect().left";
  const isSmooth = (values: number[], from: number, to: number) => {
    expect(values.at(-1)).toBe(to);
    const direction = Math.sign(to - from);
    expect(values.every((value, index) => index === 0 || (value - values[index - 1]!) * direction >= 0)).toBe(true);
    expect(new Set(values.filter((value) => value !== from && value !== to)).size).toBeGreaterThan(3);
  };
  const width = (await page.evaluate(edge)) as number;
  expect(width).toBeGreaterThan(200);
  isSmooth(await watch(page, ".files-button", edge), width, 0);
  await expect(tree(page)).toHaveCount(0);
  isSmooth(await watch(page, ".files-button", edge), 0, width);
  await expect(fileRow(page, "ApprovalCard.tsx")).toBeVisible();

  const height = "document.querySelector('.folder + .folder-files').getBoundingClientRect().height";
  const full = Math.round((await page.evaluate(height)) as number);
  isSmooth(await watch(page, ".folder", height), full, 0);
  await expect(fileRow(page, "legacy.ts")).toHaveCount(0);
  await expect(tree(page).locator(".folder").first()).toHaveCSS("background-color", "rgb(232, 232, 253)");
  await screenshot(page, "22-tree-collapsed");
  isSmooth(await watch(page, ".folder", height), 0, full);

  const src = tree(page).getByRole("button", { name: /^src/ }).locator("..");
  const components = src.getByRole("button", { name: /^components/ });
  await openFile(page, "legacy.ts");
  await components.click();
  await expect(fileRow(page, "ApprovalCard.tsx")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^(Previous|Next) file$/ })).toHaveCount(0);
  await components.click();
  await openFile(page, "ApprovalCard.tsx");
  await expect(components).toHaveAttribute("aria-expanded", "true");
  await expect(fileRow(page, "ApprovalCard.tsx")).toHaveAttribute("aria-current", "true");

  // The outline follows the view that D chooses.
  await view(page, "Unified").click();
  await page.keyboard.press("d");
  await expect(view(page, "Side by side")).toBeFocused();

  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(new Set(await watch(page, ".files-button", edge))).toEqual(new Set([0]));
  await octave.quit();
});

test("the file tree never scrolls sideways, and long names leave the statuses in view", async ({ lab }) => {
  const root = createApp(join(lab.root, "app"));
  const deep = `src/${Array.from({ length: 12 }, (_, index) => `a-folder-with-a-long-name-${index + 1}`).join("/")}`;
  const longName = "a-component-with-a-name-that-never-fits-beside-its-statuses.tsx";
  const path = `${deep}/${longName}`;
  write(root, { [path]: "export const first = 1;\n", ...Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`src/lib/entry-${index + 1}.ts`, "new\n"])) });
  const { octave, page } = await start(lab, "tree-width", root);
  await openFile(page, longName);

  // One row with every status at once: a comment, a change after it was viewed, and its letter.
  await dragLines(page, "export const first = 1;", "export const first = 1;");
  await page.keyboard.type("Rename this.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await fileRow(page, longName).hover();
  await viewed(page, path).click();
  await expect(viewed(page, path)).toBeChecked();
  write(root, { [path]: "export const second = 2;\n" });
  const row = fileRow(page, longName);
  await expect(row.getByRole("img", { name: "Changed since viewed" })).toBeVisible();
  await expect(row.locator(".comment-count")).toBeVisible();

  const divider = page.getByRole("separator", { name: "Resize files" });
  const resize = async (width: number) => {
    await divider.scrollIntoViewIfNeeded();
    const box = (await divider.boundingBox())!;
    await page.mouse.move(box.x, 300);
    await page.mouse.down();
    await page.mouse.move((await page.locator(".review").boundingBox())!.x + width, 300, { steps: 4 });
    await page.mouse.up();
    await expect(divider).toHaveAttribute("aria-valuenow", String(width));
  };
  for (const width of [160, 212, 216, 240, 330]) {
    await test.step(`at ${width} pixels`, async () => {
      await resize(width);
      await row.scrollIntoViewIfNeeded();
      const pane = (await tree(page).boundingBox())!;
      await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
      await page.mouse.wheel(400, 0);
      const measured = await tree(page).evaluate((element) => {
        // Neither the wheel nor the page can move it sideways.
        element.scrollLeft = 1000;
        const edge = element.getBoundingClientRect().left + element.clientLeft + element.clientWidth;
        return {
          left: element.scrollLeft,
          overflow: element.scrollWidth - element.clientWidth,
          scrollsDown: element.scrollHeight > element.clientHeight,
          // The clipping of folders hides what is too wide from scrollWidth.
          outside: [...element.querySelectorAll("button, button > *")].filter((part) => part.getBoundingClientRect().right > edge).length,
        };
      });
      expect(measured).toEqual({ left: 0, overflow: 0, scrollsDown: true, outside: 0 });
      // One deep folder does not squeeze the others, and no line runs through an icon.
      const lines = (await page.evaluate(`(() => {
        const left = (part) => part.getBoundingClientRect().left;
        const icon = (path) => left(document.querySelector('.tree .file[title="' + path + '"] > svg'));
        const crossed = [...document.querySelectorAll(".tree .file > svg")].filter((svg) => {
          for (let folder = svg.closest(".folder-files"); folder; folder = folder.parentElement.closest(".folder-files")) {
            const line = getComputedStyle(folder, "::before");
            const width = parseFloat(line.borderLeftWidth);
            if (width > 0 && left(folder) + parseFloat(line.left) + width > left(svg)) return true;
          }
          return false;
        });
        return { step: icon("src/lib/entry-1.ts") - icon("src/legacy.ts"), crossed: crossed.length };
      })()`)) as { step: number; crossed: number };
      expect(lines.step).toBeGreaterThanOrEqual(10);
      expect(lines.crossed).toBe(0);
      const name = row.locator(".name");
      await expect(name).toHaveCSS("text-overflow", "ellipsis");
      expect(await name.evaluate((element) => element.scrollWidth > element.clientWidth && element.clientWidth >= 20)).toBe(true);
      // The statuses stand side by side, none over another or cut off.
      const parts = await row.evaluate((element) => [...element.children].slice(1).map((part) => {
        const { left, right } = part.getBoundingClientRect();
        return { left, right, fits: part.className === "name" || part.scrollWidth <= part.clientWidth };
      }));
      expect(parts).toHaveLength(4);
      parts.forEach((part, index) => {
        expect(part.fits).toBe(true);
        if (index > 0) expect(part.left).toBeGreaterThanOrEqual(parts[index - 1]!.right);
      });
      await screenshot(page, `23-tree-${width}`);
    });
  }
  await expect(row).toHaveAttribute("title", path);

  await test.step("the path above the code stays on one line and keeps the name of the file", async () => {
    const heading = page.locator(".file-heading strong");
    await resize(160);
    await expect(heading).toHaveAttribute("title", path);
    const measure = () => heading.evaluate((element) => {
      const [folders, name] = [...element.children].map((part) => ({ isCut: part.scrollWidth > part.clientWidth, width: part.clientWidth }));
      return { height: element.clientHeight, folders: folders!, name: name!, fits: element.scrollWidth <= element.clientWidth };
    });
    const wide = await measure();
    expect(wide).toMatchObject({ folders: { isCut: true }, name: { isCut: false }, fits: true });
    expect(wide.height).toBeLessThan(24);
    await screenshot(page, "24-long-path");
    // Without place for the whole name, it is cut as well.
    await resize(400);
    const narrow = await measure();
    expect(narrow).toMatchObject({ name: { isCut: true }, fits: true });
    expect(narrow.height).toBe(wide.height);
    await screenshot(page, "25-long-name");
    // The page's own event, because the clipboard belongs to the person.
    const copied = await page.evaluate(`(() => {
      const heading = document.querySelector(".file-heading strong");
      getSelection().selectAllChildren(heading);
      const clipboardData = new DataTransfer();
      heading.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData }));
      getSelection().removeAllRanges();
      return clipboardData.getData("text/plain");
    })()`);
    expect(copied).toBe(path);
  });

  await test.step("a short path and a rename are shown in full", async () => {
    await resize(160);
    await openFile(page, "new-name.ts");
    const heading = page.locator(".file-heading strong");
    await expect(heading).toHaveText("src/lib/old-name.ts → src/lib/new-name.ts");
    await expect(heading).toHaveAttribute("title", "src/lib/old-name.ts → src/lib/new-name.ts");
    await screenshot(page, "26-renamed-path");
  });
  await expect(tree(page).getByRole("button", { name: /^a-folder-with-a-long-name-12/ })).toHaveAttribute("title", deep);

  await resize(160);
  const top = () => tree(page).evaluate((element) => element.scrollTop);
  await tree(page).evaluate((element) => { element.scrollTop = 0; });
  await tree(page).hover();
  await page.mouse.wheel(0, 300);
  await expect.poll(top).toBeGreaterThan(0);
  await octave.quit();
});

test("a narrow window has everything within reach", async ({ lab }) => {
  const { octave, page } = await start(lab, "narrow");
  const resize = (width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(size[0]!, size[1]!), [width, height]);
  await openFile(page, "ApprovalCard.tsx");
  await resize(760, 480);
  await expect(tree(page)).toHaveCount(0);
  await expect(code(page)).toContainText("isExpired");
  const fits = async () => expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.toolbar > *, .file-heading > *, .review header > *')].every((element) => { const box = element.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth + 0.5 && box.bottom <= innerHeight; })")).toBe(true);
  for (const name of ["Unified", "Side by side", "Current"]) {
    await view(page, name).click();
    await fits();
  }
  await screenshot(page, "12-narrow-current");
  await view(page, "Side by side").click();
  await screenshot(page, "13-narrow-side-by-side");
  await page.getByRole("button", { name: /^Files/ }).click();
  await expect(tree(page)).toBeVisible();
  const divider = page.getByRole("separator", { name: "Resize files" });
  for (let i = 0; i < 4; i++) await divider.press("ArrowLeft");
  await expect(tree(page)).toHaveCSS("width", "176px");
  await expect(tree(page).locator(".folder svg + svg").first()).toHaveCSS("width", "0px");
  await screenshot(page, "14-narrow-files");
  await fileRow(page, "expiry.ts").click();
  await expect(tree(page)).toHaveCount(0);
  await expect(page.locator(".file-heading")).toContainText("src/lib/expiry.ts");
  await dragLines(page, "export const isExpired = (at: number) => at < Date.now();", "export const isExpired = (at: number) => at < Date.now();", "code", '.half[data-side="current"]');
  await page.keyboard.type("Fine");
  await fits();
  await screenshot(page, "15-narrow-comment");
  await expect(page.getByRole("button", { name: /^Add to draft/ })).toBeInViewport();
  await screenshot(page, "15-narrow-comment");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(chips(octave)).toHaveCount(1);
  // The pane ends above the comments of the draft.
  await expect.poll(async () => { const [side, chip] = [(await page.locator(".review-pane").boundingBox())!, (await chips(octave).boundingBox())!]; return side.y + side.height <= chip.y; }).toBe(true);
  await screenshot(page, "16-narrow-chip");

  // The file is already selected, but the overlay still has to get out of the way.
  await page.getByRole("button", { name: /^Files/ }).click();
  await expect(tree(page)).toBeVisible();
  await chips(octave).getByRole("button", { name: /^Open/ }).click();
  await expect(tree(page)).toHaveCount(0);
  await expect(editor(page)).toBeFocused();
  await expect(editor(page)).toHaveValue("Fine");
  await editor(page).press("Escape");

  const knowledge = page.getByRole("complementary", { name: "Knowledge" });
  await page.getByRole("button", { name: "Close review" }).click();
  await page.getByRole("button", { name: "Memory", exact: true }).click();
  await expect(knowledge).toBeVisible();
  await expect(page.locator(".review-pane")).toHaveCount(0);
  await page.getByRole("button", { name: "Close Knowledge" }).click();
  await openDiscussionReview(page);
  await expect(page.locator(".file-heading")).toContainText("src/lib/expiry.ts");

  // The Design Studio over the discussion in a small window.
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(800, 480));
  await octave.page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();
  const studio = octave.page.getByRole("complementary", { name: "Design Studio" });
  await expect(studio).toBeVisible();
  await screenshot(octave.page, "18-over-discussion-studio");
  await octave.message.press("ControlOrMeta+Enter");
  const card = octave.page.getByRole("figure", { name: "Comment on src/lib/expiry.ts, Current, line 1" });
  await expect(card).toContainText("Fine");
  const cardBox = (await card.boundingBox())!;
  expect(cardBox.x).toBeGreaterThanOrEqual(0);
  await octave.quit();
});

test("a file without permission and an empty project say what is wrong", async ({ lab }) => {
  const root = createRepository(join(lab.root, "app"), { "secret.txt": "s\n" });
  write(root, { "secret.txt": "t\n" });
  chmodSync(join(root, "secret.txt"), 0o000);
  const { octave, page } = await start(lab, "problems", root);
  await expect(codePane(page)).toContainText("Current: Octave has no permission to read this file.");
  chmodSync(join(root, "secret.txt"), 0o644);
  await expect(banner(page)).toContainText("This file changed on disk.");

  const dialog = await openProjectSettings(octave, "Octave");
  await dialog.getByRole("button", { name: "Remove repository" }).click();
  await octave.row("Octave", "Agent diagnostics").click();
  await expect(page.getByRole("heading", { name: "No repository in this project" })).toBeVisible();
  await octave.page.keyboard.press("Escape");
  await expect(reviewButton(octave)).toHaveCount(0);
  rmSync(root, { recursive: true });
  await octave.quit();
});

test("project page confirms typed paths and checks picked folders for Git and duplicates", async ({ lab }) => {
  const root = createApp(join(lab.root, "app"));
  const octave = await lab.open("paths");
  const { page } = octave;
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Octave").click();
  await pick(octave, lab.root);
  await button("Add repository").click();
  await expect(page.getByRole("alert")).toContainText("not a Git working tree");
  const other = createApp(join(lab.root, "other"));
  const fail = await delayNextComment(octave, "repositories.save");
  await pick(octave, other);
  await button("Add repository").click();
  const path = page.getByLabel("Repository path");
  await expect(path).toHaveValue(other);
  await fail();
  await expect(page.getByRole("alert")).toContainText("repository list");
  await page.getByRole("radio", { name: "Pink" }).check();
  await button("Retry").click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Pink" })).toBeChecked();
  await pick(octave, undefined);
  await path.fill("~/work/example");
  await octave.screenshot("project-path");
  await path.press("Enter");
  await expect(path).toHaveValue(other);
  await path.fill(root);
  await octave.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async (...args: object[]) => {
      const options = args.at(-1);
      const matches = options && "defaultPath" in options && options.defaultPath === folder;
      return { canceled: !matches, filePaths: matches ? [folder] : [] };
    };
  }, root);
  await path.press("Enter");
  await expect(path).toHaveValue(root);
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await pick(octave, root);
  await button("Add repository").click();
  await expect(page.getByRole("alert")).toContainText("already");
  await expect(page.getByLabel("Repository path")).toHaveCount(1);
  await expect(path).toHaveValue(root);
});

test("slow Review keeps the list usable and ignores late file and repository replies", async ({ lab }) => {
  const root = createRepository(join(lab.root, "shop"), { "README.md": "Sample" });
  write(root, { "src/search/filter.ts": "first", "src/search/query.ts": "second", "src/search/results.ts": "third", "src/search/search.ts": "fourth", "src/search/sort.ts": "last" });
  const empty = createRepository(join(lab.root, "site"), { "README.md": "Sample" });
  const octave = await lab.open("loading");
  await octave.row("Octave", "Agent diagnostics").click();
  await addRepositories(octave, "Octave", root, empty);
  const page = await openReview(octave);
  await octave.app.evaluate(({ ipcMain }) => {
    const original = (ipcMain as any)._invokeHandlers.get("octave:command");
    ipcMain.removeHandler("octave:command");
    let first = true;
    ipcMain.handle("octave:command", async (event, input) => {
      const result = await original(event, input);
      if (input.type === "review.files" && first) {
        first = false;
        await new Promise(resolve => ipcMain.once("list", resolve));
      }
      if (input.type === "review.file") {
        if (input.path.endsWith("results.ts")) return { status: "rejected", reason: "failed" };
        if (input.path.endsWith("filter.ts") || input.path.endsWith("sort.ts")) await new Promise(resolve => ipcMain.once(input.path, resolve));
      }
      return result;
    });
  });
  const release = async (name: string) => {
    await expect.poll(() => octave.app.evaluate(({ ipcMain }, key) => ipcMain.listenerCount(key), name)).toBe(1);
    await octave.app.evaluate(({ ipcMain }, key) => ipcMain.emit(key), name);
  };
  const choose = async (name: string) => {
    await page.getByRole("combobox", { name: "Repository" }).click();
    await page.getByRole("option", { name }).click();
  };
  const capture = async (name: string) => {
    const folder = process.env["OCTAVE_SCREENSHOTS"];
    if (folder) await page.locator(".review").screenshot({ path: join(folder, name + ".png") });
  };
  const busy = page.locator('.workspace[aria-busy="true"]');
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await choose("shop");
  await expect(busy).toContainText("Finding changed files…");
  await expect.poll(() => page.evaluate("document.querySelector('.workspace').getAnimations({ subtree: true }).some(a => a.animationName === 'review-loading' && a.currentTime > 0)")).toBe(true);
  await capture("finding");
  await release("list");
  await expect(busy).toContainText("Loading diff…");
  await capture("loading");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(() => page.evaluate("document.querySelector('.workspace').getAnimations({ subtree: true }).some(a => a.animationName === 'review-loading')")).toBe(false);
  await fileRow(page, "query.ts").click();
  await expect(code(page)).toContainText("second");
  await release("src/search/filter.ts");
  await expect(busy).toHaveCount(0);
  await capture("ready");
  await expect(code(page)).toContainText("second");
  await fileRow(page, "results.ts").click();
  await expect(codePane(page)).toContainText("Git could not read this repository.");
  await expect(busy).toHaveCount(0);
  await fileRow(page, "sort.ts").click();
  await expect(busy).toContainText("Loading diff…");
  await choose("site");
  await expect(page.getByRole("heading", { name: "No changes" })).toBeVisible();
  await release("src/search/sort.ts");
  await expect(busy).toHaveCount(0);
  await expect(code(page)).toHaveCount(0);
});

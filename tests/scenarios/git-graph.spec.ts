import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { createHistory, writeHistory } from "../../packages/core/test/support/history.ts";
import { git } from "../../packages/core/test/support/repository.ts";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";
import { expectNear } from "../support/near.ts";

/** Adds repositories to the Octave project, as picking them in the system dialog would. */
async function addRepositories({ app, page }: Instance, ...paths: string[]) {
  for (const path of paths) {
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
    }, path);
    await page.evaluate(() => (globalThis as unknown as { octave: OctaveBridge }).octave.review.chooseRepository());
  }
  expect(await page.evaluate(([projectId, list]) => (globalThis as unknown as { octave: OctaveBridge }).octave.review.saveRepositories(projectId, list), [fixtureIds.octave, paths] as const)).toEqual({ status: "accepted" });
}

const tab = (page: Page, name: string) => page.locator(".project-page nav").getByRole("button", { name, exact: true });
const subjects = (page: Page) => page.locator(".commit-row .subject");
const row = (page: Page, subject: string) => page.locator(".commit-row").filter({ has: page.getByRole("button", { name: subject, exact: true }) });
const branch = (page: Page, name: string) => page.getByRole("button", { name: `Branch ${name}`, exact: true });
const fetchButton = (page: Page) => page.locator(".fetch");
const details = (page: Page) => page.getByRole("complementary", { name: "Commit details" });

const listEnd = (page: Page) => page.locator(".history-end");
const scrollTo = (page: Page, place: number | "end") => page.locator(".commit-list").evaluate((list, top) => list.scrollTo(0, top === "end" ? list.scrollHeight : top), place);

async function expectFullWidth(page: Page) {
  const [list, whole] = [(await page.locator(".commit-list").boundingBox())!, (await page.locator(".project-page").boundingBox())!];
  expectNear([list.x, list.width, list.y + list.height], [whole.x, whole.width, whole.y + whole.height]);
}

/** Every node and line, with its stroke, is inside the drawing, and the drawing ends before the text. */
async function expectNothingClipped(page: Page) {
  expect(await page.locator(".graph-lines").evaluate((svg) => {
    const size = svg.getBoundingClientRect();
    const rows = [...svg.parentElement!.querySelectorAll(".commit-row")];
    const text = rows.map((element) => element.firstElementChild!.getBoundingClientRect().left);
    const parts = [...svg.querySelectorAll("path, circle")].map((part) => (part as unknown as { getBBox(): { x: number; y: number; width: number; height: number } }).getBBox());
    return parts.length > 0 && parts.every(({ x, y, width, height }) => x >= 2 && y >= 0 && x + width <= size.width - 2 && y + height <= size.height + 0.5) && Math.min(...text) >= size.right - 1 && Math.abs(rows.at(-1)!.getBoundingClientRect().bottom - rows[0]!.getBoundingClientRect().top - size.height) <= 1;
  })).toBe(true);
}

async function open(lab: Lab, profile: string) {
  const sample = createHistory(join(lab.root, "orchard"), join(lab.root, "orchard.git"));
  const docs = join(lab.root, "orchard-docs");
  git(lab.root, "init", "--quiet", "--initial-branch=main", docs);
  writeHistory(docs, [
    { id: "first", subject: "Publish first guide", age: 8640 },
    { id: "setup", subject: "Add setup guide", parents: ["first"], age: 2880 },
    { id: "document", subject: "Document project settings", parents: ["setup"], age: 60, files: ["settings.md"] },
  ], { "refs/heads/main": "document" });
  const octave = await lab.open(profile);
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(1440, 860));
  await addRepositories(octave, sample.root, docs);
  await octave.page.getByRole("button", { name: "Octave", exact: true }).click();
  return { octave, page: octave.page, ...sample };
}

test("reviews pushing and publishing from the focused local tip", async ({ lab }) => {
  const { page, root, remote, commits } = await open(lab, "git-send");
  git(root, "branch", "release", "cleanup");
  await tab(page, "Git").click();
  await row(page, "Keep the sidebar width on restart").locator(".subject").click();
  const push = details(page).getByRole("button", { name: "↑ Push 1" });
  await expect(push).toBeEnabled();
  await page.screenshot({ animations: "disabled", scale: "css", path: "test-reports/screenshots/push.png" });
  await push.click();
  const review = page.getByRole("dialog");
  await expect(review).toContainText("Keep the sidebar width on restart");
  await page.screenshot({ animations: "disabled", scale: "css", path: "test-reports/screenshots/review.png" });
  await review.getByText("Cancel").click();
  expect(git(remote, "rev-parse", "main").trim()).toBe(commits["merge"]);
  await push.click();
  await review.getByRole("button", { name: "Push 1 commit" }).click();
  await expect(details(page).getByText("Up to date")).toBeDisabled();
  await row(page, "Add keyboard navigation").locator(".subject").click();
  await details(page).getByText("Publish branch…").click();
  await page.screenshot({ animations: "disabled", scale: "css", path: "test-reports/screenshots/publish.png" });
  await review.getByRole("button", { name: "Publish sidebar" }).click();
  await expect(details(page).getByText("Up to date")).toBeDisabled();
  expect(git(remote, "rev-parse", "sidebar").trim()).toBe(commits["keyboard"]);
  await row(page, "Show worktree removal status").locator(".subject").click();
  await expect(details(page).getByText("Publish branch…")).toHaveCount(0);
  await details(page).getByRole("combobox").click();
  await page.getByRole("option", { name: "release" }).click();
  await expect(details(page)).toContainText("release → origin/release");
  await details(page).getByText("Publish branch…").click();
  await review.getByText("Cancel").click();
  expect(git(remote, "branch", "--list", "release")).toBe("");
});

test("the Git tab fetches by itself, follows branches and shows a commit", async ({ lab }) => {
  const { octave, page, root, publish } = await open(lab, "git-graph");
  publish();
  // Holds every fetch until the test lets it go on.
  await octave.app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...input: unknown[]) => Promise<unknown>> })._invokeHandlers;
    const original = handlers.get("octave:command")!;
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    Object.assign(globalThis, { releaseFetch: () => release() });
    handlers.set("octave:command", async (...input) => {
      if ((input[1] as { type: string }).type === "commits.fetch") await gate;
      return original(...input);
    });
  });
  const status = git(root, "status", "--porcelain");

  await test.step("local history works while the fetch is still running", async () => {
    await tab(page, "Git").click();
    await expect(page.getByRole("region", { name: "Commit history" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Choose branch" })).toHaveText("All branches");
    await expect(fetchButton(page)).toHaveAccessibleName("Fetching");
    await expect(subjects(page)).toHaveCount(9);
    await expect(page.getByRole("button", { name: "main compared with origin/main, 1 ahead, 0 behind" })).toHaveText("↑1 ↓0");
    // Without a selection, the list has the whole width.
    await expect(details(page)).toHaveCount(0);
    await expect(page.locator(".commit-row[data-selected]")).toHaveCount(0);
    await expectFullWidth(page);
    await octave.screenshot("git-0-no-selection");
    await subjects(page).filter({ hasText: "Merge sidebar into main" }).click();
    await expect(details(page)).toBeVisible();
    await expectNothingClipped(page);
    await octave.screenshot("git-1-fetching");
  });

  await test.step("the graph grows when it finishes, and the selection stays", async () => {
    await octave.app.evaluate(() => (globalThis as unknown as { releaseFetch(): void }).releaseFetch());
    await expect(fetchButton(page)).toHaveText("Fetch");
    await expect(subjects(page).first()).toHaveText("Update the release notes");
    await expect(row(page, "Update the release notes")).toContainText("Remote only");
    await expect(page.getByRole("button", { name: "main compared with origin/main, 1 ahead, 1 behind" })).toHaveText("↑1 ↓1");
    await expectNothingClipped(page);
    await expect(row(page, "Merge sidebar into main")).toHaveAttribute("data-selected", "true");
    await expect(row(page, "Merge sidebar into main").locator("time")).toHaveText("1h");
    await expect(row(page, "Merge sidebar into main").locator("code")).toHaveText(/^[0-9a-f]{7}$/);
    await expect(page.locator(".graph-lines path")).toHaveCount(10);
    for (const text of ["Merge sidebar into main", "Robin Sample · 1h ago", "sidebar.tsx", "sidebar.css", git(root, "rev-parse", "--short", "main~1").trim(), git(root, "rev-parse", "--short", "main~1^1").trim(), git(root, "rev-parse", "--short", "main~1^2").trim()]) await expect(details(page)).toContainText(text);
    // Merged work is a little dimmer than main and than work that is still open.
    await expect(page.locator(".commit-row.settled .subject")).toHaveText(["Add keyboard navigation", "Align project icons", "Remember collapsed projects"]);
    await expect(page.locator(".graph-lines path[stroke^=color-mix]")).toHaveCount(4);
    await page.mouse.move(5, 5);
    await octave.screenshot("git-2-fetched");
  });

  await test.step("a branch name highlights its history, and the arrows leave that alone", async () => {
    await branch(page, "main").click();
    await expect(row(page, "Keep the sidebar width on restart")).toHaveClass(/traced/);
    await expect(row(page, "Align project icons")).toHaveClass(/merged/);
    await expect(row(page, "Show worktree removal status")).toHaveClass(/muted/);
    const widths = await page.locator(".graph-lines path").evaluateAll((paths) => Object.fromEntries(paths.map((path) => [path.getAttribute("data-part"), Number(path.getAttribute("stroke-width"))])));
    expect(widths).toEqual({ muted: 2, merged: 2.4, traced: 3.5 });
    // The side branch takes on the color of main at its merge.
    await expect(page.locator(".graph-lines linearGradient")).toHaveCount(1);
    await expect(page.locator(".graph-lines linearGradient stop").first()).toHaveAttribute("stop-color", "#5945b6");
    await page.mouse.move(5, 5);
    await octave.screenshot("git-3-highlight");

    await page.getByRole("button", { name: /^main compared with/ }).click();
    const comparison = page.locator(".upstream:popover-open");
    await expect(comparison).toHaveText("main compared with origin/main1 ahead, 1 behindFetched just now");
    await expect(branch(page, "main")).toHaveAttribute("aria-pressed", "true");
    await octave.screenshot("git-4-remote-details");
    await page.keyboard.press("Escape");
    await expect(comparison).toHaveCount(0);
    await expect(branch(page, "main")).toHaveAttribute("aria-pressed", "true");
    await branch(page, "main").click();
    await expect(page.locator(".commit-row.traced")).toHaveCount(0);
    await expect(page.locator(".commit-row.settled")).toHaveCount(3);
    await expect(page.getByRole("button", { name: "Choose branch" })).toHaveText("All branches");
  });

  await test.step("the filter keeps what a branch reaches", async () => {
    await page.getByRole("button", { name: "Choose branch" }).click();
    await expect(page.getByRole("combobox", { name: "Search branches" })).toBeFocused();
    await expect(page.getByRole("option")).toHaveText(["All branches", "main", "cleanup", "sidebar", "origin/main"]);
    await expect(page.locator(".branch-menu [role=group]")).toHaveText(["Localmaincleanupsidebar", "Remoteorigin/main"]);
    await expect(page.getByRole("option", { selected: true })).toHaveText("All branches");
    await octave.screenshot("git-5-filter");
    await page.keyboard.type("CLEAN");
    await expect(page.getByRole("option")).toHaveText(["cleanup"]);
    await expect(page.locator(".branch-menu .heading")).toHaveText(["Local"]);
    await page.keyboard.press("Enter");
    await expect(subjects(page)).toHaveText(["Show worktree removal status", "Update merge summary", "Group discussions by project", "Add project settings"]);
    await expect(page.getByRole("button", { name: "Choose branch" })).toBeFocused();
    await expectNothingClipped(page);
    // It opens on the chosen branch.
    await page.keyboard.press("Enter");
    await expect(page.locator(".branch-menu [data-active]")).toHaveText("cleanup");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expect(subjects(page)).toHaveCount(10);
  });

  await test.step("hiding remotes keeps what local branches share", async () => {
    await branch(page, "origin/main").click();
    await page.getByRole("checkbox", { name: "Hide remotes" }).check();
    await expect(subjects(page)).toHaveCount(9);
    await expect(subjects(page).first()).toHaveText("Keep the sidebar width on restart");
    await expect(branch(page, "origin/main")).toHaveCount(0);
    await expect(page.locator(".arrows")).toHaveCount(0);
    await expect(page.locator(".commit-row.muted")).toHaveCount(0);
    await page.getByRole("button", { name: "Choose branch" }).click();
    await expect(page.locator(".branch-menu .heading")).toHaveText(["Local"]);
    await page.keyboard.type("origin");
    await expect(page.getByText("No matching branches")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".branch-menu")).toBeHidden();
    await expect(page.getByRole("button", { name: "Choose branch" })).toBeFocused();
    await expectNothingClipped(page);
    await octave.screenshot("git-6-hidden-remotes");
    await page.getByRole("checkbox", { name: "Hide remotes" }).uncheck();
    await expect(branch(page, "origin/main")).toBeVisible();
    await expect(page.locator(".arrows")).toHaveText("↑1 ↓1");
  });
  expect(git(root, "status", "--porcelain")).toBe(status);
  await octave.quit();
});

test("repositories switch as a whole, a manual fetch reports failures, and History stays", async ({ lab }) => {
  const { octave, page, root, remote, publish } = await open(lab, "git-repositories");
  await tab(page, "Git").click();
  await expect(fetchButton(page)).toHaveText("Fetch");
  const choice = page.getByRole("radiogroup", { name: "Repository" });
  await expect(choice.getByRole("radio", { name: "orchard", exact: true })).toBeChecked();

  await test.step("the button fetches what is new", async () => {
    publish();
    await fetchButton(page).click();
    await expect(subjects(page).first()).toHaveText("Update the release notes");
  });

  await test.step("branches, graph and details change together", async () => {
    await branch(page, "sidebar").click();
    await choice.getByRole("radio", { name: "orchard", exact: true }).press("ArrowRight");
    await expect(choice.getByRole("radio", { name: "orchard-docs" })).toBeChecked();
    await expect(choice.getByRole("radio", { name: "orchard-docs" })).toBeFocused();
    await expect(subjects(page)).toHaveText(["Document project settings", "Add setup guide", "Publish first guide"]);
    await expect(details(page)).toHaveCount(0);
    await subjects(page).first().click();
    await expect(details(page)).toContainText("settings.md");
    await expect(page.locator(".commit-row.traced")).toHaveCount(0);
    await expect(fetchButton(page)).toBeDisabled();
    await page.getByRole("button", { name: "Choose branch" }).click();
    await expect(page.getByRole("option")).toHaveText(["All branches", "main"]);
    await page.keyboard.press("Escape");
    await octave.screenshot("git-7-other-repository");
    await choice.getByText("orchard", { exact: true }).click();
    await expect(subjects(page)).toHaveCount(10);
  });

  await test.step("without its remote, the history stays", async () => {
    git(root, "remote", "set-url", "origin", `${remote}-gone`);
    await expect(fetchButton(page)).toHaveText("Fetch");
    await fetchButton(page).click();
    await expect(page.getByRole("alert")).toContainText("Could not fetch.");
    await expect(subjects(page)).toHaveCount(10);
    await octave.screenshot("git-8-failed-fetch");
  });

  await test.step("a small window has the details below the list", async () => {
    await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(760, 700));
    await subjects(page).last().click();
    const boxes = async () => [(await page.locator(".commit-list").boundingBox())!, (await details(page).boundingBox())!] as const;
    await expect.poll(async () => { const [list, below] = await boxes(); return below.y >= list.y + list.height - 1; }).toBe(true);
    expect(await page.locator(".project-page").evaluate((element) => element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight)).toBe(true);
    // The row that opened the details is still in sight above them.
    const [list, chosen] = [(await page.locator(".commit-list").boundingBox())!, (await page.locator(".commit-row[data-selected]").boundingBox())!];
    expect(chosen.y >= list.y && chosen.y + chosen.height <= list.y + list.height + 1).toBe(true);
    const divider = page.getByRole("separator", { name: "Resize commit details" });
    await expect(divider).toHaveAttribute("aria-orientation", "horizontal");
    const height = (await details(page).boundingBox())!.height;
    await divider.press("ArrowUp");
    await expect.poll(async () => Math.round((await details(page).boundingBox())!.height - height)).toBeGreaterThan(8);
    await expectNothingClipped(page);
    await octave.screenshot("git-9-narrow");
  });

  await tab(page, "History").click();
  await expect(page.locator(".project-page")).toContainText(/closed/i);
  await expect(page.locator(".git-tab")).toHaveCount(0);
  await octave.quit();
});

test("a long history comes in steps, and a commit with many branches still names all of them", async ({ lab }) => {
  const root = join(lab.root, "orchard-archive");
  git(lab.root, "init", "--quiet", "--initial-branch=main", root);
  const count = 310;
  const commits = Array.from({ length: count }, (_, index) => ({ id: `step-${index}`, parents: index ? [`step-${index - 1}`] : [], age: (count - index) * 60 }));
  const last = `step-${count - 1}`;
  writeHistory(root, commits, { "refs/heads/main": last, "refs/heads/old": "step-2", ...Object.fromEntries(["apple", "pear", "plum"].map((name) => [`refs/heads/${name}`, last])) });
  const octave = await lab.open("git-long");
  const { page } = octave;
  await addRepositories(octave, root);
  await page.getByRole("button", { name: "Octave", exact: true }).click();
  await tab(page, "Git").click();
  await expect(subjects(page)).toHaveCount(300);
  await expect(page.getByRole("radiogroup", { name: "Repository" })).toHaveCount(0);

  await page.getByRole("button", { name: "2 more branches" }).click();
  await expect(page.locator(".more-labels:popover-open .tag")).toHaveCount(2);
  const hidden = (await page.locator(".more-labels:popover-open .tag").last().textContent())!;
  await octave.screenshot("git-10-many-branches");
  await branch(page, hidden).click();
  // Now it is beside the subject, where a second click can end the highlight.
  await page.keyboard.press("Escape");
  await expect(row(page, last).locator(".labels > .label").getByRole("button", { name: `Branch ${hidden}` })).toHaveAttribute("aria-pressed", "true");

  // A branch from before the first step is complete as well.
  await page.getByRole("button", { name: "Choose branch" }).click();
  await page.keyboard.type("old");
  await page.keyboard.press("Enter");
  await expect(subjects(page)).toHaveText(["step-2", "step-1", "step-0"]);
  await page.getByRole("button", { name: "Choose branch" }).click();
  await page.getByRole("option", { name: "All branches" }).click();
  await expect(subjects(page)).toHaveCount(300);
  // Only the list scrolls.
  const scrolls = (selector: string) => page.locator(selector).evaluate((element) => element.scrollHeight > element.clientHeight);
  expect([await scrolls(".commit-list"), await scrolls(".project-page")]).toEqual([true, false]);
  await scrollTo(page, "end");
  await expect(subjects(page)).toHaveCount(count);
  await expect(listEnd(page)).toHaveText("Beginning of history");
  await expectNothingClipped(page);
  await octave.quit();
});

test("scrolling near the end loads older commits once, in place, and never for another branch or repository", async ({ lab }) => {
  const root = join(lab.root, "orchard-archive");
  const other = join(lab.root, "orchard-ledger");
  const count = 1000;
  for (const [path, name] of [[root, "step"], [other, "entry"]] as const) {
    git(lab.root, "init", "--quiet", "--initial-branch=main", path);
    const commits = Array.from({ length: count }, (_, index) => ({ id: `${name}-${index}`, parents: index ? [`${name}-${index - 1}`] : [], age: (count - index) * 60 }));
    writeHistory(path, commits, { "refs/heads/main": `${name}-${count - 1}`, "refs/heads/old": `${name}-499` });
  }
  const octave = await lab.open("git-scroll");
  const { page } = octave;
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(1194, 760));
  await addRepositories(octave, root, other);
  // Notes every question for commits. It can hold their answers, or let them fail.
  await octave.app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...input: unknown[]) => Promise<unknown>> })._invokeHandlers;
    const original = handlers.get("octave:command")!;
    const control = { limits: [] as number[], fails: false, gate: Promise.resolve(), release: () => {} };
    Object.assign(globalThis, { control });
    handlers.set("octave:command", async (...input) => {
      const command = input[1] as { type: string; limit: number };
      if (command.type !== "commits.list") return original(...input);
      control.limits.push(command.limit);
      const { fails } = control;
      await control.gate;
      return fails ? { status: "rejected", reason: "failed" } : original(...input);
    });
  });
  type Control = { limits: number[]; fails: boolean; gate: Promise<void>; release(): void };
  const hold = () => octave.app.evaluate(() => {
    const { control } = globalThis as unknown as { control: Control };
    control.limits = [];
    control.gate = new Promise((resolve) => { control.release = resolve; });
  });
  const release = () => octave.app.evaluate(() => (globalThis as unknown as { control: Control }).control.release());
  const setFails = (fails: boolean) => octave.app.evaluate((_, value) => { (globalThis as unknown as { control: Control }).control.fails = value; }, fails);
  const limits = () => octave.app.evaluate(() => (globalThis as unknown as { control: Control }).control.limits);
  const top = () => page.locator(".commit-list").evaluate((list) => list.scrollTop);
  /** Two frames later, a position near the end has been noticed. */
  const settle = () => page.evaluate(() => new Promise<void>((resolve) => { const frame = (globalThis as unknown as { requestAnimationFrame(next: () => void): void }).requestAnimationFrame; frame(() => frame(() => resolve())); }));
  const chooseBranch = async (name: string) => {
    await page.getByRole("button", { name: "Choose branch" }).click();
    await page.getByRole("option", { name, exact: true }).click();
  };

  await page.getByRole("button", { name: "Octave", exact: true }).click();
  await tab(page, "Git").click();
  await expect(subjects(page)).toHaveCount(300);
  await expect(fetchButton(page)).toHaveText("Fetch");
  await expect(listEnd(page)).toHaveText("");

  await test.step("rapid scrolling asks once, and the view and the selected commit stay", async () => {
    await hold();
    await scrollTo(page, 5000);
    await settle();
    expect(await limits()).toEqual([]);
    await scrollTo(page, "end");
    await expect(listEnd(page).getByRole("status", { name: "Loading older commits" })).toBeVisible();
    for (let turn = 0; turn < 6; turn += 1) {
      await scrollTo(page, turn % 2 ? "end" : 4000);
      await settle();
    }
    await row(page, "step-702").locator(".subject").click();
    await expect(details(page).getByRole("heading", { level: 3 })).toHaveText("step-702");
    await octave.screenshot("git-15-loading-older");
    const [before, place] = [await top(), (await row(page, "step-702").boundingBox())!];
    expect(await limits()).toEqual([600]);
    await release();
    await expect(subjects(page)).toHaveCount(600);
    await settle();
    expect(await top()).toBe(before);
    expectNear(await row(page, "step-702").boundingBox(), place);
    await expect(row(page, "step-702")).toHaveAttribute("data-selected", "true");
    await expect(details(page).getByRole("heading", { level: 3 })).toHaveText("step-702");
    await expect(listEnd(page)).toHaveText("");
    expect(await limits()).toEqual([600]);
    await octave.screenshot("git-16-older-loaded");
  });

  await test.step("a failed step waits for the next time that the end comes near", async () => {
    await hold();
    await release();
    await setFails(true);
    await scrollTo(page, "end");
    await expect(page.getByRole("alert")).toBeVisible();
    await settle();
    expect(await limits()).toEqual([900]);
    await expect(subjects(page)).toHaveCount(600);
    await setFails(false);
    await scrollTo(page, 4000);
    await settle();
    await scrollTo(page, "end");
    await expect(subjects(page)).toHaveCount(900);
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(await limits()).toEqual([900, 900]);
  });

  await test.step("nothing is asked beyond the first commit", async () => {
    await scrollTo(page, "end");
    await expect(subjects(page)).toHaveCount(count);
    await expect(listEnd(page)).toHaveText("Beginning of history");
    await hold();
    await release();
    await scrollTo(page, 0);
    await settle();
    await scrollTo(page, "end");
    await settle();
    expect(await limits()).toEqual([]);
    await octave.screenshot("git-17-beginning");
  });

  await test.step("Fetch works beside it, and keeps what was loaded", async () => {
    await expect(fetchButton(page)).toBeDisabled();
    git(root, "remote", "add", "origin", other);
    await tab(page, "History").click();
    await tab(page, "Git").click();
    await expect(fetchButton(page)).toHaveText("Fetch");
    await expect(fetchButton(page)).toBeEnabled();
    await page.getByRole("checkbox", { name: "Hide remotes" }).check();
    await expect(subjects(page).first()).toHaveText("step-999");
    await scrollTo(page, "end");
    await expect(subjects(page)).toHaveCount(600);
    await row(page, "step-650").locator(".subject").click();
    const place = await top();
    writeHistory(other, [{ id: "entry-new", age: 1 }], { "refs/heads/extra": "entry-new" });
    await fetchButton(page).click();
    await expect.poll(() => git(root, "for-each-ref", "refs/remotes/origin/extra")).not.toBe("");
    await expect(fetchButton(page)).toHaveText("Fetch");
    await settle();
    expect(await top()).toBe(place);
    await expect(subjects(page)).toHaveCount(600);
    await expect(row(page, "step-650")).toHaveAttribute("data-selected", "true");
    await page.getByRole("button", { name: "Close details" }).click();
  });

  await test.step("a late answer never reaches another branch", async () => {
    await hold();
    await scrollTo(page, "end");
    await expect(listEnd(page).getByRole("status", { name: "Loading older commits" })).toBeVisible();
    await chooseBranch("old");
    await expect.poll(limits).toEqual([900, 300]);
    await expect(listEnd(page)).toHaveText("");
    await scrollTo(page, 0);
    await settle();
    await scrollTo(page, "end");
    await settle();
    expect(await limits()).toEqual([900, 300]);
    await release();
    await expect(subjects(page).first()).toHaveText("step-499");
    await expect(subjects(page)).toHaveCount(300);
    expect(await top()).toBe(0);
    await scrollTo(page, "end");
    await expect(subjects(page)).toHaveCount(500);
    await expect(listEnd(page)).toHaveText("Beginning of history");
  });

  await test.step("a late answer never reaches another repository", async () => {
    await chooseBranch("All branches");
    await expect(subjects(page).first()).toHaveText("step-999");
    await expect(subjects(page)).toHaveCount(300);
    await hold();
    await scrollTo(page, "end");
    await expect(listEnd(page).getByRole("status", { name: "Loading older commits" })).toBeVisible();
    await page.getByRole("radiogroup", { name: "Repository" }).getByText("orchard-ledger", { exact: true }).click();
    await expect(subjects(page)).toHaveCount(0);
    await release();
    await expect(subjects(page)).toHaveCount(300);
    expect((await subjects(page).allTextContents()).every((text) => text.startsWith("entry-"))).toBe(true);
    expect(await top()).toBe(0);
  });

  await test.step("a small window keeps the end centered below the list", async () => {
    await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(760, 700));
    await hold();
    await scrollTo(page, "end");
    await expect(listEnd(page).getByRole("status", { name: "Loading older commits" })).toBeVisible();
    await octave.screenshot("git-18-narrow-loading");
    await release();
    await expect(subjects(page)).toHaveCount(600);
  });
  await octave.quit();
});

test("the details keep their width in every project and after a restart, and the tabs stay in place", async ({ lab }) => {
  const { octave, page } = await open(lab, "git-width");
  const resize = (instance: Instance, width: number, height: number) => instance.app.evaluate(({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(x!, y!), [width, height]);
  const divider = (on: Page) => on.getByRole("separator", { name: "Resize commit details" });
  const width = async (on: Page) => Math.round((await details(on).boundingBox())!.width);
  await tab(page, "Git").click();
  await subjects(page).nth(1).click();

  await test.step("the divider goes up to the line, and both panes begin at it", async () => {
    const [line, bar, list, pane] = [(await divider(page).boundingBox())!, (await page.locator(".project-bar").boundingBox())!, (await page.locator(".commit-list").boundingBox())!, (await details(page).boundingBox())!];
    expectNear([line.y, list.y, pane.y], Array(3).fill(bar.y + bar.height));
    await expect(page.locator(".commit-list").locator("th, [role=columnheader]")).toHaveCount(0);
  });

  await test.step("a drag makes the details wider and keeps the commit", async () => {
    const before = await width(page);
    const box = (await divider(page).boundingBox())!;
    await page.mouse.move(box.x, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x - 60, box.y + 200, { steps: 3 });
    await page.mouse.up();
    await expect.poll(() => width(page)).toBeGreaterThan(before + 40);
    await expect(divider(page)).toHaveAttribute("aria-valuenow", String(await width(page)));
    await expect(page.locator(".commit-row[data-selected]")).toHaveCount(1);
    await expect(subjects(page).nth(1)).toHaveAttribute("aria-pressed", "true");
    await octave.screenshot("git-11-resized");
    // However far it goes, the history stays.
    await page.mouse.move(box.x - 60, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x - 1000, box.y + 200, { steps: 3 });
    await page.mouse.up();
    await expect.poll(async () => Math.round((await page.locator(".commit-list").boundingBox())!.width)).toBeGreaterThanOrEqual(399);
    for (let step = 0; step < 3; step += 1) await divider(page).press("ArrowRight");
  });
  const chosen = await width(page);

  await test.step("another commit uses the same pane, and closing it returns to the row", async () => {
    await subjects(page).nth(3).click();
    await expect(details(page).getByRole("heading", { level: 3 })).toHaveText((await subjects(page).nth(3).textContent())!);
    expectNear(await width(page), chosen);
    await page.getByRole("button", { name: "Close details" }).click();
    await expect(details(page)).toHaveCount(0);
    await expect(subjects(page).nth(3)).toBeFocused();
    await expectFullWidth(page);
  });

  await test.step("a smaller window only limits it", async () => {
    await subjects(page).nth(3).click();
    await resize(octave, 1100, 860);
    await expect.poll(async () => Math.round((await page.locator(".commit-list").boundingBox())!.width)).toBeGreaterThanOrEqual(399);
    expect(await width(page)).toBeLessThan(chosen);
    await resize(octave, 1440, 860);
    await expect.poll(async () => Math.abs((await width(page)) - chosen)).toBeLessThanOrEqual(1);
  });

  await test.step("the name and the tabs stay in place on every tab", async () => {
    const places = () => page.locator(".project-page").locator("h1, .project-bar nav button").evaluateAll((elements) => elements.map((element) => { const { x, y, width } = element.getBoundingClientRect(); return [x, y, width]; }));
    for (const size of [1440, 1000, 760]) {
      await resize(octave, size, 600);
      await tab(page, "Git").click();
      await expect(subjects(page).first()).toBeVisible();
      await expect.poll(() => page.evaluate(() => (globalThis as unknown as { innerWidth: number }).innerWidth)).toBe(size);
      const expected = await places();
      if (size === 760) {
        const [tabs, tools] = [(await page.locator(".project-bar nav").boundingBox())!, (await page.locator(".commit-tools").boundingBox())!];
        expect(tools.y).toBeGreaterThanOrEqual(tabs.y + tabs.height);
      }
      for (const name of ["Settings", "Knowledge", "History"]) {
        await tab(page, name).click();
        await page.locator(".project-content, .history-list, .topic-detail").evaluate((element) => element.scrollTo(0, element.scrollHeight));
        expectNear(await places(), expected);
        await octave.screenshot(`git-12-${name.toLowerCase()}-${size}`);
      }
    }
    await resize(octave, 1440, 860);
  });

  const other = join(lab.root, "pear-notes");
  await test.step("another project begins with the same width", async () => {
    git(lab.root, "init", "--quiet", "--initial-branch=main", other);
    writeHistory(other, [{ id: "Collect notes", age: 60 }], { "refs/heads/main": "Collect notes" });
    await octave.app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] }); }, other);
    await page.evaluate(() => (globalThis as unknown as { octave: OctaveBridge }).octave.review.chooseRepository());
    expect(await page.evaluate(([projectId, path]) => (globalThis as unknown as { octave: OctaveBridge }).octave.review.saveRepositories(projectId, [path]), [fixtureIds.oes, other] as const)).toEqual({ status: "accepted" });
    await page.getByRole("button", { name: "OES", exact: true }).click();
    await tab(page, "Git").click();
    await subjects(page).first().click();
    expectNear(await width(page), chosen);
  });
  await octave.quit();

  await test.step("a restart keeps it", async () => {
    const again = await lab.open("git-width");
    await resize(again, 1440, 860);
    await again.page.getByRole("button", { name: "Octave", exact: true }).click();
    await tab(again.page, "Git").click();
    await expect(details(again.page)).toHaveCount(0);
    await subjects(again.page).first().click();
    await expect.poll(() => width(again.page)).toBe(chosen);
    await again.quit();
  });
});

test("long branch names can be read in a list wider than its button, inside the window", async ({ lab }) => {
  const root = join(lab.root, "orchard-names");
  git(lab.root, "init", "--quiet", "--initial-branch=main", root);
  const names = ["one", "two"].map((end) => `feature/collect-the-harvest-of-every-orchard-and-sort-it-by-weight-and-color-${end}`);
  const short = Array.from({ length: 14 }, (_, index) => `topic-${index}`);
  const local = ["main", ...names, ...short];
  writeHistory(root, [{ id: "first", age: 90 }, { id: "last", parents: ["first"], age: 60 }], Object.fromEntries([...local.map((name) => [`refs/heads/${name}`, "last"]), ...names.map((name) => [`refs/remotes/origin/${name}`, "last"])]));
  const octave = await lab.open("git-branch-names");
  const { page } = octave;
  await addRepositories(octave, root);
  await page.getByRole("button", { name: "Octave", exact: true }).click();
  await tab(page, "Git").click();
  await expect(subjects(page)).toHaveCount(2);
  const trigger = page.getByRole("button", { name: "Choose branch" });
  const menu = page.locator(".branch-menu");

  for (const [width, height] of [[1340, 840], [760, 480]] as const) {
    await octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(size[0], size[1]), [width, height] as const);
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { innerWidth: number }).innerWidth)).toBe(width);
    await trigger.click();
    await expect(page.getByRole("option")).toHaveCount(1 + local.length + names.length);
    const [box, button] = [(await menu.boundingBox())!, (await trigger.boundingBox())!];
    expect(box.width).toBeGreaterThan(button.width);
    expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height).toBe(true);
    // Nothing is cut, and no row or heading lies over the next one.
    expect(await menu.locator("[role=listbox]").evaluate((list) => {
      const rows = [...list.querySelectorAll("[role=option], .heading")];
      const boxes = rows.map((row) => row.getBoundingClientRect());
      return rows.every((row) => row.scrollWidth <= row.clientWidth && row.scrollHeight <= row.clientHeight + 1) && boxes.every((box, index) => !index || box.top >= boxes[index - 1]!.bottom - 0.5) && list.scrollHeight > list.clientHeight && list.scrollWidth <= list.clientWidth;
    })).toBe(true);
    await octave.screenshot(`git-13-long-names-${width}`);
    await page.keyboard.press("ArrowUp");
    const last = page.getByRole("option").last();
    await expect(last).toHaveAttribute("data-active", "true");
    await expect(last).toBeInViewport();
    await octave.screenshot(`git-14-remote-names-${width}`);
    const lastName = (await last.textContent())!;
    expect(lastName).toMatch(/^origin\//);
    await page.keyboard.press("Enter");
    await expect(trigger).toHaveText(lastName);
    await trigger.click();
    const mark = page.getByRole("option", { selected: true }).locator("svg");
    await expect(mark).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await trigger.click();
    await page.keyboard.type("all branches");
    await page.keyboard.press("Enter");
    await expect(trigger).toHaveText("All branches");
  }
  await octave.quit();
});

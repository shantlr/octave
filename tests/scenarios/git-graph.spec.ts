import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { createHistory, writeHistory } from "../../packages/core/test/support/history.ts";
import { git } from "../../packages/core/test/support/repository.ts";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";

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

/** Every node and line, with its stroke, is inside the drawing, and the drawing ends before the text. */
async function expectNothingClipped(page: Page) {
  expect(await page.locator(".graph-lines").evaluate((svg) => {
    const size = svg.getBoundingClientRect();
    const rows = [...svg.parentElement!.querySelectorAll(".commit-row")];
    const text = rows.map((element) => element.firstElementChild!.getBoundingClientRect().left);
    const parts = [...svg.querySelectorAll("path, circle")].map((part) => (part as unknown as { getBBox(): { x: number; y: number; width: number; height: number } }).getBBox());
    return parts.length > 0 && parts.every(({ x, y, width, height }) => x >= 2 && y >= 0 && x + width <= size.width - 2 && y + height <= size.height + 0.5) && Math.min(...text) >= size.right - 1 && rows.length * 34 === size.height;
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
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1440, 860));
  await addRepositories(octave, sample.root, docs);
  await octave.page.getByRole("button", { name: "Octave", exact: true }).click();
  return { octave, page: octave.page, ...sample };
}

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
    await expect(fetchButton(page)).toHaveText("Fetching…");
    await expect(subjects(page)).toHaveCount(9);
    await expect(page.getByRole("button", { name: "main compared with origin/main, 1 ahead, 0 behind" })).toHaveText("↑1 ↓0");
    await subjects(page).filter({ hasText: "Merge sidebar into main" }).click();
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
    await expect(page.getByRole("option")).toHaveText(["All branches✓", "mainLocal", "cleanupLocal", "sidebarLocal", "origin/mainRemote"]);
    await octave.screenshot("git-5-filter");
    await page.keyboard.type("CLEAN");
    await expect(page.getByRole("option")).toHaveText(["cleanupLocal"]);
    await page.keyboard.press("Enter");
    await expect(subjects(page)).toHaveText(["Show worktree removal status", "Update merge summary", "Group discussions by project", "Add project settings"]);
    await expect(page.getByRole("button", { name: "Choose branch" })).toBeFocused();
    await expectNothingClipped(page);
    await page.keyboard.press("Enter");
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
    await page.keyboard.type("origin");
    await expect(page.getByText("No matching branches")).toBeVisible();
    await page.keyboard.press("Escape");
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
    await expect(details(page)).toContainText("settings.md");
    await expect(page.locator(".commit-row.traced")).toHaveCount(0);
    await expect(fetchButton(page)).toBeDisabled();
    await page.getByRole("button", { name: "Choose branch" }).click();
    await expect(page.getByRole("option")).toHaveText(["All branches✓", "mainLocal"]);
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
    await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(760, 700));
    const boxes = async () => [(await page.locator(".commit-list").boundingBox())!, (await details(page).boundingBox())!] as const;
    await expect.poll(async () => { const [list, below] = await boxes(); return below.y >= list.y + list.height - 1; }).toBe(true);
    expect(await page.locator(".git-tab").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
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
  await page.keyboard.press("Enter");
  await expect(subjects(page)).toHaveCount(300);
  await page.getByRole("button", { name: "Show older commits" }).click();
  await expect(subjects(page)).toHaveCount(count);
  await expect(page.getByRole("button", { name: "Show older commits" })).toHaveCount(0);
  await expectNothingClipped(page);
  await octave.quit();
});

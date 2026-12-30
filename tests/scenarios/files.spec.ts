import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Locator } from "@playwright/test";
import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { createRepository, write } from "../../packages/core/test/support/repository.ts";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";
import { picture } from "../support/review-demo.ts";
import { openReplay } from "../support/replay.ts";
import { paneSettled } from "../support/right-pane.ts";

type Window = { octave: OctaveBridge };

const total = `import { discountFor } from "./discount";

export function total(booking: Booking) {
  const net = booking.price - discountFor(booking);
  return Math.round(net * 100) / 100;
}
`;
const answer = `The discount is read after the total was rounded. I moved it in \`src/booking/total.ts:4\` and added a case to \`total.test.ts\`.

- The comparison of old and new totals is in [the report](reports/totals-before-after.md).
- An archive of the affected bookings is at \`reports/bookings.zip\`.
- Everything I generated is in \`reports/\`.
- I saved the old data to \`~/Downloads/bookings-backup.sql\` first. Your earlier exports are still in \`~/Downloads/booking-exports/\`.
- I removed \`src/booking/legacy-total.ts\`, because nothing used it any more. The work is on \`feature/totals\`.
- The log is in \`~/Library/Application Support/Harbor/last run.log\`, and \`cat src/booking/total.ts\` shows the result.
- The app is \`~/Applications/Harbor.app\`.

All 42 tests pass.`;

/** A project and a home folder, both made up. */
function createHome(lab: Lab) {
  const home = join(lab.root, "home");
  const root = createRepository(join(home, "Projects/harbor"), {
    "package.json": "{}\n",
    "total.test.ts": 'test("applies the discount before rounding", () => {});\n',
    "src/booking/total.ts": total,
    "reports/bookings.zip": Buffer.from([80, 75, 3, 4, 0, 0]),
    "reports/totals-before-after.md": "# Totals before and after\n\n12 of 300 sample bookings change.\nThe largest difference is 0.40.\n",
    "reports/by-month/january.csv": "booking,before,after\n1001,89.99,89.99\n1002,120.40,120.00\n1003,45.50,45.50\n",
    "reports/by-month/february.csv": "booking,before,after\n1044,75.00,75.00\n",
  });
  write(home, {
    "Downloads/bookings-backup.sql": "-- Sample bookings before the change\nINSERT INTO bookings (id, price, discount) VALUES\n  (1001, 99.99, 10.00);\n",
    "Downloads/booking-exports/a.csv": "",
    "Library/Application Support/Harbor/last run.log": "Done\n",
    "Applications/Harbor.app/Contents/Info.plist": "",
  });
  return { home, root };
}

/** Finder never opens in a test. What it would select is written down instead. */
const watchFinder = (octave: Instance) => octave.app.evaluate(({ shell, clipboard }) => {
  const seen = Object.assign(globalThis, { revealed: [] as string[], opened: [] as string[], copied: [] as string[] });
  shell.showItemInFolder = (path) => void seen.revealed.push(path);
  shell.openPath = async (path) => { seen.opened.push(path); return ""; };
  shell.openExternal = async (path) => { seen.opened.push(path); };
  clipboard.writeText = async (text) => { seen.copied.push(text); };
});
const seen = (octave: Instance, what: "revealed" | "opened" | "copied") => octave.app.evaluate((_electron, name) => (globalThis as unknown as Record<string, string[]>)[name]!, what);

const shoot = (octave: Instance, name: string) => octave.page.screenshot({ path: `test-reports/screenshots/files-${name}.png`, animations: "disabled", scale: "css" });

async function start(lab: Lab, profile: string, text = answer) {
  const { home, root } = createHome(lab);
  const octave = await openReplay(lab, profile, text, { home });
  const { page } = octave;
  await watchFinder(octave);
  await octave.app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
  }, root);
  await page.evaluate(async ([id, path]) => {
    const { review } = (globalThis as unknown as Window).octave;
    await review.chooseRepository();
    await review.saveRepositories(id, [path]);
  }, [fixtureIds.octave, root] as const);
  await octave.message.fill("Why does the booking total ignore the discount?");
  await octave.message.press("ControlOrMeta+Enter");
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeHidden({ timeout: 30_000 });
  await expect(octave.reply.last()).toContainText("42 tests pass");
  return { octave, page, home, root, ...parts(octave) };
}

function parts({ page, reply }: Instance) {
  const pane = page.getByRole("complementary", { name: "File preview" });
  const tip = page.getByRole("group", { name: "File location" });
  return {
    pane, tip,
    path: (name: string) => reply.last().getByRole("button", { name, exact: true }),
    tree: pane.getByRole("navigation"),
    finder: pane.getByRole("button", { name: "Show in Finder" }),
    download: pane.getByRole("button", { name: /^Download/ }),
    filesButton: pane.getByRole("button", { name: "Files", exact: true }),
    heading: pane.locator("header strong"),
  };
}

/** From the edge, so every tooltip starts anew. A discussion that still scrolls to its place takes the first one away. */
async function point(target: Locator, tip: Locator) {
  await expect(async () => {
    await target.page().mouse.move(2, 2);
    await expect(tip).toHaveCount(0, { timeout: 2000 });
    await target.hover();
    await expect(tip).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
}

test("a path says where it leads, and goes to Finder or to the clipboard", async ({ lab }) => {
  const { octave, page, home, root, tip, path, pane } = await start(lab, "path-tips");
  const show = tip.getByRole("button", { name: "Show in Finder" });
  const copy = tip.getByRole("button", { name: /Cop/ });

  await test.step("a file, also behind a link with other words", async () => {
    await point(path("src/booking/total.ts:4"), tip);
    await expect(tip.locator(".where")).toHaveText("~/Projects/harbor/src/booking/total.ts · line 4");
    await expect(tip.locator(".hint")).toHaveCount(0);
    await shoot(octave, "tip-file");
    // Slowly, over the space between both.
    const button = (await show.boundingBox())!;
    await page.mouse.move(button.x + 10, button.y + 10, { steps: 12 });
    await page.waitForTimeout(400);
    await show.click();
    await expect(tip).toHaveCount(0);
    await expect.poll(() => seen(octave, "revealed")).toEqual([join(root, "src/booking/total.ts")]);

    await point(path("src/booking/total.ts:4"), tip);
    await copy.click();
    await expect(copy).toHaveText("Copied");
    expect(await seen(octave, "copied")).toEqual([join(root, "src/booking/total.ts")]);
    await point(path("the report"), tip);
    await expect(tip.locator(".where")).toHaveText("~/Projects/harbor/reports/totals-before-after.md");
  });

  await test.step("folders, files outside, an app, and a path with spaces", async () => {
    for (const [name, where, full, hint] of [
      ["reports/", "~/Projects/harbor/reports/", join(root, "reports"), undefined],
      ["~/Downloads/bookings-backup.sql", "~/Downloads/bookings-backup.sql", join(home, "Downloads/bookings-backup.sql"), "Outside this project"],
      ["~/Downloads/booking-exports/", "~/Downloads/booking-exports/", join(home, "Downloads/booking-exports"), "Outside this project"],
      ["~/Library/Application Support/Harbor/last run.log", "~/Library/Application Support/Harbor/last run.log", join(home, "Library/Application Support/Harbor/last run.log"), "Outside this project"],
      ["~/Applications/Harbor.app", "~/Applications/Harbor.app/", join(home, "Applications/Harbor.app"), "Outside this project"],
    ] as const) {
      await point(path(name), tip);
      await expect(tip.locator(".where")).toHaveText(where);
      if (hint) await expect(tip.locator(".hint")).toHaveText(hint);
      if (name === "~/Downloads/bookings-backup.sql") await shoot(octave, "tip-outside");
      await copy.click();
      await expect(copy).toHaveText("Copied");
      expect((await seen(octave, "copied")).at(-1)).toBe(full);
      await show.click();
      await expect.poll(async () => (await seen(octave, "revealed")).at(-1)).toBe(full);
    }
    await expect(octave.reply.last().locator("code", { hasText: "cat src/booking/total.ts" })).toBeVisible();
    await expect(path("cat src/booking/total.ts")).toHaveCount(0);
  });

  await test.step("nothing at the path", async () => {
    for (const name of ["src/booking/legacy-total.ts", "feature/totals"]) {
      await point(path(name), tip);
      await expect(tip.locator(".hint")).toHaveText("Nothing found at this path.");
      await expect(show).toHaveCount(0);
      if (name !== "feature/totals") await shoot(octave, "tip-missing");
      await copy.click();
      await expect(copy).toHaveText("Copied");
      expect((await seen(octave, "copied")).at(-1)).toBe(name);
    }
  });

  await test.step("a file that disappears while its tooltip is open", async () => {
    await point(path("~/Downloads/bookings-backup.sql"), tip);
    const count = (await seen(octave, "revealed")).length;
    rmSync(join(home, "Downloads/bookings-backup.sql"));
    await show.click();
    await expect(tip.getByRole("alert")).toHaveText("The original is not there any more.");
    expect(await seen(octave, "revealed")).toHaveLength(count);
  });

  await test.step("with the keyboard", async () => {
    await page.mouse.move(2, 2);
    await expect(tip).toHaveCount(0);
    await octave.message.focus();
    await path("src/booking/total.ts:4").focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(path("src/booking/total.ts:4")).toBeFocused();
    await expect(tip).toContainText("total.ts");
    await page.keyboard.press("ArrowDown");
    await expect(show).toBeFocused();
    await shoot(octave, "tip-keyboard");
    await page.keyboard.press("Tab");
    await expect(copy).toBeFocused();
    // From there, the browser goes on to what comes after the path.
    await page.keyboard.press("Tab");
    await expect(path("total.test.ts")).toBeFocused();
    await expect(tip).toContainText("total.test.ts");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    await expect(tip).toHaveCount(0);
    await expect(path("total.test.ts")).toBeFocused();
    await expect(pane).toHaveCount(0);
  });

  await test.step("the tooltip leaves with its path, and takes no shortcut of the window", async () => {
    await point(path("reports/"), tip);
    await page.keyboard.press("ControlOrMeta+,");
    await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
    await point(path("reports/"), tip);
    await octave.row("Octave", "Passenger types").click();
    await expect(tip).toHaveCount(0);
  });
  expect(await seen(octave, "opened")).toEqual([]);
  await octave.quit();
});

test("the file pane shows a file, a folder with its tree, and what lies outside of the project", async ({ lab }) => {
  const { octave, page, home, root, pane, path, tree, finder, download, filesButton, heading, tip } = await start(lab, "file-pane");
  const file = (name: string) => tree.getByRole("button", { name, exact: true });
  const lastRevealed = async () => (await seen(octave, "revealed")).at(-1);

  await test.step("a file, and one without a preview", async () => {
    await path("src/booking/total.ts:4").click();
    await paneSettled(page);
    await expect(tip).toHaveCount(0);
    await expect(pane.locator("mark")).toContainText("discountFor(booking)");
    await expect(filesButton).toHaveCount(0);
    await finder.click();
    await expect.poll(lastRevealed).toBe(join(root, "src/booking/total.ts"));
    await page.mouse.move(2, 2);
    await shoot(octave, "pane-file");
    await path("reports/bookings.zip").click();
    await expect(pane).toContainText("Binary file");
    await finder.click();
    await expect.poll(lastRevealed).toBe(join(root, "reports/bookings.zip"));
  });

  await test.step("a folder opens in the pane, and Finder waits for its button", async () => {
    const before = (await seen(octave, "revealed")).length;
    await path("reports/").click();
    await expect(tree).toHaveAccessibleName("Files in reports");
    await expect(heading).toHaveText("reports/");
    await expect(download).toHaveCount(0);
    await expect(pane).toContainText("Select a file to read it here.");
    await expect(tree.getByRole("button")).toHaveText(["bookings.zip", "totals-before-after.md", "by-month"]);
    await expect(file("by-month")).toHaveAttribute("aria-expanded", "false");
    await page.mouse.move(2, 2);
    await shoot(octave, "pane-folder");
    expect(await seen(octave, "revealed")).toHaveLength(before);
    await finder.click();
    await expect.poll(lastRevealed).toBe(join(root, "reports"));
  });

  await test.step("a file in the tree", async () => {
    await file("by-month").click();
    await file("january.csv").click();
    await expect(file("january.csv")).toHaveAttribute("aria-current", "true");
    await expect(pane.locator("pre")).toContainText("1002,120.40,120.00");
    await expect(heading).toHaveText("by-month/january.csv");
    await expect(heading).toHaveAttribute("title", "~/Projects/harbor/reports/by-month/january.csv");
    await page.mouse.move(2, 2);
    await shoot(octave, "pane-folder-file");
    await finder.click();
    await expect.poll(lastRevealed).toBe(join(root, "reports/by-month/january.csv"));
    const copy = join(lab.root, "copy.csv");
    await octave.app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath }); }, copy);
    await download.click();
    await expect(pane.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

    await filesButton.click();
    await expect(tree).toBeHidden();
    await shoot(octave, "pane-tree-closed");
    await filesButton.click();
    await expect(file("january.csv")).toHaveAttribute("aria-current", "true");
    await expect(file("by-month")).toHaveAttribute("aria-expanded", "true");
  });

  await test.step("another discussion in between keeps the file", async () => {
    await page.evaluate(async (project) => { await (globalThis as unknown as Window).octave.createDiscussion("discussion-second", project, "Other files"); }, fixtureIds.octave);
    await octave.row("Octave", "Other files").click();
    await expect(pane).toHaveCount(0);
    await octave.row("Octave", "Agent diagnostics").click();
    await expect(file("january.csv")).toHaveAttribute("aria-current", "true");
    await expect(pane.locator("pre")).toContainText("1002,120.40,120.00");
  });

  await test.step("the name of the folder leads back to it", async () => {
    await pane.getByRole("button", { name: "reports/" }).click();
    await expect(heading).toHaveText("reports/");
    await expect(download).toHaveCount(0);
    await expect(tree.locator("[aria-current=true]")).toHaveCount(0);
    await finder.click();
    await expect.poll(lastRevealed).toBe(join(root, "reports"));
  });

  await test.step("dividers without a grip, and widths that stay", async () => {
    const divider = pane.getByRole("separator", { name: "Resize files" });
    for (const line of [divider, page.getByRole("separator", { name: "Resize file preview" })]) {
      expect(await line.evaluate((element) => (globalThis as any).getComputedStyle(element, "::after").backgroundImage)).toBe("none");
      await line.hover();
      await expect.poll(() => line.evaluate((element) => Number((globalThis as any).getComputedStyle(element, "::before").opacity))).toBeGreaterThan(0.5);
    }
    await file("totals-before-after.md").click();
    await divider.press("ArrowRight");
    await page.getByRole("separator", { name: "Resize file preview" }).press("ArrowLeft");
    const measure = async () => [(await pane.boundingBox())!.width, (await pane.locator(".tree-pane").boundingBox())!.width].map(Math.round);
    const [paneWidth, treeWidth] = await measure();
    expect(treeWidth).toBe(216);
    await expect(file("totals-before-after.md")).toHaveAttribute("aria-current", "true");
    await pane.getByRole("button", { name: "Close file preview" }).click();
    await expect(pane).toHaveCount(0);
    await path("reports/").click();
    await paneSettled(page);
    await expect(tree).toBeVisible();
    expect(await measure()).toEqual([paneWidth, treeWidth]);
    await octave.quit();

    const again = await openReplay(lab, "file-pane", answer, { home });
    const { path: link, pane: reopened } = parts(again);
    await link("reports/").click();
    await paneSettled(again.page);
    await expect(reopened.getByRole("navigation")).toBeVisible();
    expect(Math.round((await reopened.boundingBox())!.width)).toBe(paneWidth);
    expect(Math.round((await reopened.locator(".tree-pane").boundingBox())!.width)).toBe(treeWidth);

    await link("~/Downloads/bookings-backup.sql").click();
    await expect(reopened.locator("pre")).toContainText("INSERT INTO bookings");
    await expect(reopened.getByRole("button", { name: "Show in Finder" })).toBeVisible();
    await expect(reopened.getByRole("button", { name: /^Download/ })).toBeVisible();
    await again.page.mouse.move(2, 2);
    await shoot(again, "pane-outside-file");
    await link("~/Downloads/booking-exports/").click();
    await expect(reopened).toContainText("This folder is outside the project. Use Show in Finder to see what is inside.");
    await expect(reopened.getByRole("navigation")).toHaveCount(0);
    await expect(reopened.getByRole("button", { name: /^Download/ })).toHaveCount(0);
    await again.page.mouse.move(2, 2);
    await shoot(again, "pane-outside-folder");
    await link("src/booking/legacy-total.ts").click();
    await expect(reopened).toContainText("File not found in this discussion.");
    await expect(reopened.getByRole("button", { name: "Show in Finder" })).toHaveCount(0);
    await again.page.mouse.move(2, 2);
    await shoot(again, "pane-missing");
    await again.quit();
  });
});

test("in a narrow pane, the tree lies over the file and leaves once one is picked", async ({ lab }) => {
  const { octave, page, pane, path, tree, finder, download, filesButton, heading } = await start(lab, "narrow-files");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const divider = page.getByRole("separator", { name: "Resize file preview" });
  const widen = async (to: number) => {
    const { width } = (await pane.boundingBox())!;
    const { x } = (await divider.boundingBox())!;
    await page.mouse.move(x, 400);
    await page.mouse.down();
    await page.mouse.move(x + width - to, 400, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => Math.round((await pane.boundingBox())!.width)).toBe(to);
  };
  await path("reports/").click();
  await paneSettled(page);
  await widen(420);
  // Without a file, there is nothing to make room for.
  await expect(tree).toBeVisible();
  await shoot(octave, "narrow-tree");
  await tree.getByRole("button", { name: "totals-before-after.md" }).click();
  await expect(tree).toBeHidden();
  await expect(filesButton).toBeFocused();
  await expect(pane.locator("pre")).toContainText("12 of 300");
  await filesButton.click();
  await expect(tree).toBeVisible();
  const [over, content] = [(await pane.locator(".tree-pane").boundingBox())!, (await pane.locator(".folder-content").boundingBox())!];
  expect(content.x).toBeLessThan(over.x + over.width);
  await filesButton.click();

  await widen(280);
  await expect(heading).toBeVisible();
  const edges = (await pane.boundingBox())!;
  for (const part of [filesButton, pane.getByRole("button", { name: "reports/" }), heading, finder, download, pane.getByRole("button", { name: "Close file preview" })]) {
    const box = (await part.boundingBox())!;
    expect(box.width).toBeGreaterThan(20);
    expect(box.x).toBeGreaterThanOrEqual(edges.x);
    expect(box.x + box.width).toBeLessThanOrEqual(edges.x + edges.width);
  }
  await page.mouse.move(2, 2);
  await shoot(octave, "narrowest");
  await widen(600);
  await expect(tree).toBeVisible();
  await expect(tree.getByRole("button", { name: "totals-before-after.md" })).toHaveAttribute("aria-current", "true");
  await octave.quit();
});

test("a folder with thousands of files opens without blocking the window", async ({ lab }) => {
  const { octave, page, root, path, tree } = await start(lab, "large-folder");
  const many = join(root, "reports/many");
  mkdirSync(many);
  for (let index = 0; index < 6000; index++) writeFileSync(join(many, `sample-${String(index).padStart(4, "0")}.csv`), "");
  await path("reports/").click();
  await paneSettled(page);
  await page.evaluate(`(() => {
    globalThis.longest = 0;
    let last = performance.now();
    const measure = (now) => { globalThis.longest = Math.max(globalThis.longest, now - last); last = now; requestAnimationFrame(measure); };
    requestAnimationFrame((now) => { last = now; measure(now); });
  })()`);
  await tree.getByRole("button", { name: "many" }).click();
  await expect(tree.locator('.file[title="many/sample-0000.csv"]')).toBeVisible();
  const end = tree.locator('.file[title="many/sample-5999.csv"]');
  await expect(end).toHaveCount(0);
  await page.waitForTimeout(500);
  await tree.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect(end).toBeInViewport();
  const longest = await page.evaluate<number>("globalThis.longest");
  console.log(`Longest frame with 6000 files: ${Math.round(longest)} ms`);
  expect(longest).toBeLessThan(300);
  await end.click();
  await expect(tree.locator("[aria-current=true]")).toHaveAttribute("title", "many/sample-5999.csv");
  await shoot(octave, "large-folder");
  await octave.quit();
});

test("a saved image outlives its file, and a remote path never means a file of this Mac", async ({ lab }) => {
  const early = join(lab.root, "home/Pictures/sketch.png");
  const { octave, page, tip, path } = await start(lab, "remote-paths", answer.replace("All 42", `![Sketch](${encodeURI(early)})\n\nAll 42`));
  const sketch = (instance: Instance) => instance.reply.last().getByText(/Sketch/);
  await expect(sketch(octave)).toBeVisible();
  write(lab.root, { "home/Pictures/sketch.png": picture(160, [71, 145, 126]) });
  await sketch(octave).click();
  const { pane, finder } = parts(octave);
  await expect(pane.getByRole("button", { name: "Enlarge sketch.png" })).toBeVisible();
  await finder.click();
  await expect.poll(() => seen(octave, "revealed")).toEqual([early]);
  rmSync(early);
  await finder.click();
  await expect(pane.getByRole("status")).toHaveText("The original is not there any more.");
  expect(await seen(octave, "revealed")).toEqual([early]);
  await page.mouse.move(2, 2);
  await shoot(octave, "image-gone");
  await point(octave.reply.last().getByRole("button", { name: "Enlarge sketch.png" }), tip);
  await expect(tip.locator(".hint")).toHaveText("Nothing found at this path.");
  await expect(path("reports/")).toBeVisible();
  await octave.quit();

  // As if the same discussion had run on another machine.
  const database = new DatabaseSync(join(octave.launch.profile.root, "data/octave.db"));
  database.exec(`INSERT INTO runner_machines (id, name, host) VALUES ('sample', 'Build server', 'build.example');
    INSERT INTO discussion_runners (discussion, runner, session) VALUES ('${fixtureIds.diagnostics}', 'sample', 'session')`);
  database.close();
  const again = await lab.open("remote-paths", { agents: octave.launch.agents!, home: join(lab.root, "home") });
  await again.row("Octave", "Agent diagnostics").click();
  await watchFinder(again);
  const remote = parts(again);
  for (const name of ["src/booking/total.ts:4", "~/Downloads/bookings-backup.sql", "reports/"]) {
    await point(remote.path(name), remote.tip);
    await expect(remote.tip.locator(".where")).toContainText(name.replace(":4", ""));
    await expect(remote.tip.locator(".hint")).toHaveText("On the remote runner");
    await expect(remote.tip.getByRole("button")).toHaveText(["Copy path"]);
    if (name === "reports/") await shoot(again, "tip-remote");
    await remote.path(name).click();
    await expect(remote.pane).toContainText("This file is on the remote runner");
    await expect(remote.finder).toHaveCount(0);
    await expect(remote.download).toHaveCount(0);
  }
  await again.page.mouse.move(2, 2);
  await shoot(again, "pane-remote");
  await expect(remote.path("~/Library/Application Support/Harbor/last run.log")).toHaveCount(0);
  await again.quit();
});

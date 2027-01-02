import { join } from "node:path";
import type { Discussion, Implementation, Project, UsagePoint } from "@octave/contracts";
import { repositoryRoot } from "../../tools/launch.ts";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";
import { StandInAgents } from "../support/stand-ins.ts";
import { sampleUsage } from "../support/usage-sample.ts";
import { writeUsageProfile } from "../support/usage.ts";

interface Sample {
  points: UsagePoint[];
  projects?: Project[];
  discussions?: Discussion[];
  implementations?: Implementation[];
}

/** Recordings bring the names of both agents along. None is played here. */
const quiet = { agents: { mode: "replay", recordings: join(repositoryRoot, "packages/agent-acp/recordings") } } as const;

/** The window gets this history, and everything that it names is known beside what the profile has. */
async function serve(octave: Instance, sample: Sample) {
  await octave.app.evaluate(({ ipcMain }, { points, projects = [], discussions = [], implementations = [] }) => {
    const original = (ipcMain as any)._invokeHandlers.get("octave:command");
    ipcMain.removeHandler("octave:command");
    ipcMain.handle("octave:command", async (event, input) => {
      if (input.type === "usage.history") return points;
      const result = await original(event, input);
      if (input.type !== "workspace.get") return result;
      return { ...result, projects: [...result.projects, ...projects], discussions: [...result.discussions, ...discussions], implementations: [...result.implementations, ...implementations] };
    });
  }, sample);
  await octave.page.reload();
}

const resize = (octave: Instance, width: number, height = 1000) => octave.app.evaluate(({ BrowserWindow }, size) =>
  BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(size[0]!, size[1]!), [width, height]);

/** Two and a half months that end on Jan 2, 2027, with the amounts of the approved mockup. */
async function openSample(lab: Lab, profileId: string) {
  const octave = await lab.open(profileId, quiet);
  await serve(octave, sampleUsage());
  await octave.page.emulateMedia({ reducedMotion: "reduce" });
  await octave.page.clock.setFixedTime(new Date(2027, 0, 2, 12));
  await resize(octave, 1340);
  await octave.page.getByRole("button", { name: "Usage", exact: true }).click();
  const view = octave.page.locator(".usage-dashboard");
  const bars = view.locator(".plot button");
  await expect(bars).toHaveCount(30);
  return {
    octave, page: octave.page, view, bars,
    scope: view.locator(".scope"), totals: view.locator(".totals"), projects: view.locator("tbody tr"),
    chart: octave.page.getByRole("region", { name: "Usage chart" }),
    away: () => octave.page.mouse.move(5, 5),
    /** The page as tall as all of it, so one picture has everything. */
    shot: async (name: string, width = 1340) => {
      const height = await view.evaluate((node) => node.scrollHeight);
      await resize(octave, width, Math.min(height, 2400));
      await octave.page.screenshot({ path: `test-reports/screenshots/usage-${name}.png`, scale: "css", animations: "disabled" });
      await resize(octave, width);
    },
  };
}

test("everything is readable without a selection, in wide and narrow windows", async ({ lab }) => {
  const { octave, page, view, bars, scope, totals, projects, chart, shot } = await openSample(lab, "overview");
  /** How many bars each row has, and whether a value is cut off or runs into the next one. */
  const layout = () => bars.evaluateAll((all) => {
    const rows = new Map<number, number>();
    for (const bar of all) rows.set(Math.round(bar.getBoundingClientRect().top), (rows.get(Math.round(bar.getBoundingClientRect().top)) ?? 0) + 1);
    return { rows: [...rows.values()], widest: Math.max(...all.flatMap((bar) => [...bar.querySelectorAll("b, small")].map((text) => text.getBoundingClientRect().width - bar.getBoundingClientRect().width))) };
  });

  await expect(page.getByRole("button", { name: "30 days" })).toHaveAttribute("aria-pressed", "true");
  await expect(totals).toContainText("8.06B");
  await expect(totals).toContainText("Peak day · Dec 28682.7M");
  await expect(scope).toHaveText(/^Full range · 8\.06B · \$19,\d{3}$/);
  await expect(bars.nth(24)).toHaveText(/682\.7M\$1,5\d\dDec 28/);
  await expect(view.getByRole("article")).toHaveCount(5);
  await expect(projects.locator("th")).toHaveText(["Octave", "Field Notes", "Atlas", "Website"]);
  await expect(projects.first()).toContainText(/658\.8M.*1\.24B.*1\.86B.*3\.75B.*47%/);
  await expect(page.getByRole("region", { name: "Session ranking" }).locator("summary").first()).toContainText("Octave · Implementation");
  for (const [width, columns] of [[1340, 15], [1000, 10], [760, 6]] as const) {
    await resize(octave, width);
    await expect.poll(async () => (await layout()).rows).toEqual(Array.from({ length: 30 / columns }, () => columns));
    expect((await layout()).widest).toBeLessThanOrEqual(0);
    expect(await view.evaluate((node) => [node, ...node.querySelectorAll("section, th")].every((part) => part.scrollWidth <= part.clientWidth))).toBe(true);
    for (const text of ["658.8M", "1.24B", "1.86B", "3.75B", "47%"]) await expect(projects.first().getByText(text)).toBeVisible();
    await shot(`month-${width}`, width);
  }
  await test.step("one scale holds for every row", async () => {
    const perToken = await bars.evaluateAll((all) => all.map((bar) => [...bar.querySelectorAll("i")].reduce((sum, part) => sum + part.getBoundingClientRect().height, 0) / parseFloat(bar.querySelector("b")!.textContent!)));
    for (const one of perToken) expect(Math.abs(one / perToken[24]! - 1)).toBeLessThan(0.03);
  });
  for (const [name, count, columns] of [["7 days", 7, 7], ["12 weeks", 12, 6], ["1 year", 12, 6]] as const) {
    await page.getByRole("button", { name }).click();
    await expect(bars).toHaveCount(count);
    expect((await layout()).rows).toEqual(Array.from({ length: count / columns }, () => columns));
    expect((await layout()).widest).toBeLessThanOrEqual(0);
  }
  await expect(bars.last()).toContainText("Jan*");
  await expect(chart).toContainText("* Jan through Jan 2");
  await resize(octave, 1340);
  await shot("year");
  await octave.quit();
});

test("a bar previews its parts, and stays once it is pinned", async ({ lab }) => {
  const { octave, page, view, bars, scope, totals, projects, chart, away, shot } = await openSample(lab, "pinning");
  const full = /^Full range · 8\.06B/;
  const spike = /^Dec 28 · 682\.7M/;
  const clear = view.getByRole("button", { name: "Full range" });
  const names = ["Octave", "Field Notes", "Atlas", "Website"];

  await test.step("the pointer previews, and leaving brings the whole range back", async () => {
    const before = await totals.innerText();
    await bars.nth(24).hover();
    await expect(scope).toHaveText(spike);
    await expect(clear).toHaveCount(0);
    await expect(view.getByRole("article", { name: "Experiment" })).toContainText("51%348.7M");
    await expect(projects.first()).toContainText(/44M.*286M.*110M.*440M.*64%/);
    await expect(view.getByRole("article", { name: "Codex" })).toContainText("438M");
    await expect(page.getByRole("region", { name: "Session ranking" })).toContainText("Sessions · Dec 28Compare chart layoutsOctave · Experiment");
    await expect(view.locator(".comparison")).toContainText("Prior Nov 28, 2026");
    // Field Notes used more on this day.
    await bars.nth(26).hover();
    await expect(scope).toHaveText(/^Dec 30/);
    await expect(projects.locator("th")).toHaveText(names);
    expect(await totals.innerText()).toBe(before);
    await away();
    await expect(scope).toHaveText(full);
  });
  await test.step("every bar is as long as its percentage says", async () => {
    for (const index of [undefined, 24, 29]) {
      if (index !== undefined) await bars.nth(index).hover();
      const shares = await view.getByRole("article").evaluateAll((all) => all.map((one) => {
        const rail = one.querySelector(".rail")!;
        return [parseFloat(one.querySelector("strong span")!.textContent!), 100 * rail.firstElementChild!.getBoundingClientRect().width / rail.getBoundingClientRect().width];
      }));
      expect(shares).toHaveLength(5);
      for (const [label, bar] of shares) expect(bar).toBeCloseTo(label!, 1);
    }
    await away();
  });
  await test.step("a click pins, and a second one, Escape or the button clear it", async () => {
    for (const release of ["click", "Escape", "button"] as const) {
      await bars.nth(24).click();
      await away();
      await expect(bars.nth(24)).toHaveAttribute("aria-pressed", "true");
      await bars.nth(3).hover();
      await expect(scope).toHaveText(spike);
      if (release === "click") {
        await away();
        await shot("pinned");
        await bars.nth(24).click();
      } else if (release === "Escape") await page.keyboard.press("Escape");
      else await clear.click();
      await away();
      await expect(scope).toHaveText(full);
      await expect(view.locator(".plot [aria-pressed=true]")).toHaveCount(0);
    }
  });
  await test.step("the keyboard moves, pins and takes the pin along", async () => {
    await view.getByRole("button", { name: "1 year" }).focus();
    await page.keyboard.press("Tab");
    await expect(bars.last()).toBeFocused();
    await expect(scope).toHaveText(/^Jan 2 · 150M/);
    await page.keyboard.press("ArrowRight");
    await expect(bars.last()).toBeFocused();
    for (let step = 0; step < 5; step++) await page.keyboard.press("ArrowLeft");
    await expect(scope).toHaveText(spike);
    for (const key of ["Enter", "Space"]) {
      await page.keyboard.press(key);
      await expect(bars.nth(24)).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.press("ArrowLeft");
      await expect(bars.nth(23)).toHaveAttribute("aria-pressed", "true");
      await expect(scope).toHaveText(/^Dec 27 · 190M/);
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press(key);
      await expect(view.locator(".plot [aria-pressed=true]")).toHaveCount(0);
    }
    await page.keyboard.press("ArrowLeft");
    await expect(scope).toHaveText(/^Dec 27/);
    await page.keyboard.press("Tab");
    await expect(scope).toHaveText(full);
  });
  await test.step("another range or page clears the pin", async () => {
    await bars.nth(24).click();
    await page.getByRole("button", { name: "7 days" }).click();
    await away();
    await expect(bars).toHaveCount(7);
    await expect(scope).toHaveText(/^Full range/);
    await shot("week");
    await bars.nth(1).click();
    await expect(scope).toHaveText(spike);
    await page.getByRole("button", { name: "Previous period" }).click();
    await expect(scope).toHaveText(/^Full range/);
    await page.getByRole("button", { name: "Next period" }).click();
    await page.getByRole("button", { name: "30 days" }).click();
  });
  await test.step("the ring and the table point at each other", async () => {
    const arc = view.locator(".donut circle:not(.track)").filter({ hasText: "Field Notes" });
    await projects.nth(1).hover();
    await expect(arc).toHaveAttribute("data-hot", "true");
    expect(await arc.getAttribute("stroke")).toBe("#e28156");
    await expect(projects.nth(1).locator(".dot")).toHaveCSS("background-color", "rgb(226, 129, 86)");
    await chart.hover();
    await expect(arc).not.toHaveAttribute("data-hot");
    await view.locator(".donut").scrollIntoViewIfNeeded();
    const ring = (await view.locator(".donut").boundingBox())!;
    // Lower left, where the second project is.
    await page.mouse.move(ring.x + ring.width * 0.2, ring.y + ring.height * 0.72);
    await expect(projects.nth(1)).toHaveAttribute("data-hot", "true");
    await page.screenshot({ path: "test-reports/screenshots/usage-linked.png", scale: "css", animations: "disabled" });
  });
  await test.step("a shorter list of sessions never scrolls the chart away from the pointer", async () => {
    await resize(octave, 1340, 1000);
    await view.evaluate((node) => node.scrollTo(0, 400));
    await bars.nth(29).hover();
    await expect(scope).toHaveText(/^Jan 2/);
    expect(await view.evaluate((node) => node.scrollTop)).toBe(400);
  });
  await octave.quit();
});

test("bars shrink and grow between ranges while the other figures move directly", async ({ lab }) => {
  const octave = await lab.open("motion", quiet);
  const { page } = octave;
  await serve(octave, sampleUsage(new Date()));
  await resize(octave, 1340);
  await page.getByRole("button", { name: "Usage", exact: true }).click();
  const view = page.locator(".usage-dashboard");
  const bars = view.locator(".plot button");
  await expect(bars).toHaveCount(30);
  /** Every frame from the click on until all is at rest. */
  const record = (names: string[], gap = 0) => view.evaluate(async (node, [labels, wait]) => {
    const window = node.ownerDocument.defaultView!;
    const frame = () => {
      const bar = node.querySelector(".plot")!.lastElementChild!;
      const share = node.querySelector(".types article")!;
      const rail = share.querySelector(".rail")!;
      return {
        count: node.querySelectorAll(".plot button").length, value: bar.querySelector("b")!.textContent!, height: bar.querySelector("i")?.getBoundingClientRect().height ?? 0,
        total: parseFloat(node.querySelector(".totals strong")!.textContent!), percent: parseFloat(share.querySelector("strong span")!.textContent!),
        width: 100 * rail.firstElementChild!.getBoundingClientRect().width / rail.getBoundingClientRect().width,
      };
    };
    const frames = [frame()];
    for (const label of labels) {
      ([...node.querySelectorAll("nav button")] as { textContent: string; click(): void }[]).find((button) => button.textContent === label)!.click();
      const end = window.performance.now() + (label === labels.at(-1) ? 700 : wait);
      while (window.performance.now() < end) {
        await new Promise((resolve) => window.requestAnimationFrame(resolve));
        frames.push(frame());
      }
    }
    return frames;
  }, [names, gap] as const);

  await test.step("one change", async () => {
    let frames = await record(["7 days"]);
    // A busy computer can skip the frames that this looks at.
    for (let attempt = 0; attempt < 5 && frames.filter(({ count }, index) => count === 30 && index < 12).length < 6; attempt++) {
      await record(["30 days"]);
      frames = await record(["7 days"]);
    }
    const [start, end] = [frames[0]!, frames.at(-1)!];
    expect([start.count, end.count]).toEqual([30, 7]);
    const swap = frames.findIndex(({ count }) => count === 7);
    const [before, after] = [frames.slice(0, swap), frames.slice(swap)];
    expect(before.length).toBeGreaterThan(3);
    for (const list of [before.map(({ height }) => -height), after.map(({ height }) => height)]) expect(list).toEqual(list.toSorted((a, b) => a - b));
    expect(before.at(-1)!.height).toBeLessThan(start.height * 0.5);
    expect(after[0]!.height).toBeLessThan(end.height * 0.3);
    expect(after.some(({ height }) => height > end.height * 0.3 && height < end.height * 0.99)).toBe(true);
    // The total goes from one value to the other and never through zero.
    const totals = frames.map(({ total }) => total < 10 ? total * 1000 : total);
    expect(Math.min(...totals)).toBe(totals.at(-1));
    expect(new Set(totals).size).toBeGreaterThan(4);
    for (const { percent, width } of frames) expect(Math.abs(percent - width)).toBeLessThanOrEqual(0.6);
  });
  await test.step("a second change takes over at once", async () => {
    const frames = await record(["12 weeks", "1 year", "30 days"], 60);
    expect(frames.at(-1)!.count).toBe(30);
    // What was never reached is never shown.
    expect(frames.some(({ count }) => count === 12)).toBe(false);
    const end = frames.at(-1)!;
    await expect(bars.last().locator("b")).toHaveText(end.value);
    expect(await view.locator(".plot").getAttribute("style")).toBe("--grown: 1;");
  });
  await test.step("a change back keeps the bars that are still there", async () => {
    const frames = await record(["7 days", "30 days"], 50);
    expect(frames.every(({ count }) => count === 30)).toBe(true);
    expect(frames.at(-1)!.height).toBeCloseTo(frames[0]!.height, 1);
  });
  await test.step("without motion everything changes in one frame", async () => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const frames = await record(["7 days"]);
    expect(new Set(frames.slice(1).map((frame) => JSON.stringify(frame))).size).toBe(1);
  });
  await octave.quit();
});

test("missing, zero and partial reports stay apart, and history loads only when it is needed", async ({ lab }) => {
  const octave = await lab.open("reports", quiet);
  const { page } = octave;
  const point = (discussionId: string, day: number | null, price: [number, number] | null, month = 11, totalTokens: number | null = 1000) => ({
    discussionId, backendId: "codex", startedMs: day === null ? null : new Date(2026, month, day, 12).getTime(),
    report: totalTokens === null ? "missing" as const : totalTokens ? "complete" as const : "zero" as const, totalTokens, input: 900, output: 100, cacheRead: 0, cacheWrite: 0,
    apiEquivalent: price ? { status: "complete" as const, price: { lowUsd: price[0], highUsd: price[1] } } : { status: "unknown" as const },
  });
  const points = [
    point("work", 28, [322.98, 490.08]), point("talk", 28, [115.6487077, 175.4532595]),
    point("small", 27, [0.00123, 0.00234]), point("small", 26, [0, 0], 11, 0), point("talk", 25, null), point("talk", 24, null, 11, null),
    point("talk", 28, [1000.126, 1400.5], 10),
  ];
  const discussion = (id: string, title: string, homeProjectId = "project-octave") => ({ id, title, homeProjectId, isTitleProvisional: false, linkedProjectIds: [], closedAt: "2026-12-30T10:00:00Z", agent: null });
  const discussions = [discussion("work", "Sample work"), discussion("talk", "Sample talk"), discussion("small", "Sample question", "gone")];
  await serve(octave, { points, discussions });
  // Fails until it is told otherwise, and counts how often the window asks.
  await octave.app.evaluate(({ ipcMain }) => {
    const original = (ipcMain as any)._invokeHandlers.get("octave:command");
    const state = (globalThis as any).usageLoads = { asked: 0, fails: true };
    ipcMain.removeHandler("octave:command");
    ipcMain.handle("octave:command", (event, input) => {
      if (input.type !== "usage.history") return original(event, input);
      state.asked++;
      if (state.fails) throw new Error("No answer");
      return original(event, input);
    });
  });
  const asked = () => octave.app.evaluate(() => (globalThis as any).usageLoads.asked as number);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(2027, 0, 1, 12));
  await resize(octave, 1340);
  expect(await asked()).toBe(0);
  const open = page.getByRole("button", { name: "Usage", exact: true });
  await open.press("Enter");
  await expect(page.getByRole("heading", { name: "Agent usage" })).toBeFocused();
  await expect(page.getByRole("alert")).toContainText("could not be loaded");
  await page.screenshot({ path: "test-reports/screenshots/usage-retry.png", scale: "css", animations: "disabled" });
  await octave.app.evaluate(() => { (globalThis as any).usageLoads.fails = false; });
  await page.getByRole("button", { name: "Retry" }).click();

  const view = page.locator(".usage-dashboard");
  const bar = (day: number) => view.locator(".plot button").nth(day - 3);
  const comparison = view.locator(".comparison");
  await expect(view.locator(".plot button")).toHaveCount(30);
  expect(await asked()).toBe(2);
  await expect(page.getByText("Subscription readings unavailable")).toBeVisible();

  await expect(view.locator(".warning")).toHaveText("Partial reports. Some token counts are missing. Partial pricing. Unpriced usage excluded.");
  await expect(view.locator(".totals")).toContainText("vs. prior 30 days · Partial data");
  for (const [day, text, scope] of [
    [28, "2K$552", "Dec 28 · 2K · $552"], [27, "1K$0.0018", "Dec 27 · 1K · $0.0018"], [26, "0$0", "Dec 26 · 0 · $0"],
    [25, "1KNo price", "Dec 25 · 1K · No price"], [24, "UnknownNo price", "Dec 24 · Unknown tokens · No price"], [23, "—", "Dec 23 · No history"],
  ] as const) {
    await expect(bar(day)).toHaveText(`${text}Dec ${day}`);
    await bar(day).hover();
    await expect(view.locator(".scope")).toHaveText(scope);
    // Nothing to share has no percentage.
    await expect(view.getByRole("article", { name: "Brainstorming" })).toContainText(day >= 27 || day === 25 ? /· \d+%/ : /· —/);
  }
  await expect(bar(24)).toHaveAccessibleName("Dec 24, 2026 · Token count unknown · Price unavailable · Partial data");
  await expect(bar(23)).toHaveAccessibleName("Dec 23, 2026 · No history");
  await bar(28).hover();
  await expect(comparison).toHaveText("Prior Nov 28, 2026 · 1K · $1,200 · Tokens +100% · Cost -54% · Cost range $438.63 – $665.53");
  await bar(27).hover();
  await expect(comparison).toContainText("Prior Nov 27, 2026 · No history");
  await page.mouse.move(5, 5);
  await expect(view.locator("tbody th")).toHaveText(["Octave", "Unavailable project"]);
  const ranking = page.getByRole("region", { name: "Session ranking" });
  await ranking.locator("details").filter({ hasText: "Sample work" }).locator("summary").click();
  await expect(ranking).toContainText("$322.98 – $490.08");
  await expect(ranking).toContainText("Cache read");
  await page.screenshot({ path: "test-reports/screenshots/usage-reports.png", scale: "css", animations: "disabled" });

  await test.step("a period without runs says so", async () => {
    for (let step = 0; step < 2; step++) await page.getByRole("button", { name: "Previous period" }).click();
    await expect(view.locator(".warning")).toHaveText("No recorded runs in this period.");
    await expect(view.locator(".totals")).toContainText("vs. prior 30 days · No history");
    await expect(ranking).toContainText("No sessions recorded.");
    await page.screenshot({ path: "test-reports/screenshots/usage-empty.png", scale: "css", animations: "disabled" });
  });
  await test.step("undated runs are left out and make every comparison partial", async () => {
    await serve(octave, { points: [...points.slice(0, 2), points.at(-1)!, point("talk", null, [5, 5])] });
    await open.click();
    await expect(view.locator(".warning")).toHaveText("1 undated run excluded.");
    await expect(view.locator(".totals")).toContainText("vs. prior 30 days · Partial data");
    await expect(view.locator(".scope")).toHaveText("Full range · 2K · $552");
  });
  await octave.quit();
});

test("the subscription limits stay below the history", async ({ lab }) => {
  const agents = await new StandInAgents().open();
  try {
    writeUsageProfile(lab.settings("limits").profile, true);
    const octave = await lab.open("limits", { agents: agents.access });
    const { page } = octave;
    await page.getByRole("button", { name: "Usage", exact: true }).click();
    const plans = page.locator(".usage-dashboard .plans");
    await expect(plans).toContainText("64% left");
    await expect(plans).toContainText("28% left");
    await expect(page.locator(".usage-dashboard .plot button")).toHaveCount(30);
    await plans.scrollIntoViewIfNeeded();
    await page.screenshot({ path: "test-reports/screenshots/usage-limits.png", scale: "css", animations: "disabled" });
    await octave.row("Octave", "Reply details").click();
    await expect(octave.reply).toHaveCount(8);
    await octave.quit();
  } finally {
    await agents.close();
  }
});

test("the session ranking grows by ten on request and starts over with each ranking", async ({ lab }) => {
  const agents = await new StandInAgents().open();
  try {
    writeUsageProfile(lab.settings("ranking").profile, true, 24);
    const octave = await lab.open("ranking", { agents: agents.access });
    const { page } = octave;
    const resize = (width: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(size, 1000), width);
    await resize(1340);
    await page.getByRole("button", { name: "Usage", exact: true }).click();
    const ranking = page.getByRole("region", { name: "Session ranking" });
    const rows = ranking.locator("details");
    const more = ranking.getByRole("button", { name: /^Show \d+ more$/ });
    const view = page.locator(".usage-dashboard");
    const bars = view.locator(".plot button");
    const shot = async (name: string) => {
      await page.mouse.move(5, 5);
      await page.screenshot({ path: `test-reports/screenshots/usage-sessions-${name}.png`, scale: "css", animations: "disabled" });
    };
    const expectStart = async (total: number) => {
      await expect(rows).toHaveCount(10);
      await expect(ranking.getByRole("status")).toHaveText(`10 of ${total} sessions`);
      await expect(more).toHaveText(`Show ${Math.min(10, total - 10)} more`);
      await expect(ranking.locator("details[open]")).toHaveCount(0);
    };
    const list = () => rows.evaluateAll((all) => all.map((row) => row.querySelector("summary")!.innerText));

    await expectStart(27);
    const first = await list();
    await test.step("scrolling alone adds nothing", async () => {
      await view.hover();
      await page.mouse.wheel(0, 5000);
      await expect.poll(() => view.evaluate((node) => Math.round(node.scrollHeight - node.scrollTop - node.clientHeight))).toBeLessThan(2);
      await page.mouse.wheel(0, 500);
      await shot("first-ten");
      await expectStart(27);
    });
    await test.step("the keyboard continues at the first new session, and open rows stay open", async () => {
      await rows.nth(1).locator("summary").press("Enter");
      await more.press("Enter");
      await expect(rows).toHaveCount(20);
      await expect(rows.nth(10).locator("summary")).toBeFocused();
      await expect(rows.nth(10)).not.toHaveAttribute("open");
      await expect(ranking.locator("details[open]")).toHaveCount(1);
      await expect(rows.nth(1)).toHaveAttribute("open");
      await shot("keyboard");
      await expect(more).toHaveText("Show 7 more");
      await more.press("Space");
      await expect(rows).toHaveCount(27);
      await expect(rows.nth(20).locator("summary")).toBeFocused();
      await expect(rows.nth(20)).not.toHaveAttribute("open");
    });
    await test.step("the whole ranking has every session once, and shares of the whole selection", async () => {
      await expect(more).toHaveCount(0);
      await expect(ranking.getByRole("status")).toHaveText("27 of 27 sessions");
      const all = await list();
      expect(new Set(all).size).toBe(27);
      expect(all.slice(0, 10)).toEqual(first);
      const row = (name: string) => rows.filter({ has: page.getByText(name, { exact: true }) });
      await expect(row("Sample session 2")).toContainText("Brainstorming · Claude · Partial data");
      await expect(row("Sample session 3")).toContainText("Implementation · Codex");
      await expect(row("Sample session 24")).toContainText("Token count unknown");
      await view.evaluate((node) => node.scrollTo(0, node.scrollHeight));
      await shot("all");
    });
    await test.step("a preview leaves the list as it was, and another selection or range starts over", async () => {
      await rows.nth(1).locator("summary").press("Enter");
      await expect(ranking.locator("details[open]")).toHaveCount(0);
      await rows.nth(1).locator("summary").press("Enter");
      await bars.last().hover();
      await expect(ranking.getByRole("status")).toHaveText("10 of 13 sessions");
      await page.mouse.move(5, 5);
      await expect(rows).toHaveCount(27);
      await expect(rows.nth(1)).toHaveAttribute("open");
      await bars.last().click();
      await expectStart(13);
      await ranking.scrollIntoViewIfNeeded();
      await shot("selected-bar");
      await more.press("Enter");
      await expect(rows).toHaveCount(13);
      await expect(more).toHaveCount(0);
      await view.getByRole("button", { name: "Full range" }).click();
      await expectStart(27);
      await more.click();
      await page.getByRole("button", { name: "7 days" }).click();
      await expectStart(27);
    });
    await test.step("the pointer leaves the list where it is", async () => {
      await more.scrollIntoViewIfNeeded();
      const tenth = async () => (await rows.nth(9).boundingBox())!.y;
      const before = await tenth();
      await more.click();
      await expect(rows).toHaveCount(20);
      expect(Math.abs(await tenth() - before)).toBeLessThanOrEqual(1);
      await expect(rows.nth(10).locator("summary")).not.toBeFocused();
    });
    await test.step("a narrow window fits the list", async () => {
      await resize(760);
      await more.scrollIntoViewIfNeeded();
      expect(await view.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
      await shot("narrow");
      await resize(1340);
    });
    await test.step("few or no sessions have no continuation", async () => {
      await page.getByRole("button", { name: "30 days" }).click();
      await page.getByRole("button", { name: "Previous period" }).click();
      await expect(ranking.getByRole("status")).toHaveText("2 of 2 sessions");
      await expect(more).toHaveCount(0);
      for (let step = 0; step < 2; step++) await page.getByRole("button", { name: "Previous period" }).click();
      await expect(ranking).toContainText("No sessions recorded.");
      await expect(ranking.getByRole("status")).toHaveCount(0);
      await expect(more).toHaveCount(0);
      await shot("empty");
    });
    await octave.quit();
  } finally {
    await agents.close();
  }
});

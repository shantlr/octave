import { join } from "node:path";
import type { OctaveBridge } from "@octave/contracts";
import { repositoryRoot } from "../../tools/launch.ts";
import { checkoutRun, expect, test, type Instance, type Lab } from "../support/lab.ts";
import { laterModel, usageDiscussion, usageRun, writeUsageProfile } from "../support/usage.ts";
import { StandInAgents } from "../support/stand-ins.ts";
import { expectNear } from "../support/near.ts";
import { updateCheckout } from "../support/update-demo.ts";

type Window = { octave: OctaveBridge };
type Name = Parameters<typeof usageRun>[0];

const article = (octave: Instance, name: Name) => octave.page.locator(`article[data-run="${usageRun(name)}"]`);
const button = (octave: Instance, name: Name) => article(octave, name).getByRole("button", { name: "Reply details" });
const details = (octave: Instance) => octave.page.getByRole("dialog", { name: "Reply details" });
const thread = (octave: Instance) => octave.page.getByTestId("thread");
const scrollTop = (octave: Instance) => thread(octave).evaluate((element) => element.scrollTop);
const note = (octave: Instance) => octave.page.getByRole("dialog", { name: "Passage comment" });

/** Made-up replies that were stored like live ones. No process, network or subscription is involved. */
async function openUsage(lab: Lab, profileId: string) {
  writeUsageProfile(lab.settings(profileId).profile);
  // Recordings bring the names of both agents along. None is played here.
  const octave = await lab.open(profileId, { agents: { mode: "replay", recordings: join(repositoryRoot, "packages/agent-acp/recordings") } });
  await octave.row("Octave", "Reply details").click();
  await expect(octave.reply).toHaveCount(8);
  return octave;
}

async function show(octave: Instance, name: Name) {
  await article(octave, name).getByTestId("reply-text").hover();
  await button(octave, name).click();
  await expect(details(octave)).toBeVisible();
}

test("usage dashboard keeps the selected interval while comparing and regrouping", async ({ lab }) => {
  const agents = await new StandInAgents().open();
  try {
    writeUsageProfile(lab.settings("dashboard").profile, true);
    const octave = await lab.open("dashboard", { agents: agents.access });
    const { page } = octave;
    const shot = (name: string) => page.screenshot({ path: `test-reports/screenshots/usage-${name}.png`, scale: "css", animations: "disabled" });
    await page.getByRole("button", { name: "Usage", exact: true }).press("Enter");
    await expect(page.getByRole("heading", { name: "Agent usage" })).toBeFocused();
    await expect(page.getByRole("button", { name: "30 days" })).toHaveAttribute("aria-pressed", "true");
    const bars = page.locator(".usage-dashboard .plot button");
    await expect(bars).toHaveCount(30);
    const ranking = page.getByRole("region", { name: "Session ranking" });
    await expect(ranking).toContainText("Reply details");
    await expect(page.locator(".plans")).toContainText("64% left");
    await expect(page.locator(".plans")).toContainText("28% left");
    await expect(page.locator(".plot svg")).toHaveCount(1);
    const warning = page.locator(".coverage-note");
    expect(await warning.evaluate(node => node.getBoundingClientRect().bottom <= node.nextElementSibling!.getBoundingClientRect().top)).toBe(true);
    await shot("month");
    await bars.nth(28).press("ArrowRight");
    await expect(bars.last()).toBeFocused();
    await page.keyboard.press("Enter");
    await page.getByLabel("Compare previous period").uncheck();
    await expect(page.locator(".plot svg")).toHaveCount(0);
    await page.getByRole("button", { name: "Est. API cost" }).click();
    await page.getByRole("combobox", { name: /Group by/ }).click();
    await page.getByRole("option", { name: "Project", exact: true }).click();
    await expect(bars.last()).toHaveAttribute("aria-pressed", "true");
    await ranking.locator("summary").first().press("Enter");
    await expect(ranking).toContainText("Cache read");
    await shot("cost");
    await ranking.getByRole("button", { name: "Full range" }).press("Enter");
    await page.getByLabel("Compare previous period").check();
    for (const [name, count] of [["7 days", 7], ["12 weeks", 12], ["1 year", 12]] as const) {
      await page.getByRole("button", { name }).click();
      await expect(bars).toHaveCount(count);
    }
    await expect(bars.last()).toContainText("*");
    await page.mouse.move(10, 10);
    await expect(page.locator(".detail")).not.toContainText("No history · No history");
    await shot("year");
    await bars.last().press("Enter");
    await page.getByRole("button", { name: "Previous period" }).click();
    await expect(ranking).toContainText("Full range");
    await expect(bars.last()).not.toContainText("*");
    await octave.row("Octave", "Reply details").click();
    await expect(octave.reply).toHaveCount(8);
    await octave.quit();
  } finally {
    await agents.close();
  }
});

test("estimated costs are rounded the same way everywhere, and ranges stay in one piece", async ({ lab }) => {
  const agents = await new StandInAgents().open();
  try {
    writeUsageProfile(lab.settings("amounts").profile, true, 3);
    const octave = await lab.open("amounts", { agents: agents.access });
    const { page } = octave;
    // Exact prices on fixed days. The window keeps its own clock on Jan 1, 2027.
    await octave.app.evaluate(({ ipcMain }) => {
      const original = (ipcMain as any)._invokeHandlers.get("octave:command");
      const point = (discussionId: string, day: number | null, price: [number, number] | null, month = 11) => ({
        discussionId, backendId: "codex", startedMs: day === null ? null : new Date(2026, month, day, 12).getTime(),
        report: "complete", totalTokens: 1000, input: 900, output: 100, cacheRead: 0, cacheWrite: 0,
        apiEquivalent: price ? { status: "complete", price: { lowUsd: price[0], highUsd: price[1] } } : { status: "unknown" },
      });
      const [work, talk, small] = ["discussion-ranked-3", "discussion-ranked-1", "discussion-ranked-2"] as const;
      const points = [
        point(work, 28, [322.98, 490.08]), point(talk, 28, [115.6487077, 175.4532595]),
        point(work, 30, [1142.9866593, 1752.9680817]),
        point(small, 27, [0.00123, 0.00234]), point(small, 26, [0, 0]), point(talk, 25, null),
        point(talk, 28, [1000.126, 1400.5], 10), point(talk, null, [5, 5]),
      ];
      ipcMain.removeHandler("octave:command");
      ipcMain.handle("octave:command", (event, input) => input.type === "usage.history" ? points : original(event, input));
    });
    await page.clock.setFixedTime(new Date(2027, 0, 1, 12));
    const resize = (width: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(size, 1000), width);
    await resize(1340);
    await page.getByRole("button", { name: "Usage", exact: true }).click();
    await page.getByRole("button", { name: "Est. API cost" }).click();
    await page.getByRole("combobox", { name: /Group by/ }).click();
    await page.getByRole("option", { name: "Session type", exact: true }).click();

    const view = page.locator(".usage-dashboard");
    const chart = page.getByRole("region", { name: "Usage chart" });
    const detail = view.locator(".detail");
    const bar = (day: number) => view.locator(".plot button").nth(day - 3);
    const shot = (name: string) => chart.screenshot({ path: `test-reports/screenshots/usage-amounts-${name}.png`, scale: "css", animations: "disabled" });
    const day28 = "Dec 28, 2026 · $552.08$438.63 – $665.53 · Implementation $406.53 · Discussion $145.55 · Prior Nov 28, 2026 · $1,200.31 ($1,000.13 – $1,400.50) · Partial data";

    await test.step("totals, period range and comparison", async () => {
      await expect(view.locator(".coverage-note")).toContainText("$1,581.62 – $2,418.50 · 1 undated runs excluded.");
      await expect(view.locator(".stats")).toContainText("$2,000.06");
      await expect(view.locator(".stats")).toContainText("$66.67");
      await expect(view.locator(".legend")).toContainText("$1,200.31 ($1,000.13 – $1,400.50)");
    });
    await test.step("a day with the mouse", async () => {
      await bar(28).hover();
      await expect(detail).toHaveText(day28);
      await bar(28).click();
      await page.mouse.move(5, 5);
      await expect(bar(28)).toHaveAttribute("aria-pressed", "true");
      await expect(detail).toHaveText(day28);
      await shot("selected");
    });
    await test.step("small, zero and unavailable are three different things, with the arrow keys", async () => {
      await bar(28).focus();
      for (const text of ["Dec 27, 2026 · $0.0018$0.0012 – $0.0023 ·", "Dec 26, 2026 · $0$0 ·", "Dec 25, 2026 · —Price unavailable ·"]) {
        await page.keyboard.press("ArrowLeft");
        await expect(detail).toContainText(text);
        await shot(`keyboard-${text.slice(4, 6)}`);
      }
      for (let step = 0; step < 3; step++) await page.keyboard.press("ArrowRight");
      await expect(bar(28)).toBeFocused();
      await expect(detail).toHaveText(day28);
    });
    await test.step("session amounts", async () => {
      const ranking = page.getByRole("region", { name: "Session ranking" });
      await ranking.getByRole("button", { name: "Full range" }).click();
      const first = ranking.locator("details").first();
      await first.locator("summary").click();
      await expect(first).toContainText("$1,854.51");
      await expect(first).toContainText("$1,465.97 – $2,243.05 · Midpoint $1,854.51");
      await expect(ranking).toContainText("$0.0018");
      await ranking.screenshot({ path: "test-reports/screenshots/usage-amounts-sessions.png", scale: "css", animations: "disabled" });
      await bar(28).click();
    });
    await test.step("narrow widths wrap between details", async () => {
      await page.mouse.move(5, 5);
      for (const width of [1340, 760, 360]) {
        // The window stops at 760, so the page itself gets narrower than that.
        await resize(Math.max(width, 760));
        await view.evaluate((node, size) => { node.style.maxWidth = size < 760 ? `${size}px` : ""; }, width);
        expect(await view.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
        const lines = await view.evaluate((node) => {
          const document = node.ownerDocument;
          const walker = document.createTreeWalker(node, 4);
          const found: number[] = [];
          for (let text = walker.nextNode(); text; text = walker.nextNode()) {
            for (const match of text.textContent!.matchAll(/\$[\d.,]+ – \$[\d.,]*\d/g)) {
              const range = document.createRange();
              range.setStart(text, match.index);
              range.setEnd(text, match.index + match[0].length);
              if (range.getClientRects().length) found.push(new Set([...range.getClientRects()].map(({ top }) => top)).size);
            }
          }
          return found;
        });
        expect(lines.length).toBeGreaterThanOrEqual(4);
        expect(new Set(lines)).toEqual(new Set([1]));
        expect((await detail.locator("b").boundingBox())!.height).toBeLessThan(25);
        await shot(`width-${width}`);
      }
    });
    await octave.quit();
  } finally {
    await agents.close();
  }
});

test("the usage row keeps equal space above and below in every state", async ({ lab }) => {
  const agents = await new StandInAgents().open();
  try {
    writeUsageProfile(lab.settings("usage-row").profile, true);
    const demo = updateCheckout(join(lab.root, "sample-app"));
    const octave = await lab.open("usage-row", { agents: agents.access, updates: { checkout: demo.checkout, revision: demo.installed } });
    const { page } = octave;
    const sidebar = page.getByRole("navigation", { name: "Workspace" });
    const row = page.getByRole("region", { name: "Subscription limits" });
    const usage = row.getByRole("button", { name: "Usage", exact: true });
    const heading = page.getByRole("heading", { name: "Agent usage" });
    const tip = () => usage.evaluate((node) => node.ownerDocument.defaultView!.getComputedStyle(node, "::after").content);
    const bottom = async (part: typeof row) => part.evaluate((node) => node.getBoundingClientRect().bottom);
    const resize = (width: number) => sidebar.evaluate((node, value) => { node.style.width = `${value}px`; }, width);
    const look = async (state: string) => {
      const [outside, line, button] = [(await sidebar.boundingBox())!, (await row.boundingBox())!, (await usage.boundingBox())!];
      const border = await row.evaluate((node) => node.clientTop);
      const space = { above: button.y - line.y - border, below: outside.y + outside.height - button.y - button.height };
      expect.soft(space, state).toEqual({ above: 8, below: 8 });
      expect.soft(button.x + button.width, state).toBe(outside.x + outside.width - 12);
      await page.screenshot({
        path: `test-reports/screenshots/usage-row-${state}.png`, animations: "disabled",
        clip: { x: 0, y: outside.y + outside.height - 210, width: outside.width + 1, height: 210 },
      });
    };
    const openDiscussion = async () => {
      await octave.row("Octave", "Reply details").click();
      await expect(usage).not.toHaveAttribute("aria-current");
      await page.mouse.move(700, 300);
    };

    await expect(row.locator("b")).toHaveCount(2);
    await expect(row.locator("b").first()).toContainText("%", { timeout: 15_000 });
    for (const [name, width] of [["narrow", 200], ["standard", 246]] as const) {
      await resize(width);
      await openDiscussion();
      await look(`${name}-idle`);
      expect.soft(await usage.textContent()).toBe("");
      expect.soft(await tip()).toBe("none");
      await usage.hover();
      expect.soft(await tip()).toBe('"Usage"');
      await look(`${name}-hover`);
      await usage.click();
      await expect(heading).toBeFocused();
      await expect(usage).toHaveAttribute("aria-current", "page");
      await page.mouse.move(700, 300);
      await expect(usage).toHaveCSS("background-color", "rgb(232, 232, 253)");
      await look(`${name}-selected`);
    }
    for (const key of ["Enter", "Space"]) {
      await openDiscussion();
      await row.getByRole("group").last().focus();
      await page.keyboard.press("Tab");
      await expect(usage).toBeFocused();
      expect.soft(await tip()).toBe('"Usage"');
      if (key === "Enter") await look("standard-focus");
      await page.keyboard.press(key);
      await expect(heading).toBeFocused();
      await expect(usage).toHaveAttribute("aria-current", "page");
    }

    await test.step("the pointer can move from a subscription into its details", async () => {
      const provider = row.getByRole("group").first();
      await provider.hover();
      // It slides in from a little further down.
      await expect.poll(() => bottom(row.getByRole("tooltip"))).toBe((await provider.boundingBox())!.y);
      await page.mouse.move(700, 300);
    });

    await test.step("the last list item stays clear of the row", async () => {
      await page.setViewportSize({ width: 1340, height: 420 });
      const last = sidebar.locator(".projects .session-row").last();
      await last.scrollIntoViewIfNeeded();
      await sidebar.locator(".projects").evaluate((node) => { node.scrollTop = node.scrollHeight; });
      expect(await sidebar.locator(".projects").evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
      expect(await bottom(last)).toBeLessThanOrEqual((await row.boundingBox())!.y);
      await last.getByRole("button").first().click({ trial: true });
      await look("scrolled");
      await page.setViewportSize({ width: 1340, height: 808 });
    });

    await test.step("an update notice above changes nothing", async () => {
      await page.getByRole("button", { name: /^Update available/ }).click();
      await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: /Rebuild & Restart/ }).click();
      await page.keyboard.press("Escape");
      const notice = sidebar.locator(".update-notice");
      await expect(notice).toContainText("Preparing dependencies");
      await page.mouse.move(700, 300);
      // It slides in, so the row below it is measured when it has its place.
      await expect.poll(async () => (await row.boundingBox())!.y - await bottom(notice)).toBe(5);
      for (const [name, width] of [["narrow", 200], ["standard", 246]] as const) {
        await resize(width);
        await look(`${name}-notice`);
      }
      for (const step of ["building", "verifying", "restarting", "end"] as const) demo.go(step);
      await expect(sidebar.locator(".update-fold")).toHaveAttribute("inert");
    });

    await test.step("without a workspace there is no row, and the sidebar keeps its space at the bottom", async () => {
      await octave.app.evaluate(({ ipcMain }) => {
        const original = (ipcMain as any)._invokeHandlers.get("octave:command");
        ipcMain.removeHandler("octave:command");
        ipcMain.handle("octave:command", (event, input) => {
          if (input.type === "workspace.get") throw new Error("No answer");
          return original(event, input);
        });
      });
      await page.reload();
      await expect(sidebar).toBeVisible();
      await expect(row).toHaveCount(0);
      expect(await bottom(sidebar) - await bottom(sidebar.locator(".sidebar-foot"))).toBe(12);
    });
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
    const shares = () => rows.evaluateAll((all) => all.map((row) => ({ name: row.querySelector("b")!.textContent, share: row.querySelector(".row span")?.textContent, bar: (row.querySelector(".rail div") as any).style.width as string })));

    await expectStart(27);
    const first = await shares();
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
      const all = await shares();
      expect(new Set(all.map(({ name }) => name)).size).toBe(27);
      expect(all.slice(0, 10)).toEqual(first);
      const widths = all.map(({ bar }) => parseFloat(bar));
      expect(widths).toEqual(widths.toSorted((a, b) => b - a));
      expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 1);
      expect(widths.slice(0, 10).reduce((a, b) => a + b, 0)).toBeLessThan(95);
      const row = (name: string) => rows.filter({ has: page.getByText(name, { exact: true }) });
      await expect(row("Sample session 2")).toContainText("Discussion · Claude · Partial data");
      await expect(row("Sample session 3")).toContainText("Implementation · Codex");
      await expect(row("Sample session 24")).toContainText("Token count unknown");
      await view.evaluate((node) => node.scrollTo(0, node.scrollHeight));
      await shot("all");
    });
    await test.step("another metric, bar or range starts over, and grouping does not", async () => {
      await page.getByRole("button", { name: "Est. API cost" }).click();
      await expectStart(27);
      await more.click();
      await expect(rows).toHaveCount(20);
      await page.getByRole("combobox", { name: /Group by/ }).click();
      await page.getByRole("option", { name: "Session type", exact: true }).click();
      await expect(rows).toHaveCount(20);
      await page.getByRole("button", { name: "Tokens", exact: true }).click();
      await expectStart(27);
      await more.click();
      await bars.last().click();
      await expectStart(13);
      await ranking.scrollIntoViewIfNeeded();
      await shot("selected-bar");
      await more.press("Enter");
      await expect(rows).toHaveCount(13);
      await expect(more).toHaveCount(0);
      await ranking.getByRole("button", { name: "Full range" }).click();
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

test("usage remains available without quota readings", async ({ lab }) => {
  const octave = await openUsage(lab, "no-readings");
  const { page } = octave;
  await page.getByRole("button", { name: "Usage", exact: true }).click();
  await expect(page.getByText("Subscription readings unavailable")).toBeVisible();
  await expect(page.locator(".plot button")).toHaveCount(30);
  await page.getByRole("button", { name: "Previous period" }).click();
  await expect(page.getByText("No recorded runs in this period.")).toBeVisible();
  await octave.quit();
});

test("the details name each model, its tokens, both prices and what is missing", async ({ lab }) => {
  const octave = await openUsage(lab, "kinds");
  const { page } = octave;
  const expected: Record<Name, (string | RegExp)[]> = {
    complete: ["194,510 tokens", "claude-opus-5-5", "184,300", "claude-haiku-5-5", "5,210", "API equivalent, estimated", "Not a bill", "Quoted by Claude Code", "$0.19 for the whole session"],
    continued: ["Partial report", "Subagents and helper calls may be missing", "18,900", "Covers only the part", "It is a range", "$0.22", "$0.41 for the whole session"],
    codex: ["gpt-6-luna", "Output includes 960 tokens of reasoning"],
    retrospective: [laterModel, "$0.0045", "Priced afterwards"],
    gaps: ["claude-unlisted-preview", "Price unknown", "No public price is known for this model", "3,188 tokens without a category", "Unknown", "Partial report"],
    silent: ["No tokens reported", "did not report what this reply used"],
    replayed: ["1,200 tokens", "Played from a recording"],
    old: ["15,459 tokens", "All models", "11,739", "There is no breakdown by model", "before Octave kept prices"],
  };
  for (const [name, texts] of Object.entries(expected) as [Name, string[]][]) {
    await test.step(name, async () => {
      await show(octave, name);
      for (const text of texts) await expect(details(octave)).toContainText(text);
      expect(await details(octave).evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
      await octave.screenshot(`usage-${name}`);
      await page.keyboard.press("Escape");
      await expect(details(octave)).toBeHidden();
    });
  }
  await test.step("only a live reply has prices, and only Claude Code has a quote", async () => {
    for (const name of ["replayed", "old", "silent", "codex"] as const) {
      await show(octave, name);
      await expect(details(octave).getByRole("region", { name: "Provider quote" })).toHaveCount(0);
      await expect(details(octave).getByRole("region", { name: "API equivalent" })).toHaveCount(name === "replayed" || name === "old" ? 0 : 1);
      await page.keyboard.press("Escape");
    }
  });
  await octave.quit();
});

test("opening the details moves nothing, and works with the keyboard", async ({ lab }) => {
  const octave = await openUsage(lab, "still");
  const { page } = octave;
  await article(octave, "codex").scrollIntoViewIfNeeded();
  // Reading somewhere in the middle, away from the end that the thread would follow.
  await thread(octave).evaluate((element) => (element.scrollTop -= 60));
  await article(octave, "codex").getByTestId("reply-text").hover();
  const place = await scrollTop(octave);
  const box = await article(octave, "codex").boundingBox();
  const height = await thread(octave).evaluate((element) => element.scrollHeight);
  const same = async () => {
    expect(await scrollTop(octave)).toBe(place);
    expectNear(await article(octave, "codex").boundingBox(), box);
    expect(await thread(octave).evaluate((element) => element.scrollHeight)).toBe(height);
  };

  await button(octave, "codex").click();
  await expect(details(octave)).toContainText("gpt-6-luna");
  await same();
  await test.step("a second click closes them", async () => {
    await button(octave, "codex").click();
    await expect(details(octave)).toBeHidden();
    await same();
  });
  await test.step("keyboard", async () => {
    await button(octave, "codex").focus();
    await page.keyboard.press("Enter");
    await expect(details(octave)).toBeVisible();
    await same();
    await page.keyboard.press("Escape");
    await expect(details(octave)).toBeHidden();
    await expect(button(octave, "codex")).toBeFocused();
    await same();
  });
  await test.step("they stay inside of a small window", async () => {
    await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(760, 560));
    await show(octave, "gaps");
    const { width, height: view } = await page.evaluate(() => ({ width: (globalThis as any).innerWidth as number, height: (globalThis as any).innerHeight as number }));
    const card = (await details(octave).boundingBox())!;
    expect(card.x).toBeGreaterThanOrEqual(0);
    expect(card.y).toBeGreaterThanOrEqual(0);
    expect(card.x + card.width).toBeLessThanOrEqual(width);
    expect(card.y + card.height).toBeLessThanOrEqual(view);
    await octave.screenshot("usage-small-window");
  });
  await octave.quit();
});

test("a passage comment and its words survive a look at the details", async ({ lab }) => {
  const octave = await openUsage(lab, "comments");
  const { page } = octave;
  const words = article(octave, "continued").getByText("Groups need one type each.");
  // High in the view, so that the note opens below the passage and leaves the line above it free.
  await article(octave, "continued").evaluate((element) => element.scrollIntoView());
  await words.click({ clickCount: 3 });
  await expect(note(octave)).toBeVisible();
  await page.keyboard.type("Which version?");
  await show(octave, "continued");
  await expect(note(octave)).toBeHidden();
  const chips = page.getByRole("list", { name: "Comments in this draft" }).getByRole("listitem");
  await expect(chips).toHaveCount(1);
  const marked = () => page.evaluate(() => [...((globalThis as any).CSS.highlights.get("comment") ?? [])].map(String));
  expect(await marked()).toEqual(["Groups need one type each."]);

  await test.step("a click in the details does not reach the passage behind them", async () => {
    const [card, passage] = [(await details(octave).boundingBox())!, (await words.boundingBox())!];
    // Only a place that both share can go wrong.
    const x = Math.max(card.x, passage.x) + 4;
    const y = Math.min(Math.max(card.y, passage.y) + 4, card.y + card.height - 4);
    await page.mouse.click(x, y);
    await expect(details(octave)).toBeVisible();
    await expect(note(octave)).toBeHidden();
  });
  await octave.screenshot("usage-with-comment");
  await page.keyboard.press("Escape");
  expect(await marked()).toEqual(["Groups need one type each."]);
  await chips.getByRole("button", { name: /^Edit comment/ }).click();
  await expect(note(octave).getByRole("textbox")).toHaveValue("Which version?");
  await octave.quit();
});

test("a reply has details only once it is finished, and the line above it stays where it was", async ({ lab }) => {
  const octave = await lab.open("running");
  const run = octave.page.locator(`article[data-run="${checkoutRun}"]`);
  const open = run.getByRole("button", { name: "Reply details" });
  await octave.deliver(6);
  await expect(octave.permission).toBeVisible();
  await expect(open).toHaveCount(0);
  const before = await run.locator(".byline").boundingBox();
  await octave.permission.getByRole("button", { name: "Allow once" }).click();
  await octave.deliver(3);
  await expect(open).toHaveCount(1);
  expectNear((await run.locator(".byline").first().boundingBox())!.height, before!.height);
  // Invisible until the pointer or the keyboard gets there.
  await octave.message.hover();
  await expect(open).toHaveCSS("opacity", "0");
  await octave.screenshot("usage-at-rest");
  await run.getByTestId("reply-text").last().hover();
  await expect(open).toHaveCSS("opacity", "1");
  await octave.screenshot("usage-hover");
  await open.click();
  await expect(details(octave)).toContainText("A sample reply from a script. No model was used.");
  await octave.quit();
});

test("a lost core gives a message, and a window can only ask for one run", async ({ lab }) => {
  const octave = await openUsage(lab, "bridge");
  const ask = (runId: string) => octave.page.evaluate((id) => (globalThis as unknown as Window).octave.getUsage(id), runId);
  expect(await ask(usageRun("complete"))).toMatchObject({ status: "loaded", usage: { report: "complete", providerQuote: { replyUsd: 0.1893 } } });
  expect(await ask(usageDiscussion)).toEqual({ status: "rejected", reason: "unknown-run" });
  await expect(ask("")).rejects.toThrow("Invalid runId");
  const pid = await octave.app.evaluate(({ app }) => app.getAppMetrics().find(({ name }) => name === "Octave Core")!.pid);
  process.kill(pid, "SIGKILL");
  await expect(octave.page.getByText("Octave stopped working")).toBeVisible();
  await show(octave, "old");
  await expect(details(octave)).toContainText("could not be read");
  await octave.quit();
});

test("details that replace an open note stay in place while another reply grows", async ({ lab }) => {
  const octave = await openUsage(lab, "growing");
  const { page } = octave;
  const latest = page.locator("article").last();
  const toEnd = () => thread(octave).evaluate((element) => Math.round(element.scrollHeight - element.scrollTop - element.clientHeight));
  await octave.message.fill("Write more");
  await octave.message.press("ControlOrMeta+Enter");
  await expect(latest).toContainText("Write more");
  await octave.finishLatest(1);
  await expect(latest).toContainText("Noted.");
  // The position in the thread has fractions of a pixel, and its height does not.
  await expect.poll(toEnd).toBeLessThan(2);
  await article(octave, "old").getByText("From an older Octave.").click({ clickCount: 3 });
  await expect(note(octave)).toBeVisible();
  await page.keyboard.type("Keep this");
  // The keyboard, because the note can lie over the button.
  await button(octave, "old").focus();
  await page.keyboard.press("Enter");
  await expect(details(octave)).toBeVisible();
  await expect(note(octave)).toBeHidden();
  // Otherwise the thread would not follow the new text anyway.
  expect(await toEnd()).toBeLessThan(2);
  const before = { top: await scrollTop(octave), card: (await details(octave).boundingBox())! };
  // Makes the thread higher, the way that a lot of new text does.
  await latest.evaluate((element) => (element.style.minHeight = "900px"));
  await octave.finishLatest(1);
  await expect(latest).toContainText("This reply comes from a script");
  expect(await toEnd()).toBeGreaterThan(100);
  expect(Math.abs((await scrollTop(octave)) - before.top)).toBeLessThanOrEqual(1);
  expect(Math.abs((await details(octave).boundingBox())!.y - before.card.y)).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await octave.finishLatest(2);
  await expect(latest).toContainText("nothing left this computer");
  expect(Math.abs((await scrollTop(octave)) - before.top)).toBeLessThanOrEqual(1);
  await octave.quit();
});

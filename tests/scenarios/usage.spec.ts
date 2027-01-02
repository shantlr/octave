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

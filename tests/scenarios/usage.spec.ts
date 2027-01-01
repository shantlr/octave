import { join } from "node:path";
import type { OctaveBridge } from "@octave/contracts";
import { repositoryRoot } from "../../tools/launch.ts";
import { checkoutRun, expect, test, type Instance, type Lab } from "../support/lab.ts";
import { laterModel, usageDiscussion, usageRun, writeUsageProfile } from "../support/usage.ts";
import { StandInAgents } from "../support/stand-ins.ts";
import { expectNear } from "../support/near.ts";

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

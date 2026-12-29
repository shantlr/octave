import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { studioFolder } from "../support/flow-pages.ts";
import { expect, test as base, type Instance } from "../support/lab.ts";
import { paneSettled } from "../support/right-pane.ts";
import { StandInAgents } from "../support/stand-ins.ts";
import { openCard } from "../support/studio.ts";
import { separatePages, variantPages } from "../support/variant-pages.ts";

/** The real window, core, adapters and storage. Played: the agents below their adapters. */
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

const studio = (octave: Instance) => octave.page.getByRole("complementary", { name: "Design Studio" });
const inStudio = (octave: Instance, name: string | RegExp) => studio(octave).getByRole("button", { name, exact: true });
const card = (octave: Instance, label: string) => studio(octave).getByRole("article", { name: label, exact: true });
const inHistory = (octave: Instance, label: string) => studio(octave).getByRole("article", { name: `${label} in the history`, exact: true });
const tab = (octave: Instance, name: string) => studio(octave).getByRole("navigation", { name: "Design versions" }).getByRole("button", { name, exact: true });
const modal = (octave: Instance, label: string) => octave.page.getByRole("dialog", { name: `Preview of ${label}`, exact: true });
const resize = (octave: Instance, width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setContentSize(size[0]!, size[1]!), [width, height]);
const designs = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace().then((workspace) => workspace.designs));
const asideTitles = async (octave: Instance) => (await designs(octave)).revisions.filter(({ isSetAside }) => isSetAside).map(({ title }) => title);
const opacity = (octave: Instance, label: string) => card(octave, label).locator("iframe").evaluate((frame) => (globalThis as any).getComputedStyle(frame).opacity as string);

function write(octave: Instance, pages: { path: string; html: string; title: string; parent?: string }[]) {
  const folder = studioFolder(join(octave.launch.profile.root, "../.."), basename(octave.launch.profile.root));
  for (const { path, html, ...metadata } of pages) {
    mkdirSync(join(folder, path), { recursive: true });
    writeFileSync(join(folder, path, "index.html"), html);
    writeFileSync(join(folder, path, "design.json"), JSON.stringify(metadata));
  }
}

const openStudio = (octave: Instance) => octave.page.getByRole("group", { name: "Beside the discussion" }).getByRole("button", { name: "Design Studio" }).click();

/** Pages of the sample agent on the canvas. */
async function withPages(octave: Instance, pages: Parameters<typeof write>[1]) {
  await resize(octave, 1600, 900);
  await octave.row("Octave", "Agent diagnostics").click();
  write(octave, pages);
  await octave.message.fill("Three ideas for the welcome screen");
  await octave.message.press("ControlOrMeta+Enter");
  await expect.poll(() => octave.page.evaluate((id) => (globalThis as unknown as Window).octave.getWorkspace().then(({ runs }) => runs.some((run) => run.discussionId === id && run.status === "streaming")), fixtureIds.diagnostics)).toBe(true);
  await octave.finishLatest(4);
  await expect.poll(async () => (await designs(octave)).revisions.length).toBe(pages.length);
  await openStudio(octave);
  await paneSettled(octave.page);
}

/** The camera glides there. */
async function fitAll(octave: Instance) {
  await inStudio(octave, "Fit all").click();
  await expect.poll(() => studio(octave).locator(".canvas-tree").evaluate((tree) => tree.getAnimations().length)).toBe(0);
  await octave.page.waitForTimeout(250);
}

test("set-aside tabs stay struck through in place until brought back", async ({ lab }) => {
  const octave = await lab.open("aside-tabs");
  await withPages(octave, [
    ...separatePages,
    { ...separatePages[0]!, path: "a-wide/v2", parent: "a-wide/v1", title: "Wide second" },
    { ...separatePages[0]!, path: "a-wide/v3", parent: "a-wide/v2", title: "Wide third" },
    { ...separatePages[1]!, path: "d-list/v1", title: "List" },
  ]);
  await fitAll(octave);
  await inStudio(octave, "Set aside B1").click();
  await inStudio(octave, "Set aside C1").click();
  await openCard(octave, "D1");
  const tabs = studio(octave).getByRole("navigation", { name: "Design versions" }).getByRole("button");
  const order = ["A1", "A2", "A3", "B1", "C1", "D1"];
  await expect(tabs).toHaveText(order);
  await expect(tab(octave, "D1")).toHaveAttribute("aria-current", "true");
  const selectedColor = await tab(octave, "D1").evaluate((button) => (globalThis as any).getComputedStyle(button).color as string);
  const b = tab(octave, "B1, set aside");
  const c = tab(octave, "C1, set aside");
  await expect(b).toHaveCSS("text-decoration-line", "line-through");
  await expect(c).toHaveCSS("text-decoration-line", "line-through");
  await octave.screenshot("tabs-d1");

  await b.click();
  await expect(b).toHaveAttribute("aria-current", "true");
  await expect(b).toHaveCSS("text-decoration-line", "line-through");
  await expect(b).toHaveCSS("color", selectedColor);
  await octave.screenshot("tabs-b1");
  await inStudio(octave, "Bring back B1").click();
  await expect(tab(octave, "B1")).toHaveCSS("text-decoration-line", "none");
  await expect(c).toHaveCSS("text-decoration-line", "line-through");
  await expect(tabs).toHaveText(order);
  await octave.screenshot("tabs-restored");
});

test("a person sets variants aside and brings them back from cards, previews and the full preview", async ({ lab }) => {
  const octave = await lab.open("aside");
  await withPages(octave, separatePages);
  await fitAll(octave);
  const before = await card(octave, "A1").boundingBox();
  await octave.screenshot("aside-1-canvas");

  await test.step("one card is dimmed in its place, and the others say nothing about a winner", async () => {
    await inStudio(octave, "Set aside C1").click();
    await expect(card(octave, "C1").getByText("Set aside", { exact: true })).toBeVisible();
    await inStudio(octave, "Bring back C1").press("Enter");
    await expect(inStudio(octave, "Set aside C1")).toBeFocused();
    await inStudio(octave, "Set aside A1").dblclick();
    await expect(inStudio(octave, "Bring back A1")).toBeVisible();
    expect(await asideTitles(octave)).toEqual(["Wide image"]);
    expect(await opacity(octave, "A1")).toBe("0.52");
    expect(await opacity(octave, "B1")).toBe("1");
    expect(await card(octave, "A1").boundingBox()).toEqual(before);
    await expect(inStudio(octave, "Approve A1")).toHaveCount(0);
    await expect(inStudio(octave, "Approve B1")).toBeVisible();
    await expect(studio(octave).getByText("2 in consideration · 1 set aside")).toBeVisible();
    expect((await designs(octave)).approvals).toEqual([]);
    await octave.screenshot("aside-2-card");
  });

  await test.step("a card opens the preview, which has the same action", async () => {
    await card(octave, "A1").getByRole("button", { name: /^Open A1,/ }).click();
    const dialog = modal(octave, "A1");
    await expect(dialog).toContainText("A1 · Set aside");
    await octave.page.waitForTimeout(300);
    await octave.screenshot("aside-3-modal");
    await dialog.getByRole("button", { name: "Bring back A1" }).click();
    await expect(dialog.getByRole("button", { name: "Set aside A1" })).toBeVisible();
    expect(await asideTitles(octave)).toEqual([]);
    await dialog.getByRole("button", { name: "Set aside A1" }).click();
    await expect(dialog.getByRole("button", { name: "Bring back A1" })).toBeVisible();
    await dialog.getByRole("button", { name: "Full preview ↗" }).click();
    await expect(dialog).toHaveCount(0);
  });

  await test.step("the versions keep a muted tab that opens the full preview and restores nothing", async () => {
    await expect(tab(octave, "A1, set aside")).toHaveAttribute("aria-current", "true");
    await octave.screenshot("aside-4-full");
    await tab(octave, "B1").click();
    await expect(inStudio(octave, "Set aside B1")).toBeVisible();
    await octave.page.waitForTimeout(300);
    await octave.screenshot("aside-5-full-active");
    await tab(octave, "A1, set aside").click();
    await expect(octave.page.getByRole("dialog")).toHaveCount(0);
    await expect(octave.page.frameLocator('iframe[title="Preview of A1"]').getByRole("heading")).toHaveText("Out here");
    expect(await asideTitles(octave)).toEqual(["Wide image"]);
  });

  await test.step("it stays like that after a restart, and comes back from the full preview", async () => {
    const again = await (await octave.quit(), lab.open("aside"));
    await resize(again, 1600, 900);
    await again.row("Octave", "Agent diagnostics").click();
    await openStudio(again);
    await expect(inStudio(again, "Bring back A1")).toBeVisible();
    await openCard(again, "A1");
    await inStudio(again, "Bring back A1").click();
    await expect(tab(again, "A1")).toBeVisible();
    await expect(inStudio(again, "Approve A1")).toBeVisible();
    await inStudio(again, "Canvas").click();
    await expect(inStudio(again, "Set aside A1")).toBeVisible();
    expect(await asideTitles(again)).toEqual([]);

    await inStudio(again, "Set aside A1").click();
    await inStudio(again, "Approve B1").click();
    await expect(inStudio(again, "B1 approved, remove from Handoff")).toBeVisible();
    await expect(inStudio(again, "Set aside B1")).toHaveCount(0);
  });
});

test("alternatives of one screen have the action in their history, and a narrow pane in its menu", async ({ lab }) => {
  const octave = await lab.open("aside-history");
  await withPages(octave, variantPages);
  await inStudio(octave, "Show designs of A1").click();
  await fitAll(octave);
  await inHistory(octave, "C1").getByRole("button", { name: "Set aside C1" }).click();
  await card(octave, "A1").getByRole("button", { name: "Set aside A1" }).click();
  await expect(inHistory(octave, "C1").getByText("Set aside", { exact: true })).toBeVisible();
  await expect(inHistory(octave, "A1").getByRole("button", { name: "Bring back A1" })).toBeVisible();
  await inHistory(octave, "A1").getByRole("button", { name: "Bring back A1" }).click();
  await fitAll(octave);
  await octave.screenshot("aside-6-history");
  // Nothing sticks out of its card.
  for (const row of await studio(octave).locator(".card-actions").all()) expect(await row.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);

  await octave.page.evaluate(() => (globalThis as unknown as Window).octave.designs.savePaneWidth(460));
  await octave.page.reload();
  await octave.row("Octave", "Agent diagnostics").click();
  await openStudio(octave);
  await paneSettled(octave.page);
  await inStudio(octave, "Preview").click();
  await tab(octave, "B1").click();
  await expect(inStudio(octave, "Set aside B1")).toHaveCount(0);
  await inStudio(octave, "More actions").click();
  await octave.screenshot("aside-7-menu");
  await inStudio(octave, "Set aside B1").click();
  await expect(inStudio(octave, "Bring back B1")).toBeVisible();
  await octave.screenshot("aside-8-narrow");
  expect((await asideTitles(octave)).toSorted()).toEqual(["Centered", "Split layout"]);
});

test("the agent sets variants aside from the discussion, and respects a restoration until there is new feedback", async ({ lab, agents }) => {
  const octave = await lab.open("aside-agent", { agents: agents.access });
  await resize(octave, 1600, 900);
  await octave.page.evaluate(async ([id, agent]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.refreshCatalog();
    await bridge.saveDraft(id, "");
    await bridge.chooseAgent(id, agent);
  }, [fixtureIds.diagnostics, claudeCode] as const);
  await expect.poll(() => octave.page.evaluate(async () => (await (globalThis as unknown as Window).octave.getWorkspace()).catalog.backends.find(({ id }) => id === "claude-code")?.availability.status), { timeout: 15_000 }).toBe("available");
  await octave.page.reload();
  await octave.row("Octave", "Agent diagnostics").click();

  const answer = async (text: string, reply: string, work: (call: (input: unknown) => Promise<unknown>, prompt: string) => Promise<void>) => {
    await octave.message.fill(text);
    await octave.message.press("ControlOrMeta+Enter");
    const claude = await agents.claude((prompt) => prompt.includes(text));
    const message = await claude.message(1);
    claude.takes(message);
    claude.init();
    await work(async (input) => JSON.stringify(await claude.callTool("octave", "set_aside_mockups", input)), message.text);
    claude.says(reply);
    claude.result([message], 100);
    claude.idle();
    await expect(octave.reply.last()).toHaveText(reply);
  };

  await answer("Three ideas for a start page", "Here are three.", async () => write(octave, separatePages));
  await openStudio(octave);
  await paneSettled(octave.page);
  await answer("Keep B and drop A.", "A is set aside.", async (call, prompt) => {
    expect(prompt).toContain("A1 · ./studio/a-wide/v1");
    expect(await call({ setAside: ["A1"] })).toContain("Set aside now: A1. In consideration: B1, C1.");
    // While the agent still works.
    await expect(inStudio(octave, "Bring back A1")).toBeVisible();
    await inStudio(octave, "Bring back A1").click();
    await expect(inStudio(octave, "Set aside A1")).toBeVisible();
    expect(await call({ setAside: ["A1"] })).toContain("The person brought A1 back");
  });
  await expect(inStudio(octave, "Set aside A1")).toBeVisible();
  expect((await designs(octave)).approvals).toEqual([]);
  await answer("A is out after all, and give B a larger heading.", "Done.", async (call, prompt) => {
    expect(prompt).toContain("brought back by the person");
    expect(await call({ setAside: ["A1", "C1"] })).toContain("Set aside now: C1.");
    expect(await call({ setAside: ["A1"], newFeedback: "A is out after all" })).toContain("Set aside now: A1, C1.");
  });
  await expect(inStudio(octave, "Bring back A1")).toBeVisible();
  await expect(inStudio(octave, "Bring back C1")).toBeVisible();
  await expect(inStudio(octave, "Set aside B1")).toBeVisible();
  await octave.screenshot("aside-9-agent");
});

import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { studioFolder } from "../support/flow-pages.ts";
import { expect, test as base, type Instance } from "../support/lab.ts";
import { openPane, paneSettled } from "../support/right-pane.ts";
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

const openStudio = (octave: Instance) => octave.page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();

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

const strip = (octave: Instance) => studio(octave).getByRole("navigation", { name: "Design versions" });
const places = (octave: Instance) => strip(octave).locator(":scope > button");
const popup = (octave: Instance) => strip(octave).getByRole("group", { name: /set aside$/ });
const setAside = (octave: Instance, titles: string[], isSetAside = true) => octave.page.evaluate(async ([titles, isSetAside]) => {
  const { octave } = globalThis as unknown as Window;
  for (const { id, title } of (await octave.getWorkspace()).designs.revisions) if (titles.includes(title)) await octave.designs.setAside(id, isSetAside);
}, [titles, isSetAside] as const);
/** Names such as "a1", which are their titles as well. The letters have to follow each other. */
const versionPages = (names: string[]) => names.map((name) => {
  const [letter, number] = [name[0]!, Number(name.slice(1))];
  return { path: `${letter}-page/v${number}`, title: name, html: `<!doctype html><title>${name}</title><h1>${name}</h1>`, ...(number > 1 && { parent: `${letter}-page/v${number - 1}` }) };
});
/** Away from the row and from the popup. */
const moveAway = (octave: Instance) => studio(octave).getByRole("heading", { level: 2 }).hover();

const asideNames = ["A1", "A2", "A3", "B1", "C1", "D1", "D2", "E1"];

/** Two runs with an approved, a single set-aside and other versions around them. G1 is open. */
async function withRuns(octave: Instance) {
  await withPages(octave, versionPages(["a1", "a2", "a3", "b1", "c1", "d1", "d2", "e1", "e2", "f1", "g1", "h1", "h2", "h3", "i1"]));
  await setAside(octave, [...asideNames, "F1", "H2", "H3"].map((name) => name.toLowerCase()));
  await fitAll(octave);
  await openCard(octave, "E2");
  await inStudio(octave, "Approve E2").click();
  await tab(octave, "G1").click();
  return { group: tab(octave, "8 set aside, A1 through E1"), second: tab(octave, "2 set aside, H2 through H3") };
}

test("neighboring set-aside versions share one place that the pointer opens", async ({ lab }) => {
  const octave = await lab.open("aside-groups");
  const { keyboard } = octave.page;
  const { group, second } = await withRuns(octave);

  await test.step("the runs are collapsed, and everything else stays in its place", async () => {
    await expect(places(octave)).toHaveText(["•••", "E2", "F1", "G1", "H1", "•••", "I1"]);
    await expect(tab(octave, "E2, approved").locator("svg")).toBeVisible();
    await expect(tab(octave, "F1, set aside")).toHaveCSS("text-decoration-line", "line-through");
    await expect(popup(octave)).toHaveCount(0);
    await moveAway(octave);
    await octave.screenshot("group-1-collapsed");
  });

  await test.step("the pointer opens a group for as long as it stays", async () => {
    await group.hover();
    await expect(popup(octave)).toContainText("8 set aside");
    await expect(popup(octave).getByRole("button")).toHaveText(asideNames);
    for (const item of await popup(octave).getByRole("button").all()) await expect(item).toHaveCSS("text-decoration-line", "line-through");
    await octave.screenshot("group-2-hover");
    await popup(octave).getByRole("button", { name: "C1, set aside" }).hover();
    await octave.page.waitForTimeout(400);
    await expect(popup(octave)).toBeVisible();
    await second.hover();
    await expect(popup(octave).getByRole("button")).toHaveText(["H2", "H3"]);
    await octave.screenshot("group-3-second");
    // The popup lies over the page, so the pointer goes straight from one to the other.
    const page = (await studio(octave).locator(".preview").boundingBox())!;
    await octave.page.mouse.move(page.x + 20, page.y + 100);
    await expect(popup(octave)).toHaveCount(0);
  });

  await test.step("a click keeps it open until a click elsewhere, also one into the page", async () => {
    await group.click();
    await moveAway(octave);
    await octave.page.waitForTimeout(400);
    await expect(popup(octave)).toBeVisible();
    await second.hover();
    await expect(popup(octave).getByRole("button")).toHaveText(asideNames);
    await studio(octave).getByRole("heading", { level: 2 }).click();
    await expect(popup(octave)).toHaveCount(0);
    await group.click();
    await expect(popup(octave)).toBeVisible();
    await group.click();
    await expect(popup(octave)).toHaveCount(0);
    await group.click();
    await expect(popup(octave)).toBeVisible();
    const page = (await studio(octave).locator(".preview").boundingBox())!;
    await octave.page.mouse.click(page.x + 20, page.y + 100);
    await expect(popup(octave)).toHaveCount(0);
    // The page has the keyboard now, and keeps it while the pointer looks into a group.
    await octave.page.frameLocator('iframe[title="Preview of G1"]').getByRole("heading").click();
    await expect.poll(() => octave.page.evaluate(() => (globalThis as any).document.activeElement.tagName as string)).toBe("IFRAME");
    await group.hover();
    await expect(popup(octave)).toBeVisible();
    await keyboard.press("Escape");
    await expect(popup(octave)).toHaveCount(0);
    await expect(openPane(octave.page)).toHaveCount(1);
  });

  await test.step("it fades both ways, and not at all with reduced motion", async () => {
    // Watched inside the page, because it takes less time than a call from here.
    const opacities = () => octave.page.evaluate(async () => {
      const { document, getComputedStyle, requestAnimationFrame } = globalThis as any;
      const button = document.querySelector(".aside-group");
      const element = button.nextElementSibling;
      const seen: number[][] = [];
      for (const _ of ["in", "out"]) {
        button.click();
        const steps: number[] = [];
        for (const start = performance.now(); performance.now() - start < 300; await new Promise(requestAnimationFrame)) if (getComputedStyle(element).display !== "none") steps.push(Number(getComputedStyle(element).opacity));
        seen.push(steps.filter((value) => value > 0 && value < 1));
      }
      return seen;
    });
    await moveAway(octave);
    const [fadeIn, fadeOut] = await opacities();
    expect(fadeIn!.length).toBeGreaterThan(0);
    expect(fadeOut!.length).toBeGreaterThan(0);
    await octave.page.emulateMedia({ reducedMotion: "reduce" });
    expect(await opacities()).toEqual([[], []]);
  });
});

test("a set-aside version leaves its group while it is chosen, also with the keyboard", async ({ lab }) => {
  const octave = await lab.open("aside-chosen");
  const { keyboard } = octave.page;
  const { group } = await withRuns(octave);

  await test.step("the keyboard opens it, goes in, and comes back with Escape", async () => {
    await moveAway(octave);
    await tab(octave, "E2, approved").focus();
    await keyboard.press("Shift+Tab");
    await expect(group).toBeFocused();
    await expect(popup(octave)).toBeVisible();
    await keyboard.press("Escape");
    await expect(popup(octave)).toHaveCount(0);
    await expect(group).toBeFocused();
    await keyboard.press("Enter");
    await expect(popup(octave).getByRole("button", { name: "A1, set aside" })).toBeFocused();
    await keyboard.press("Tab");
    await expect(popup(octave).getByRole("button", { name: "A2, set aside" })).toBeFocused();
    await octave.screenshot("group-4-keyboard");
    await keyboard.press("Escape");
    await expect(popup(octave)).toHaveCount(0);
    await expect(group).toBeFocused();
    await keyboard.press("Tab");
    await expect(tab(octave, "E2, approved")).toBeFocused();
    await keyboard.press("Shift+Tab");
    await expect(popup(octave)).toBeVisible();
    await keyboard.press("ArrowUp");
    await expect(popup(octave).getByRole("button", { name: "A1, set aside" })).toBeFocused();
    await tab(octave, "G1").focus();
    await expect(popup(octave)).toHaveCount(0);
  });

  await test.step("a chosen version stands in its place, and goes back when another one is chosen", async () => {
    await group.click();
    await popup(octave).getByRole("button", { name: "C1, set aside" }).click();
    await expect(popup(octave)).toHaveCount(0);
    await expect(places(octave)).toHaveText(["•••", "C1", "•••", "E2", "F1", "G1", "H1", "•••", "I1"]);
    const chosen = tab(octave, "C1, set aside");
    await expect(chosen).toHaveAttribute("aria-current", "true");
    await expect(chosen).toHaveCSS("text-decoration-line", "line-through");
    await expect(chosen).toBeFocused();
    await moveAway(octave);
    await octave.screenshot("group-5-selected");
    await tab(octave, "3 set aside, D1 through E1").hover();
    await expect(popup(octave).getByRole("button")).toHaveText(["D1", "D2", "E1"]);
    await tab(octave, "4 set aside, A1 through B1").click();
    await popup(octave).getByRole("button", { name: "A2, set aside" }).click();
    await expect(places(octave)).toHaveText(["A1", "A2", "•••", "E2", "F1", "G1", "H1", "•••", "I1"]);
    await tab(octave, "G1").click();
    await expect(places(octave)).toHaveText(["•••", "E2", "F1", "G1", "H1", "•••", "I1"]);
    expect(await asideTitles(octave)).toHaveLength(11);
  });

  await test.step("a group follows what is brought back, also while it is open", async () => {
    await group.click();
    await setAside(octave, ["b1"], false);
    await expect(places(octave)).toHaveText(["•••", "B1", "•••", "E2", "F1", "G1", "H1", "•••", "I1"]);
    await expect(popup(octave).getByRole("button")).toHaveText(["A1", "A2", "A3"]);
    await keyboard.press("Escape");
    await setAside(octave, ["h2"], false);
    await expect(places(octave)).toHaveText(["•••", "B1", "•••", "E2", "F1", "G1", "H1", "H2", "H3", "I1"]);
  });

  await test.step("in the narrowest pane, the popup stays inside the window and points at its group", async () => {
    await setAside(octave, ["b1"]);
    await octave.page.evaluate(() => (globalThis as unknown as Window).octave.designs.savePaneWidth(280));
    await octave.page.reload();
    await octave.row("Octave", "Agent diagnostics").click();
    await openStudio(octave);
    await paneSettled(octave.page);
    await fitAll(octave);
    await openCard(octave, "G1");
    const group = tab(octave, "8 set aside, A1 through E1");
    await group.click();
    await octave.page.waitForTimeout(200);
    const [box, pane, own] = [(await popup(octave).boundingBox())!, (await studio(octave).boundingBox())!, (await group.boundingBox())!];
    expect(box.x).toBeGreaterThanOrEqual(pane.x);
    expect(box.x + box.width).toBeLessThanOrEqual(pane.x + pane.width);
    expect(box.y + box.height).toBeLessThan(own.y);
    await octave.screenshot("group-6-narrow");
  });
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

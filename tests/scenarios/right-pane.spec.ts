import { join } from "node:path";
import type { Locator } from "@playwright/test";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { expect, test as base, type Instance } from "../support/lab.ts";
import { createApp } from "../support/review-demo.ts";
import { openPane, paneSettled } from "../support/right-pane.ts";
import { StandInAgents } from "../support/stand-ins.ts";
import { differences } from "../support/near.ts";

/** Every pane beside a discussion behaves the same. A new one belongs in `panes`. */
const resize = (octave: Instance, width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(size[0]!, size[1]!), [width, height]);
const pane = (octave: Instance) => octave.page.locator(".right-pane > aside");
type Window = { octave: OctaveBridge };

const claudeCode: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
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

/** A discussion in which every pane can open. */
async function prepare(octave: Instance, agents: StandInAgents, repository: string) {
  const { page } = octave;
  await octave.app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
  }, repository);
  await page.evaluate(async ([id, projectId, path, agent]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.refreshCatalog();
    await bridge.saveDraft(id, "");
    await bridge.chooseAgent(id, agent);
    await bridge.review.chooseRepository();
    await bridge.review.saveRepositories(projectId, [path]);
  }, [fixtureIds.diagnostics, fixtureIds.octave, repository, claudeCode] as const);
  await expect.poll(() => page.evaluate(async () => (await (globalThis as unknown as Window).octave.getWorkspace()).catalog.backends.find(({ id }) => id === "claude-code")?.availability.status), { timeout: 15_000 }).toBe("available");
  await page.reload();
  await octave.row("Octave", "Agent diagnostics").click();
  await octave.message.fill("Where is the card?");
  await octave.message.press("ControlOrMeta+Enter");
  const claude = await agents.claude((prompt) => prompt.includes("Where is the card?"));
  const message = await claude.message(1);
  claude.takes(message);
  claude.init();
  claude.says(`See [the card](src/components/ApprovalCard.tsx) from [the bookings](#session-${fixtureIds.bookings}).`);
  claude.result([message], 100);
  claude.idle();
  await expect(octave.reply.last()).toHaveText("See the card from the bookings.");
  const entryId = await page.evaluate(async (id) => (await (globalThis as unknown as Window).octave.getWorkspace()).entries.findLast((entry) => entry.discussionId === id && entry.role === "agent")!.id, fixtureIds.diagnostics);
  await page.evaluate(([discussionId, projectId, entry]) => (globalThis as unknown as Window).octave.ideas.save("idea-card", projectId, "Smaller cards", { discussionId, entryId: entry, quote: "the card", start: null }), [fixtureIds.diagnostics, fixtureIds.octave, entryId] as const);
}

interface Seen { sidebar: number[]; divider: number[]; conversation: number[]; edge: number[]; pane: number[]; scrolled: number[] }

/** Clicks, and follows the layout on every frame until the pane has stopped moving. Only what must not move is checked, so a missed frame does no harm. */
const follow = (button: Locator) => button.evaluate(async (element: any): Promise<Seen> => {
  const { document, performance, requestAnimationFrame } = globalThis as any;
  const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
  const seen: Seen = { sidebar: [], divider: [], conversation: [], edge: [], pane: [], scrolled: [] };
  const look = () => {
    seen.sidebar.push(box(".sidebar").left);
    seen.divider.push(box(".sidebar + .divider").left);
    seen.conversation.push(box(".conversation").left);
    seen.edge.push(box(".conversation").right);
    seen.pane.push(box(".right-pane")?.left ?? -1);
    seen.scrolled.push(Math.max(...["html", "body", "#root", ".app", ".stage"].map((area) => document.querySelector(area).scrollLeft)));
  };
  look();
  element.click();
  const end = performance.now() + 400;
  while (performance.now() < end) {
    await new Promise(requestAnimationFrame);
    look();
  }
  return Object.fromEntries(Object.entries(seen).map(([name, values]) => [name, [...new Set(values)]])) as unknown as Seen;
});

const button = (name: string | RegExp) => ({ page }: Instance) => page.getByRole("button", { name, exact: true });
/** A new pane belongs here. */
const panes: [name: string, open: (octave: Instance) => Locator, close: string][] = [
  ["Knowledge", button("Memory"), "Close Knowledge"],
  ["Brief", button("Brief"), "Close brief"],
  ["Terminal", button("Terminal"), "Hide terminal"],
  ["Design Studio", button("Studio"), "Close Design Studio"],
  ["Linked ideas", button("Linked idea"), "Close linked ideas"],
  ["File preview", ({ reply }) => reply.last().getByRole("button", { name: "the card" }), "Close file preview"],
  ["Session preview", ({ reply }) => reply.last().getByRole("link", { name: "the bookings" }), "Close session preview"],
  ["Project knowledge", ({ page }) => page.locator(".reply-sources button").last(), "Close source details"],
];

test("every pane slides alone, stands beside the discussion or over it, and leaves the message free", async ({ lab, agents }) => {
  const octave = await lab.open("panes", { agents: agents.access, scenario: "project-knowledge" });
  const { page } = octave;
  await prepare(octave, agents, createApp(join(lab.root, "app")));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  for (const [width, height] of [[1728, 900], [1000, 700], [760, 480]] as const) {
    await resize(octave, width, height);
    await expect.poll(() => page.evaluate<number>("innerWidth")).toBe(width);
    const isOver = width <= 1000;
    for (const [name, open, close] of panes) {
      await test.step(`${name} at ${width}`, async () => {
        const opening = await follow(open(octave));
        await expect(pane(octave)).toHaveAccessibleName(name);
        const [side, conversation, composer] = (await Promise.all([pane(octave), page.locator(".conversation"), page.locator(".composer")].map((part) => part.boundingBox()))).map((box) => box!);
        expect.soft(differences(side!.x + side!.width, width)).toEqual([]);
        expect.soft(side!.width).toBeGreaterThan(270);
        expect.soft(side!.x).toBeGreaterThan(opening.divider[0]! + 60);
        if (isOver) {
          expect.soft(side!.y + side!.height).toBeLessThanOrEqual(composer!.y);
          expect.soft(side!.height).toBeGreaterThan(250);
        } else expect.soft(conversation!.x + conversation!.width).toBeLessThanOrEqual(side!.x);
        await octave.screenshot(`pane-${name.toLowerCase().replaceAll(" ", "-")}-${width}`);
        const closing = await follow(page.getByRole("button", { name: close, exact: true }));
        await expect(pane(octave)).toHaveCount(0);
        for (const seen of [opening, closing]) {
          const stays = (places: number[], at: number) => expect.soft(places.filter((place) => Math.abs(place - at) > 1)).toEqual([]);
          stays(seen.scrolled, 0);
          stays(seen.sidebar, 0);
          stays(seen.divider, seen.divider[0]!);
          stays(seen.conversation, seen.divider[0]! + 1);
          if (isOver) stays(seen.edge, width);
        }
      });
    }
  }

  await test.step("one pane takes the place of another without sliding, and is still there after another discussion", async () => {
    await resize(octave, 1340, 840);
    await button("Brief")(octave).click();
    await paneSettled(page);
    const swap = await follow(button("Studio")(octave));
    await expect(pane(octave)).toHaveAccessibleName("Design Studio");
    expect(swap.pane.length).toBeLessThanOrEqual(2);
    await octave.row("OES", "Passenger types").click();
    await expect(pane(octave)).toHaveCount(0);
    const back = await follow(octave.row("Octave", "Agent diagnostics"));
    expect(back.pane.filter((left) => left !== -1)).toHaveLength(1);
  });

  await test.step("closed with the keyboard, the focus goes back to what opened it, beside the discussion and over it", async () => {
    await button("Close Design Studio")(octave).click();
    await expect(pane(octave)).toHaveCount(0);
    const knowledge = button("Memory")(octave);
    for (const [width, position] of [[1340, "static"], [1000, "absolute"]] as const) {
      await resize(octave, width, 700);
      await knowledge.focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => page.evaluate<string>("getComputedStyle(document.querySelector('.right-pane')).position")).toBe(position);
      await button("Close Knowledge")(octave).focus();
      await page.keyboard.press("Escape");
      await expect(pane(octave)).toHaveCount(0);
      await expect(knowledge).toBeFocused();
    }
  });

  await test.step("the divider works over the discussion as well, and someone can write beneath it", async () => {
    await button("Memory")(octave).click();
    await paneSettled(page);
    const before = (await pane(octave).boundingBox())!.width;
    await page.getByRole("separator", { name: "Resize Knowledge" }).press("ArrowLeft");
    await expect.poll(async () => (await pane(octave).boundingBox())!.width).toBeGreaterThan(before + 8);
    await octave.message.click();
    await page.keyboard.type("Still room to write");
    await expect(octave.message).toHaveValue("Still room to write");
    await octave.screenshot("pane-over-writing");
  });
  await octave.quit();
});

test("Escape closes every pane, after whatever is open in front of it", async ({ lab, agents }) => {
  const octave = await lab.open("panes-escape", { agents: agents.access, scenario: "project-knowledge" });
  const { page } = octave;
  await prepare(octave, agents, createApp(join(lab.root, "app")));
  for (const width of [1728, 760]) await test.step(`Escape closes every pane from the message and from the conversation at ${width}`, async () => {
    await resize(octave, width, 700);
    await expect.poll(() => page.evaluate<number>("innerWidth")).toBe(width);
    await octave.message.fill("Not sent yet");
    for (const [name, open] of panes) {
      for (const place of [octave.message, page.getByTestId("thread")]) {
        await open(octave).click();
        await paneSettled(page);
        await expect(pane(octave)).toHaveAccessibleName(name);
        await place.focus();
        if (name === "Design Studio") await octave.screenshot(`escape-before-${width}`);
        await page.keyboard.press("Escape");
        await expect(pane(octave)).toHaveCount(0);
        await expect(place).toBeFocused();
        await expect(octave.message).toHaveValue("Not sent yet");
      }
    }
    await octave.screenshot(`escape-after-${width}`);
    await octave.message.press("Escape");
    await expect(octave.message).toBeFocused();
    await expect(octave.message).toHaveValue("Not sent yet");
    await octave.message.fill("");
  });

  await test.step("a menu and a selection of sessions take the first Escape", async () => {
    await resize(octave, 1340, 840);
    await button("Memory")(octave).click();
    await button("Discussion menu")(octave).click();
    await expect(page.locator(":popover-open")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator(":popover-open")).toHaveCount(0);
    await expect(openPane(page)).toHaveCount(1);
    await octave.row("OES", "Passenger types").click({ modifiers: ["ControlOrMeta"] });
    const selected = page.locator('.sidebar [aria-pressed="true"]');
    await expect(selected).not.toHaveCount(0);
    await octave.message.press("Escape");
    await expect(selected).toHaveCount(0);
    await expect(openPane(page)).toHaveCount(1);
    await octave.message.press("Escape");
    await expect(pane(octave)).toHaveCount(0);
  });
  await octave.quit();
});

test("discussion header keeps actions beside the title as Studio resizes", async ({ lab }) => {
  const octave = await lab.open("header");
  const { page } = octave;
  await resize(octave, 1560, 800);
  const repository = createApp(join(lab.root, "app"));
  await octave.app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
  }, repository);
  await page.evaluate(async ([id, projectId, path]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.review.chooseRepository();
    await bridge.review.saveRepositories(projectId, [path]);
    await bridge.renameDiscussion(id, "Runner recovery");
  }, [fixtureIds.diagnostics, fixtureIds.octave, repository] as const);
  await octave.row("Octave", "Runner recovery").click();
  await octave.message.fill("We could show the cost per project later.");
  await octave.message.press("ControlOrMeta+Enter");
  const header = page.locator(".conversation > header");
  const action = (name: string) => header.getByRole("button", { name, exact: true });
  const title = header.locator("strong");
  const clipped = () => title.evaluate((node) => node.scrollWidth > node.clientWidth);
  await expect(page.locator(".idea-tools").getByRole("button", { name: /Brief|Studio/ })).toHaveCount(0);
  await expect(action("1 suggestion")).toHaveCount(0);
  await expect(header.getByRole("button", { name: /Review|Ideas/ })).toHaveCount(0);
  await page.getByTestId("thread").focus();
  await page.keyboard.press("ControlOrMeta+Shift+d");
  await expect(pane(octave)).toHaveCount(0);
  const mac = process.platform === "darwin";
  await expect(action("Studio").locator("kbd")).toHaveText(mac ? "⇧⌘S" : "Ctrl+Shift+S");
  await expect(action("Studio")).toHaveAttribute("aria-keyshortcuts", mac ? "Meta+Shift+S" : "Control+Shift+S");
  for (const [key, name] of [["b", "Brief"], ["s", "Studio"], ["k", "Memory"]] as const) {
    await octave.message.press(`ControlOrMeta+Shift+${key}`);
    await expect(action(name)).toHaveAttribute("aria-pressed", "true");
    await paneSettled(page);
    await octave.screenshot(`discussion-${key}`);
    await page.keyboard.press(`ControlOrMeta+Shift+${key}`);
    await expect(action(name)).toHaveAttribute("aria-pressed", "false");
    await expect(pane(octave)).toHaveCount(0);
  }
  await action("Studio").click();
  await paneSettled(page);
  const divider = page.getByRole("separator", { name: "Resize Design Studio" });
  const drag = async (width: number) => {
    const box = (await header.boundingBox())!;
    await divider.hover();
    await page.mouse.down();
    await page.mouse.move(box.x + width, box.y + 30);
    await page.mouse.up();
    await expect.poll(async () => Math.abs((await header.boundingBox())!.width - width)).toBeLessThanOrEqual(1);
  };
  await drag(670);
  expect(await clipped()).toBe(false);
  const tooltip = (control: Locator) => control.evaluate((node) => node.ownerDocument.defaultView!.getComputedStyle(node, "::after").content);
  const actions = ["Studio", "Memory", "Terminal", "Brief"];
  await expect(header.locator(".header-action span")).toHaveText(actions);
  for (const name of actions) {
    const control = action(name);
    await expect(control.locator("svg")).toBeVisible();
    await control.hover();
    expect(await tooltip(control)).toBe(JSON.stringify([name, ...await control.locator("kbd").allTextContents()].join(" ")));
  }
  await octave.screenshot("header-tooltip");
  await page.mouse.move(0, 0);
  await octave.screenshot("header-compact");
  await action("Studio").focus();
  for (const name of ["Memory", "Terminal", "Run a command", "Brief"]) {
    await page.keyboard.press("Tab");
    await expect(action(name)).toBeFocused();
  }
  expect(await tooltip(action("Brief"))).toBe(JSON.stringify("Brief " + await action("Brief").locator("kbd").textContent()));
  await drag(910);
  await expect(action("Brief").locator("span")).toBeVisible();
  await button("Discussion menu")(octave).click();
  await button("Rename")(octave).click();
  const rename = page.getByRole("textbox", { name: "Discussion name" });
  await rename.fill("Runner recovery after a long interruption during a scheduled update");
  await rename.press("Enter");
  await expect(title).toHaveText("Runner recovery after a long interruption during a scheduled update");
  const projectName = "A project with a particularly long name";
  await page.evaluate(async ([id, name]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    const project = (await bridge.getWorkspace()).projects.find((item) => item.id === id)!;
    await bridge.updateProject({ ...project, name });
  }, [fixtureIds.octave, projectName] as const);
  await expect(header.locator(".home")).toHaveText(projectName);
  expect(await header.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await drag(320);
  expect(await clipped()).toBe(true);
  expect(await header.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await octave.screenshot("header-narrow");
  await button("Close Design Studio")(octave).click();
  await expect(action("Brief").locator("span")).toBeVisible();
  await expect(header.locator(".header-action span")).toHaveText(actions);
  await expect(pane(octave)).toHaveCount(0);
  await page.mouse.move(0, 0);
  await octave.screenshot("header-wide");
  await octave.quit();
});

test("Discussion uses Ctrl+Shift on Windows and has no key for Handoff", async ({ lab }) => {
  const octave = await lab.open("discussion-keys");
  const { page } = octave;
  await page.addInitScript("Object.defineProperty(navigator, 'platform', { get: () => 'Win32' })");
  await page.reload();
  await octave.row("Octave", "Agent diagnostics").click();
  await expect(button("Brief")(octave).locator("kbd")).toHaveText("Ctrl+Shift+B");
  await expect(button("Brief")(octave)).toHaveAttribute("aria-keyshortcuts", "Control+Shift+B");
  await octave.message.press("Control+Shift+b");
  await expect(pane(octave)).toHaveAccessibleName("Brief");
  const studio = button("Studio")(octave);
  await expect(studio.locator("kbd")).toHaveText("Ctrl+Shift+S");
  await expect(studio).toHaveAttribute("aria-keyshortcuts", "Control+Shift+S");
  await octave.message.press("Control+Shift+s");
  await expect(pane(octave)).toHaveAccessibleName("Design Studio");
  await octave.message.press("Control+Shift+f");
  const talk = button("Conversation")(octave);
  await expect(talk).toHaveAttribute("title", "Back to the conversation (Ctrl+Shift+F)");
  await expect(talk).toHaveAttribute("aria-keyshortcuts", "Control+Shift+F");
  await page.keyboard.press("Control+Shift+f");
  await expect(octave.message).toBeFocused();
  await octave.message.press("Control+Shift+k");
  await expect(pane(octave)).toHaveAccessibleName("Knowledge");
  await expect(button("Brief")(octave)).toHaveAttribute("aria-pressed", "false");
  await octave.message.press("Control+Shift+h");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await octave.message.press("Control+Shift+b");
  const handoff = button("Draft handoff")(octave);
  await expect(handoff).toBeEnabled();
  await octave.app.evaluate(({ app }) => void process.kill(app.getAppMetrics().find(({ name }) => name === "Octave Core")!.pid, "SIGKILL"));
  await expect(handoff).toBeDisabled();
  await page.getByTestId("thread").press("Control+Enter");
  await expect(page.getByRole("dialog", { name: "Handoff" })).toHaveCount(0);
  await octave.quit();
});

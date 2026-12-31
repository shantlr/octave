import { channels, type AgentSelection, type OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import type { Locator } from "@playwright/test";
import { expect, test as base, type Instance } from "../support/lab.ts";
import { choose, chooseModel, field, modelPicker } from "../support/select.ts";
import { StandInAgents } from "../support/stand-ins.ts";
import { expectNear } from "../support/near.ts";

/** The real adapters above played agents, where Claude names its default as the real one does. */
const test = base.extend<{ agents: StandInAgents }>({
  agents: async ({}, use) => {
    const agents = await new StandInAgents().open();
    agents.onAgent = (agent) => {
      if ("defaultModel" in agent) agent.defaultModel = { displayName: "Default (recommended)", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high"] };
    };
    try {
      await use(agents);
    } finally {
      await agents.close();
    }
  },
});

type Window = { octave: OctaveBridge };
const mine = "Model for this discussion";
const claudeDefault: AgentSelection = { backendId: "claude-code", modelId: null, thinkingId: null };
const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const saveDefault = (octave: Instance, agent: AgentSelection | null) => octave.page.evaluate((selection) => (globalThis as unknown as Window).octave.saveDefaultAgent(selection), agent);
const override = async (octave: Instance) => (await workspace(octave)).projects.find(({ id }) => id === fixtureIds.octave)!.agentOverride;
const lines = (octave: Instance, label: string) => modelPicker(octave.page, label).locator(".model");
const form = (octave: Instance) => octave.page.getByRole("form", { name: "Project settings" });

async function start(octave: Instance, globalDefault: AgentSelection | null) {
  await octave.page.evaluate(() => (globalThis as unknown as Window).octave.refreshCatalog());
  await expect.poll(async () => (await workspace(octave)).catalog.backends.filter(({ kind, models }) => kind === "live" && models.length > 0).length, { timeout: 15_000 }).toBe(2);
  await saveDefault(octave, globalDefault);
}

async function openProject(octave: Instance) {
  await octave.page.getByRole("button", { name: "Octave menu" }).click();
  await octave.page.getByRole("button", { name: "Project settings", exact: true }).click();
  await expect(form(octave)).toBeVisible();
}

const resize = async (octave: Instance, width: number, height = 760) => {
  await octave.app.evaluate(({ BrowserWindow }, size) => {
    const window = BrowserWindow.getAllWindows().find((each) => !each.webContents.isOffscreen());
    window!.setMinimumSize(1, 1);
    window!.setSize(size[0]!, size[1]!);
  }, [width, height]);
  await expect.poll(() => octave.page.evaluate(() => (globalThis as unknown as { innerWidth: number }).innerWidth)).toBe(width);
};

/** Each selector stands beside its label and is as wide as the others, and only a name is cut off. */
async function expectRows(octave: Instance) {
  const rows = await form(octave).locator(".field:has(> .select, > .model-control)").evaluateAll((fields) => fields.map((element: any) => {
    const select = element.querySelector(".select");
    const box = select.getBoundingClientRect();
    const label = element.querySelector(":scope > span").getBoundingClientRect();
    const badge = select.querySelector(":scope > .default-badge");
    const inside = badge?.getBoundingClientRect();
    return {
      left: Math.round(box.left), width: Math.round(box.width),
      isBeside: box.left >= label.right && box.top < label.bottom && box.bottom > label.top,
      isWhole: !badge || (badge.scrollWidth <= badge.clientWidth && inside.left > box.left && inside.right < select.querySelector("svg:last-of-type").getBoundingClientRect().left),
    };
  }));
  expect(rows.length).toBeGreaterThanOrEqual(3);
  for (const row of rows) expectNear(row, { ...rows[0]!, isBeside: true, isWhole: true });
  return rows[0]!.width;
}

const expectNoShortcut = async (picker: Locator) => {
  await expect(picker.locator("kbd")).toHaveCount(0);
  await expect(picker).not.toHaveAttribute("aria-keyshortcuts");
  await expect(picker).not.toHaveAttribute("title", /⌘|Ctrl/);
};

test("project settings follow the global default, and keep the selectors beside their labels", async ({ lab, agents }) => {
  const octave = await lab.open("model-project", { agents: agents.access });
  const { page } = octave;
  await start(octave, { ...claudeDefault, thinkingId: "high" });
  await openProject(octave);
  const model = field(page, "Default model");
  const level = field(form(octave), "Thinking level");

  await test.step("one badge says where the model comes from", async () => {
    await expect(form(octave).getByRole("heading", { name: "Model", exact: true })).toBeVisible();
    await expect(model).toHaveText("ClaudeGlobal");
    await expect(model.locator("img.agent-logo")).toHaveCount(1);
    await expect(model.locator(".default-badge")).toHaveText(["Global"]);
    await expect(level).toHaveCount(0);
    await expectNoShortcut(model);
    await octave.screenshot("model-project-global");
    await model.click();
    await expect(lines(octave, "Default model").first()).toHaveText("Global default · Claude · High");
    await expect(lines(octave, "Default model").first()).toBeFocused();
    await expect(lines(octave, "Default model").nth(1)).toHaveText("Ask each time");
    await octave.screenshot("model-project-list");
    await page.keyboard.press("Escape");
    await expect(model).toBeFocused();
  });

  await test.step("a model brings its agent along, and the thinking level where it can", async () => {
    await chooseModel(page, "Default model", "Claude Code default");
    await expect(model).toHaveText("ClaudeDefault");
    await level.click();
    await expect(page.getByRole("listbox", { name: "Thinking level" }).getByRole("option")).toHaveText(["Default", "Low", "Medium", "High"]);
    await page.keyboard.press("Escape");
    await choose(form(octave), "Thinking level", "High");
    await expect.poll(() => override(octave)).toEqual({ selection: { ...claudeDefault, thinkingId: "high" } });
    await octave.screenshot("model-project-own");
    // This one has no such level.
    await chooseModel(page, "Default model", "6 Luna");
    await expect.poll(() => override(octave)).toEqual({ selection: { backendId: "codex", modelId: "gpt-6-luna", thinkingId: null } });
    await expect(level).toHaveText("Default");
    await chooseModel(page, "Default model", "Claude Code default");
    await choose(form(octave), "Thinking level", "Low");
    await chooseModel(page, "Default model", "6 Luna");
    await expect.poll(() => override(octave)).toEqual({ selection: { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" } });
    await expect(level).toHaveText("Low");
  });

  await test.step("asking each time and following again", async () => {
    await chooseModel(page, "Default model", "Ask each time");
    await expect(model).toHaveText("Ask each time");
    await expect(level).toHaveCount(0);
    await expect.poll(() => override(octave)).toEqual({ selection: null });
    await saveDefault(octave, null);
    await chooseModel(page, "Default model", "Global default · Ask each time");
    await expect(model).toHaveText("Ask each timeGlobal");
    await expect(model.locator("img")).toHaveCount(0);
    await expect.poll(() => override(octave)).toBeNull();
    await octave.screenshot("model-project-global-asks");
  });

  await test.step("narrow panes", async () => {
    await saveDefault(octave, { backendId: "claude-code", modelId: "a-model-with-a-very-long-name-that-went-away", thinkingId: null });
    await expect(model).toContainText("no longer offered)Global");
    const widths: number[] = [];
    for (const width of [1280, 760, 560, 480]) {
      await resize(octave, width);
      await model.scrollIntoViewIfNeeded();
      widths.push(await expectRows(octave));
      await octave.screenshot(`model-project-width-${width}`);
    }
    expect(widths[0]).toBe(280);
    expect(widths.at(-1)).toBeLessThan(widths[0]!);
    expect(await model.locator("span").evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    // A level of its own adds a row, which lines up as well.
    await chooseModel(page, "Default model", "Claude Code default");
    await expect(level).toBeVisible();
    await expectRows(octave);
    await octave.screenshot("model-project-narrow-own");
  });
  await octave.quit();
});

test("the composer has one model selector, without shortcuts, and says when a choice was not saved", async ({ lab, agents }) => {
  const octave = await lab.open("model-composer", { agents: agents.access });
  const { page } = octave;
  await start(octave, claudeDefault);
  await page.evaluate((id) => (globalThis as unknown as Window).octave.chooseAgent(id, null), fixtureIds.diagnostics);
  await octave.row("Octave", "Agent diagnostics").click();
  const model = field(page, mine);
  const level = field(page, "Thinking level");
  const list = modelPicker(page, mine);
  const status = page.locator(".composer .actions > [role=status]");
  const own = async () => (await workspace(octave)).discussions.find(({ id }) => id === fixtureIds.diagnostics)!.agent;

  await test.step("it follows the project, and lists every subscription", async () => {
    await expect(model).toHaveText("ClaudeDefault");
    await expect(level).toHaveText("Default");
    await expectNoShortcut(model);
    await expectNoShortcut(level);
    await octave.screenshot("model-composer");
    await model.click();
    await expect(lines(octave, mine).first()).toHaveText("Project default · Claude");
    await expect(list).toContainText("Applies from the next message in this discussion.");
    await expect(list.getByRole("region", { name: "Subscriptions" }).getByRole("heading")).toHaveText(["Claude Code", "Codex"]);
    await list.getByRole("region", { name: "Subscriptions" }).scrollIntoViewIfNeeded();
    await octave.screenshot("model-composer-list");
    await page.keyboard.press("Escape");
    await expect(model).toBeFocused();
  });

  await test.step("the keys of the dialogs do nothing here", async () => {
    await octave.message.press("ControlOrMeta+Shift+m");
    await octave.message.press("ControlOrMeta+Shift+l");
    await expect(page.locator(":popover-open")).toHaveCount(0);
    await expect(octave.message).toBeFocused();
  });

  await test.step("a thinking level makes the choice explicit, and stays with a model that offers it", async () => {
    await choose(page, "Thinking level", "Low");
    await expect.poll(own).toEqual({ ...claudeDefault, thinkingId: "low" });
    await chooseModel(page, mine, "Codex default");
    await expect.poll(own).toEqual({ backendId: "codex", modelId: null, thinkingId: "low" });
    await expect(model).toHaveAttribute("title", /^Model for this discussion: Codex/);
    await octave.screenshot("model-composer-codex");
    await chooseModel(page, mine, "Project default · Claude");
    await expect.poll(own).toBeNull();
  });

  await test.step("a choice that gets lost is said beside the selector, until the next one works", async () => {
    await octave.app.evaluate(({ ipcMain }, channel) => {
      type Handler = (event: unknown, command: { type: string }) => unknown;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers;
      const original = handlers.get(channel)!;
      handlers.set(channel, (event, command) => {
        if (command.type !== "discussion.choose-agent") return original(event, command);
        handlers.set(channel, original);
        throw new Error("Lost");
      });
    }, channels.command);
    await chooseModel(page, mine, "Codex default");
    await expect(status).toHaveText("The choice was not saved. Try again.");
    await expect(model).toHaveText("ClaudeDefault");
    await octave.screenshot("model-composer-not-saved");
    await chooseModel(page, mine, "Codex default");
    await expect(status).toHaveText("");
    await expect.poll(own).toMatchObject({ backendId: "codex" });
  });

  await test.step("a narrow pane", async () => {
    await chooseModel(page, mine, "Claude Code default");
    for (const width of [760, 480]) {
      await resize(octave, width);
      expect(await page.locator(".composer").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      const send = page.getByRole("button", { name: "Send", exact: true });
      const [composer, sending, choosing] = (await Promise.all([page.locator(".composer"), send, model].map((part) => part.boundingBox()))).map((box) => box!);
      // Send stays at the end, and in the smallest window of the app also beside the model.
      expect(composer!.x + composer!.width - sending!.x - sending!.width).toBeLessThan(20);
      if (width === 760) expect(Math.abs(sending!.y + sending!.height / 2 - choosing!.y - choosing!.height / 2)).toBeLessThan(3);
      await model.click();
      await expect(list).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Escape");
      await octave.screenshot(`model-composer-width-${width}`);
    }
  });
  await octave.quit();
});

test("a saved model that went away stays the choice until it is replaced", async ({ lab, agents }) => {
  const octave = await lab.open("model-gone", { agents: agents.access });
  const { page } = octave;
  await start(octave, { backendId: "codex", modelId: "gpt-old", thinkingId: "extreme" });
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  const model = field(settings, "Default model");
  await expect(model).toHaveText("gpt-old (no longer offered)");
  await expect(field(settings, "Thinking level")).toHaveText("extreme (no longer offered)");
  await expectNoShortcut(model);
  await model.click();
  await expect(modelPicker(page, "Default model").getByRole("group", { name: "Current model" })).toContainText("gpt-old (no longer offered)");
  await octave.screenshot("model-settings-gone");
  await page.keyboard.press("Escape");
  await chooseModel(settings, "Default model", "Claude Code default");
  await expect(field(settings, "Thinking level")).toHaveText("Default");
  await octave.screenshot("model-settings");
  expect((await workspace(octave)).defaultAgent).toEqual(claudeDefault);
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog")).toHaveCount(0);

  await test.step("a quick fix and a draft have the same selector", async () => {
    await page.getByRole("button", { name: "Octave menu" }).click();
    await page.getByRole("button", { name: "Quick fix…" }).click();
    const dialog = page.getByRole("dialog", { name: "Quick fix" });
    await expect(field(dialog, "Model")).toHaveText("ClaudeDefault");
    await expectNoShortcut(field(dialog, "Model"));
    await octave.screenshot("model-quick-fix");
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog")).toHaveCount(0);

    await octave.row("Octave", "Agent diagnostics").click();
    await page.getByRole("button", { name: "Discussion menu", exact: true }).click();
    await page.getByRole("button", { name: "Decisions & brief history", exact: true }).click();
    const handoff = page.getByRole("dialog", { name: "Handoff" });
    await chooseModel(handoff, "Model for the draft", "Claude Code default");
    await expect(field(handoff, "Model for the draft")).toHaveText("ClaudeDefault");
    await expect(field(handoff, "Thinking level")).toBeVisible();
    await expectNoShortcut(field(handoff, "Model for the draft"));
    await octave.screenshot("model-draft");
  });
  await octave.quit();
});

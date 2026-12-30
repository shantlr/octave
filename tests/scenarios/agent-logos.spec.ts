import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import type { Locator } from "@playwright/test";
import { createRepository } from "../../packages/core/test/support/repository.ts";
import { join } from "node:path";
import { expect, test as base, type Instance } from "../support/lab.ts";
import { openHandoff } from "../support/handoff.ts";
import { choose, chooseModel, field, modelPicker } from "../support/select.ts";
import { StandInAgents } from "../support/stand-ins.ts";

const defaultName = "Default (recommended)";
const claudeDefault: AgentSelection = { backendId: "claude-code", modelId: "default", thinkingId: null };

/** The real adapters above played agents, where Claude names its default as the real one does. */
const test = base.extend<{ agents: StandInAgents }>({
  agents: async ({}, use) => {
    const agents = await new StandInAgents().open();
    agents.onAgent = (agent) => {
      if ("defaultModel" in agent) agent.defaultModel = { displayName: defaultName, supportsEffort: true, supportedEffortLevels: ["low", "medium", "high"] };
    };
    try {
      await use(agents);
    } finally {
      await agents.close();
    }
  },
});

type Window = { octave: OctaveBridge };
const logo = (picker: Locator) => picker.locator("img.agent-logo");
const badge = (picker: Locator) => picker.locator(".default-badge");

/** The artwork is on screen, right before the name, and the name is not cut off. */
async function expectLogo(picker: Locator, agent: "claude" | "codex", isWhole = true) {
  await expect(logo(picker)).toHaveCount(1);
  // The two drawings have a size of their own, so this tells them apart, also when they are built into the page.
  await expect.poll(() => logo(picker).evaluate((image: any) => image.complete && image.naturalWidth > 0 && decodeURIComponent(image.src).includes("#D97757") ? "claude" : /codex|100 100 411/.test(decodeURIComponent(image.src)) ? "codex" : image.src)).toBe(agent);
  const placed = await picker.evaluate((element: any) => {
    const image = element.querySelector("img").getBoundingClientRect();
    const name = element.querySelector("span");
    const box = name.getBoundingClientRect();
    return { isNext: element.querySelector("img").nextElementSibling === name, size: [image.width, image.height], gap: box.left - image.right, middle: Math.abs(image.top + image.height / 2 - box.top - box.height / 2), cut: name.scrollWidth - name.clientWidth };
  });
  expect(placed).toMatchObject({ isNext: true, size: [15, 15] });
  expect(placed.gap).toBeGreaterThanOrEqual(4);
  expect(placed.gap).toBeLessThanOrEqual(8);
  expect(placed.middle).toBeLessThan(1.5);
  if (isWhole) expect(placed.cut).toBeLessThanOrEqual(0);
}

const settle = (octave: Instance) => octave.page.locator("dialog[open]").evaluate((element: any) => Promise.all(element.getAnimations({ subtree: true }).map((one: any) => one.finished)));

async function open(octave: Instance, selection: AgentSelection) {
  await octave.page.evaluate(async ([id, agent]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.refreshCatalog();
    await bridge.chooseAgent(id, agent);
  }, [fixtureIds.diagnostics, selection] as const);
  await expect.poll(() => octave.page.evaluate(async () => (await (globalThis as unknown as Window).octave.getWorkspace()).catalog.backends.filter(({ kind, models }) => kind === "live" && models.length > 0).length), { timeout: 15_000 }).toBe(2);
}

test("a new discussion shows the logo of the agent, and a short name for Claude's default", async ({ lab, agents }) => {
  test.setTimeout(120_000);
  const octave = await lab.open("logo-new", { agents: agents.access });
  const { page } = octave;
  await open(octave, claudeDefault);
  await page.keyboard.press("ControlOrMeta+,");
  await choose(page, "Default agent", "Claude Code");
  await expectLogo(field(page, "Model"), "claude");
  await expect(field(page, "Model")).toHaveText("ClaudeDefault");
  await octave.screenshot("logo-settings");
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog")).toHaveCount(0);

  await page.keyboard.press("ControlOrMeta+n");
  const model = field(page, "Model");
  const list = modelPicker(page, "Model");
  await settle(octave);

  await test.step("following the project default", async () => {
    await expect(model).toContainText("ClaudeDefault");
    await expectLogo(model, "claude");
    await expect(model).toHaveAttribute("title", /^Model: Claude Code · Default \(recommended\) /);
    await octave.screenshot("logo-new-claude-default");
  });

  await test.step("the list keeps the full name, and choosing it keeps what is sent", async () => {
    await model.click();
    await expect(list.getByRole("button", { name: `Project default · ${defaultName}`, exact: true })).toBeVisible();
    await expect(list.getByRole("button", { name: defaultName, exact: true })).toBeVisible();
    await octave.screenshot("logo-new-list");
    await list.getByRole("button", { name: defaultName, exact: true }).click();
    await expect(badge(model)).toHaveText("Default");
    await model.click();
    await expect(list.getByRole("button", { name: defaultName, exact: true })).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
  });

  await test.step("a named model has no badge, and the menu changes the logo", async () => {
    await chooseModel(page, "Model", "Haiku 5.5");
    await expect(badge(model)).toHaveCount(0);
    await expect(model.locator("span")).toHaveText("Haiku 5.5");
    await settle(octave);
    await expectLogo(model, "claude");
    await octave.screenshot("logo-new-claude-named");
    await chooseModel(page, "Model", "6 Luna");
    await settle(octave);
    await expectLogo(model, "codex");
    await octave.screenshot("logo-new-codex");
  });

  await test.step("the shortcut changes the logo together with the model", async () => {
    await page.evaluate(async () => {
      const { octave: bridge } = globalThis as unknown as Window;
      await bridge.pinModel({ backendId: "claude-code", modelId: "default" }, true);
      await bridge.pinModel({ backendId: "codex", modelId: "gpt-6-luna" }, true);
    });
    await expect(page.locator("dialog .pinned-strip span")).toHaveCount(2);
    for (const agent of ["claude", "codex", "claude"] as const) {
      await page.keyboard.press("ControlOrMeta+Shift+m");
      await expect(badge(model)).toHaveCount(agent === "claude" ? 1 : 0);
      await settle(octave);
      await expectLogo(model, agent);
    }
  });

  await test.step("everything stays usable in narrow windows", async () => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const footer = page.locator("dialog footer");
    for (const width of [1280, 760, 600, 420, 360]) {
      await page.setViewportSize({ width, height: 640 });
      // The widest list of projects leaves the least room.
      if (width > 710) await page.getByRole("separator", { name: "Project sidebar width" }).press("End");
      await expectLogo(model, "claude", width >= 420);
      await octave.screenshot(`logo-new-width-${width}`);
      const boxes = await footer.evaluate((element: any) => {
        const edge = element.getBoundingClientRect();
        return [...element.querySelectorAll(":scope > button")].map((button: any) => { const { left, right, top } = button.getBoundingClientRect(); return { left, right, top, isInside: left >= edge.left && right <= edge.right }; });
      });
      expect(boxes.every(({ isInside }: { isInside: boolean }) => isInside)).toBe(true);
      // The attachment button ends before the picker starts.
      expect(boxes[0]!.right).toBeLessThanOrEqual(boxes[1]!.left);
      const arrow = await model.evaluate((element: any) => element.getBoundingClientRect().right - element.querySelector("svg:last-of-type").getBoundingClientRect().right);
      expect(arrow).toBeGreaterThanOrEqual(0);
      await model.click();
      await expect(list).toBeVisible();
      await page.keyboard.press("Escape");
    }
  });
  await octave.quit();
});

test("the composer, a handoff and an implementation show the logo as well", async ({ lab, agents }) => {
  test.setTimeout(120_000);
  const root = createRepository(join(lab.root, "meadow"), { "README.md": "# Meadow\n" });
  const octave = await lab.open("logo-other", { agents: agents.access });
  const { page } = octave;
  await open(octave, claudeDefault);
  await octave.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, root);
  await octave.row("Octave", "Agent diagnostics").click();
  const composer = page.getByRole("button", { name: "Agent for this discussion" });

  await test.step("the composer", async () => {
    await expect(composer).toHaveText("ClaudeDefault");
    await expectLogo(composer, "claude");
    await composer.click();
    await expectLogo(field(page, "Model"), "claude");
    await octave.screenshot("logo-composer");
    await choose(page, "Agent", "Codex");
    await expectLogo(composer, "codex");
    await choose(page, "Agent", "Claude Code");
    await expect(composer).toHaveText("Claude Code");
    await choose(page, "Model", { value: "default" });
    await page.keyboard.press("Escape");
    await expect(badge(composer)).toBeVisible();
  });

  await test.step("the handoff", async () => {
    await openHandoff(page);
    const model = field(page, "Implementation model");
    await expect(model).toContainText("ClaudeDefault");
    await settle(octave);
    await expectLogo(model, "claude");
    await expect(model.locator("svg")).toHaveCount(1);
    await octave.screenshot("logo-handoff");
    await chooseModel(page, "Implementation model", "6 Luna");
    await settle(octave);
    await expectLogo(model, "codex");
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog")).toHaveCount(0);
  });

  await test.step("the full-width field of an implementation", async () => {
    await page.getByRole("button", { name: "Discussion menu", exact: true }).click();
    await page.getByRole("button", { name: "Decisions & brief history", exact: true }).click();
    await page.getByRole("button", { name: "Edit brief" }).click();
    await page.getByRole("textbox", { name: "Goal" }).fill("The label is easy to read.");
    await page.getByRole("textbox", { name: "Acceptance checks" }).fill("The label has enough contrast");
    await page.getByRole("button", { name: "Approve & implement", exact: true }).click();
    const launch = page.getByRole("dialog", { name: "Implement now" });
    const model = field(launch, "Model");
    await chooseModel(launch, "Model", defaultName);
    await expect(model).toContainText("ClaudeDefault");
    await settle(octave);
    await expectLogo(model, "claude");
    await octave.screenshot("logo-launch");
  });
  await octave.quit();
});

test("an agent without artwork leaves no gap", async ({ lab }) => {
  const octave = await lab.open("logo-none");
  const { page } = octave;
  await octave.row("Octave", "Agent diagnostics").click();
  await expect(logo(page.getByRole("button", { name: "Agent for this discussion" }))).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+n");
  const model = field(page, "Model");
  await settle(octave);
  await expect(logo(model)).toHaveCount(0);
  const gap = await model.evaluate((element: any) => element.querySelector("span").getBoundingClientRect().left - element.getBoundingClientRect().left - parseFloat((globalThis as any).getComputedStyle(element).paddingLeft));
  expect(gap).toBeLessThan(1);
  await octave.screenshot("logo-none");
  await octave.quit();
});

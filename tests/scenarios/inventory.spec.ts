import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { suppliedSkills } from "../../packages/agent-acp/src/instructions.ts";
import { FakeCodex } from "../../packages/agent-acp/test/steering/fake-codex.ts";
import { createRepository } from "../../packages/core/test/support/repository.ts";
import { expect, test as base, type Instance, type Lab } from "../support/lab.ts";
import { choose, field } from "../support/select.ts";
import { StandInAgents } from "../support/stand-ins.ts";

/** The real adapters above played agents. This Codex has a skill, and asks for the tools of Octave like the real one. */
const test = base.extend<{ agents: StandInAgents }>({
  agents: async ({}, use) => {
    const agents = await new StandInAgents().open();
    agents.onAgent = (agent) => {
      if (agent instanceof FakeCodex) Object.assign(agent, { skills: ["tidy-notes"], loadsTools: true });
    };
    try {
      await use(agents);
    } finally {
      await agents.close();
    }
  },
});

type Window = { octave: OctaveBridge };
const claude: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
const codex: AgentSelection = { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" };

const opener = (page: Page) => page.getByRole("button", { name: "Tools & skills", exact: true });
const popover = (page: Page) => page.getByRole("dialog", { name: "Tools & skills" });
const searchField = (page: Page) => popover(page).getByRole("searchbox");
const category = (page: Page, name: "Tools" | "Skills") => popover(page).getByRole("radio", { name: new RegExp(`^${name} · `) });
const list = (page: Page, name: "Tools" | "Skills") => popover(page).getByRole("region", { name, exact: true });
const names = (page: Page, name: "Tools" | "Skills") => list(page, name).locator(".name").allTextContents();

async function open(lab: Lab, agents: StandInAgents, profile: string, agent: AgentSelection, repository?: string) {
  const octave = await lab.open(profile, { agents: agents.access });
  if (repository) await octave.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, repository);
  await octave.page.evaluate(async ([projectId, id, selection, path]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.refreshCatalog();
    await bridge.chooseAgent(id, selection);
    if (path) {
      await bridge.review.chooseRepository();
      await bridge.review.saveRepositories(projectId, [path]);
    }
  }, [fixtureIds.octave, fixtureIds.diagnostics, agent, repository ?? null] as const);
  await expect.poll(() => octave.page.evaluate(async () => (await (globalThis as unknown as Window).octave.getWorkspace()).catalog.backends.filter(({ kind, availability }) => kind === "live" && availability.status === "available").length), { timeout: 15_000 }).toBe(2);
  await octave.row("Octave", "Agent diagnostics").click();
  return octave;
}

async function shoot({ page }: Instance, name: string) {
  // The composer around the popover has styles of its own for a heading and a status. Nothing of the text may be cut off.
  if (await popover(page).isVisible()) {
    const look = await popover(page).evaluate((element: any) => ({
      cut: [...element.querySelectorAll("[role=status], [role=note], .missing, h2")].filter((one: any) => one.scrollWidth > one.clientWidth + 1).map((one: any) => one.textContent),
      heading: element.querySelector("h2").getBoundingClientRect().left - element.getBoundingClientRect().left,
      isOnTop: [...element.children].every((one: any) => one.getBoundingClientRect().top >= element.querySelector("header").getBoundingClientRect().top),
    }));
    expect(look.cut).toEqual([]);
    expect(Math.round(look.heading)).toBe(16);
    expect(look.isOnTop).toBe(true);
  }
  mkdirSync("test-reports/screenshots", { recursive: true });
  await page.screenshot({ path: `test-reports/screenshots/inventory-${name}.png`, animations: "disabled", scale: "css" });
}

/** Sends, and lets the agent answer and end its turn. */
async function converse({ page, message }: Instance, agents: StandInAgents, agent: AgentSelection, text: string) {
  await message.fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  if (agent.backendId === "codex") {
    const played = await agents.codex(text);
    const { turnId } = await played.started(1);
    return () => { played.records(played.starts[0]!); played.says(turnId, "Done."); played.completes(turnId); };
  }
  const played = await agents.claude(text);
  const first = await played.message(1);
  played.takes(first);
  played.init();
  await played.loaded();
  return () => { played.says("Done."); played.result([first], 100); played.idle(); };
}
const idle = (page: Page) => expect(page.getByRole("button", { name: "Stop", exact: true })).toBeHidden();

test("the list of Codex follows its session, and says what Codex keeps to itself", async ({ lab, agents }) => {
  test.setTimeout(90_000);
  const octave = await open(lab, agents, "inventory-codex", codex);
  const { page, message } = octave;
  let end!: () => void;

  await test.step("before the first message nothing passes for an empty list", async () => {
    await message.fill("Which notes are old?");
    await opener(page).click();
    await expect(popover(page).getByRole("status")).toHaveText("Not known yet. Codex starts its session with your next message, and its tools and skills appear here then.");
    await expect(popover(page).getByRole("radio")).toHaveCount(0);
    await expect(popover(page)).toContainText("Codex in “Agent diagnostics”");
    await shoot(octave, "before-first-message");
    const size = await page.evaluate(() => ({ width: (globalThis as any).innerWidth, height: (globalThis as any).innerHeight }));
    await page.setViewportSize({ width: 420, height: 640 });
    await shoot(octave, "before-first-message-narrow");
    await page.setViewportSize(size);
    await page.keyboard.press("Escape");
    await expect(popover(page)).toBeHidden();
    await expect(message).toHaveValue("Which notes are old?");
  });

  await test.step("it appears while the agent still works", async () => {
    end = await converse(octave, agents, codex, "Which notes are old?");
    await message.fill("A thought for later");
    await opener(page).click();
    await expect(category(page, "Tools")).toBeChecked();
    await expect(searchField(page)).toBeFocused();
    await expect(category(page, "Tools")).toHaveAccessibleName(/^Tools · \d+ known$/);
    await expect(list(page, "Tools").getByRole("note")).toHaveText("Codex does not report its built-in tools, so it has more than those listed.");
    expect(await names(page, "Tools")).toContain("search_sessions");
    await shoot(octave, "codex-tools");
    end();
    await idle(page);
    // The end of the reply changes nothing about the open list.
    await expect(category(page, "Tools")).toBeChecked();
  });

  await test.step("the arrow keys switch, and only one list is there for a screen reader", async () => {
    await category(page, "Tools").focus();
    await page.keyboard.press("ArrowRight");
    await expect(category(page, "Skills")).toBeChecked();
    await expect(category(page, "Skills")).toBeFocused();
    await expect(list(page, "Tools")).toHaveCount(0);
    await expect(category(page, "Skills")).toHaveAccessibleName("Skills · 5 known");
    expect(await names(page, "Skills")).toEqual(suppliedSkills.brainstorm.map(({ name }) => name));
    await expect(list(page, "Skills").getByRole("note")).toHaveText("Codex lists more skills as commands, but does not say which of them it can use.");
    // What nobody can confirm is not in the list.
    await expect(popover(page)).not.toContainText("tidy-notes");
    await shoot(octave, "codex-skills");
  });

  await test.step("an item opens to its description", async () => {
    const lead = list(page, "Skills").locator("details").filter({ hasText: "Lead" }).first();
    await lead.locator("summary").click();
    await expect(lead.getByText(suppliedSkills.brainstorm[1]!.description)).toBeVisible();
    await shoot(octave, "expanded");
    await page.keyboard.press("ArrowLeft");
  });

  await test.step("a search covers both, and says that more could exist", async () => {
    await searchField(page).fill("brief");
    const results = popover(page).getByRole("region", { name: "Search results" });
    await expect(results.getByRole("status")).toHaveText(/^\d+ match(es)? among known tools and skills\. The list of tools and skills is incomplete\.$/);
    await expect(results.getByRole("heading", { name: "Skills · Octave" })).toBeVisible();
    await expect(popover(page).getByRole("radiogroup")).toHaveCount(0);
    await shoot(octave, "search");
    await searchField(page).fill("nothing like this");
    await expect(results.getByRole("status")).toHaveText("No matches among known tools and skills. The list of tools and skills is incomplete.");
    await shoot(octave, "search-empty");
    await page.keyboard.press("Escape");
    await expect(searchField(page)).toHaveValue("");
    await expect(popover(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(popover(page)).toBeHidden();
  });

  await test.step("the draft and the agent are as they were", async () => {
    await expect(message).toHaveValue("A thought for later");
    await expect(page.getByRole("button", { name: "Agent for this discussion" })).toContainText("6 Luna");
  });

  await test.step("another agent and another session never show this list", async () => {
    const agent = page.getByRole("button", { name: "Agent for this discussion" });
    await agent.click();
    await choose(page, "Agent", "Claude Code");
    await page.keyboard.press("Escape");
    await opener(page).click();
    await expect(popover(page).getByRole("status")).toContainText("Not known yet. Claude Code starts its session");
    await expect(popover(page).getByRole("radio")).toHaveCount(0);
    await shoot(octave, "after-agent-switch");
    await page.keyboard.press("Escape");
    await agent.click();
    await choose(page, "Agent", "Codex");
    await page.keyboard.press("Escape");
    await opener(page).click();
    await expect(category(page, "Tools")).toBeVisible();
    // With the popover open, another discussion takes the place of this one.
    await page.evaluate(() => { (globalThis as any).seen = []; new (globalThis as any).MutationObserver(() => (globalThis as any).seen.push((globalThis as any).document.querySelector(".inventory:popover-open")?.textContent ?? "")).observe((globalThis as any).document.body, { subtree: true, childList: true, characterData: true }); });
    await octave.row("Octave", "Passenger types").first().click();
    const isOpen = await popover(page).isVisible();
    if (!isOpen) await opener(page).click();
    await expect(popover(page)).toContainText("Passenger types");
    const seen: string[] = await page.evaluate(() => (globalThis as any).seen);
    expect(seen.filter((text) => text.includes("Passenger types") && text.includes("search_sessions"))).toEqual([]);
  });
  await octave.quit();
});

test("the selection slides while the lists crossfade, both for 110 ms, and neither with reduced motion", async ({ lab, agents }) => {
  const octave = await open(lab, agents, "inventory-motion", claude);
  const { page } = octave;
  (await converse(octave, agents, claude, "Hello"))();
  await idle(page);
  await opener(page).click();
  await expect(category(page, "Skills")).toBeVisible();
  const switchTo = (name: "Tools" | "Skills") => popover(page).evaluate(async (element: any, label) => {
    const group = element.querySelector("[role=radiogroup]");
    const place = () => { const { x, y, width, height } = group.getBoundingClientRect(); return [x, y, width, height].join(); };
    const before = place();
    const input = [...group.querySelectorAll("input")].find((one: any) => one.parentElement.textContent.startsWith(label)) as any;
    input.click();
    await new Promise((done) => (globalThis as any).requestAnimationFrame(() => (globalThis as any).requestAnimationFrame(done)));
    const running = element.getAnimations({ subtree: true }) as any[];
    // Halfway, whatever the speed of this computer.
    for (const animation of running) { animation.pause(); animation.currentTime = 55; }
    const styleOf = (one: any, pseudo?: string) => (globalThis as any).getComputedStyle(one, pseudo);
    const [tools, skills] = [...element.querySelectorAll(".page")] as any[];
    const halfway = { shift: new (globalThis as any).DOMMatrix(styleOf(group, "::before").transform).m41, opacity: [tools, skills].map((one) => Number(styleOf(one).opacity)) };
    const seen = running.map((animation) => ({ property: animation.transitionProperty, duration: animation.effect.getTiming().duration, delay: animation.effect.getTiming().delay }));
    for (const animation of running) animation.finish();
    return { seen, halfway, isStill: before === place(), end: new (globalThis as any).DOMMatrix(styleOf(group, "::before").transform).m41 };
  }, name);

  const moved = await switchTo("Skills");
  expect(moved.isStill).toBe(true);
  expect(moved.seen.filter(({ property }: { property: string }) => property === "transform")).toHaveLength(1);
  expect(moved.seen.filter(({ property }: { property: string }) => property === "opacity")).toHaveLength(2);
  expect(moved.seen.every(({ duration, delay }: { duration: number; delay: number }) => duration === 110 && delay === 0)).toBe(true);
  expect(moved.halfway.shift).toBeGreaterThan(0);
  expect(moved.halfway.shift).toBeLessThan(moved.end);
  expect(moved.halfway.opacity).toEqual([0.5, 0.5]);

  await page.emulateMedia({ reducedMotion: "reduce" });
  const jumped = await switchTo("Tools");
  expect(jumped.seen).toEqual([]);
  expect(jumped).toMatchObject({ halfway: { shift: 0, opacity: [1, 0] }, end: 0 });
  await octave.quit();
});

test("Claude Code has only the skills of Octave in a brainstorm, and certainly none in an implementation", async ({ lab, agents }) => {
  test.setTimeout(90_000);
  const root = createRepository(join(lab.root, "meadow"), { "README.md": "# Meadow\n" });
  const octave = await open(lab, agents, "inventory-claude", claude, root);
  const { page } = octave;
  const builtIn = ["Bash", "Edit", "Glob", "Grep", "Read", "WebFetch", "WebSearch", "Write"];

  await test.step("brainstorm", async () => {
    (await converse(octave, agents, claude, "Hello"))();
    await idle(page);
    await opener(page).click();
    await expect(list(page, "Tools").getByRole("note")).toHaveText("Claude Code does not report its tools. These are the ones that Octave set up, so there may be more.");
    await expect(list(page, "Tools").getByRole("region", { name: "Octave", exact: true })).toContainText("search_sessions");
    expect((await list(page, "Tools").getByRole("region", { name: "Built-in" }).locator(".name").allTextContents()).sort()).toEqual(["Agent", ...builtIn]);
    await shoot(octave, "claude-brainstorm-tools");
    await popover(page).getByText(/^Skills · /).click();
    await expect(category(page, "Skills")).toHaveAccessibleName("Skills · 5");
    await expect(list(page, "Skills").getByRole("note")).toHaveCount(0);
    await shoot(octave, "claude-brainstorm-skills");
    await popover(page).getByRole("button", { name: "Close" }).click();
  });

  await test.step("implementation", async () => {
    await page.getByRole("button", { name: "Discussion menu", exact: true }).click();
    await page.getByRole("button", { name: "Quick fix…", exact: true }).click();
    const launch = page.getByRole("dialog", { name: "Quick fix" });
    await launch.getByRole("textbox", { name: "Goal" }).fill("Show the currency");
    await expect(field(page, "Start from")).toContainText("main · ");
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await expect(page.getByRole("button", { name: "Goal", exact: true })).toBeVisible();
    await opener(page).click();
    await expect(category(page, "Skills")).toHaveAccessibleName("Skills · 0", { timeout: 15_000 });
    expect((await list(page, "Tools").getByRole("region", { name: "Built-in" }).locator(".name").allTextContents()).sort()).toEqual(builtIn);
    await popover(page).getByText("Skills · 0").click();
    await expect(list(page, "Skills")).toHaveText("Claude Code has no skills in this session.");
    await shoot(octave, "claude-implementation-skills");
    await page.keyboard.press("Escape");
  });

  await test.step("narrow and low windows", async () => {
    for (const [width, height] of [[1000, 640], [600, 640], [420, 480]] as const) {
      await page.setViewportSize({ width, height });
      await opener(page).click();
      await expect(searchField(page)).toBeVisible();
      const box = (await popover(page).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      await shoot(octave, `width-${width}`);
      await page.keyboard.press("Escape");
    }
  });
});

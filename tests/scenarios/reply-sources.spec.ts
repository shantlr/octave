import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { checkoutRun, expect, test as base, type Instance } from "../support/lab.ts";
import { StandInAgents } from "../support/stand-ins.ts";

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
const scenario = "project-knowledge";
const claudeCode: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
type Window = { octave: OctaveBridge };

const lastRun = (octave: Instance) => octave.page.locator("article[data-run]").last();
const chips = (octave: Instance) => lastRun(octave).locator(".reply-sources");
const chip = (octave: Instance, name: string | RegExp) => chips(octave).getByRole("button", { name });
const pane = (octave: Instance) => octave.page.locator(".source-pane");
const resize = (octave: Instance, width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setContentSize(size[0]!, size[1]!), [width, height]);

async function prepare(octave: Instance) {
  await octave.page.evaluate(async ([id, agent]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.refreshCatalog();
    await bridge.saveDraft(id, "");
    await bridge.chooseAgent(id, agent);
  }, [fixtureIds.diagnostics, claudeCode] as const);
  await expect.poll(() => octave.page.evaluate(async () => (await (globalThis as unknown as Window).octave.getWorkspace()).catalog.backends.find(({ id }) => id === "claude-code")?.availability.status), { timeout: 15_000 }).toBe("available");
  await octave.page.reload();
  await octave.row("Octave", "Agent diagnostics").click();
}

/** Claude Code answers. `work` is what it does before that. */
async function answer(octave: Instance, agents: StandInAgents, text: string, reply: string, work: (claude: Awaited<ReturnType<StandInAgents["claude"]>>, ref: string) => Promise<void> = async () => {}) {
  await octave.message.fill(text);
  await octave.message.press("ControlOrMeta+Enter");
  const claude = await agents.claude((prompt) => prompt.includes(text));
  const message = await claude.message(1);
  claude.takes(message);
  claude.init();
  await work(claude, /m-[0-9a-f]{10}/.exec(message.text)![0]);
  claude.says(reply);
  claude.result([message], 100);
  claude.idle();
  await expect(octave.reply.last()).toHaveText(reply);
}

const rule = "Keep the usage bar visible when space is tight";

/** What Claude Code writes when it follows the Studio skill. */
function drawMockup(octave: Instance) {
  const folder = join(octave.launch.profile.root, "projects", fixtureIds.octave, "discussions", fixtureIds.diagnostics, "workspace", "studio", "usage-bar", "v1");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "index.html"), "<!doctype html><title>Usage bar</title><h1>Usage bar</h1>");
  writeFileSync(join(folder, "design.json"), JSON.stringify({ title: "Usage bar" }));
}

test("chips show the skill and the knowledge around a reply, and each opens only its own details", async ({ lab, agents }) => {
  const octave = await lab.open("sources", { agents: agents.access, scenario });
  await prepare(octave);
  await resize(octave, 1340, 840);
  await answer(octave, agents, `${rule}. Where does History go?`, "Keep the usage bar visible. When someone hovers over it or focuses it with the keyboard, show a tooltip with the exact percentage and reset time.", async (claude, message) => {
    await expect(chips(octave)).toHaveCount(0);
    const report = { message, quote: rule, kind: "preference", status: "settled", reach: "project", topic: "Subscription limits", statement: `${rule}.`, corrects: null, sharedWith: [] };
    expect(await claude.callTool("octave", "report_knowledge", { items: [report] })).toContain("Received.");
    drawMockup(octave);
  });
  const skill = chip(octave, "Skill · Studio");
  const knowledge = chip(octave, /^Knowledge · \d+$/);
  await expect(skill).toBeVisible();
  await expect(knowledge).toBeVisible();
  await expect(chips(octave).getByRole("button")).toHaveCount(2);
  await expect(pane(octave)).toHaveCount(0);
  await octave.screenshot("sources-01-chips");

  await test.step("the skill shows its whole description", async () => {
    await skill.click();
    await expect(pane(octave).getByRole("heading", { level: 2 })).toHaveText("Studio");
    await expect(pane(octave).getByText("Skill · Octave")).toBeVisible();
    await expect(skill).toHaveAttribute("aria-expanded", "true");
    await expect(pane(octave).getByRole("button", { name: "Close source details" })).toBeFocused();
    await expect(pane(octave)).toContainText("Studio creates interactive mockups");
    await expect(pane(octave)).not.toContainText("Sent to the agent");
    await octave.screenshot("sources-02-skill");
  });

  await test.step("the knowledge takes its place, from the top", async () => {
    await resize(octave, 1340, 480);
    const body = pane(octave).locator(".source-body");
    await body.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await expect(pane(octave).getByText("Approving a mockup leaves implementation")).toBeInViewport({ ratio: 1 });
    await knowledge.click();
    await expect(pane(octave)).toHaveCount(1);
    expect(await body.evaluate((element) => element.scrollTop)).toBe(0);
    await resize(octave, 1340, 840);
    await expect(pane(octave).getByRole("heading", { level: 2 })).toHaveText("Project knowledge");
    await expect(pane(octave)).not.toContainText("Studio creates");
    await expect(skill).toHaveAttribute("aria-expanded", "false");
    const sent = pane(octave).getByRole("region", { name: "Sent to the agent" });
    await expect(sent).toContainText("Keep History reachable, below the main navigation.");
    const count = await sent.getByRole("listitem").count();
    await expect(sent.getByRole("heading")).toHaveText(`Sent to the agent · ${count}`);
    await expect(knowledge).toHaveText(`Knowledge · ${count}`);
    const saved = pane(octave).getByRole("region", { name: "Saved from your message" });
    await expect(saved.getByRole("listitem")).toHaveText([`Subscription limits${rule}.`]);
    await octave.screenshot("sources-03-knowledge");
  });

  await test.step("Escape, the button and the chip itself close it, and the focus returns", async () => {
    await octave.page.keyboard.press("Escape");
    await expect(pane(octave)).toHaveCount(0);
    await expect(knowledge).toBeFocused();
    await octave.page.keyboard.press("Enter");
    await pane(octave).getByRole("button", { name: "Close source details" }).click();
    await expect(knowledge).toBeFocused();
    await skill.click();
    await skill.click();
    await expect(pane(octave)).toHaveCount(0);
    await expect(skill).toHaveAttribute("aria-expanded", "false");
    // A second click before it is gone brings it back.
    await skill.evaluate((element: { click(): void }) => {
      element.click();
      setTimeout(() => element.click(), 50);
      setTimeout(() => element.click(), 100);
    });
    await expect(skill).toHaveAttribute("aria-expanded", "true");
    await octave.page.waitForTimeout(400);
    await expect(pane(octave)).toHaveCount(1);
  });

  await test.step("in a small window, the pane lies over the conversation and stays clear of the sidebar", async () => {
    await knowledge.click();
    const divider = octave.page.getByRole("separator", { name: "Resize sidebar" });
    // The widest pane and the widest sidebar.
    await octave.page.getByRole("separator", { name: "Resize source details" }).focus();
    for (let step = 0; step < 20; step += 1) await octave.page.keyboard.press("ArrowLeft");
    await divider.focus();
    for (let step = 0; step < 15; step += 1) await octave.page.keyboard.press("ArrowRight");
    for (const [width, height] of [[1000, 700], [760, 480]] as const) {
      await resize(octave, width, height);
      await expect.poll(async () => (await pane(octave).boundingBox())!.x + (await pane(octave).boundingBox())!.width).toBe(width);
      const [line, conversation, side] = await Promise.all([divider.boundingBox(), octave.page.locator(".conversation").boundingBox(), pane(octave).boundingBox()]);
      expect(line!.x).toBe(420);
      expect(conversation!.x + conversation!.width).toBe(width);
      expect(side!.x).toBeGreaterThan(line!.x);
      expect(side!.width).toBeGreaterThanOrEqual(280);
      expect(await pane(octave).locator(".source-body").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      await octave.screenshot(`sources-04-width-${width}`);
    }
    await resize(octave, 1340, 840);
  });

  await test.step("what is excluded here leaves the chip and the open pane at once", async () => {
    const before = await pane(octave).getByRole("region", { name: "Sent to the agent" }).getByRole("listitem").count();
    await octave.page.evaluate(async (id) => {
      const { memory } = (globalThis as unknown as Window).octave;
      const loaded = await memory.preview(id, "", null);
      if (loaded.status !== "loaded") throw new Error(loaded.reason);
      const { version, used } = loaded.preview;
      const { item } = used.find((entry) => entry.item.text.startsWith("Keep History"))!;
      await memory.edit(id, version, { id: item.id, revision: item.revision }, { action: "exclude" });
    }, fixtureIds.diagnostics);
    await expect(pane(octave)).not.toContainText("Keep History");
    await expect(knowledge).toHaveText(`Knowledge · ${before - 1}`);
  });

  await test.step("the chips are there after a restart", async () => {
    await octave.quit();
    const again = await lab.open("sources", { agents: agents.access, scenario });
    await again.row("Octave", "Agent diagnostics").click();
    await expect(chip(again, "Skill · Studio")).toBeVisible();
    await expect(chip(again, /^Knowledge/)).toBeVisible();
    await again.quit();
  });
});

/** Clicks the chip, and follows the layout on every frame until the pane has stopped moving. */
const followClick = (octave: Instance, chipName: string) => octave.page.evaluate<{ sidebar: number[]; divider: number[]; conversation: number[]; pane: number[]; scrolled: number[] }>(`(async () => {
  const left = (selector) => document.querySelector(selector)?.getBoundingClientRect().left ?? -1;
  const seen = { sidebar: [], divider: [], conversation: [], pane: [], scrolled: [] };
  const look = () => {
    seen.sidebar.push(left(".sidebar"));
    seen.divider.push(left(".sidebar + .divider"));
    seen.conversation.push(left(".conversation"));
    seen.pane.push(left(".source-pane"));
    seen.scrolled.push(Math.max(...[document.documentElement, document.body, document.querySelector("#root"), document.querySelector(".app")].map((element) => element.scrollLeft)));
  };
  look();
  [...document.querySelectorAll(".reply-sources button")].find((button) => button.textContent === ${JSON.stringify(chipName)}).click();
  const end = performance.now() + 450;
  while (performance.now() < end) {
    await new Promise(requestAnimationFrame);
    look();
  }
  return Object.fromEntries(Object.entries(seen).map(([name, values]) => [name, [...new Set(values)]]));
})()`);

test("only the pane moves when a skill opens and closes, at every window width", async ({ lab, agents }) => {
  const octave = await lab.open("steady", { agents: agents.access, scenario });
  await prepare(octave);
  await answer(octave, agents, "Draw the usage bar.", "The mockup is in the Studio.", async () => drawMockup(octave));
  await expect(chip(octave, "Skill · Studio")).toBeVisible();
  await octave.page.emulateMedia({ reducedMotion: "no-preference" });
  for (const width of [1728, 1001, 1000, 760]) {
    await resize(octave, width, 700);
    await expect.poll(() => octave.page.evaluate<number>("innerWidth")).toBe(width);
    for (const action of ["open", "close"]) {
      await test.step(`${action} at ${width}`, async () => {
        const seen = await followClick(octave, "Skill · Studio");
        // It has to be a real transition, or standing still would prove nothing.
        expect(seen.pane.length).toBeGreaterThan(3);
        expect.soft(seen.scrolled).toEqual([0]);
        expect.soft(seen.sidebar).toEqual([0]);
        expect.soft(seen.divider).toHaveLength(1);
        expect.soft(seen.conversation).toEqual([seen.divider[0]! + 1]);
        await expect(pane(octave)).toHaveCount(action === "open" ? 1 : 0);
        if (action === "open") {
          const side = (await pane(octave).boundingBox())!;
          expect(side.x + side.width).toBe(width);
          expect(side.width).toBeGreaterThanOrEqual(280);
          await expect(pane(octave).getByRole("button", { name: "Close source details" })).toBeFocused();
        }
        await octave.screenshot(`sources-05-${action}-${width}`);
      });
    }
  }
  await octave.quit();
});

test("a working reply has no chips yet, and the pane asks no agent and moves only where motion is wanted", async ({ lab }) => {
  const octave = await lab.open("plain", { scenario });
  await octave.row("OES", "Passenger types").click();
  expect(await octave.page.evaluate((id) => (globalThis as unknown as Window).octave.memory.getReplies(id), fixtureIds.checkout)).toHaveLength(1);
  await octave.controlAgent({ type: "deliver", runId: checkoutRun });
  await expect(octave.reply.last()).toContainText("Checkout needs");
  // It still works, so nothing stands beneath it yet.
  await expect(octave.page.locator(".reply-sources")).toHaveCount(0);
  await octave.page.getByRole("button", { name: "Stop", exact: true }).click();
  const saved = octave.page.getByRole("button", { name: "Knowledge · 1 saved" });
  await expect(saved).toBeVisible();
  const before = await octave.controlAgent({ type: "stats" });
  await octave.page.emulateMedia({ reducedMotion: "no-preference" });
  const motion = () => octave.page.evaluate<string>(`(() => {
    const button = document.querySelector(".reply-sources button");
    button.click();
    return new Promise((resolve) => requestAnimationFrame(() => resolve(document.querySelector(".source-pane")?.getAnimations().map(({ animationName }) => animationName).join() ?? "gone")));
  })()`);
  expect(await motion()).toBe("source-enter");
  expect(await motion()).toBe("source-leave");
  await expect(pane(octave)).toHaveCount(0);
  await octave.page.emulateMedia({ reducedMotion: "reduce" });
  expect(await motion()).toBe("");
  await expect(pane(octave)).toContainText("A missing passenger type counts as an adult.");
  await expect(pane(octave)).not.toContainText("Sent to the agent");
  await octave.page.keyboard.press("Escape");
  await expect(pane(octave)).toHaveCount(0);
  expect(await octave.controlAgent({ type: "stats" })).toEqual(before);
  await octave.quit();
});

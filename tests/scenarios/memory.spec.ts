import { join } from "node:path";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { repositoryRoot } from "../../tools/launch.ts";
import { expect, test as base, type Instance } from "../support/lab.ts";
import { StandInAgents } from "../support/stand-ins.ts";

/** The real window, core and adapters. Played: the agents below their adapters, and the storage of knowledge where sample knowledge is needed. */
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
const memoryStandIn = join(repositoryRoot, "tests/support/memory-stand-in.ts");
const claudeCode: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
const codexAgent: AgentSelection = { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" };
type Window = { octave: OctaveBridge };

const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const button = (octave: Instance, name: string | RegExp) => octave.page.getByRole("button", { name, exact: true });
const pane = (octave: Instance) => octave.page.getByRole("complementary", { name: "Knowledge" });
const entry = (octave: Instance, text: string | RegExp) => pane(octave).getByRole("listitem", { name: text });
const act = async (octave: Instance, text: string | RegExp, action: string | RegExp) => {
  await entry(octave, text).getByRole("button", { name: /^Actions for/ }).click();
  await octave.page.getByRole("button", { name: action }).filter({ visible: true }).click();
};
const resize = (octave: Instance, width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size[0]!, size[1]!), [width, height]);
const chooseAgent = (octave: Instance, agent: AgentSelection) => octave.page.evaluate(([id, choice]) => (globalThis as unknown as Window).octave.chooseAgent(id, choice), [fixtureIds.diagnostics, agent] as const);

/** The other discussion, with Claude Code chosen and nothing in its draft. */
async function prepare(octave: Instance) {
  await octave.page.evaluate(async (diagnostics) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.refreshCatalog();
    await bridge.saveDraft(diagnostics, "");
  }, fixtureIds.diagnostics);
  await chooseAgent(octave, claudeCode);
  await expect.poll(async () => (await workspace(octave)).catalog.backends.filter(({ kind }) => kind === "live").map(({ availability }) => availability.status), { timeout: 15_000 }).toEqual(["available", "available"]);
  await octave.page.reload();
  await octave.row("Octave", "Agent diagnostics").click();
}

async function send(octave: Instance, text: string) {
  await octave.message.fill(text);
  await octave.message.press("ControlOrMeta+Enter");
}

/** Claude Code reads the message and answers. Returns what it really got. */
async function throughClaude(octave: Instance, agents: StandInAgents, text: string, reply: string) {
  await send(octave, text);
  const claude = await agents.claude(text);
  const message = await claude.message(1);
  claude.takes(message);
  claude.init();
  claude.says(reply);
  claude.result([message], 100);
  claude.idle();
  await expect(octave.reply.last()).toHaveText(reply);
  await expect(octave.page.getByRole("button", { name: "Stop", exact: true })).toBeHidden();
  return { claude, prompt: message.text };
}

test("the pane shows what the agent gets, and a correction, an exclusion and a switch hold in the real payload", async ({ lab, agents }) => {
  const octave = await lab.open("recall", { agents: agents.access, memoryStandIn });
  await prepare(octave);
  await button(octave, "Knowledge").click();
  await octave.message.fill("Redesign the sidebar with History");

  let shown = "";
  await test.step("the preview has what applies, and what was dropped stands apart", async () => {
    await expect(entry(octave, /^Keep History reachable/)).toContainText("Goes with your message");
    await expect(entry(octave, /^Sort discussions/)).toHaveCount(0);
    await pane(octave).getByText(/^Exact text/).click();
    shown = await pane(octave).locator("pre").innerText();
    await octave.screenshot("memory-01-next");
    await button(octave, "Related history").click();
    await expect(entry(octave, /^Sort discussions/)).toContainText("Only proposed");
    await expect(entry(octave, /^Show a panel/)).toContainText("Dropped");
    await octave.screenshot("memory-02-related");
    await button(octave, "For the next reply").click();
    await expect(pane(octave)).not.toContainText(/PRIVATE|eginald/);
    await expect(entry(octave, /^A booking without/).getByRole("button", { name: "Source" })).toHaveCount(0);
  });

  await test.step("the first message carries exactly that", async () => {
    const { prompt } = await throughClaude(octave, agents, "Redesign the sidebar with History", "Here is a plan");
    expect(prompt).toBe(`${shown}\n\nThe person now writes:\n\nRedesign the sidebar with History`);
    expect(prompt).not.toMatch(/PRIVATE|eginald|by activity|Needs you|project-/);
    await expect(entry(octave, /^Keep History reachable/)).toContainText("The agent has it");
  });

  await test.step("a correction says where it holds, saves with the usual keys and sends no message", async () => {
    await act(octave, /^Keep History reachable/, "Correct for Octave…");
    const field = pane(octave).getByRole("textbox", { name: "Correction" });
    await expect(field).toBeFocused();
    await expect(pane(octave)).toContainText("Changes it for every discussion of Octave.");
    await field.fill("History is less prominent, and never gone.");
    await octave.screenshot("memory-03-correct");
    await field.press("ControlOrMeta+Enter");
    await expect(pane(octave).getByRole("status")).toContainText("Corrected for Octave.");
    await expect(entry(octave, /^History is less prominent/)).toContainText("Changed, goes with your message");
    expect((await workspace(octave)).runs.filter(({ discussionId }) => discussionId === fixtureIds.diagnostics)).toHaveLength(1);
    const { claude, prompt } = await throughClaude(octave, agents, "Go on", "Continuing");
    expect(claude.resumed).toBeDefined();
    expect(prompt).toContain("never gone");
    expect(prompt).not.toMatch(/below the main navigation|stable order/);
  });

  await test.step("an exclusion can be taken back, and otherwise starts the agent fresh", async () => {
    await act(octave, /^Discussions keep/, "Exclude here");
    await expect(pane(octave).getByRole("status")).toContainText("Excluded in this discussion.");
    await expect(pane(octave)).toContainText("starts it fresh");
    await pane(octave).getByRole("status").getByRole("button", { name: "Undo" }).click();
    await expect(pane(octave)).not.toContainText("starts it fresh");
    await act(octave, /^Discussions keep/, "Exclude here");
    await expect(pane(octave).getByRole("region", { name: "Excluded here" })).toContainText("Discussions keep a stable order.");
    await octave.screenshot("memory-04-excluded");
    const { claude, prompt } = await throughClaude(octave, agents, "Third step", "Fresh");
    expect(claude.resumed).toBeUndefined();
    expect(prompt).toContain("never gone");
    expect(prompt).not.toMatch(/stable order|Here is a plan/);
    expect(prompt).toContain("Redesign the sidebar with History");
  });

  await test.step("another agent gets the same knowledge once", async () => {
    await chooseAgent(octave, codexAgent);
    await send(octave, "What about colors?");
    const codex = await agents.codex("What about colors?");
    const { text, turnId } = await codex.started(1);
    expect(text.split("never gone")).toHaveLength(2);
    expect(text).not.toContain("stable order");
    codex.says(turnId, "Blue");
    codex.completes(turnId);
    await expect(octave.reply.last()).toHaveText("Blue");
  });

  await test.step("what earlier messages brought can be looked at", async () => {
    const earlier = pane(octave).getByRole("region", { name: "Sent earlier" });
    await earlier.getByText("Redesign the sidebar with History").click();
    await expect(earlier).toContainText("Changed since. This is how it reads now.");
    await expect(earlier).toContainText("One more was taken back since.");
    await expect(earlier).not.toContainText("stable order");
    await earlier.scrollIntoViewIfNeeded();
    await octave.screenshot("memory-05-earlier");
    // The list is sorted again when the reply is complete, which closes an open menu.
    await expect(entry(octave, /^History is less prominent/).first()).toContainText("The agent has it");
    // The same entry is on screen twice, and only the one that was asked for opens.
    await expect(entry(octave, /^History is less prominent/)).toHaveCount(2);
    await entry(octave, /^History is less prominent/).first().getByRole("button", { name: /^Actions for/ }).click();
    await octave.page.getByRole("button", { name: "Correct for Octave…" }).filter({ visible: true }).click();
    await expect(pane(octave).getByRole("textbox", { name: "Correction" })).toHaveCount(1);
    await expect(entry(octave, /^History is less prominent/).first().getByRole("textbox")).toBeFocused();
    await octave.page.keyboard.press("Escape");
  });
  await octave.quit();
});

test("looking at knowledge uses no agent, in any project, and a source leads to its message", async ({ lab }) => {
  const octave = await lab.open("free", { memoryStandIn });
  const before = await octave.controlAgent({ type: "stats" });
  const runs = (await workspace(octave)).runs.length;
  await button(octave, "Knowledge").click();
  await expect(entry(octave, /^A missing passenger type/)).toBeVisible();
  await expect(pane(octave)).toContainText("The agent is working.");
  await entry(octave, /^A missing passenger type/).getByRole("button", { name: "Source" }).click();
  await expect(pane(octave).locator("blockquote")).toHaveText("Some fares depend on the passenger type.");
  await button(octave, "Go to the message").click();
  await expect.poll(() => octave.page.evaluate(() => [...((globalThis as unknown as { CSS: { highlights: Map<string, Set<unknown>> } }).CSS.highlights.get("source") ?? [])].map(String))).toEqual(["Some fares depend on the passenger type."]);

  await octave.row("Octave", "Agent diagnostics").click();
  await expect(pane(octave)).toHaveCount(0);
  await button(octave, "Knowledge").click();
  await expect(entry(octave, /^Keep History/)).toBeVisible();
  await expect(entry(octave, /^A missing passenger type/)).toHaveCount(0);
  await octave.message.fill("What about blocked agents?");
  await expect(entry(octave, /^Nobody sees which/)).toContainText("Goes with your message");
  await button(octave, "Related history").click();
  await button(octave, "For the next reply").click();

  expect(await octave.controlAgent({ type: "stats" })).toEqual(before);
  expect((await workspace(octave)).runs).toHaveLength(runs);
  await octave.quit();
});

test("a small window and long text leave the composer free", async ({ lab }) => {
  const octave = await lab.open("small", { memoryStandIn });
  await octave.row("Octave", "Agent diagnostics").click();
  await button(octave, "Knowledge").click();
  await act(octave, /^Keep History/, "Correct for Octave…");
  await pane(octave).getByRole("textbox", { name: "Correction" }).fill(`https://example.com/${"x".repeat(300)} ${"Long words. ".repeat(40)}`);
  await pane(octave).getByRole("button", { name: /^Save/ }).click();
  await expect(pane(octave).getByRole("status")).toContainText("Corrected");
  await expect(entry(octave, /^https:/)).toBeVisible();
  const undo = pane(octave).getByRole("status").getByRole("button", { name: "Undo" });
  await expect(undo).toBeVisible();
  await octave.page.evaluate(async (id) => {
    const { memory } = (globalThis as unknown as Window).octave;
    const loaded = await memory.preview(id, "", null);
    if (loaded.status !== "loaded") throw new Error(loaded.reason);
    const { version, used } = loaded.preview;
    const { item } = used.find((entry) => entry.item.text.startsWith("https:"))!;
    await memory.edit(id, version, { id: item.id, revision: item.revision }, { action: "correct", text: `${item.text} Newer.` });
  }, fixtureIds.diagnostics);
  await expect(entry(octave, /Newer\.$/)).toBeVisible();
  // It would take back the newer change, and not the one that it stands beside.
  await expect(undo).toHaveCount(0);
  await expect(entry(octave, /^Keep History/)).toHaveCount(0);
  for (const [width, height] of [[1340, 840], [1000, 700], [760, 480]] as const) {
    await resize(octave, width, height);
    await expect(octave.message).toBeVisible();
    const [composer, side] = await Promise.all([octave.page.locator(".composer").boundingBox(), pane(octave).boundingBox()]);
    expect(composer!.x + composer!.width, `at ${width}`).toBeLessThanOrEqual(side!.x);
    expect(side!.x + side!.width).toBeLessThanOrEqual(width);
    expect(await pane(octave).evaluate((element) => [...element.querySelectorAll(".knowledge-body, .knowledge-entry")].every((box) => box.scrollWidth <= box.clientWidth + 1))).toBe(true);
    expect(await octave.page.locator("main > header").evaluate((header) => header.scrollWidth <= header.clientWidth)).toBe(true);
    await octave.screenshot(`memory-06-width-${width}`);
  }
  await octave.message.fill("Still here");
  await octave.message.press("ControlOrMeta+Enter");
  await expect(octave.page.locator(".bubble").last()).toHaveText("Still here");
  await octave.quit();
});

test("the storage of Octave: a decision is knowledge at once, and a correction changes both", async ({ lab }) => {
  const octave = await lab.open("real");
  await octave.row("Octave", "Agent diagnostics").click();
  await button(octave, "Knowledge").click();
  await octave.page.evaluate((discussionId) => (globalThis as unknown as Window).octave.saveDecision({ id: "own", discussionId, sourceEntryId: null, text: "Exports are plain text", rationale: "", status: "active" }), fixtureIds.diagnostics);
  await expect(entry(octave, /^Exports are plain text/)).toBeVisible();
  await act(octave, /^Exports are plain text/, /^Correct for/);
  await pane(octave).getByRole("textbox", { name: "Correction" }).fill("Exports are Markdown");
  await octave.page.keyboard.press("ControlOrMeta+Enter");
  await expect(entry(octave, /^Exports are Markdown/)).toBeVisible();
  expect((await workspace(octave)).decisions.find(({ id }) => id === "own")).toMatchObject({ text: "Exports are Markdown", status: "active" });
  await act(octave, /^Exports are Markdown/, /^Undo last change/);
  await expect(entry(octave, /^Exports are plain text/)).toBeVisible();
  await octave.quit();
});

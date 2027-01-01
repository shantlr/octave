import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Locator } from "@playwright/test";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { expect, test as base, type Instance } from "../support/lab.ts";
import { choose } from "../support/select.ts";
import { StandInAgents, withoutContext } from "../support/stand-ins.ts";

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
const codexAgent: AgentSelection = { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" };
type Window = { octave: OctaveBridge };

const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const button = (octave: Instance, name: string | RegExp) => octave.page.getByRole("button", { name, exact: true });
const pane = (octave: Instance) => octave.page.getByRole("complementary", { name: "Knowledge" });
const entry = (octave: Instance, text: string | RegExp) => pane(octave).getByRole("listitem", { name: text });
const part = (octave: Instance, name: string) => pane(octave).getByRole("region", { name, exact: true });
/** The rules are folded away, because every session has them. */
const openRules = (octave: Instance) => part(octave, "Rules").getByRole("button", { name: /^Rules/ }).click();
const act = async (octave: Instance, text: string | RegExp, action: string | RegExp) => {
  await entry(octave, text).getByRole("button", { name: /^Actions for/ }).click();
  await octave.page.getByRole("button", { name: action }).filter({ visible: true }).click();
};
const resize = (octave: Instance, width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(size[0]!, size[1]!), [width, height]);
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
  const octave = await lab.open("recall", { agents: agents.access, scenario });
  await prepare(octave);
  await button(octave, "Memory").click();
  await octave.message.fill("Redesign the sidebar with History and the order of the bookings API");

  let shown = { before: "", after: "" };
  await test.step("the preview has what applies, and what was dropped stands apart", async () => {
    await expect(part(octave, "From this discussion")).toContainText("Keep History reachable");
    await expect(part(octave, "From this discussion")).not.toContainText("already sent");
    await expect(part(octave, "Bookings API")).toContainText("Sent because your message names this topic.");
    await expect(entry(octave, /^Sort discussions/)).toHaveCount(0);
    await pane(octave).getByText(/^Exact text/).click();
    const text = async (name: string) => (await pane(octave).getByLabel(name).textContent())!;
    shown = { before: await text("Before your message"), after: await text("After your message") };
    await octave.screenshot("memory-01-next");
    await button(octave, "Not sent").click();
    await expect(entry(octave, /^Sort discussions/)).toContainText("Only an idea so far");
    await expect(entry(octave, /^Show a panel/)).toContainText("Dropped");
    await octave.screenshot("memory-02-related");
    await button(octave, "For the next reply").click();
    await expect(pane(octave)).not.toContainText(/PRIVATE|eginald/);
    await expect(entry(octave, /^A booking without/).getByRole("button", { name: "Show your words" })).toHaveCount(0);
  });

  await test.step("the first message carries exactly that", async () => {
    const { prompt } = await throughClaude(octave, agents, "Redesign the sidebar with History and the order of the bookings API", "Here is a plan");
    expect(withoutContext(prompt)).toBe(`${shown.before}Redesign the sidebar with History and the order of the bookings API${shown.after}`);
    expect(prompt).not.toMatch(/PRIVATE|eginald|by activity|Needs you|project-/);
    await expect(part(octave, "From this discussion")).toContainText("already sent");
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
    await expect(entry(octave, /^History is less prominent/)).toContainText("Changed, sent again");
    expect((await workspace(octave)).runs.filter(({ discussionId }) => discussionId === fixtureIds.diagnostics)).toHaveLength(1);
    const { claude, prompt } = await throughClaude(octave, agents, "Go on", "Continuing");
    expect(claude.resumed).toBeDefined();
    expect(prompt).toContain("never gone");
    expect(prompt).not.toMatch(/below the main navigation|stable order/);
  });

  await test.step("an exclusion can be taken back, and otherwise starts the agent fresh", async () => {
    await act(octave, /^Discussions keep/, "Leave out here");
    await expect(pane(octave).getByRole("status")).toContainText("Left out of this discussion.");
    await expect(pane(octave)).toContainText("starts it fresh");
    await pane(octave).getByRole("status").getByRole("button", { name: "Undo" }).click();
    await expect(pane(octave)).not.toContainText("starts it fresh");
    await act(octave, /^Discussions keep/, "Leave out here");
    await button(octave, "Not sent").click();
    await expect(part(octave, "Left out here")).toContainText("Discussions keep a stable order.");
    await octave.screenshot("memory-04-excluded");
    await button(octave, "For the next reply").click();
    const { claude, prompt } = await throughClaude(octave, agents, "Third step", "Fresh");
    expect(claude.resumed).toBeUndefined();
    expect(prompt).toContain("never gone");
    expect(prompt).not.toMatch(/stable order|Here is a plan/);
    expect(prompt).toContain("Redesign the sidebar with History and the order of the bookings API");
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
    await earlier.getByText("Redesign the sidebar with History and the order of the bookings API").click();
    await expect(earlier).toContainText("Changed since. This is how it reads now.");
    await expect(earlier).toContainText("One more was taken back since.");
    await expect(earlier).not.toContainText("stable order");
    await earlier.scrollIntoViewIfNeeded();
    await octave.screenshot("memory-05-earlier");
    // A change elsewhere reads it again, and must not close it.
    await octave.page.evaluate(async (id) => {
      const { memory } = (globalThis as unknown as Window).octave;
      const loaded = await memory.preview(id, "", null);
      if (loaded.status !== "loaded") throw new Error(loaded.reason);
      const { version, excluded } = loaded.preview;
      await memory.edit(id, version, { id: excluded[0]!.id, revision: excluded[0]!.revision }, { action: "include" });
    }, fixtureIds.diagnostics);
    await expect(entry(octave, /^Discussions keep/).first()).toBeVisible();
    await expect(earlier).toContainText("Changed since. This is how it reads now.");
    // The list is sorted again when the reply is complete, which closes an open menu.
    // The same entry is on screen twice, and only the one that was asked for opens.
    await expect(entry(octave, /^History is less prominent/)).toHaveCount(2);
    await entry(octave, /^History is less prominent/).first().getByRole("button", { name: /^Actions for/ }).click();
    await octave.page.getByRole("button", { name: "Correct for Octave…" }).filter({ visible: true }).click();
    await expect(pane(octave).getByRole("textbox", { name: "Correction" })).toHaveCount(1);
    await expect(entry(octave, /^History is less prominent/).first().getByRole("textbox")).toBeFocused();
    await octave.page.keyboard.press("Escape");
    await expect(pane(octave).getByRole("textbox", { name: "Correction" })).toHaveCount(0);
    await expect(octave.page.locator(".right-pane:not([data-leaving])")).toHaveCount(1);
  });
  await octave.quit();
});

test("looking at knowledge uses no agent, in any project, and a source leads to its message", async ({ lab }) => {
  const octave = await lab.open("free", { scenario });
  const before = await octave.controlAgent({ type: "stats" });
  const runs = (await workspace(octave)).runs.length;
  await button(octave, "Memory").click();
  await octave.message.fill("Which passenger type is missing?");
  await expect(entry(octave, /^A missing passenger type/)).toBeVisible();
  await expect(pane(octave)).toContainText("The agent is working.");
  await act(octave, /^A missing passenger type/, "Show your words");
  await expect(pane(octave).locator("blockquote")).toHaveText("Some fares depend on the passenger type.");
  await button(octave, "Go to the message").click();
  await expect.poll(() => octave.page.evaluate(() => [...((globalThis as unknown as { CSS: { highlights: Map<string, Set<unknown>> } }).CSS.highlights.get("source") ?? [])].map(String))).toEqual(["Some fares depend on the passenger type."]);

  await octave.row("Octave", "Agent diagnostics").click();
  await expect(pane(octave)).toHaveCount(0);
  await button(octave, "Memory").click();
  // Nothing is written yet, and what was said here goes along anyway.
  await openRules(octave);
  await expect(entry(octave, /^Cmd\+Enter submits/)).toContainText("All projects");
  await expect(entry(octave, /^Keep History/)).toBeVisible();
  await expect(pane(octave)).toContainText("Your message names no other topic");
  await octave.message.fill("Which passenger types are there?");
  await expect(pane(octave)).toContainText("Your message names no other topic");
  await expect(entry(octave, /^A missing passenger type/)).toHaveCount(0);
  await octave.message.fill("Show the bookings API");
  await expect(part(octave, "Bookings API")).toContainText("1 of 1 in full");
  await expect(entry(octave, /^Nobody sees which/)).toContainText(/Open problem.*may be solved by now/);
  await button(octave, "Not sent").click();
  await button(octave, "For the next reply").click();

  expect(await octave.controlAgent({ type: "stats" })).toEqual(before);
  expect((await workspace(octave)).runs).toHaveLength(runs);
  await octave.quit();
});

test("a small window and long text leave the composer free", async ({ lab }) => {
  const octave = await lab.open("small", { scenario });
  await octave.row("Octave", "Agent diagnostics").click();
  await button(octave, "Memory").click();
  await octave.message.fill("History as an example, with long words");
  await act(octave, /^Keep History/, "Correct for Octave…");
  await pane(octave).getByRole("textbox", { name: "Correction" }).fill(`https://example.com/${"x".repeat(300)} ${"Long words. ".repeat(40)}`);
  await pane(octave).getByRole("button", { name: /^Save/ }).click();
  await expect(pane(octave).getByRole("status")).toContainText("Corrected");
  await expect(entry(octave, /^https:/)).toBeVisible();
  const undo = pane(octave).getByRole("status").getByRole("button", { name: "Undo" });
  await expect(undo).toBeVisible();
  await octave.page.evaluate(async (id) => {
    const { memory } = (globalThis as unknown as Window).octave;
    const loaded = await memory.preview(id, "History as an example, with long words", null);
    if (loaded.status !== "loaded") throw new Error(loaded.reason);
    const { version, used } = loaded.preview;
    const { item } = used.find((entry) => entry.item.text.startsWith("https:"))!;
    await memory.edit(id, version, { id: item.id, revision: item.revision }, { action: "correct", text: `${item.text} Newer.` });
  }, fixtureIds.diagnostics);
  await expect(entry(octave, /Newer\.$/)).toBeVisible();
  // It would take back the newer change, and not the one that it stands beside.
  await expect(undo).toHaveCount(0);
  await expect(entry(octave, /^Keep History/)).toHaveCount(0);
  await expect(entry(octave, /^https:/)).toBeVisible();
  for (const [width, height] of [[1340, 840], [1000, 700], [760, 480]] as const) {
    await resize(octave, width, height);
    await expect(octave.message).toBeVisible();
    const [composer, side] = await Promise.all([octave.page.locator(".composer").boundingBox(), pane(octave).boundingBox()]);
    // Beside the message field, or above it.
    expect(composer!.x + composer!.width <= side!.x || side!.y + side!.height <= composer!.y, `at ${width}`).toBe(true);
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

test("a decision is knowledge at once, and a correction changes both", async ({ lab }) => {
  const octave = await lab.open("real");
  await octave.row("Octave", "Agent diagnostics").click();
  await button(octave, "Memory").click();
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

test("a solved problem leaves the open ones, and a choice that nobody can follow is not settled", async ({ lab, agents }) => {
  const octave = await lab.open("solved", { agents: agents.access });
  await prepare(octave);
  await button(octave, "Memory").click();
  let turns = 0;
  const say = async (text: string, item: Record<string, unknown>) => {
    await send(octave, text);
    const claude = await agents.claude((prompt) => prompt.includes(text));
    const message = await claude.message(1);
    claude.takes(message);
    claude.init();
    const ref = [...message.text.matchAll(/m-[0-9a-f]{10}/g)].at(-1)![0];
    const result = await claude.callTool("octave", "report_knowledge", { items: [{ message: ref, quote: text, status: "settled", reach: "project", corrects: null, sharedWith: [], ...item }] });
    claude.says(`Noted ${++turns}`);
    claude.result([message], 100);
    claude.idle();
    await expect(octave.reply.last()).toHaveText(`Noted ${turns}`);
    return result;
  };
  const problem = "The export takes minutes";
  await say(problem, { kind: "problem", topic: "Export", statement: problem });
  await octave.message.fill("How is the export?");
  await expect(entry(octave, /^The export takes minutes/)).toContainText("Open problem");
  await octave.screenshot("memory-11-open-problem");
  await say("The slow export is fixed now", { kind: "problem", status: "solved", topic: "Export", statement: "The export is fast", corrects: problem });
  expect(await say("Use the first mockup for the export", { kind: "decision", topic: "Export", statement: "Use the first mockup for the export" })).toContain("not settled");
  await octave.message.fill("How is the export?");
  await button(octave, "Not sent").click();
  await expect(entry(octave, /^The export takes minutes/)).toContainText("Solved");
  await expect(entry(octave, /^The export takes minutes/)).not.toContainText("Open problem");
  await expect(entry(octave, /^Use the first mockup/)).toContainText("Not settled");
  await octave.screenshot("memory-12-solved");
  await button(octave, "For the next reply").click();
  await expect(entry(octave, /^Use the first mockup/)).toHaveCount(0);
  await octave.quit();
});

const settingsPage = async (octave: Instance) => {
  await octave.page.keyboard.press("ControlOrMeta+,");
  const dialog = octave.page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Memory" }).click();
  return dialog;
};
const remember = (dialog: Locator) => dialog.getByRole("checkbox", { name: /^Remember what I settle/ });
const chooseAllowance = (octave: Instance, tokens: number) => choose(octave.page, "Background requests", { value: String(tokens) });
const saved = async (octave: Instance) => (await workspace(octave)).memorySettings;

test("agents report without any choice, the preview shows that too, and what is chosen stays after a restart", async ({ lab, agents }) => {
  // No test says anything about the memory at the start, as in the installed app.
  let octave = await lab.open("settings", { agents: agents.access });
  expect(await saved(octave)).toEqual({ isCapturing: true, backgroundTokens: 0 });
  await prepare(octave);
  await button(octave, "Memory").click();
  const rule = "The header is always green";
  await octave.message.fill(rule);
  await pane(octave).getByText(/^Exact text/).click();
  const after = pane(octave).getByLabel("After your message");
  await expect(after).toContainText("report_knowledge");
  const shown = await after.textContent();
  await octave.screenshot("memory-07-exact-text");

  await test.step("the message goes out as the preview said, and what the agent reports is there for other discussions", async () => {
    await send(octave, rule);
    const claude = await agents.claude((text) => withoutContext(text).startsWith(rule));
    const message = await claude.message(1);
    expect(withoutContext(message.text)).toBe(`${rule}${shown}`);
    claude.takes(message);
    claude.init();
    const report = { message: /m-[0-9a-f]{10}/.exec(message.text)![0], quote: rule, kind: "decision", status: "settled", reach: "project", topic: "Header", statement: rule, corrects: null, sharedWith: [] };
    expect(await claude.callTool("octave", "report_knowledge", { items: [report] })).toContain("Received.");
    claude.says("Green it is");
    claude.result([message], 100);
    claude.idle();
    await expect(octave.reply.last()).toHaveText("Green it is");
    await octave.message.fill("Is the header done?");
    await expect(entry(octave, /^The header is always green/)).toBeVisible();
    const another = await octave.page.evaluate(async (projectId) => {
      const { octave: bridge } = globalThis as unknown as Window;
      await bridge.createDiscussion("another", projectId);
      return bridge.memory.preview("another", "Which color has the header?", null);
    }, fixtureIds.octave);
    expect(another).toMatchObject({ status: "loaded", preview: { used: [{ item: { text: rule } }] } });
  });

  await test.step("the numbers of the reply are there, and nothing was asked in the background", async () => {
    const dialog = await settingsPage(octave);
    await expect(remember(dialog)).toBeChecked();
    await expect(dialog).toContainText("1 report in 1 reply, 1 saved");
    await expect(dialog).toContainText("0 requests");
    await chooseAllowance(octave, 100_000);
    await expect(dialog).toContainText("0 of 100,000 tokens");
    await octave.screenshot("memory-08-settings");
    await remember(dialog).click();
    await expect(remember(dialog)).not.toBeChecked();
    await expect(dialog.getByRole("combobox", { name: "Background requests" })).toBeDisabled();
    await octave.page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  await test.step("while it is off, nothing is asked of the agent, and what is known still goes along", async () => {
    await octave.row("Octave", "Agent diagnostics").click();
    await octave.message.fill("And the footer");
    await octave.message.fill("Is the header done?");
    await expect(entry(octave, /^The header is always green/)).toBeVisible();
    await expect(after).toHaveCount(0);
    await send(octave, "And the footer");
    const sent = () => agents.claudes.flatMap(({ received }) => received.map(({ text }) => text)).filter((text) => text.includes("And the footer"));
    await expect.poll(sent).toHaveLength(1);
    expect(sent()[0]).toMatch(/And the footer$/);
  });
  await octave.quit();

  octave = await lab.open("settings", { agents: agents.access });
  expect(await saved(octave)).toEqual({ isCapturing: false, backgroundTokens: 100_000 });
  await expect(remember(await settingsPage(octave))).not.toBeChecked();
  await octave.quit();
});

test("the page shows what background requests used, and says so when nobody knows", async ({ lab }) => {
  let octave = await lab.open("numbers");
  await octave.quit();
  const { root } = octave.launch.profile;
  const database = new DatabaseSync(join(root, "data", "octave.db"));
  const add = database.prepare("INSERT INTO memory_jobs (id, discussion_id, status, agent, watermark, submission_ids, token_limit, started_at, usage, outcomes) VALUES (?, ?, ?, ?, 0, '[]', 60000, ?, ?, ?)");
  const usage = (totalTokens: number) => JSON.stringify({ inputTokens: null, outputTokens: null, reasoningTokens: null, cachedTokens: null, cacheWriteTokens: null, totalTokens, costUsd: null });
  const hour = 3_600_000;
  add.run("old", fixtureIds.diagnostics, "completed", JSON.stringify(claudeCode), Date.now() - 30 * hour, usage(5000), "[]");
  add.run("done", fixtureIds.diagnostics, "completed", JSON.stringify(claudeCode), Date.now() - 2 * hour, usage(21_345), `["saved","saved","stale"]`);
  add.run("silent", fixtureIds.checkout, "failed", JSON.stringify(claudeCode), Date.now() - hour, null, null);
  database.close();

  octave = await lab.open("numbers");
  const dialog = await settingsPage(octave);
  await chooseAllowance(octave, 200_000);
  // A request that never said what it used counts with its whole limit, and one from yesterday does not count.
  await expect(dialog).toContainText("81,345 of 200,000 tokens");
  await expect(dialog).toContainText("2 requests");
  const rows = dialog.getByRole("list", { name: "Latest background requests" }).getByRole("listitem");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("Use unknown, counted as 60,000 tokens");
  await expect(rows.nth(1)).toContainText("Completed, 2 saved");
  await expect(rows.nth(1)).toContainText("21,345 tokens");
  await octave.screenshot("memory-09-numbers");
  await rows.last().scrollIntoViewIfNeeded();
  await octave.screenshot("memory-10-requests");
  expect(await dialog.locator(".settings-page").evaluate((page) => page.scrollWidth <= page.clientWidth)).toBe(true);
  await octave.quit();
});

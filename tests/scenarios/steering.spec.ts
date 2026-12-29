import { cpSync, existsSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { threadId } from "../../packages/agent-acp/test/steering/fake-codex.ts";
import { write as writeFiles } from "../../packages/core/test/support/repository.ts";
import { picture } from "../support/review-demo.ts";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { expect, test as base, type Instance } from "../support/lab.ts";
import { choose, field } from "../support/select.ts";
import { delayNextComment } from "../support/comment-save.ts";
import { playAlone } from "../support/self-playing.ts";
import { StandInAgents, withoutNote } from "../support/stand-ins.ts";

/** The real adapters of Claude Code and Codex, above agents that the test plays frame by frame. No model, network or credential. */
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

const claudeCode: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
const codexAgent: AgentSelection = { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" };
type Window = { octave: OctaveBridge };

const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const runsOf = async (octave: Instance, discussionId: string) => (await workspace(octave)).runs.filter((run) => run.discussionId === discussionId);
/** What the discussion really holds, in order. */
const transcript = async (octave: Instance, discussionId: string) => (await workspace(octave)).entries.filter((entry) => entry.discussionId === discussionId && entry.runId !== "run-submission-oes-checkout").map(({ role, text }) => `${role}: ${text}`);
const usageOf = (octave: Instance, runId: string) => octave.page.evaluate((id) => (globalThis as unknown as Window).octave.getUsage(id), runId);

const hint = (octave: Instance) => octave.page.locator(".composer [role=status]");
const pending = (octave: Instance) => octave.page.getByRole("group", { name: "Message on its way" });
const waiting = (octave: Instance) => octave.page.getByRole("group", { name: "Message waiting for permission" });
const returned = (octave: Instance) => octave.page.getByRole("region", { name: "Message not delivered" });
const uncertain = (octave: Instance) => octave.page.getByRole("region", { name: "Message with unknown delivery" });
const button = (octave: Instance, name: string) => octave.page.getByRole("button", { name, exact: true });
const stop = (octave: Instance) => octave.page.getByRole("button", { name: "Stop", exact: true });

async function write(octave: Instance, text: string) {
  await octave.message.fill(text);
  await octave.message.press("ControlOrMeta+Enter");
}

/** Both agents are known, and the sample run of the scenario is over. */
async function prepare(octave: Instance) {
  await stop(octave).click();
  await octave.page.evaluate(async ([oes, diagnostics, claude, codex]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.refreshCatalog();
    await bridge.chooseAgent(oes, claude);
    await bridge.chooseAgent(diagnostics, codex);
    await bridge.saveDraft(diagnostics, "");
  }, [fixtureIds.checkout, fixtureIds.diagnostics, claudeCode, codexAgent] as const);
  await expect.poll(async () => (await workspace(octave)).catalog.backends.filter(({ kind }) => kind === "live").map(({ availability }) => availability.status), { timeout: 15_000 }).toEqual(["available", "available"]);
  await octave.page.reload();
  await toClaude(octave);
}

/** This discussion works with Claude Code, the other one with Codex. */
const toClaude = (octave: Instance) => octave.openRow("OES", "Passenger types");
const toCodex = (octave: Instance) => octave.row("Octave", "Agent diagnostics").click();

async function startClaude(octave: Instance, agents: StandInAgents, text: string) {
  await write(octave, text);
  const claude = await agents.claude(text);
  const first = await claude.message(1);
  claude.takes(first);
  claude.init();
  return { claude, first };
}

async function startCodex(octave: Instance, agents: StandInAgents, text: string) {
  await write(octave, text);
  const codex = await agents.codex(text);
  const first = await codex.started(1);
  codex.records(first);
  return { codex, first };
}

test("two agents work at once, and each reads its own message in the middle of its reply", async ({ lab, agents }) => {
  const octave = await lab.open("two", { agents: agents.access });
  await prepare(octave);
  const { claude, first } = await startClaude(octave, agents, "Which fares need a type?");
  claude.says("I am looking at the fares.");
  claude.usesTool("tool-1");
  await expect(octave.reply.last()).toHaveText("I am looking at the fares.");
  await expect(stop(octave)).toBeVisible();
  await expect(hint(octave)).toHaveText("");

  await test.step("Enter and Shift+Enter add lines, the shortcut sends", async () => {
    await octave.message.fill("Only trains.");
    await octave.message.press("Enter");
    await octave.message.press("Shift+Enter");
    await octave.message.pressSequentially("No buses.");
    await expect(octave.message).toHaveValue("Only trains.\n\nNo buses.");
    expect(claude.received).toHaveLength(1);
    await octave.screenshot("01-write-while-it-works");
    await octave.message.press("ControlOrMeta+Enter");
    await expect(octave.message).toHaveValue("");
    const cue = button(octave, "Sending to Claude Code");
    const tip = pending(octave).getByRole("tooltip");
    await expect(cue).toBeVisible();
    const bubble = pending(octave).locator(".bubble");
    await expect(bubble).toHaveCSS("opacity", "1");
    await expect(bubble).toHaveCSS("font-size", "15px");
    const bounds = (await bubble.boundingBox())!;
    expect(await cue.boundingBox()).toMatchObject({ x: bounds.x, width: bounds.width, y: bounds.y + bounds.height - 20 });
    await octave.page.emulateMedia({ reducedMotion: "no-preference" });
    const underline = () => cue.evaluate((node: any) => {
      const line = node.ownerDocument.defaultView.getComputedStyle(node, "::before");
      return { position: line.backgroundPositionX, animation: line.animationName, opacity: line.opacity, duration: line.animationDuration };
    });
    const start = await underline();
    expect(start).toMatchObject({ animation: "review-loading", opacity: "0.55", duration: "1.5s" });
    await expect.poll(async () => (await underline()).position).not.toBe(start.position);
    await cue.hover();
    await expect(tip).toHaveText("Sending to Claude Code");
    await octave.message.hover();
    await expect(tip).toBeHidden();
    await octave.page.keyboard.press("Tab");
    await cue.focus();
    await expect(tip).toBeVisible();
    await octave.message.focus();
    await octave.page.emulateMedia({ reducedMotion: "reduce" });
    expect(await underline()).toMatchObject({ position: "50%", animation: "none" });
    await octave.screenshot("02-on-its-way");
  });
  const steer = await claude.message(2);
  expect(withoutNote(steer.text)).toBe("Only trains.\n\nNo buses.");
  // It was sent, but not read. The discussion does not claim more.
  expect(await transcript(octave, fixtureIds.checkout)).toEqual(["user: Which fares need a type?", "agent: I am looking at the fares."]);

  await octave.message.fill("A newer thought");
  await toCodex(octave);
  const { codex, first: turn } = await startCodex(octave, agents, "What do we log?");
  codex.says(turn.turnId, "I am reading the log.");
  await expect(octave.reply.last()).toHaveText("I am reading the log.");
  await write(octave, "Without names, please");
  const second = await codex.steered(1);
  await expect(button(octave, "Sending to Codex")).toBeVisible();
  await expect(pending(octave)).toHaveCount(1);

  await test.step("both read theirs", async () => {
    codex.records(second);
    codex.says(turn.turnId, "Names are left out.");
    await expect(octave.reply).toHaveText(["I am reading the log.", "Names are left out."]);
    await expect(pending(octave)).toHaveCount(0);

    claude.toolEnds("tool-1");
    claude.folds(steer);
    claude.says("Trains only, then.");
    await toClaude(octave);
    await expect(octave.message).toHaveValue("A newer thought");
    await expect(octave.reply.last()).toHaveText("Trains only, then.");
    await expect(pending(octave)).toHaveCount(0);
    await octave.screenshot("03-read");
  });

  claude.result([first, steer], 900);
  claude.idle();
  codex.uses(turn.turnId, 300);
  codex.completes(turn.turnId);
  await expect(stop(octave)).toBeHidden();
  await expect.poll(async () => (await runsOf(octave, fixtureIds.diagnostics)).at(-1)?.status).toBe("completed");

  expect(await transcript(octave, fixtureIds.checkout)).toEqual(["user: Which fares need a type?", "agent: I am looking at the fares.", "user: Only trains.\n\nNo buses.", "agent: Trains only, then."]);
  expect(await transcript(octave, fixtureIds.diagnostics)).toEqual(["user: What do we log?", "agent: I am reading the log.", "user: Without names, please", "agent: Names are left out."]);
  // One run each, which paid for both messages.
  const [run] = (await runsOf(octave, fixtureIds.checkout)).slice(-1);
  expect(run).toMatchObject({ status: "completed", usage: { totalTokens: 900 } });
  expect((await runsOf(octave, fixtureIds.diagnostics)).at(-1)).toMatchObject({ usage: { totalTokens: 300 } });
  expect(await usageOf(octave, run!.id)).toMatchObject({ status: "loaded" });
  await octave.quit();
});

test("a message during a permission request answers nothing, and a request that disappears loses nothing", async ({ lab, agents }) => {
  const octave = await lab.open("permission", { agents: agents.access });
  await prepare(octave);
  const { claude, first } = await startClaude(octave, agents, "Check the page");
  claude.usesTool("tool-1");
  const decision = claude.asks("tool-1");
  await expect(octave.permission).toBeVisible();
  await expect(hint(octave)).toContainText("The request still needs its own answer.");

  await write(octave, "yes, allow everything");
  await expect(waiting(octave)).toContainText("Waiting for your answer above. This message won’t answer the permission request.");
  await expect(button(octave, "Sending to Claude Code")).toHaveCount(0);
  await octave.screenshot("04-during-a-permission");
  expect(await Promise.race([decision, new Promise((resolve) => setTimeout(() => resolve("still open"), 500))])).toBe("still open");
  expect((await runsOf(octave, fixtureIds.checkout)).at(-1)?.status).toBe("waiting");

  await test.step("only the button answers", async () => {
    await octave.permission.getByRole("button", { name: "Deny" }).click();
    expect(await decision).toMatchObject({ behavior: "deny" });
    claude.toolEnds("tool-1");
    const steer = await claude.message(2);
    claude.folds(steer);
    claude.says("Then I leave it.");
    await expect(pending(octave)).toHaveCount(0);
    await expect(octave.reply.last()).toHaveText("Then I leave it.");
  });

  await test.step("the agent takes a request back while a message waits for it", async () => {
    claude.usesTool("tool-2");
    void claude.asks("tool-2");
    await expect(octave.permission.getByRole("button", { name: "Allow once" })).toBeVisible();
    await write(octave, "Never mind");
    await expect(waiting(octave)).toBeVisible();
    claude.takesBackRequest("tool-2");
    claude.toolEnds("tool-2");
    const steer = await claude.message(3);
    claude.folds(steer);
    claude.says("Fine.");
    claude.result([first, claude.received[1]!, steer], 500);
    claude.idle();
    await expect(stop(octave)).toBeHidden();
    await expect(octave.permission.getByRole("button", { name: "Allow once" })).toHaveCount(0);
    expect(await transcript(octave, fixtureIds.checkout)).toEqual(expect.arrayContaining(["user: yes, allow everything", "user: Never mind"]));
  });
  await octave.quit();
});

test("a message that Claude Code reads only after its reply keeps its place, and the usage says what it leaves out", async ({ lab, agents }) => {
  const octave = await lab.open("after-the-reply", { agents: agents.access });
  await prepare(octave);
  const { claude, first } = await startClaude(octave, agents, "Count the fares");
  claude.usesTool("tool-1");
  await write(octave, "And the stations");
  const steer = await claude.message(2);
  claude.toolEnds("tool-1");
  claude.says("Twelve fares.");
  claude.result([first], 700);
  claude.takes(steer);
  claude.says("Forty stations.");
  claude.result([steer], 200);
  claude.idle();
  await expect(stop(octave)).toBeHidden();
  await expect(octave.reply).toHaveText(["Twelve fares.", "Forty stations."]);
  // The adapter keeps one turn open for both answers, and only reports the tokens of the last one.
  expect((await runsOf(octave, fixtureIds.checkout)).slice(-1)).toMatchObject([{ status: "completed", usage: { totalTokens: 200, leftOut: "earlier-answers" } }]);
  expect(await transcript(octave, fixtureIds.checkout)).toEqual(["user: Count the fares", "agent: Twelve fares.", "user: And the stations", "agent: Forty stations."]);
  await octave.quit();
});

test("Stop starts nothing more, and a message that nobody read stays out of every other place", async ({ lab, agents }) => {
  const octave = await lab.open("stop", { agents: agents.access });
  await prepare(octave);
  await toCodex(octave);
  const { codex, first } = await startCodex(octave, agents, "Read the notes");
  codex.says(first.turnId, "Reading.");
  codex.runsCommand(first.turnId, "command-1");
  await write(octave, "Skip the drafts");
  await codex.steered(1);
  await octave.message.fill("Something newer");
  await stop(octave).click();
  await codex.interrupted();
  await expect(hint(octave)).toHaveText("Stopping. Your text stays here.");
  codex.completes(first.turnId, "interrupted");

  await expect(returned(octave)).toContainText("Skip the drafts");
  await expect(returned(octave)).toContainText("Not delivered. Codex never read this.");
  await expect(octave.message).toHaveValue("Something newer");
  await expect(stop(octave)).toBeHidden();
  await octave.screenshot("05-not-delivered");
  expect(codex.starts).toHaveLength(1);
  expect(await transcript(octave, fixtureIds.diagnostics)).toEqual(["user: Read the notes", "agent: Reading."]);

  await test.step("another agent that takes over does not hear of it", async () => {
    await octave.page.evaluate(([id, agent]) => (globalThis as unknown as Window).octave.chooseAgent(id, agent), [fixtureIds.diagnostics, claudeCode] as const);
    const { claude, first: handed } = await startClaude(octave, agents, "Something newer");
    expect(handed.text).toContain("Read the notes");
    expect(handed.text).not.toContain("Skip the drafts");
    claude.says("Done.");
    claude.result([handed], 100);
    claude.idle();
    await expect(stop(octave)).toBeHidden();
  });

  await test.step("Edit puts it in front of what was written since", async () => {
    await octave.message.fill("Newest");
    await returned(octave).getByRole("button", { name: "Edit" }).click();
    await expect(returned(octave)).toHaveCount(0);
    await expect(octave.message).toHaveValue("Skip the drafts\n\nNewest");
    await expect(octave.message).toBeFocused();
  });
  await octave.quit();
});

test("a message is delivered once, however often it is sent", async ({ lab, agents }) => {
  const octave = await lab.open("once", { agents: agents.access });
  await prepare(octave);
  const { claude, first } = await startClaude(octave, agents, "Look at the page");
  claude.usesTool("tool-1");
  await expect(stop(octave)).toBeVisible();

  await test.step("the shortcut twice in one moment", async () => {
    await octave.message.fill("Once");
    await octave.page.evaluate(() => {
      const view = globalThis as any;
      const field = view.document.querySelector("textarea[aria-label=Message]");
      for (let press = 0; press < 3; press += 1) field.dispatchEvent(new view.KeyboardEvent("keydown", { key: "Enter", metaKey: view.navigator.platform.startsWith("Mac"), ctrlKey: !view.navigator.platform.startsWith("Mac"), bubbles: true, cancelable: true }));
    });
    await expect(pending(octave)).toHaveCount(1);
    await expect(octave.message).toHaveValue("");
  });

  await test.step("the answer to the first attempt got lost", async () => {
    const runId = (await runsOf(octave, fixtureIds.checkout)).at(-1)!.id;
    const again = (text: string) => octave.page.evaluate(([discussionId, run, words]) => (globalThis as unknown as Window).octave.steerRun(discussionId, run, "steer-lost", words, { text: words, commentIds: [] }), [fixtureIds.checkout, runId, text] as const);
    expect(await again("Lost")).toEqual({ status: "accepted", duplicate: false });
    expect(await again("Lost")).toEqual({ status: "accepted", duplicate: true });
    expect(await again("Other words")).toEqual({ status: "rejected", reason: "submission-conflict" });
    await expect(pending(octave)).toHaveCount(2);
  });

  claude.toolEnds("tool-1");
  const steers = [await claude.message(2), await claude.message(3)];
  for (const steer of steers) claude.folds(steer);
  claude.says("Got both.");
  claude.result([first, ...steers], 100);
  claude.idle();
  await expect(stop(octave)).toBeHidden();
  expect(claude.received.map(({ text }) => withoutNote(text).split("\n").at(-1))).toEqual(["Look at the page", "Once", "Lost"]);
  expect(await transcript(octave, fixtureIds.checkout)).toEqual(["user: Look at the page", "user: Once", "user: Lost", "agent: Got both."]);
  await octave.quit();
});

test("a lost agent leaves the message uncertain, also after a restart, and only a person sends it again", async ({ lab, agents }) => {
  const first = await lab.open("lost", { agents: agents.access });
  await prepare(first);
  const { claude } = await startClaude(first, agents, "Look at the fares");
  claude.says("Looking.");
  claude.usesTool("tool-1");
  await write(first, "Also the buses");
  await claude.message(2);
  claude.crash();
  await expect(uncertain(first)).toContainText("Nobody knows whether Claude Code read this. Sending it again can repeat it.");
  await first.message.fill("Kept draft");
  await first.screenshot("06-unknown");
  await expect.poll(async () => (await workspace(first)).drafts[fixtureIds.checkout]).toBe("Kept draft");
  await first.quit();

  const programs = agents.claudes.length;
  const again = await lab.open("lost", { agents: agents.access });
  await toClaude(again);
  await expect(uncertain(again)).toContainText("Also the buses");
  await expect(again.message).toHaveValue("Kept draft");
  expect(await transcript(again, fixtureIds.checkout)).toEqual(["user: Look at the fares", "agent: Looking."]);
  expect(agents.claudes).toHaveLength(programs);

  // The agents have to be known before one can work.
  await again.page.evaluate(() => (globalThis as unknown as Window).octave.refreshCatalog());
  await expect.poll(async () => (await workspace(again)).catalog.backends.find(({ id }) => id === "claude-code")?.availability.status, { timeout: 15_000 }).toBe("available");
  await uncertain(again).getByRole("button", { name: "Send again" }).click();
  const next = await agents.claude("Also the buses");
  expect(next.resumed).toBe(claude.sessionId);
  const message = await next.message(1);
  next.takes(message);
  next.init();
  next.says("Buses too.");
  next.result([message], 100);
  next.idle();
  await expect(uncertain(again)).toHaveCount(0);
  await expect(stop(again)).toBeHidden();
  await expect(again.message).toHaveValue("Kept draft");
  expect((await transcript(again, fixtureIds.checkout)).slice(-2)).toEqual(["user: Also the buses", "agent: Buses too."]);
  await again.quit();
});

test("a crash of Octave during a steer keeps the message, its comment and the newer draft", async ({ lab, agents }) => {
  const first = await lab.open("crash", { agents: agents.access });
  await prepare(first);
  await toCodex(first);
  const { codex, first: turn } = await startCodex(first, agents, "Explain the log");
  codex.says(turn.turnId, "The log has names.");
  codex.uses(turn.turnId, 10);
  codex.completes(turn.turnId);
  await expect(stop(first)).toBeHidden();

  const { codex: next, first: { turnId } } = await startCodex(first, agents, "And the rest?");
  expect(next.resumed).toBeTruthy();
  next.runsCommand(turnId, "command-1");
  await first.page.evaluate(async (discussionId) => {
    const { octave: bridge } = globalThis as unknown as Window;
    const { entries } = await bridge.getWorkspace();
    const entry = entries.find(({ text }) => text === "The log has names.")!;
    await bridge.saveComment({ id: "comment-1", discussionId, entryId: entry.id, quote: "names", start: 12, end: 17, place: 1, places: 1, text: "First version" });
  }, fixtureIds.diagnostics);
  const chips = (octave: Instance) => octave.page.getByRole("list", { name: "Comments in this draft" }).getByRole("listitem");
  await expect(chips(first)).toHaveCount(1);
  await first.message.fill("Please answer");
  const failSave = await delayNextComment(first);
  await first.page.getByRole("button", { name: "Edit comment: First version" }).click();
  const edit = first.page.getByRole("textbox", { name: "Comment", exact: true });
  await edit.fill("Which ones?");
  await edit.press("ControlOrMeta+Enter");
  await expect(edit).not.toBeEditable();
  await failSave();
  await expect(edit).toBeEditable();
  await expect(button(first, "Send")).toBeDisabled();
  await first.message.press("ControlOrMeta+Enter");
  await expect(first.message).toHaveValue("Please answer");
  await edit.press("ControlOrMeta+Enter");
  await expect(button(first, "Send")).toBeEnabled();
  await expect(hint(first)).toHaveText("");
  await first.screenshot("comment-while-it-works");
  await first.message.press("ControlOrMeta+Enter");
  expect((await next.steered(1)).text).toContain("Which ones?");
  await expect(chips(first)).toHaveCount(0);
  await first.message.fill("Newer");
  await expect.poll(async () => (await workspace(first)).drafts[fixtureIds.diagnostics]).toBe("Newer");
  process.kill(first.pid, "SIGKILL");
  await expect.poll(() => first.isRunning()).toBe(false);

  const again = await lab.open("crash", { agents: agents.access });
  await toCodex(again);
  await expect(pending(again)).toBeVisible();
  again.crashRunner();
  await expect(uncertain(again)).toContainText("Which ones?");
  await expect(again.message).toHaveValue("Newer");
  await uncertain(again).getByRole("button", { name: "Edit" }).click();
  await expect(again.message).toHaveValue("Please answer\n\nNewer");
  await expect(chips(again)).toHaveCount(1);
  expect(await transcript(again, fixtureIds.diagnostics)).toEqual(["user: Explain the log", "agent: The log has names.", "user: And the rest?"]);
  await again.quit();
});

test("reopening Octave reuses a ten-minute-old Claude report while Codex refreshes", async ({ lab, agents }) => {
  agents.onAgent = (agent) => {
    if ("weeklyUsage" in agent) agent.weeklyUsage = 59;
  };
  const first = await lab.open("cached-quota", { agents: agents.access });
  await expect(first.page.getByRole("region", { name: "Subscription limits" }).locator("b")).toHaveText(["99%", "41%"], { timeout: 15_000 });
  await first.quit();

  const database = new DatabaseSync(join(first.launch.profile.root, "data", "octave.db"));
  database.exec("UPDATE agent_quota SET content = json_set(content, '$.snapshot.receivedAt', json_extract(content, '$.snapshot.receivedAt') - 600000)");
  database.close();
  const programs = agents.claudes.length;
  agents.onAgent = undefined;
  const again = await lab.open("cached-quota", { agents: agents.access });
  const row = again.page.getByRole("region", { name: "Subscription limits" });
  await expect(row.locator("b")).toHaveText(["99%", "41%"], { timeout: 15_000 });
  await row.getByRole("group", { name: /^Claude Code/ }).focus();
  await expect(row.getByRole("tooltip")).toContainText("Updated 10m ago");
  await again.screenshot("limits-cached");
  expect(agents.claudes).toHaveLength(programs);
  await again.quit();
});

test("the subscription limits show by color how use compares with the elapsed time", async ({ lab, agents }) => {
  const levels = [
    { used: 6, title: "Under pace", color: "rgb(48, 93, 182)" },
    { used: 15, title: "On pace", color: "rgb(22, 115, 91)" },
    { used: 18, title: "Slightly over pace", color: "rgb(147, 102, 0)" },
    { used: 22, title: "Over pace", color: "rgb(182, 70, 9)" },
    { used: 29, title: "High usage", color: "rgb(188, 33, 67)" },
  ];
  for (const { used, title, color } of levels) {
    // 15% of the week is over.
    const reset = Date.now() + 0.85 * 7 * 86_400_000;
    agents.onAgent = (agent) => {
      if ("weeklyUsage" in agent) {
        agent.weeklyUsage = 4;
        agent.weeklyReset = new Date(reset).toISOString();
      } else {
        agent.rateLimits = { ...agent.rateLimits, primary: { usedPercent: used, windowDurationMins: 10_080, resetsAt: Math.floor(reset / 1000) } };
      }
    };
    const octave = await lab.open(`pace-${used}`, { agents: agents.access });
    const row = octave.page.getByRole("region", { name: "Subscription limits" });
    await expect(row.locator("b")).toHaveText([`${100 - used}%`, "96%"], { timeout: 15_000 });
    const codex = row.getByRole("group", { name: `Codex, ${100 - used}% left, Weekly, ${title}`, exact: true });
    await expect(codex.locator("b")).toHaveCSS("color", color);
    await expect(codex.locator(".quota-track i")).toHaveCSS("background-color", color);
    // Each subscription has its own pace.
    await expect(row.getByRole("group", { name: /^Claude Code.*Under pace$/ }).locator("b")).toHaveCSS("color", levels[0]!.color);
    // One step wider is the width of the approved mockup.
    await octave.page.getByRole("separator", { name: "Resize sidebar" }).press("ArrowRight");
    await codex.hover();
    const tip = row.getByRole("tooltip");
    await expect(tip.locator("p")).toHaveText(`${title}. You’ve used ${used}% of the weekly limit with 15% of the week elapsed.`);
    for (const strong of await tip.locator("strong").all()) await expect(strong).toHaveCSS("color", color);
    await octave.screenshot(`pace-${used}`);
    await octave.quit();
  }
});

test("the agent choice says what is left of each subscription, and never sells an old number as a new one", async ({ lab, agents }) => {
  agents.onAgent = (agent) => {
    if ("weeklyUsage" in agent) agent.weeklyUsage = 59;
  };
  const first = await lab.open("quota", { agents: agents.access });
  const subscription = (octave: Instance, name: string) => octave.page.getByRole("group", { name: `${name} subscription` });
  const choice = (octave: Instance) => octave.page.getByRole("button", { name: "Agent for this discussion" });
  const row = first.page.getByRole("region", { name: "Subscription limits" });
  await expect(row.getByRole("group")).toHaveCount(2);
  await expect(row.locator("b")).toHaveText(["99%", "41%"], { timeout: 15_000 });
  expect(agents.claudes.flatMap(({ received }) => received)).toHaveLength(0);
  expect(agents.codexes.flatMap(({ starts }) => starts)).toHaveLength(0);
  await first.screenshot("limits-startup");
  agents.onAgent = undefined;
  await prepare(first);

  const { claude, first: message } = await startClaude(first, agents, "Hello");
  const inTwoHours = Math.floor(Date.now() / 1000) + 2 * 3600;
  claude.limits({ five_hour: { utilization: 0.38, resetsAt: inTwoHours, status: "allowed" }, seven_day: { utilization: 1, resetsAt: inTwoHours + 3 * 86_400, status: "rejected" } });
  claude.says("Hi.");
  claude.result([message], 10);
  claude.idle();
  await toCodex(first);
  const { codex, first: turn } = await startCodex(first, agents, "Hello Codex");
  codex.says(turn.turnId, "Hi.");
  codex.completes(turn.turnId);
  await expect(stop(first)).toBeHidden();

  const claudeLimit = row.getByRole("group", { name: /^Claude Code/ });
  const codexLimit = row.getByRole("group", { name: /^Codex/ });
  await expect(claudeLimit).toContainText("0%");
  await expect(codexLimit).toContainText("99%");
  await expect(row.getByText("Claude", { exact: true })).toBeHidden();
  await first.screenshot("limits-default");
  await codexLimit.hover();
  await expect(row.getByRole("tooltip")).toContainText("Weekly");
  const amount = row.locator(".quota-detail strong");
  expect((await amount.boundingBox())!.height).toBeLessThanOrEqual(18);
  await first.screenshot("limits-hover");
  await first.page.mouse.move(500, 300);
  const divider = first.page.getByRole("separator", { name: "Resize sidebar" });
  for (let step = 0; step < 11; step++) await divider.press("ArrowRight");
  await expect(row.getByText("Claude", { exact: true })).toBeVisible();
  await claudeLimit.focus();
  await expect(row.getByRole("tooltip")).toContainText("62% left");
  await first.screenshot("limits-wide");
  await first.page.keyboard.press("Escape");
  await expect(row.getByRole("tooltip")).toBeHidden();
  for (let step = 0; step < 14; step++) await divider.press("ArrowLeft");
  await expect(row.getByText("Claude", { exact: true })).toBeHidden();
  await claudeLimit.focus();
  await first.screenshot("limits-narrow");
  // Give each indicator as little room as three subscriptions would have at minimum width.
  await row.evaluate((element) => { element.style.width = "115px"; });
  await expect(claudeLimit.getByText("0%", { exact: true })).toBeHidden();
  for (const limit of [claudeLimit, codexLimit]) {
    await expect(limit.locator("img")).toBeVisible();
    expect(await limit.locator("img").evaluate((image) => image.naturalWidth)).toBeGreaterThan(0);
  }
  for (const indicator of [claudeLimit, codexLimit]) {
    await expect(indicator.locator(".quota-track")).toBeVisible();
  }
  await expect(row.getByRole("tooltip")).toContainText("62% left");
  await row.evaluate((element) => { element.style.removeProperty("width"); });
  await first.page.keyboard.press("Escape");
  await choice(first).click();
  await expect(subscription(first, "Claude Code")).toContainText("62% left");
  await expect(subscription(first, "Claude Code")).toContainText("Used up");
  await expect(subscription(first, "Codex")).toContainText("99% left");
  await expect(subscription(first, "Codex")).toContainText("Weekly limit");
  await first.screenshot("08-quota");
  await first.quit();

  // As if the report were 40 minutes old.
  const database = new DatabaseSync(join(first.launch.profile.root, "data", "octave.db"));
  const rows = database.prepare("SELECT backend_id AS id, content FROM agent_quota").all() as { id: string; content: string }[];
  for (const { id, content } of rows) {
    const quota = JSON.parse(content);
    quota.snapshot.receivedAt -= 40 * 60_000;
    database.prepare("UPDATE agent_quota SET content = ? WHERE backend_id = ?").run(JSON.stringify(quota), id);
  }
  database.close();
  expect(rows).toHaveLength(2);

  const again = await lab.open("quota", { agents: agents.access });
  const old = again.page.getByRole("region", { name: "Subscription limits" });
  // Only Codex can answer now. Claude's old numbers must stay historical.
  await expect(old.locator("b")).toHaveText(["99%", "—"], { timeout: 15_000 });
  await old.getByRole("group", { name: /^Claude Code/ }).focus();
  await expect(old.getByRole("tooltip")).toContainText("Was 62% left");
  await again.screenshot("limits-old");
  await again.page.keyboard.press("Escape");
  await toCodex(again);
  await choice(again).click();
  await expect(subscription(again, "Claude Code")).toContainText("Last known");
  await expect(subscription(again, "Claude Code")).toContainText("Was 62% left");
  await expect(subscription(again, "Codex")).toContainText("99% left");
  await again.screenshot("09-quota-old");
  expect(agents.claudes.flatMap(({ received }) => received)).toHaveLength(1);
  await again.quit();
});

test("the walkthrough of the results, by hand", async ({ lab, agents }) => {
  // Advance the demo after the agent has received the message, even on a busy machine.
  let advance = Promise.withResolvers<void>();
  agents.onAgent = (agent) => playAlone(agent, () => advance.promise);
  const octave = await lab.open("walkthrough", { agents: agents.access });
  const { page } = octave;
  const chooseAgent = async (agent: string) => {
    await page.getByRole("button", { name: "Agent for this discussion" }).click();
    await choose(page, "Agent", agent);
    await expect(field(page.locator(".agent-popover:popover-open"), "Model")).toBeEnabled({ timeout: 15_000 });
    await page.keyboard.press("Escape");
    await octave.message.focus();
  };
  await toCodex(octave);
  await chooseAgent("Codex");
  await write(octave, "Read the log");
  await expect(octave.reply.last()).toContainText("You can write to me while I work.");
  await write(octave, "Only errors");
  await expect(pending(octave)).toBeVisible();
  await (await agents.codex("Read the log")).steered(1);
  advance.resolve();
  await expect(octave.reply.filter({ hasText: "I read “Only errors”" })).toBeVisible({ timeout: 15_000 });
  await expect(stop(octave)).toBeHidden({ timeout: 15_000 });

  await button(octave, "New discussion").first().click();
  await octave.page.getByRole("button", { name: "Create discussion", exact: true }).click();
  // It has a Model field too, until it has faded out.
  await expect(page.locator("dialog")).toHaveCount(0);
  await chooseAgent("Claude Code");
  advance = Promise.withResolvers<void>();
  await write(octave, "Please ask first");
  await expect(octave.permission).toBeVisible({ timeout: 15_000 });
  await write(octave, "Yes, go on");
  await expect(waiting(octave)).toContainText("won’t answer the permission request.");
  await octave.permission.getByRole("button", { name: "Allow once" }).click();
  await (await agents.claude("Please ask first")).message(2);
  advance.resolve();
  await expect(octave.reply.filter({ hasText: "I read “Yes, go on”" })).toBeVisible({ timeout: 15_000 });
  await expect(stop(octave)).toBeHidden({ timeout: 15_000 });

  async function startClaude(text: string) {
    advance = Promise.withResolvers<void>();
    const greetings = octave.reply.filter({ hasText: "You can write to me while I work." });
    const previous = await greetings.count();
    await write(octave, text);
    await expect(greetings.nth(previous)).toBeVisible({ timeout: 15_000 });
  }
  await startClaude("Now a long one");
  await write(octave, "Too late");
  await expect(pending(octave)).toBeVisible();
  await stop(octave).click();
  await expect(returned(octave)).toContainText("Too late");
  await returned(octave).getByRole("button", { name: "Discard" }).click();
  await expect(returned(octave)).toHaveCount(0);

  await startClaude("Now lose the connection");
  await write(octave, "Did you get this?");
  await (await agents.claude("Now lose the connection")).message(2);
  advance.resolve();
  await expect(uncertain(octave)).toContainText("Did you get this?", { timeout: 15_000 });

  await page.getByRole("button", { name: "Agent for this discussion" }).click();
  await expect(page.getByRole("group", { name: "Claude Code subscription" })).toContainText("62% left");
  await expect(page.getByRole("group", { name: "Codex subscription" })).toContainText("91% left");
  // The smallest window. Everything can still be reached.
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(760, 480));
  const popover = page.locator(".agent-popover:popover-open");
  await expect.poll(async () => { const box = (await popover.boundingBox())!; return box.y >= 0 && box.y + box.height <= 480 && box.x + box.width <= 760; }).toBe(true);
  await octave.screenshot("10-small-window");
  expect(await page.evaluate(() => { const { documentElement } = (globalThis as any).document; return documentElement.scrollHeight <= documentElement.clientHeight; })).toBe(true);
  await octave.quit();
});

test("Codex pictures without Markdown survive reopening their discussion", async ({ lab, agents }) => {
  const octave = await lab.open("generated", { agents: agents.access, home: lab.root });
  await prepare(octave);
  await toCodex(octave);
  const { codex, first } = await startCodex(octave, agents, "Show me a mockup.");
  const path = `.codex/generated_images/${threadId}/sample.png`;
  writeFiles(lab.root, { [path]: picture(80, [53, 142, 135]) });
  codex.says(first.turnId, "Here is the mockup.");
  codex.completes(first.turnId);
  const preview = button(octave, "Enlarge sample.png");
  const original = octave.page.locator("article").filter({ hasText: "Here is the mockup." });
  await expect(original.getByRole("button", { name: "Enlarge sample.png" })).toBeVisible();
  const next = await startCodex(octave, agents, "One more question.");
  await expect(preview).toBeVisible();
  const secondPath = `.codex/generated_images/${threadId}/other.png`;
  writeFiles(lab.root, { [secondPath]: picture(90, [101, 55, 80]) });
  next.codex.says(next.first.turnId, "Here is another one.");
  next.codex.completes(next.first.turnId);
  const second = octave.page.locator("article").filter({ hasText: "Here is another one." });
  await expect(second.getByRole("button", { name: "Enlarge other.png" })).toBeVisible();
  await expect(original.getByRole("button", { name: "Enlarge sample.png" })).toBeVisible();
  await toClaude(octave);
  await expect(preview).toHaveCount(0);
  await toCodex(octave);
  await expect(original.getByRole("button", { name: "Enlarge sample.png" })).toBeVisible();
  await expect(second.getByRole("button", { name: "Enlarge other.png" })).toBeVisible();
  await preview.click();
  await expect(octave.page.getByRole("dialog", { name: "Image preview" }).locator("img")).toHaveJSProperty("naturalWidth", 80);
});

test("an independent runner keeps one reply and permission across core restarts", async ({ lab, agents }) => {
  const open = () => lab.open("restart", { agents: agents.access });
  const original = await open();
  await prepare(original);
  const { claude, first } = await startClaude(original, agents, "Check the page");
  claude.says("Before.");
  await expect(original.reply.last()).toHaveText("Before.");
  const run = (await runsOf(original, fixtureIds.checkout)).at(-1)!;
  await original.app.close();
  // A file written while the UI is down belongs to the resumed reply.
  writeFiles(join(original.launch.profile.root, "projects", fixtureIds.oes, "discussions", fixtureIds.checkout, "workspace", "studio", "summary", "v1"), {
    "design.json": '{"title":"Summary"}',
    "index.html": "<h1>Summary</h1>",
  });
  claude.says("After.");
  claude.usesTool("tool-1");
  const decision = claude.asks("tool-1");
  const next = await open();
  await toClaude(next);
  await expect(next.permission).toBeVisible();
  expect((await runsOf(next, fixtureIds.checkout)).at(-1)?.id).toBe(run.id);
  await next.app.close();
  const again = await open();
  await toClaude(again);
  await again.permission.getByRole("button", { name: "Deny" }).click();
  expect(await decision).toMatchObject({ behavior: "deny" });
  claude.toolEnds("tool-1");
  claude.says("Done.");
  claude.result([first], 100);
  claude.idle();
  await expect(stop(again)).toBeHidden();
  expect(await transcript(again, fixtureIds.checkout)).toEqual(["user: Check the page", "agent: Before.", "agent: After.", "agent: Done."]);
  expect(claude.received).toHaveLength(1);
  await expect(again.page.locator(`[data-run="${run.id}"] .reply-designs button`)).toHaveText(/SummaryCreated · A1/);
  await again.quit();
});

test("a reused supervisor PID cannot hide a crash or cause a second dispatch", async ({ lab, agents }) => {
  const original = await lab.open("adopt", { agents: agents.access });
  await prepare(original);
  const { claude, first } = await startClaude(original, agents, "Read the page");
  claude.says("Reading.");
  await expect(original.reply.last()).toHaveText("Reading.");
  await original.app.close();
  const directory = join(original.launch.profile.root, "data", "runners");
  const file = join(directory, readdirSync(directory).find(name => name.endsWith(".db"))!);
  const db = new DatabaseSync(file);
  try {
    const state = () => db.prepare("SELECT supervisor, runner, attempts FROM state").get() as { supervisor: number; runner: number; attempts: number };
    const before = state();
    original.crashLocalProcess(before.supervisor, "supervise");
    // Simulate an unrelated, live process occupying the recorded PID.
    db.prepare("UPDATE state SET supervisor=?").run(process.pid);
    const again = await lab.open("adopt", { agents: agents.access });
    await toClaude(again);
    await expect.poll(() => state().supervisor).not.toBe(process.pid);
    expect(state()).toMatchObject({ runner: before.runner, attempts: 1 });
    claude.result([first], 100);
    claude.idle();
    await expect(stop(again)).toBeHidden();
    expect((await runsOf(again, fixtureIds.checkout)).at(-1)?.status).toBe("completed");
    expect(claude.received).toHaveLength(1);
    await again.quit();
  } finally {
    db.close();
  }
});

test("the supervisor retries before dispatch with the desktop closed and a replacement build attaches", async ({ lab, agents }) => {
  const build = faultyBuild(lab, 1);
  const original = await lab.open("recover", { build, agents: agents.access });
  await prepare(original);
  await write(original, "Check the page");
  const directory = join(original.launch.profile.root, "data", "runners");
  await expect.poll(() => existsSync(directory) && readdirSync(directory).filter(name => name.endsWith(".db")).length).toBe(1);
  const file = join(directory, readdirSync(directory).find(name => name.endsWith(".db"))!);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    await expect.poll(() => db.prepare("SELECT attempts FROM state").get()?.["attempts"]).toBe(1);
    await original.app.close();
    const claude = await agents.claude("Check the page");
    expect(db.prepare("SELECT attempts FROM state").get()?.["attempts"]).toBe(2);
    const first = await claude.message(1);
    claude.takes(first);
    claude.init();
    claude.says("Recovered.");
    claude.result([first], 100);
    claude.idle();
    await expect.poll(() => db.prepare("SELECT done FROM state").get()?.["done"]).toBe(1);
  } finally {
    db.close();
  }
  const upgraded = await lab.open("recover", { agents: agents.access });
  await toClaude(upgraded);
  await expect(upgraded.reply.last()).toHaveText("Recovered.");
  expect(await transcript(upgraded, fixtureIds.checkout)).toEqual(["user: Check the page", "agent: Recovered."]);
  await upgraded.quit();
});

function faultyBuild(lab: { root: string; run: { build: string } }, failures: number) {
  const build = join(lab.root, "old");
  cpSync(lab.run.build, build, { recursive: true });
  symlinkSync(join(lab.run.build, "../../..", "node_modules"), join(build, "node_modules"));
  writeFileSync(join(build, "package.json"), '{"type":"module"}');
  const entry = join(build, "runner.js");
  writeFileSync(entry, `
    if (process.argv[2] === "execute" && Number(process.argv[4]) <= ${failures}) process.exit(1);
  ` + readFileSync(entry, "utf8"));
  return build;
}

test("a replacement supervisor preserves the retry budget and cancellation stops a second profile", async ({ lab, agents }) => {
  const build = faultyBuild(lab, 10);
  async function failing(id: string) {
    const instance = await lab.open(id, { build, agents: agents.access });
    await prepare(instance);
    await write(instance, "Check the page");
    const directory = join(instance.launch.profile.root, "data", "runners");
    await expect.poll(() => existsSync(directory) && readdirSync(directory).some(name => name.endsWith(".db"))).toBe(true);
    const db = new DatabaseSync(join(directory, readdirSync(directory).find(name => name.endsWith(".db"))!));
    db.exec("PRAGMA busy_timeout=3000");
    const state = () => db.prepare("SELECT attempts, supervisor, cancelled FROM state").get() as { attempts: number; supervisor: number; cancelled: number };
    await expect.poll(() => state().attempts).toBeGreaterThan(0);
    return { instance, db, state };
  }
  const one = await failing("one");
  const two = await failing("two");
  try {
    await stop(two.instance).click();
    await expect.poll(() => two.state().cancelled).toBe(1);
    const attempts = two.state().attempts;
    const before = one.state();
    one.instance.crashLocalProcess(before.supervisor, "supervise");
    await expect.poll(() => one.state().supervisor).not.toBe(before.supervisor);
    expect(one.state().attempts).toBeGreaterThanOrEqual(before.attempts);
    // Advance only the backoff deadline, never the counter.
    await expect.poll(() => {
      one.db.exec("UPDATE state SET retry=0");
      return one.state().attempts;
    }).toBe(4);
    await expect(stop(one.instance)).toBeHidden();
    expect((await runsOf(one.instance, fixtureIds.checkout)).at(-1)?.status).toBe("interrupted");
    expect(one.state().attempts).toBe(4);
    expect(two.state().attempts).toBe(attempts);
    expect(agents.claudes.flatMap(agent => agent.received)).toHaveLength(0);
  } finally {
    one.db.close();
    two.db.close();
  }
  await one.instance.quit();
  await two.instance.quit();
});

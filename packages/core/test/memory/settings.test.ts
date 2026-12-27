import { beforeEach, expect, test, vi } from "vitest";
import { renderMessage, type MemorySettings } from "@octave/contracts";
import { claim, crash, refsIn, start, usage } from "./support.ts";

const minute = 60_000;
const day = 24 * 60 * minute;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-26T10:00:00Z") });
});

type App = ReturnType<typeof start>;
const save = (app: App, settings: MemorySettings) => expect(app.handle({ type: "memory.save-settings", settings })).toEqual({ status: "accepted" });
const usageOf = (app: App) => app.handle({ type: "memory.usage" });
const on = { isCapturing: true, backgroundTokens: 0 };
const off = { isCapturing: false, backgroundTokens: 0 };
const facts = ["Archived chats stay searchable", "Project order is stable", "Settings open in a window", "Drafts are kept per chat", "Icons have one colour"];
const fill = (app: App) => facts.forEach((fact) => void app.turn(fact));
const quiet = (time = 10 * minute) => vi.advanceTimersByTime(time);

test("agents may report from the start, nothing runs in the background, and a choice outlives the app", () => {
  const app = start();
  expect(app.handle({ type: "workspace.get" }).memorySettings).toEqual(on);
  expect(app.submit("Hello").run.tool).toBeDefined();
  save(app, { isCapturing: false, backgroundTokens: 50_000 });
  expect(app.events.at(-1)).toMatchObject({ type: "memory-settings.changed", settings: { isCapturing: false, backgroundTokens: 50_000 } });
  app.core.close();
  // What a launcher suggests for a new profile does not win over the person.
  const again = start({ memory: { defaults: { isCapturing: true, backgroundTokens: 1_000_000 } } });
  expect(again.handle({ type: "workspace.get" }).memorySettings).toEqual({ isCapturing: false, backgroundTokens: 50_000 });
  const connection = again.submit("Hello again", { discussionId: "redesign" });
  expect(connection.run.tool).toBeUndefined();
  expect(connection.run.prompt).not.toContain("octave-reference");
  again.core.close();
});

test("switched off while an agent works: its reports are refused, one that waited is dropped, and new messages have no reference", () => {
  const app = start();
  const connection = app.submit("Buttons are blue");
  const [ref] = refsIn(connection.run.prompt);
  // Waits, because the agent has not shown yet that it read the message.
  expect(connection.report(claim(ref!, "Buttons are blue")).isError).toBe(false);
  save(app, off);
  connection.say();
  expect(connection.report(claim(ref!, "Buttons are blue", { statement: "Buttons are blue everywhere" }))).toMatchObject({ isError: true });
  app.handle({ type: "message.steer", discussionId: "sidebar", runId: connection.run.runId, submissionId: "steer", text: "And icons are red", draft: { text: "And icons are red", commentIds: [] } });
  expect(connection.sent.get("steer")).toBe("And icons are red");
  connection.settle("steer", "steer-read");
  save(app, on);
  connection.complete();
  expect(app.items()).toEqual([]);
  app.core.close();
});

test("a message from a time without reports is never read later, by nobody", () => {
  const app = start({ offersTool: false });
  app.turn("Early rule");
  save(app, off);
  app.turn("PRIVATE thought");
  save(app, { isCapturing: true, backgroundTokens: 100_000 });
  fill(app);
  quiet();
  const [job] = app.isolated;
  const { prompt } = job!.run;
  for (const fact of facts) expect(prompt).toContain(fact);
  // Neither what the person wrote, nor what the agent answered to it, nor what it could have changed.
  expect(prompt).not.toMatch(/PRIVATE|Early rule/);
  expect(prompt.match(/"from":"agent"/g)).toHaveLength(facts.length - 1);
  app.core.close();
});

test("an agent at work cannot report about it either, whatever reference it names", () => {
  const app = start();
  save(app, off);
  const hidden = app.submit("PRIVATE thought");
  hidden.say();
  hidden.complete();
  save(app, on);
  const next = app.submit("What now?");
  const [ref] = app.core.knowledge && refsIn(next.run.prompt);
  expect(next.report(claim(ref!, "PRIVATE thought")).text).toContain("not the user's exact words");
  next.say();
  next.complete();
  expect(app.items()).toEqual([]);
  expect(usageOf(app).waitingMessages).toBeLessThanOrEqual(1);
  app.core.close();
});

test("an allowance wakes what waits, and taking it away stops the request at once", () => {
  const app = start({ offersTool: false });
  fill(app);
  quiet(day);
  expect(app.isolated).toHaveLength(0);
  expect(usageOf(app)).toMatchObject({ background: { countedTokens: 0, requests: 0 }, waitingMessages: 5, lastSkip: null });
  save(app, { isCapturing: true, backgroundTokens: 100_000 });
  quiet(0);
  expect(app.isolated).toHaveLength(1);
  // It has not said what it uses, so all of it counts.
  expect(usageOf(app)).toMatchObject({ background: { countedTokens: 60_000, requests: 1 }, latest: [{ status: "running", tokens: null, countedTokens: 60_000 }] });
  // Still room for it.
  save(app, { isCapturing: true, backgroundTokens: 60_000 });
  expect(app.isolated[0]!.stops).toBe(0);
  save(app, on);
  expect(app.isolated[0]!.stops).toBe(1);
  app.isolated[0]!.tell({ type: "usage", usage: usage(700) });
  app.isolated[0]!.tell({ type: "cancelled" });
  quiet(day);
  expect(app.isolated).toHaveLength(1);
  expect(app.core.memoryStatus("sidebar").reconciler.jobs).toMatchObject([{ status: "cancelled", reason: "switched-off", totalTokens: 700 }]);
  expect(usageOf(app).waitingMessages).toBe(5);
  app.core.close();
});

test("a request gets no more than what is left, waits when that is too little, and goes on when a day has passed", () => {
  const app = start({ memory: { defaults: { backgroundTokens: 60_000 } }, offersTool: false });
  fill(app);
  quiet();
  expect(app.isolated[0]!.run.tokenLimit).toBe(60_000);
  app.isolated[0]!.tell({ type: "usage", usage: usage(30_000) });
  app.isolated[0]!.complete();
  quiet();
  // The answer could not be read, so it is asked once more.
  expect(app.isolated[1]!.run.tokenLimit).toBe(30_000);
  app.isolated[1]!.tell({ type: "usage", usage: usage(15_000) });
  app.isolated[1]!.complete();
  fill(app);
  quiet();
  expect(app.isolated).toHaveLength(2);
  expect(usageOf(app)).toMatchObject({ background: { countedTokens: 45_000, requests: 2 }, lastSkip: "no-budget" });
  quiet(day);
  expect(app.isolated).toHaveLength(3);
  // Only the first one has left the 24 hours by then, or both have.
  expect(app.isolated[2]!.run.tokenLimit).toBeGreaterThanOrEqual(45_000);
  app.core.close();
});

test("the allowance is one for all, survives a crash, and what replies use is never taken from it", () => {
  const app = start({ memory: { defaults: { backgroundTokens: 60_000 } }, offersTool: false });
  const reply = app.submit("Hello", { discussionId: "roses" });
  reply.say();
  reply.tell({ type: "usage", usage: usage(500_000) });
  reply.complete();
  expect(usageOf(app).background).toEqual({ countedTokens: 0, requests: 0 });
  fill(app);
  quiet();
  expect(app.isolated).toHaveLength(1);
  const restore = crash();
  app.core.close();
  restore();
  const again = start({ memory: { defaults: { backgroundTokens: 60_000 } }, offersTool: false });
  expect(usageOf(again)).toMatchObject({ background: { countedTokens: 60_000, requests: 1 }, latest: [{ status: "uncertain", tokens: null, countedTokens: 60_000 }] });
  for (const fact of facts) again.turn(fact, () => [], { discussionId: "api" });
  quiet();
  expect(again.isolated).toHaveLength(0);
  expect(usageOf(again).lastSkip).toBe("no-budget");
  again.core.close();
});

test("what agents report during a reply is counted apart, without a word of it", () => {
  const app = start();
  app.turn("Buttons are blue", (ref) => [claim(ref, "Buttons are blue"), claim(ref, "not there")]);
  app.turn("Go on");
  expect(usageOf(app)).toMatchObject({ replies: { replies: 2, reports: 1, savedCount: 1 }, background: { countedTokens: 0, requests: 0 } });
  expect(JSON.stringify(usageOf(app))).not.toContain("blue");
  quiet(day);
  expect(usageOf(app).replies).toEqual({ replies: 0, reports: 0, savedCount: 0 });
  app.core.close();
});

test("a preview is the whole message to the letter: a new session, one that goes on, comments, and no reports", () => {
  const app = start();
  const agent = { backendId: "claude-code", modelId: null, thinkingId: null };
  const preview = (text: string, backendId = "claude-code") => {
    const result = app.handle({ type: "memory.preview", discussionId: "sidebar", text, agent: { ...agent, backendId } });
    if (result.status !== "loaded") throw new Error(result.reason);
    return result.preview;
  };
  const isExact = (text: string, options: Parameters<App["submit"]>[1] = {}) => {
    const { before, after, context } = preview(text, options.agent);
    const connection = app.submit(text, options);
    expect(connection.run.prompt).toBe(before + text + after);
    expect(before).toContain(context);
    connection.tell({ type: "session", providerSessionId: `provider-${options.agent}`, effective: null });
    connection.say("Use a stable order. Or by name.");
    connection.complete();
    return { before, after, runId: connection.run.runId };
  };
  app.handle({ type: "decision.save", decision: { id: "one", discussionId: "sidebar", sourceEntryId: null, text: "Icons are red", rationale: "", status: "active" } });
  const first = isExact("What about the order?");
  expect(first.before).toContain("Icons are red");
  expect(first.after).toContain("report_knowledge");
  expect(isExact("Go on").before).toBe("");
  const comments = [app.comment(`${first.runId}-reply`, "Use a stable order.", "Yes", "c1"), app.comment(`${first.runId}-reply`, "Or by name.", "No", "c2")];
  const text = renderMessage("Remember the archive", comments);
  expect(isExact(text, { commentIds: ["c1", "c2"], draft: "Remember the archive" }).after).toMatch(/\.1: "Yes"\n- m-\w+\.2: "No"\n- m-\w+\.3: "Remember the archive"/);
  // Another agent gets the discussion as well.
  expect(isExact("Your turn", { agent: "codex" }).before).toContain("What about the order?");
  save(app, off);
  expect(isExact("Without reports", { agent: "codex" })).toMatchObject({ before: "", after: "" });
  app.core.close();
});

test("a reply that also answers a message from a time without reports stays out, whatever was sent in between", () => {
  const app = start({ offersTool: false });
  save(app, { isCapturing: false, backgroundTokens: 100_000 });
  const connection = app.submit("PRIVATE thought");
  save(app, { isCapturing: true, backgroundTokens: 100_000 });
  app.handle({ type: "message.steer", discussionId: "sidebar", runId: connection.run.runId, submissionId: "steer", text: "And icons are red", draft: { text: "And icons are red", commentIds: [] } });
  connection.settle("steer", "steer-read");
  connection.say("PRIVATE thought noted, and red icons.");
  connection.complete();
  fill(app);
  quiet();
  const { prompt } = app.isolated[0]!.run;
  expect(prompt).toContain("And icons are red");
  expect(prompt).not.toContain("PRIVATE");
  app.core.close();
});

test("switched off and on again during a reply: its message counts as sent while it was off", () => {
  const app = start({ memory: { defaults: { backgroundTokens: 100_000 } } });
  const connection = app.submit("PRIVATE rule");
  const [ref] = refsIn(connection.run.prompt);
  save(app, { isCapturing: false, backgroundTokens: 100_000 });
  expect(connection.report(claim(ref!, "PRIVATE rule")).isError).toBe(true);
  save(app, { isCapturing: true, backgroundTokens: 100_000 });
  connection.say();
  connection.complete();
  // Nobody has looked at it, so it is not done, and nobody will.
  expect(app.core.memoryStatus("sidebar").gaps).toEqual([]);
  const plain = app.submit("Hello");
  expect(plain.report(claim(ref!, "PRIVATE rule")).isError).toBe(true);
  plain.complete();
  quiet(day);
  expect(app.isolated).toHaveLength(0);
  expect(app.items()).toEqual([]);
  app.core.close();
});

test("whoever looks at the numbers hears when messages begin to wait, and why nobody looks at them", () => {
  const app = start({ memory: { defaults: { backgroundTokens: 100_000 } }, offersTool: false });
  const changes = () => app.events.filter(({ type }) => type === "memory.changed").length;
  for (const fact of facts) {
    const connection = app.submit(fact, { agent: "codex" });
    connection.say();
    const before = changes();
    connection.complete();
    expect(changes()).toBe(before + 1);
  }
  const waiting = changes();
  quiet();
  expect(usageOf(app).lastSkip).toBe("unsupported-backend");
  expect(changes()).toBe(waiting + 1);
  app.core.close();
});

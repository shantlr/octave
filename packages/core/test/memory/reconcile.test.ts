import { emptyBrief, renderMessage } from "@octave/contracts";
import { beforeEach, expect, test, vi } from "vitest";
import { claim, crash, start, usage, type Connection } from "./support.ts";

const minute = 60_000;
const memory = { defaults: { backgroundTokens: 100_000 }, reconcile: { tokensPerJob: 40_000 } };
const facts = ["Archived chats stay searchable", "Project order is stable", "Settings open in a window", "Drafts are kept per chat", "Icons have one colour"];

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-26T10:00:00Z") });
});

/** Five messages that no agent could report on. */
function fill(app: ReturnType<typeof start>, agent = "claude-code") {
  for (const fact of facts) app.turn(fact, () => [], { agent });
}
const quiet = (time = 10 * minute) => vi.advanceTimersByTime(time);
const answer = (...items: unknown[]) => JSON.stringify({ items });
/** The messages that a request asks about, oldest first. */
const askedIn = (job: Connection) => [...job.run.prompt.matchAll(/"message":"(m-[0-9a-f]+)"/g)].map(([, ref]) => ref!);
/** Saves the first fact, unless something else is wrong with the request. */
const validAnswer = (job: Connection) => answer(claim(askedIn(job)[0]!, facts[0]!));

test("five messages without a report become one request after a quiet time", () => {
  const app = start({ memory, offersTool: false });
  fill(app);
  expect(app.core.memoryStatus("sidebar").gaps).toEqual([{ state: "open", reason: "tool-unavailable", count: 5 }]);
  quiet(10 * minute - 1);
  expect(app.isolated).toHaveLength(0);
  quiet(1);
  expect(app.isolated).toHaveLength(1);
  const [job] = app.isolated;
  expect(job!.run).toMatchObject({ selection: { backendId: "claude-code" }, tokenLimit: 40_000 });
  expect(job!.run.tool).toBeUndefined();
  const refs = askedIn(job!);
  expect(refs).toHaveLength(5);
  const tokensOf = (discussionId: string) => app.core.usageTotals({ discussionId }).totalTokens;
  const before = tokensOf("sidebar");
  job!.say(answer(claim(refs[1]!, facts[1]!, { topic: "Order" })));
  job!.tell({ type: "usage", usage: usage(12_000) });
  job!.complete();
  expect(app.states()).toEqual([`active: ${facts[1]}`]);
  expect(app.core.memoryStatus("sidebar")).toMatchObject({ gaps: [{ state: "covered", count: 5 }], reconciler: { tokensToday: 12_000, jobs: [{ status: "completed", totalTokens: 12_000 }] } });
  expect(tokensOf("sidebar") - before).toBe(12_000);
  expect(tokensOf("roses")).toBe(0);
  quiet(24 * 60 * minute);
  expect(app.isolated).toHaveLength(1);
  app.core.close();
});

test.each([
  ["no allowance", {}, "claude-code", null],
  ["too little left for today", { defaults: { backgroundTokens: 19_999 } }, "claude-code", "no-budget"],
  ["an agent that cannot work without tools", memory, "codex", "unsupported-backend"],
])("no request with %s, and the gap stays", (_, options, agent, reason) => {
  const app = start({ memory: options, offersTool: false });
  fill(app, agent);
  quiet(24 * 60 * minute);
  expect(app.isolated).toHaveLength(0);
  expect(app.core.memoryStatus("sidebar")).toMatchObject({ gaps: [{ state: "open", count: 5 }], reconciler: { lastSkip: reason, jobs: [] } });
  app.core.close();
});

test("a subscription that is used up is left alone until it starts again", () => {
  const app = start({ memory, offersTool: false });
  const meter = { meterId: "five-hour", label: null, usedPercent: 100, used: null, limit: null, remaining: null, unit: null, status: null, resetsAt: "2026-12-26T12:00:00Z", window: null };
  app.quota({ backendId: "claude-code", snapshot: { pools: [{ poolId: "main", label: null, state: null, meters: [meter] }], receivedAt: Date.now() }, failedAt: null });
  fill(app);
  quiet();
  expect(app.isolated).toHaveLength(0);
  expect(app.core.memoryStatus("sidebar").reconciler.lastSkip).toBe("limit-reached");
  quiet(3 * 60 * minute);
  app.turn("Something else");
  quiet();
  expect(app.isolated).toHaveLength(1);
  app.core.close();
});

test.each(["cancelled", "completed"] as const)("the active agent comes first: a new message stops the request, also when that ends as %s", (end) => {
  const app = start({ memory, offersTool: false });
  fill(app);
  quiet();
  const [job] = app.isolated;
  const connection = app.submit("Forget the archive, delete old chats", { discussionId: "redesign" });
  expect(job!.stops).toBe(1);
  const late = validAnswer(job!);
  job!.say(late);
  job!.tell({ type: "usage", usage: usage(500) });
  job!.tell({ type: end });
  expect(app.items()).toEqual([]);
  expect(app.core.memoryStatus("sidebar").reconciler).toMatchObject({ tokensToday: 500, jobs: [{ status: "cancelled", reason: "yielded" }] });
  quiet(30 * minute);
  expect(app.isolated).toHaveLength(1);
  connection.say();
  connection.complete();
  quiet();
  expect(app.isolated).toHaveLength(2);
  // Only the stop was wrong with it.
  app.isolated[1]!.say(late);
  app.isolated[1]!.complete();
  expect(app.states()).toEqual([`active: ${facts[0]}`]);
  app.core.close();
});

test("a restart during the request counts all of it, and never asks again", () => {
  const app = start({ memory, offersTool: false });
  fill(app);
  quiet();
  expect(app.isolated).toHaveLength(1);
  const restore = crash();
  app.core.close();
  restore();
  const again = start({ memory, offersTool: false });
  quiet(60 * minute);
  expect(again.isolated).toHaveLength(0);
  expect(again.core.memoryStatus("sidebar")).toMatchObject({ gaps: [{ state: "uncertain", count: 5 }], reconciler: { tokensToday: 40_000, jobs: [{ status: "uncertain", reason: "app-stopped" }] } });
  again.core.close();
});

test("a late correction by hand wins over an answer that was on its way", () => {
  const app = start({ memory, offersTool: false });
  app.handle({ type: "decision.save", decision: { id: "manual", discussionId: "sidebar", sourceEntryId: null, text: "Old chats are deleted", rationale: "", status: "active" } });
  fill(app);
  quiet();
  const [job] = app.isolated;
  const refs = askedIn(job!);
  app.edit(app.items()[0]!, { action: "correct", text: "Old chats are deleted after a year" });
  job!.say(answer(claim(refs[0]!, facts[0]!, { corrects: "Old chats are deleted" }), claim(refs[1]!, facts[1]!, { topic: "Decision", kind: "observation" }), claim(refs[2]!, facts[2]!, { topic: "Settings" })));
  job!.complete();
  expect(app.outcomes()).toEqual([]);
  expect(app.states()).toEqual(["active: Old chats are deleted after a year", `active: ${facts[2]}`]);
  app.core.close();
});

test("one open correction is enough, and what is known goes along with its ID", () => {
  const app = start({ memory });
  app.turn("History is below the navigation", (ref) => [claim(ref, "History is below the navigation", { topic: "History" })]);
  const words = "No, put it into the footer";
  app.turn(words, (ref) => [claim(ref, words, { statement: "History is in the footer", topic: "History", corrects: "the rule from yesterday" })]);
  expect(app.outcomes()).toEqual(["saved", "unknown-target"]);
  expect(app.core.memoryStatus("sidebar").gaps).toEqual([{ state: "covered", reason: null, count: 1 }, { state: "open", reason: "correction", count: 1 }].filter(({ reason }) => reason !== null));
  quiet();
  const [job] = app.isolated;
  const [known] = app.items();
  expect(job!.run.prompt).toContain(known!.id);
  const ref = askedIn(job!).at(-1)!;
  job!.say(answer(claim(ref, words, { statement: "History is in the footer", topic: "History", corrects: known!.id })));
  job!.complete();
  expect(app.items().filter(({ state }) => state === "active")).toMatchObject([{ text: "History is in the footer" }]);
  app.core.close();
});

test.each([
  ["completes", (job: Connection) => job.complete()],
  ["never ends", () => quiet(minute)],
])("an unreadable answer and one with a tool save nothing, and nothing goes on for ever when the request %s", (_, end) => {
  const app = start({ memory, offersTool: false });
  fill(app);
  quiet();
  app.isolated[0]!.say("I would say that everything is fine.");
  app.isolated[0]!.complete();
  quiet();
  expect(app.isolated).toHaveLength(2);
  app.isolated[1]!.say(validAnswer(app.isolated[1]!));
  app.isolated[1]!.tell({ type: "activity", activityId: "a", tool: "Bash", title: "ls", status: "running" });
  expect(app.isolated[1]!.stops).toBe(1);
  end(app.isolated[1]!);
  expect(app.isolated[1]!.isClosed).toBe(true);
  quiet(24 * 60 * minute);
  expect(app.isolated).toHaveLength(2);
  expect(app.items()).toEqual([]);
  expect(app.core.memoryStatus("sidebar")).toMatchObject({ gaps: [{ state: "given-up", count: 5 }], reconciler: { jobs: [{ reason: "unreadable-reply" }, { reason: "used-tool" }] } });
  app.core.close();
});

test("a connection that is cut after a valid answer saves nothing, and its messages are not read again", () => {
  const app = start({ memory, offersTool: false });
  fill(app);
  quiet();
  app.isolated[0]!.say(validAnswer(app.isolated[0]!));
  app.isolated[0]!.tell({ type: "disconnected" });
  quiet(24 * 60 * minute);
  expect(app.isolated).toHaveLength(1);
  expect(app.items()).toEqual([]);
  expect(app.core.memoryStatus("sidebar")).toMatchObject({ gaps: [{ state: "uncertain", count: 5 }], reconciler: { jobs: [{ status: "uncertain", reason: "disconnected" }] } });
  app.core.close();
});

const open = (count = 5) => [{ state: "open", count }];

test("no request begins beside the draft of a brief, and being stopped is no attempt", async () => {
  const app = start({ memory, offersTool: false });
  fill(app);
  quiet();
  const [job] = app.isolated;
  expect(app.handle({ type: "brief.draft", discussionId: "sidebar", draftId: "draft", selection: { backendId: "claude-code", modelId: null, thinkingId: null }, brief: emptyBrief })).toMatchObject({ status: "accepted" });
  await vi.advanceTimersByTimeAsync(0);
  expect(job!.stops).toBe(1);
  job!.tell({ type: "cancelled" });
  const draft = app.isolated[1]!;
  draft.tell({ type: "usage", usage: usage(10) });
  await vi.advanceTimersByTimeAsync(60 * minute);
  expect(app.isolated).toHaveLength(2);
  expect(app.core.memoryStatus("sidebar").gaps).toMatchObject(open());
  draft.tell({ type: "failed", code: "backend-error" });
  await vi.advanceTimersByTimeAsync(10 * minute);
  expect(app.isolated).toHaveLength(3);
  app.core.close();
});

test("messages wait as long as it takes when each request has to give way", () => {
  const app = start({ memory, offersTool: false });
  fill(app);
  for (let round = 1; round <= 3; round += 1) {
    quiet();
    expect(app.isolated).toHaveLength(round);
    const connection = app.submit("Something else", { discussionId: "redesign" });
    app.isolated.at(-1)!.tell({ type: "usage", usage: usage(500) });
    app.isolated.at(-1)!.tell({ type: "cancelled" });
    connection.say();
    connection.complete();
    // Not at once, or each new message would cost another request.
    quiet(9 * minute);
    expect(app.isolated).toHaveLength(round);
  }
  expect(app.core.memoryStatus("sidebar").gaps).toMatchObject(open());
  app.core.close();
});

test("a request that never left is free and no attempt, and is not tried again by itself", () => {
  const app = start({ memory, offersTool: false });
  fill(app);
  for (let round = 1; round <= 3; round += 1) {
    quiet();
    expect(app.isolated).toHaveLength(round);
    app.isolated.at(-1)!.tell({ type: "failed", code: "signed-out", isUnsent: true });
    quiet(24 * 60 * minute);
    expect(app.isolated).toHaveLength(round);
    app.turn("Something else", () => [], { discussionId: "redesign" });
  }
  expect(app.core.memoryStatus("sidebar")).toMatchObject({ gaps: open(), reconciler: { tokensToday: 0 } });
  app.core.close();
});

test("a pasted log is shortened, and the messages before it are still read", () => {
  const app = start({ memory, offersTool: false });
  fill(app);
  app.turn(`Look at this log\n${"x".repeat(15_000)}\nAnd keep the footer`);
  quiet();
  expect(app.isolated).toHaveLength(1);
  const { prompt } = app.isolated[0]!.run;
  for (const text of [...facts, "Look at this log", "And keep the footer", "[Octave left out 9"]) expect(prompt).toContain(text);
  expect(prompt.length).toBeLessThan(20_000);
  app.core.close();
});

test("what the person left out of a discussion is not sent with its messages", () => {
  const app = start({ memory, offersTool: false });
  app.handle({ type: "decision.save", decision: { id: "manual", discussionId: "sidebar", sourceEntryId: null, text: "Old chats are deleted", rationale: "", status: "active" } });
  const [item] = app.items();
  expect(app.edit(item!, { action: "exclude" })).toBe("saved");
  fill(app);
  quiet();
  expect(app.isolated).toHaveLength(1);
  expect(app.isolated[0]!.run.prompt).not.toContain("Old chats are deleted");
  expect(app.isolated[0]!.run.prompt).not.toContain(item!.id);
  app.core.close();
});

test("a review with many long passages is read, although it is over the limit by itself", () => {
  const app = start({ memory, offersTool: false });
  const parts = Array.from({ length: 10 }, (_, index) => `Part ${index} ${"y".repeat(1490)}`);
  const first = app.submit("Write it down");
  first.say(parts.join("\n"));
  first.complete();
  for (const text of ["One", "Two", "Three"]) app.turn(text);
  const comments = parts.map((part, index) => app.comment(`${first.run.runId}-reply`, part, `Remark ${index}`, `c${index}`));
  const review = app.submit(renderMessage("", comments), { commentIds: comments.map(({ id }) => id), draft: "" });
  review.say();
  review.complete();
  quiet();
  expect(app.isolated).toHaveLength(1);
  expect(app.isolated[0]!.run.prompt).toContain("Remark 9");
  app.core.close();
});

test("a reply in several parts is sent as one, because a short answer can be about any of them", () => {
  const app = start({ memory, offersTool: false });
  const connection = app.submit("What are the choices?");
  connection.say("First: a sidebar.");
  connection.tell({ type: "text", text: "\n\nSecond: a footer.", startsMessage: true });
  connection.complete();
  for (const fact of ["The first one", ...facts.slice(0, 3)]) app.turn(fact);
  quiet();
  expect(app.isolated[0]!.run.prompt).toContain(JSON.stringify({ from: "agent", text: "First: a sidebar.\n\nSecond: a footer." }));
  app.core.close();
});

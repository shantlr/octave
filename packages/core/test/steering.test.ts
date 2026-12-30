import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentCatalog, AgentQuota, CoreCommand, PassageComment, RunUsage, WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ScriptedAgent, type AgentMessage, type AgentRun } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import { runIdFor } from "../src/ids.ts";
import { sampleSelection } from "../src/sample-catalog.ts";
import { fixtureIds, scenarios } from "../src/scenarios.ts";
import type { SteerableMessage, SteerMessage } from "../src/steering.ts";
import { databasePath } from "./support/database.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-steering-"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(folder, { recursive: true });
});

const { diagnostics, checkout } = fixtureIds;
const backend = (id: string) => ({ id, name: id, kind: "live" as const, availability: { status: "available" as const }, models: [], thinkingLevels: [], defaults: { modelId: null, thinkingId: null } });
const catalog: AgentCatalog = { backends: [backend("claude-code"), backend("codex")] };
type Agent = "claude-code" | "codex";
const choice = (backendId: Agent) => ({ backendId, modelId: null, thinkingId: null });
type Unnumbered<Message> = Message extends { sequence: number } ? Omit<Message, "sequence"> : Message;

/** One connection, played by the test. It keeps the rules of the real one: one verdict each, and a verdict for all at the end. */
class Connection {
  readonly source = "live" as const;
  readonly sent: { id: string; text: string }[] = [];
  readonly answers: string[] = [];
  readonly pending = new Set<string>();
  isClosed = false;
  stops = 0;
  #sequence = 0;
  readonly run: AgentRun;
  readonly #onMessage: (message: SteerableMessage) => void;

  constructor(run: AgentRun, onMessage: (message: SteerableMessage) => void) {
    this.run = run;
    this.#onMessage = onMessage;
  }

  get pendingSteers() { return [...this.pending]; }
  tell(message: Unnumbered<SteerableMessage>) {
    this.#onMessage((message.type === "disconnected" ? message : { ...message, sequence: ++this.#sequence }) as SteerableMessage);
  }
  say(text: string) { this.tell({ type: "text", text }); }
  settle(submissionId: string, verdict: SteerMessage["type"], startsRun = false) {
    this.pending.delete(submissionId);
    this.tell(verdict === "steer-read" ? { type: verdict, submissionId, startsRun } : { type: verdict, submissionId });
  }
  steer(id: string, text: string) {
    this.sent.push({ id, text });
    this.pending.add(id);
  }
  answer(id: string) { this.answers.push(id); }
  cancel() { this.stops += 1; }
  close() {
    this.isClosed = true;
    for (const id of this.pendingSteers) this.settle(id, "steer-uncertain");
  }
}

function start({ cancelTimeout }: { cancelTimeout?: number } = {}) {
  const connections: Connection[] = [];
  const events: WorkspaceEvent[] = [];
  const { submission: _, ...scenario } = scenarios["busy-workspace"];
  const core = Core.start({
    databasePath: databasePath(folder),
    scenario,
    record: () => {},
    onEvent: (event) => events.push(event),
    ...(cancelTimeout !== undefined && { cancelTimeout }),
    agent: {
      catalog,
      onCatalogChange() {},
      restoreCatalog() {},
      refreshCatalog() {},
      connect() {
        throw new Error("The core has to use the connection that takes messages");
      },
      connectSteerable(run, onMessage) {
        const connection = new Connection(run, onMessage);
        connections.push(connection);
        return connection;
      },
    },
  });
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  const workspace = () => handle({ type: "workspace.get" });
  return {
    core, connections, events, handle, workspace,
    submit: (submissionId: string, agent: Agent = "claude-code", discussionId: string = diagnostics) => {
      expect(handle({ type: "message.submit", discussionId, submissionId, text: `Question ${submissionId}`, selection: choice(agent) })).toMatchObject({ status: "accepted", duplicate: false });
      return connections.at(-1)!;
    },
    steer: (submissionId: string, text: string, { run = "one", discussionId = diagnostics as string, draft = text, commentIds = [] as string[] } = {}) =>
      handle({ type: "message.steer", discussionId, runId: runIdFor(run), submissionId, text, draft: { text: draft, commentIds } }),
    resolve: (steerId: string, how: "edit" | "discard") => handle({ type: "steer.resolve", steerId, choice: how }),
    resend: (steerId: string, agent: Agent | null = "claude-code") => handle({ type: "steer.resend", steerId, selection: agent && choice(agent) }),
    draft: (text: string) => handle({ type: "draft.save", discussionId: diagnostics, text }),
    transcript: (discussionId: string = diagnostics) => workspace().entries.filter((entry) => entry.discussionId === discussionId).map(({ role, text }) => `${role === "user" ? ">" : "<"} ${text}`),
    steers: () => workspace().steers.map(({ id, status }) => `${id} ${status}`),
    statuses: () => workspace().runs.map(({ id, status }) => `${id} ${status}`),
  };
}

const usage = (totalTokens: number, change: Partial<RunUsage> = {}): RunUsage => ({
  inputTokens: totalTokens, cachedTokens: 0, outputTokens: 0, totalTokens, costUsd: null, leftOut: null, ...change,
  models: [{ modelId: "claude-haiku-5-5", inputTokens: totalTokens, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: null, totalTokens }],
});
const comment: PassageComment = { id: "c1", discussionId: diagnostics, entryId: `${runIdFor("zero")}-reply`, start: 0, end: 5, quote: "Noted", place: 1, places: 1, text: "Why?" };

test("a message is in no transcript until the agent reads it, and then stands where it was read", () => {
  const { core, submit, steer, draft, transcript, steers, workspace, statuses } = start();
  const agent = submit("one");
  agent.say("First ");
  agent.say("part.");
  draft("Use the other file");
  expect(steer("a", "Use the other file")).toEqual({ status: "accepted", duplicate: false });
  expect(agent.sent).toEqual([{ id: "a", text: "Use the other file" }]);
  expect(steers()).toEqual(["a pending"]);
  expect(transcript()).toEqual(["> Question one", "< First part."]);
  expect(workspace().drafts[diagnostics]).toBeUndefined();

  agent.say(" Still the first.");
  agent.settle("a", "steer-read");
  expect(steers()).toEqual([]);
  agent.say("\n\nSecond ");
  agent.say("part.");
  agent.tell({ type: "usage", usage: usage(100) });
  agent.tell({ type: "completed" });
  expect(transcript()).toEqual(["> Question one", "< First part. Still the first.", "> Use the other file", "< Second part."]);
  expect(statuses()).toEqual(["run-one completed"]);
  expect(workspace().runs[0]!.usage?.totalTokens).toBe(100);
  expect(agent.isClosed).toBe(true);
  // Nothing of the parts is left behind when they are read again.
  core.close();
  const again = start();
  expect(again.transcript()).toEqual(["> Question one", "< First part. Still the first.", "> Use the other file", "< Second part."]);
  again.core.close();
});

test("a message read before the first word leaves the reply in one part", () => {
  const { core, submit, steer, transcript } = start();
  const agent = submit("one");
  steer("a", "More");
  agent.settle("a", "steer-read");
  agent.say("Answer");
  agent.tell({ type: "completed" });
  expect(transcript()).toEqual(["> Question one", "> More", "< Answer"]);
  core.close();
});

test("a message that starts a run of its own gets its own reply and usage, on the same connection", () => {
  const { core, connections, submit, steer, transcript, statuses, workspace, handle } = start();
  submit("zero").tell({ type: "session", providerSessionId: "s", effective: null });
  connections[0]!.say("Hello");
  connections[0]!.tell({ type: "usage", usage: usage(5, { costUsd: 0.05 }) });
  connections[0]!.tell({ type: "completed" });
  const agent = submit("one");
  agent.say("One");
  steer("a", "Two?");
  agent.tell({ type: "usage", usage: usage(100, { costUsd: 0.15 }) });
  agent.tell({ type: "completed" });
  // The run is over, and the agent can still read the message.
  expect(statuses()).toEqual(["run-zero completed", "run-one completed"]);
  expect(agent.isClosed).toBe(false);
  expect(handle({ type: "message.submit", discussionId: diagnostics, submissionId: "x", text: "x", selection: choice("codex") })).toEqual({ status: "rejected", reason: "run-active" });
  expect(handle({ type: "discussion.close", discussionId: diagnostics })).toEqual({ status: "rejected", reason: "run-active" });

  agent.settle("a", "steer-read", true);
  expect(statuses()).toEqual(["run-zero completed", "run-one completed", "run-a streaming"]);
  agent.tell({ type: "session", providerSessionId: "s", effective: { modelId: "haiku", thinkingId: null } });
  agent.say("Two");
  agent.tell({ type: "usage", usage: usage(40, { costUsd: 0.2 }) });
  agent.tell({ type: "completed" });
  expect(agent.isClosed).toBe(true);
  expect(connections).toHaveLength(2);
  expect(transcript()).toEqual(["> Question zero", "< Hello", "> Question one", "< One", "> Two?", "< Two"]);
  expect(workspace().runs.map((run) => run.usage?.totalTokens)).toEqual([5, 100, 40]);
  expect(workspace().runs.at(-1)).toMatchObject({ effectiveAgent: { backendId: "claude-code", modelId: "haiku" } });
  // Only the first turn after a resume leaves out other models. The follow-up came from the same program.
  expect(core.usageOf("run-one")).toMatchObject({ source: "live", leftOut: ["other-models"], providerQuote: { replyUsd: expect.closeTo(0.1) } });
  expect(core.usageOf("run-a")).toMatchObject({ source: "live", report: "complete", leftOut: [], providerQuote: { replyUsd: expect.closeTo(0.05) } });
  // A late second answer to the same submission is the same run.
  expect(steer("a", "Two?")).toEqual({ status: "accepted", duplicate: true });
  const retry = { type: "message.submit", discussionId: diagnostics, submissionId: "a", text: "Two?", selection: choice("codex") } as const;
  expect(handle(retry)).toEqual({ status: "accepted", duplicate: true, runId: "run-a" });
  expect(handle({ ...retry, text: "Different" })).toEqual({ status: "rejected", reason: "submission-conflict" });
  expect(connections).toHaveLength(2);
  core.close();
});

test("the same submission is sent once, whichever command repeats it and whatever happened meanwhile", () => {
  const { core, submit, steer, handle, connections, statuses } = start();
  const agent = submit("one");
  expect(steer("one", "Question one")).toEqual({ status: "accepted", duplicate: true });
  expect(steer("a", "Text")).toEqual({ status: "accepted", duplicate: false });
  expect(steer("a", "Text")).toEqual({ status: "accepted", duplicate: true });
  expect(steer("a", "Other")).toEqual({ status: "rejected", reason: "submission-conflict" });
  expect(steer("a", "Text", { discussionId: checkout })).toEqual({ status: "rejected", reason: "submission-conflict" });
  agent.settle("a", "steer-returned");
  agent.tell({ type: "completed" });
  expect(steer("a", "Text")).toEqual({ status: "accepted", duplicate: true });
  // The window saw the run end before it repeated the message. That may not become a new run.
  expect(handle({ type: "message.submit", discussionId: diagnostics, submissionId: "a", text: "Text", selection: choice("claude-code") })).toMatchObject({ status: "accepted", duplicate: true });
  expect(agent.sent).toHaveLength(1);
  expect(connections).toHaveLength(1);
  expect(statuses()).toEqual(["run-one completed"]);
  core.close();
});

test("after the end or during a stop nothing is taken, and the draft stays", () => {
  const { core, submit, steer, handle, draft, workspace } = start();
  const agent = submit("one");
  draft("Late");
  handle({ type: "run.cancel", runId: "run-one" });
  expect(steer("a", "Late")).toEqual({ status: "rejected", reason: "run-stopping" });
  agent.tell({ type: "cancelled" });
  expect(steer("a", "Late")).toEqual({ status: "rejected", reason: "run-over" });
  expect(steer("a", "Late", { run: "unknown" })).toEqual({ status: "rejected", reason: "run-over" });
  expect(workspace()).toMatchObject({ steers: [], drafts: { [diagnostics]: "Late" } });
  expect(agent.sent).toEqual([]);
  core.close();
});

test("stop brings waiting messages back and starts nothing", () => {
  const { core, submit, steer, handle, steers, statuses, connections } = start();
  const agent = submit("one");
  steer("a", "A");
  steer("b", "B");
  handle({ type: "run.cancel", runId: "run-one" });
  agent.settle("a", "steer-returned");
  agent.tell({ type: "cancelled" });
  expect(agent.isClosed).toBe(false);
  agent.settle("b", "steer-returned");
  expect(agent.isClosed).toBe(true);
  expect(steers()).toEqual(["a returned", "b returned"]);
  expect(statuses()).toEqual(["run-one cancelled"]);
  expect(connections).toHaveLength(1);
  core.close();
});

test("a message that the agent reads in the moment of the stop is on record, and its run ends at once", () => {
  const { core, submit, steer, handle, transcript, statuses, steers } = start();
  const agent = submit("one");
  steer("a", "A");
  steer("b", "B");
  agent.tell({ type: "completed" });
  // Between two runs there is still something to stop.
  expect(handle({ type: "run.cancel", runId: "run-one" })).toEqual({ status: "accepted" });
  expect(agent.stops).toBe(1);
  agent.settle("a", "steer-read", true);
  expect(statuses()).toEqual(["run-one completed", "run-a cancelled"]);
  expect(agent.isClosed).toBe(true);
  agent.say("Too late");
  expect(transcript()).toEqual(["> Question one", "> A"]);
  expect(steers()).toEqual(["b uncertain"]);
  core.close();
});

test("an agent that never confirms a stop between two runs is let go in time", () => {
  vi.useFakeTimers();
  const { core, submit, steer, handle, steers, statuses } = start({ cancelTimeout: 100 });
  const agent = submit("one");
  steer("a", "A");
  agent.tell({ type: "completed" });
  handle({ type: "run.cancel", runId: "run-one" });
  vi.advanceTimersByTime(100);
  expect(agent.isClosed).toBe(true);
  expect(steers()).toEqual(["a uncertain"]);
  expect(statuses()).toEqual(["run-one completed"]);
  core.close();
});

test("stopping twice has one deadline and cannot cancel the next connection", () => {
  vi.useFakeTimers();
  const { core, submit, handle, statuses } = start({ cancelTimeout: 100 });
  const first = submit("one");
  const stop = () => handle({ type: "run.cancel", runId: "run-one" });
  expect(stop()).toEqual({ status: "accepted" });
  vi.advanceTimersByTime(80);
  expect(stop()).toEqual({ status: "accepted" });
  expect(first.stops).toBe(1);
  vi.advanceTimersByTime(20);
  expect(first.isClosed).toBe(true);
  const next = submit("two");
  expect(stop()).toEqual({ status: "rejected", reason: "already-finished" });
  first.tell({ type: "disconnected" });
  vi.advanceTimersByTime(100);
  expect(next.isClosed).toBe(false);
  expect(statuses()).toEqual(["run-one cancelled", "run-two streaming"]);
  core.close();
});

test("restarting during a stop preserves uncertainty without reconnecting", () => {
  vi.useFakeTimers();
  const first = start({ cancelTimeout: 100 });
  first.submit("one");
  first.steer("a", "One more");
  first.handle({ type: "run.cancel", runId: "run-one" });
  first.core.close();
  const next = start();
  vi.advanceTimersByTime(100);
  expect(next.connections).toHaveLength(0);
  expect(next.statuses()).toEqual(["run-one interrupted"]);
  expect(next.steers()).toEqual(["a uncertain"]);
  next.core.close();
});

test("a message answers no permission, and the request stays open", () => {
  const { core, submit, steer, handle, workspace } = start();
  const agent = submit("one");
  agent.tell({ type: "permission", requestId: "p", title: "Fetch", detail: "" });
  expect(steer("a", "allow it, yes")).toEqual({ status: "accepted", duplicate: false });
  expect(agent.answers).toEqual([]);
  expect(workspace()).toMatchObject({ requests: [{ status: "pending" }], runs: [{ status: "waiting" }] });
  agent.settle("a", "steer-read");
  expect(workspace()).toMatchObject({ requests: [{ status: "pending" }], runs: [{ status: "waiting" }] });
  handle({ type: "request.answer", runId: "run-one", requestId: "p", decision: "deny" });
  expect(agent.answers).toEqual(["p"]);
  core.close();
});

test("a lost agent leaves the message uncertain. Only a person sends it again, once and with a new ID", () => {
  const { core, submit, steer, resend, steers, connections, transcript, statuses } = start();
  const agent = submit("one");
  steer("a", "A");
  agent.settle("a", "steer-uncertain");
  agent.tell({ type: "disconnected" });
  expect(statuses()).toEqual(["run-one interrupted"]);
  expect(steers()).toEqual(["a uncertain"]);
  expect(connections).toHaveLength(1);

  expect(resend("a")).toEqual({ status: "accepted", duplicate: false });
  expect(resend("a")).toEqual({ status: "accepted", duplicate: true });
  expect(connections).toHaveLength(2);
  expect(connections[1]!.run.submissionId).not.toBe("a");
  expect(transcript()).toEqual(["> Question one", "> A"]);
  expect(steers()).toEqual([]);
  core.close();
});

test("a connection that breaks without a word about its messages leaves them uncertain", () => {
  const { core, submit, steer, steers } = start();
  const agent = submit("one");
  steer("a", "A");
  agent.pending.clear();
  agent.tell({ type: "disconnected" });
  expect(steers()).toEqual(["a uncertain"]);
  core.close();
});

test("sent again during a run it goes to the agent that works, and the newer draft stays", () => {
  const { core, submit, steer, resend, draft, steers, workspace, connections } = start();
  submit("one");
  const agent = connections[0]!;
  steer("a", "A");
  agent.settle("a", "steer-uncertain");
  draft("Newer");
  expect(resend("a", null)).toEqual({ status: "accepted", duplicate: false });
  expect(agent.sent.map(({ text }) => text)).toEqual(["A", "A"]);
  expect(new Set(agent.sent.map(({ id }) => id)).size).toBe(2);
  expect(steers()).toHaveLength(1);
  expect(workspace().drafts[diagnostics]).toBe("Newer");
  core.close();
});

test("sending again is refused without a usable agent, and nothing is lost", () => {
  const { core, submit, steer, resend, steers } = start();
  const agent = submit("one");
  steer("a", "A");
  expect(resend("a")).toEqual({ status: "rejected", reason: "still-pending" });
  agent.settle("a", "steer-returned");
  agent.tell({ type: "completed" });
  expect(resend("a", null)).toEqual({ status: "rejected", reason: "unknown-backend" });
  expect(resend("nothing")).toEqual({ status: "rejected", reason: "unknown-message" });
  expect(steers()).toEqual(["a returned"]);
  core.close();
});

test("comments travel with their message: out of the draft, back into it, and into the run that reads it", () => {
  const { core, submit, steer, resolve, resend, handle, workspace, draft, connections, steers, events } = start();
  const before = submit("zero");
  before.say("Noted.");
  before.tell({ type: "completed" });
  handle({ type: "comment.save", comment });
  submit("one");
  const agent = connections.at(-1)!;
  draft("Typed");
  const text = "> Noted\n\nWhy?\n\n---\n\nTyped";
  steer("a", text, { draft: "Typed", commentIds: ["c1"] });
  expect(workspace()).toMatchObject({ comments: [], steers: [{ id: "a", text }] });
  expect(workspace().drafts[diagnostics]).toBeUndefined();
  // They are part of a message now, so they cannot be changed or removed underneath it.
  expect(handle({ type: "comment.save", comment: { ...comment, text: "Changed" } })).toEqual({ status: "rejected", reason: "already-sent" });
  handle({ type: "comment.remove", discussionId: diagnostics, commentId: "c1" });

  expect(resolve("a", "edit")).toEqual({ status: "rejected", reason: "still-pending" });
  agent.settle("a", "steer-returned");
  draft("Newer");
  expect(resolve("a", "edit")).toEqual({ status: "accepted" });
  // The window keeps the message field locked until the card leaves, so that comes last.
  expect(events.slice(-3).map(({ type }) => type)).toEqual(["draft.returned", "comment.changed", "steer.removed"]);
  expect(resolve("a", "edit")).toEqual({ status: "accepted" });
  expect(resolve("a", "discard")).toEqual({ status: "rejected", reason: "already-resolved" });
  expect(workspace()).toMatchObject({ comments: [comment], steers: [], drafts: { [diagnostics]: "Typed\n\nNewer" } });

  steer("b", text, { draft: "Typed", commentIds: ["c1"] });
  agent.settle("b", "steer-returned");
  resend("b");
  expect(workspace().comments).toEqual([]);
  agent.settle(agent.sent.at(-1)!.id, "steer-read");
  expect(steers()).toEqual([]);
  expect(workspace().comments).toEqual([]);
  agent.tell({ type: "completed" });
  core.close();
});

test("a text that would make the draft too long to save stays on its card", () => {
  const { core, submit, steer, resolve, steers, workspace, draft } = start();
  const agent = submit("one");
  steer("a", "a".repeat(60_000));
  agent.settle("a", "steer-returned");
  draft("b".repeat(50_000));
  expect(resolve("a", "edit")).toEqual({ status: "rejected", reason: "draft-too-long" });
  expect(steers()).toEqual(["a returned"]);
  expect(workspace().drafts[diagnostics]).toHaveLength(50_000);
  draft("b".repeat(30_000));
  expect(resolve("a", "edit")).toEqual({ status: "accepted" });
  core.close();
});

test("a stop that names the reply before still ends the follow-up that began in the same moment", () => {
  const { core, submit, steer, handle, statuses } = start();
  const agent = submit("one");
  steer("a", "Two?");
  agent.tell({ type: "completed" });
  agent.settle("a", "steer-read", true);
  agent.tell({ type: "permission", requestId: "r", title: "Fetch", detail: "" });
  expect(handle({ type: "run.cancel", runId: runIdFor("one") })).toEqual({ status: "accepted" });
  expect(agent.stops).toBe(1);
  expect(statuses()).toEqual(["run-one completed", "run-a stopping"]);
  agent.tell({ type: "cancelled" });
  expect(statuses()).toEqual(["run-one completed", "run-a cancelled"]);
  core.close();
});

test("a discarded message is gone, and its ID can never be sent as if nothing had happened", () => {
  const { core, submit, steer, resolve, steers, workspace, handle } = start();
  const agent = submit("one");
  handle({ type: "draft.save", discussionId: diagnostics, text: "Newer" });
  steer("a", "A");
  agent.settle("a", "steer-returned");
  expect(resolve("a", "discard")).toEqual({ status: "accepted" });
  expect(steers()).toEqual([]);
  expect(steer("a", "A")).toEqual({ status: "rejected", reason: "submission-conflict" });
  expect(workspace().drafts[diagnostics]).toBe("Newer");
  core.close();
});

test("what the agent did not read stays out of the handoff to the next one, and what it read is in it", () => {
  const { core, submit, steer, connections } = start();
  const agent = submit("one");
  for (const id of ["read", "back", "unclear"]) steer(id, `SECRET ${id}`);
  agent.settle("read", "steer-read");
  agent.settle("back", "steer-returned");
  agent.settle("unclear", "steer-uncertain");
  agent.say("Answer");
  agent.tell({ type: "completed" });
  // Until the person decides about it, nothing follows.
  core.handle({ type: "steer.resolve", steerId: "unclear", choice: "discard" });
  submit("two", "codex");
  const { prompt } = connections.at(-1)!.run;
  expect(prompt).toContain("SECRET read");
  expect(prompt).not.toContain("SECRET back");
  expect(prompt).not.toContain("SECRET unclear");
  core.close();
});

test("two discussions work at once, and neither hears of the other's messages", () => {
  const { core, submit, steer, handle, transcript, statuses, workspace } = start();
  const one = submit("one");
  const two = submit("two", "codex", checkout);
  steer("a", "For one");
  steer("b", "For two", { run: "two", discussionId: checkout });
  expect([one, two].map(({ sent }) => sent.map(({ text }) => text))).toEqual([["For one"], ["For two"]]);
  // A run and a discussion that do not belong together.
  expect(steer("c", "Wrong", { run: "two" })).toEqual({ status: "rejected", reason: "run-over" });
  handle({ type: "run.cancel", runId: "run-one" });
  one.settle("a", "steer-returned");
  one.tell({ type: "cancelled" });
  two.settle("b", "steer-read");
  two.say("Done");
  two.tell({ type: "completed" });
  expect(statuses().sort()).toEqual(["run-one cancelled", "run-two completed"]);
  expect(transcript()).toEqual(["> Question one"]);
  expect(transcript(checkout)).toEqual(["> Question two", "> For two", "< Done"]);
  expect(workspace().steers.map(({ discussionId, status }) => [discussionId, status])).toEqual([[diagnostics, "returned"]]);
  core.close();
});

test("a normal quit asks for a verdict first, and a crash leaves it open. Neither sends again", () => {
  const first = start();
  first.submit("one");
  first.steer("a", "A");
  first.draft("Newer");
  // As in the adapter, where a message that never left comes back.
  first.connections[0]!.close = function close(this: Connection) { this.settle("a", "steer-returned"); };
  first.core.close();
  const second = start();
  expect(second.steers()).toEqual(["a returned"]);
  expect(second.statuses()).toEqual(["run-one interrupted"]);
  expect(second.workspace().drafts[diagnostics]).toBe("Newer");
  expect(second.connections).toHaveLength(0);
  second.submit("two");
  second.steer("b", "B", { run: "two" });
  // A crash gives no verdict at all.
  second.connections[0]!.close = () => {};
  vi.spyOn(second.connections[0]!, "pendingSteers", "get").mockReturnValue([]);
  second.core.close();
  const third = start();
  expect(third.steers()).toEqual(["a returned", "b uncertain"]);
  expect(third.connections).toHaveLength(0);
  third.core.close();
});

test("a verdict counts once, also when it comes twice or for nobody", () => {
  const { core, submit, steer, transcript, steers, events } = start();
  const agent = submit("one");
  steer("a", "A");
  agent.settle("a", "steer-read");
  agent.settle("a", "steer-uncertain");
  agent.settle("nobody", "steer-read", true);
  expect(transcript()).toEqual(["> Question one", "> A"]);
  expect(steers()).toEqual([]);
  expect(events.map(({ sequence }) => sequence)).toEqual(events.map((_, index) => events[0]!.sequence + index));
  core.close();
});

test("a connection that takes no messages says so, and keeps the draft", () => {
  let send: (message: AgentMessage) => void = () => {};
  const { submission: _, ...scenario } = scenarios["busy-workspace"];
  const core = Core.start({ databasePath: databasePath(folder), scenario, record: () => {}, onEvent: () => {}, agent: { catalog, onCatalogChange() {}, restoreCatalog() {}, refreshCatalog() {}, connect: (__, onMessage) => ((send = onMessage), { answer() {}, cancel() {}, close() {} }) } });
  core.handle({ type: "message.submit", discussionId: diagnostics, submissionId: "one", text: "One", selection: choice("codex") });
  expect(core.handle({ type: "message.steer", discussionId: diagnostics, runId: "run-one", submissionId: "a", text: "A", draft: { text: "A", commentIds: [] } })).toEqual({ status: "rejected", reason: "not-supported" });
  send({ type: "completed", sequence: 1 });
  expect(core.handle({ type: "workspace.get" })).toMatchObject({ steers: [], runs: [{ status: "completed" }] });
  core.close();
});

test("the scripted agent reads a message before its next words, and returns it at a stop", () => {
  const agent = new ScriptedAgent({ script: scenarios["busy-workspace"].script });
  const { submission: _, ...scenario } = scenarios["busy-workspace"];
  const core = Core.start({ databasePath: databasePath(folder), scenario, agent, record: () => {}, onEvent: () => {} });
  core.handle({ type: "message.submit", discussionId: diagnostics, submissionId: "one", text: "One", selection: sampleSelection });
  const steer = (submissionId: string) => core.handle({ type: "message.steer", discussionId: diagnostics, runId: "run-one", submissionId, text: submissionId, draft: { text: submissionId, commentIds: [] } });
  agent.deliver("run-one");
  steer("a");
  agent.deliver("run-one");
  steer("b");
  core.handle({ type: "run.cancel", runId: "run-one" });
  const { entries, steers, runs } = core.handle({ type: "workspace.get" });
  expect(entries.map(({ text }) => text)).toEqual(["One", "Noted. ", "a", "This reply comes from a script, "]);
  expect(steers).toMatchObject([{ id: "b", status: "returned" }]);
  expect(runs).toMatchObject([{ status: "cancelled" }]);
  core.close();
});

test("the last word about a subscription is kept across a restart, one for each agent", () => {
  const quota = (backendId: string, receivedAt: number): AgentQuota => ({ backendId, snapshot: { pools: [], receivedAt }, failedAt: null });
  const { core, events, workspace } = start();
  expect(workspace().quotas).toEqual([]);
  core.observeQuota(quota("codex", 1));
  core.observeQuota(quota("claude-code", 2));
  core.observeQuota(quota("codex", 3));
  expect(events.filter(({ type }) => type === "quota.changed")).toHaveLength(3);
  core.close();
  core.observeQuota(quota("codex", 4));
  const again = start();
  expect(again.workspace().quotas).toEqual([quota("claude-code", 2), quota("codex", 3)]);
  expect(again.core.quotas).toHaveLength(2);
  again.core.close();
});

test("only a message that the agent read can become a suggestion, also when it answers what was just said", () => {
  const { core, submit, steer, resolve, workspace } = start();
  const suggested = () => workspace().ideas.suggestions.map(({ text }) => text);
  const agent = submit("one");
  agent.say("Should I also add a printable ticket?");
  steer("a", "Maybe later");
  steer("b", "We could support voice commands later.");
  expect(suggested()).toEqual([]);
  agent.settle("a", "steer-read");
  expect(suggested()).toEqual(["Should I also add a printable ticket?"]);
  agent.settle("b", "steer-returned");
  resolve("b", "discard");
  agent.say("We could cache the fares later.");
  agent.tell({ type: "completed" });
  expect(suggested()).toEqual(["Should I also add a printable ticket?", "Cache the fares"]);
  core.close();
});

test("session approval is offered on eligible requests and recorded in history", () => {
  const { core, submit, handle, workspace } = start();
  const agent = submit("one");
  agent.tell({ type: "permission", requestId: "p", title: "pnpm test", detail: "", canAllowSession: true });
  expect(workspace().requests).toMatchObject([{ status: "pending", sessionApproval: "available" }]);
  expect(handle({ type: "request.answer", runId: "run-one", requestId: "p", decision: "allow-session" })).toEqual({ status: "accepted" });
  expect(workspace().requests).toMatchObject([{ status: "allowed", sessionApproval: "granted" }]);
  core.close();
});

const lose = (agent: Connection, state: "lost" | "unsent" | "slow" | "connected" = "lost") => agent.tell({ type: "connection", state });
test("what is written while a slow agent is asked again waits for the reply", () => {
  const { core, submit, steer, workspace, draft } = start();
  const agent = submit("one");
  lose(agent, "slow");
  expect(workspace().runs.at(-1)!.outage).toMatchObject({ state: "slow" });
  draft("Then a");
  expect(steer("a", "Then a")).toMatchObject({ status: "accepted", isQueued: true });
  lose(agent, "connected");
  expect(workspace().runs.at(-1)).not.toHaveProperty("outage");
  agent.tell({ type: "failed", code: "billing-unclear", accountProblem: "account-no-status", isUnsent: true });
  expect(workspace().runs.at(-1)).toMatchObject({ status: "failed", accountProblem: "account-no-status" });
  core.close();
});

const queueTurn = () => new Promise((resolve) => setTimeout(resolve, 10));

test("what is written during an outage waits on disk, can be cancelled, and goes out in order across a restart", async () => {
  const first = start();
  const agent = first.submit("one");
  agent.say("Working.");
  lose(agent);
  const { since } = first.workspace().runs.at(-1)!.outage!;
  lose(agent);
  // It is the same outage.
  expect(first.workspace().runs.at(-1)!.outage).toEqual({ state: "lost", since });
  for (const id of ["a", "b", "c"]) {
    first.draft(`Then ${id}`);
    expect(first.steer(id, `Then ${id}`)).toEqual({ status: "accepted", duplicate: false, isQueued: true });
  }
  expect(first.steer("a", "Then a")).toEqual({ status: "accepted", duplicate: true });
  first.draft("Not yet");
  expect(agent.sent).toEqual([]);
  expect(first.resolve("b", "discard")).toEqual({ status: "accepted" });

  // It would overtake the others, although the connection is back.
  lose(agent, "connected");
  expect(first.workspace().runs.at(-1)).not.toHaveProperty("outage");
  expect(first.steer("d", "Then d")).toMatchObject({ isQueued: true });
  agent.tell({ type: "completed" });
  first.core.close();

  const again = start();
  await vi.waitFor(() => expect(again.connections).toHaveLength(1));
  expect(again.connections[0]!.run.prompt).toContain("Then a");
  expect(again.steers()).toEqual(["c queued", "d queued"]);
  again.connections[0]!.say("Did a.");
  again.connections[0]!.tell({ type: "completed" });
  await vi.waitFor(() => expect(again.connections).toHaveLength(2));
  again.connections[1]!.say("Did c.");
  again.connections[1]!.tell({ type: "completed" });
  await vi.waitFor(() => expect(again.connections).toHaveLength(3));
  again.connections[2]!.say("Did d.");
  again.connections[2]!.tell({ type: "completed" });
  await queueTurn();
  expect(again.connections).toHaveLength(3);
  expect(again.transcript().filter((line) => line.startsWith(">"))).toEqual(["> Question one", "> Then a", "> Then c", "> Then d"]);
  expect(again.workspace().drafts[diagnostics]).toBe("Not yet");
  again.core.close();
});

test("a delivery that nobody knows the outcome of holds later messages until the person decides", async () => {
  const { core, submit, steer, resolve, connections, steers, handle } = start();
  const agent = submit("one");
  agent.say("Working.");
  steer("a", "First");
  agent.settle("a", "steer-uncertain");
  expect(steer("b", "Second")).toMatchObject({ isQueued: true });
  agent.tell({ type: "completed" });
  await queueTurn();
  expect(handle({ type: "message.submit", discussionId: diagnostics, submissionId: "c", text: "Third", selection: choice("codex"), draft: { text: "Third", commentIds: [] } })).toMatchObject({ status: "accepted", isQueued: true });
  await queueTurn();
  expect(connections).toHaveLength(1);
  expect(steers()).toEqual(["a uncertain", "b queued", "c queued"]);
  resolve("a", "discard");
  await vi.waitFor(() => expect(connections).toHaveLength(2));
  expect(connections[1]!.run).toMatchObject({ selection: { backendId: "claude-code" }, prompt: expect.stringContaining("Second") });
  connections[1]!.say("Yes.");
  connections[1]!.tell({ type: "completed" });
  await vi.waitFor(() => expect(connections).toHaveLength(3));
  // It keeps the agent that was chosen for it.
  expect(connections[2]!.run).toMatchObject({ selection: { backendId: "codex" }, prompt: expect.stringContaining("Third") });
  core.close();
});

test("a queued message for an agent that was turned off is kept for the person, and no new one is taken", async () => {
  const { core, submit, steer, resend, connections, workspace, handle } = start();
  const agent = submit("one");
  agent.say("Working.");
  lose(agent);
  steer("a", "First");
  handle({ type: "agent.set-enabled", backendId: "claude-code", isEnabled: false });
  agent.tell({ type: "completed" });
  await vi.waitFor(() => expect(workspace().steers).toMatchObject([{ id: "a", status: "queued", hold: "refused" }]));
  expect(handle({ type: "message.submit", discussionId: diagnostics, submissionId: "b", text: "Second", selection: choice("claude-code"), draft: { text: "Second", commentIds: [] } })).toEqual({ status: "rejected", reason: "agent-off" });
  expect(connections).toHaveLength(1);
  // Another agent can take it, and so can this one once it is on again.
  handle({ type: "agent.set-enabled", backendId: "claude-code", isEnabled: true });
  expect(resend("a", null)).toEqual({ status: "accepted", duplicate: false });
  expect(connections[1]!.run.prompt).toContain("First");
  core.close();
});

test("after a stop or a pause, queued messages wait for the person, and one that is cancelled unsent holds nothing", async () => {
  const { core, submit, steer, resend, connections, workspace, handle } = start();
  const agent = submit("one");
  agent.say("Working.");
  lose(agent);
  steer("a", "First");
  steer("b", "Second");
  agent.tell({ type: "paused", pause: { reason: "action-unknown", actions: ["git push"] } });
  await queueTurn();
  expect(workspace().runs.at(-1)).toMatchObject({ status: "interrupted", pause: { reason: "action-unknown", actions: ["git push"] } });
  expect(workspace().runs.at(-1)).not.toHaveProperty("outage");
  expect(workspace().steers.map(({ hold }) => hold)).toEqual(["attention", "attention"]);
  expect(connections).toHaveLength(1);

  expect(resend("a", null)).toEqual({ status: "accepted", duplicate: false });
  expect(connections).toHaveLength(2);
  lose(connections[1]!, "unsent");
  handle({ type: "run.cancel", runId: workspace().runs.at(-1)!.id });
  connections[1]!.tell({ type: "cancelled", isUnsent: true });
  await vi.waitFor(() => expect(connections).toHaveLength(3));
  expect(connections[2]!.run.prompt).toContain("Second");

  connections[2]!.say("Working.");
  lose(connections[2]!);
  const runId = workspace().runs.at(-1)!.id;
  handle({ type: "message.steer", discussionId: diagnostics, runId, submissionId: "c", text: "Third", draft: { text: "Third", commentIds: [] } });
  handle({ type: "run.cancel", runId });
  connections[2]!.tell({ type: "cancelled" });
  await queueTurn();
  expect(connections).toHaveLength(3);
  expect(workspace().steers).toMatchObject([{ id: "c", hold: "stopped" }]);
  core.close();
});

test("another program that goes on with the work stays in the same run, in a part of its own", () => {
  const { core, submit, transcript, statuses } = start();
  const agent = submit("one");
  agent.say("Before.");
  lose(agent);
  agent.tell({ type: "connection", state: "connected", continues: true });
  agent.say("After.");
  agent.tell({ type: "completed" });
  expect(transcript()).toEqual(["> Question one", "< Before.", "< After."]);
  expect(statuses()).toEqual(["run-one completed"]);
  core.close();
});

test("selected quick replies are part of what goes back to the draft, and only the typed text leaves it", () => {
  const { core, submit, handle, resolve, workspace, draft } = start();
  const agent = submit("zero");
  agent.say("Noted");
  draft("And a note");
  lose(agent);
  const text = "Show the scale. Check long names\n\nAnd a note";
  handle({ type: "message.steer", discussionId: diagnostics, runId: runIdFor("zero"), submissionId: "a", text, draft: { text: "And a note", returned: text, commentIds: [] } });
  expect(workspace().drafts[diagnostics]).toBeUndefined();
  resolve("a", "edit");
  expect(workspace().drafts[diagnostics]).toBe(text);
  core.close();
});

test("a queued message goes back to the draft with its comments", () => {
  const { core, submit, steer, resolve, handle, workspace, steers, draft } = start();
  const agent = submit("zero");
  agent.say("Noted");
  handle({ type: "comment.save", comment });
  draft("Typed");
  lose(agent);
  expect(steer("a", "Typed, with a comment", { run: "zero", draft: "Typed", commentIds: ["c1"] })).toMatchObject({ isQueued: true });
  expect(workspace().comments).toEqual([]);
  expect(workspace().drafts[diagnostics]).toBeUndefined();
  resolve("a", "edit");
  expect(steers()).toEqual([]);
  expect(workspace().drafts[diagnostics]).toBe("Typed");
  expect(workspace().comments).toHaveLength(1);
  core.close();
});

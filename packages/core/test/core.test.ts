import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ScenarioName, WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ScriptedAgent, type AgentConnection, type AgentConnector, type AgentMessage, type AgentRun } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import { createDiagnostics, type DiagnosticDetails } from "../src/diagnostics.ts";
import { runIdFor } from "../src/ids.ts";
import { sampleCatalog, sampleSelection } from "../src/sample-catalog.ts";
import { fixtureIds, scenarios } from "../src/scenarios.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-core-"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(folder, { recursive: true });
});

const checkoutRun = runIdFor(fixtureIds.checkoutSubmission);

function start({ scenario = "busy-workspace" as ScenarioName, stepDelay, connector }: { scenario?: ScenarioName; stepDelay?: number; connector?: AgentConnector } = {}) {
  const events: WorkspaceEvent[] = [];
  const diagnostics: ({ name: string } & DiagnosticDetails)[] = [];
  const agent = new ScriptedAgent({ script: scenarios[scenario].script, ...(stepDelay !== undefined && { stepDelay }) });
  const core = new Core({
    databasePath: join(folder, "octave.db"),
    scenario: scenarios[scenario],
    agent: connector ?? agent,
    record: (name, details) => diagnostics.push({ name, ...details }),
    onEvent: (event) => events.push(event),
  });
  const workspace = () => core.handle({ type: "workspace.get" });
  return {
    core,
    agent,
    events,
    diagnostics,
    workspace,
    reply: () => workspace().entries.find((entry) => entry.role === "agent")?.text,
    run: () => workspace().runs.find((run) => run.id === checkoutRun),
    request: () => workspace().requests[0],
    deliverUntilRequest: () => {
      while (workspace().requests.length === 0) agent.deliver(checkoutRun);
    },
  };
}

/** An agent whose messages the test writes itself. */
function manual(onConnect: (onMessage: (message: AgentMessage) => void, run: AgentRun) => void, connection: Partial<AgentConnection> = {}): AgentConnector {
  return {
    catalog: sampleCatalog,
    onCatalogChange() {},
    restoreCatalog() {},
    refreshCatalog() {},
    connect: (run, onMessage) => (onConnect(onMessage, run), { answer() {}, cancel() {}, close() {}, ...connection }),
  };
}

test("the empty scenario starts without projects", () => {
  const { core, workspace } = start({ scenario: "empty" });
  expect(workspace()).toMatchObject({ projects: [], discussions: [], entries: [], runs: [] });
  core.close();
});

test("a shared discussion exists once, with its home and linked project", () => {
  const { core, workspace } = start();
  expect(workspace().discussions.filter(({ id }) => id === fixtureIds.checkout)).toEqual([
    { id: fixtureIds.checkout, title: "Passenger types", homeProjectId: fixtureIds.oes, linkedProjectIds: [fixtureIds.octave], closedAt: null, agent: null },
  ]);
  core.close();
});

test("the same submission has one run, and its ID cannot be reused for something else", () => {
  const { core, agent, workspace } = start();
  const submit = (text: string) => core.handle({ type: "message.submit", discussionId: fixtureIds.diagnostics, submissionId: "s", text, selection: sampleSelection });
  expect(submit("Hello")).toEqual({ status: "accepted", runId: runIdFor("s"), duplicate: false });
  expect(submit("Hello")).toEqual({ status: "accepted", runId: runIdFor("s"), duplicate: true });
  expect(submit("Other")).toEqual({ status: "rejected", reason: "submission-conflict" });
  expect(workspace().runs).toHaveLength(2);
  expect(agent.stats.connections).toBe(2);
  core.close();
});

test("a discussion has one live run at a time", () => {
  const { core } = start();
  expect(core.handle({ type: "message.submit", discussionId: fixtureIds.checkout, submissionId: "s", text: "More", selection: sampleSelection })).toEqual({ status: "rejected", reason: "run-active" });
  core.close();
});

test("sending clears the draft that was sent, and keeps one that changed since", () => {
  const { core, workspace } = start();
  const { checkout, diagnostics } = fixtureIds;
  core.handle({ type: "draft.save", discussionId: checkout, text: "Other discussion" });
  core.handle({ type: "draft.save", discussionId: diagnostics, text: "Typed later" });
  core.handle({ type: "message.submit", discussionId: diagnostics, submissionId: "s1", text: "Sent", selection: sampleSelection });
  expect(workspace().drafts).toEqual({ [checkout]: "Other discussion", [diagnostics]: "Typed later" });
  core.close();

  const again = start();
  again.core.handle({ type: "message.submit", discussionId: diagnostics, submissionId: "s2", text: "Typed later", selection: sampleSelection });
  expect(again.workspace().drafts).toEqual({ [checkout]: "Other discussion" });
  again.core.close();
});

test("repeated agent events change nothing", () => {
  const { core, agent, reply, events, diagnostics } = start();
  agent.deliver(checkoutRun);
  const [text, count] = [reply(), events.length];
  agent.replayLast(checkoutRun);
  agent.replayLast(checkoutRun);
  expect(reply()).toBe(text);
  expect(events).toHaveLength(count);
  expect(diagnostics.filter(({ reason }) => reason === "duplicate")).toHaveLength(2);
  core.close();
});

test("an answer continues the run once", () => {
  const { core, agent, deliverUntilRequest, request, run, reply } = start();
  deliverUntilRequest();
  expect(run()?.status).toBe("waiting");
  const answer = { type: "request.answer", runId: checkoutRun, requestId: request()!.id, decision: "deny" } as const;
  expect(core.handle({ ...answer, runId: "another-run" })).toEqual({ status: "rejected", reason: "unknown-request" });
  expect(core.handle(answer)).toEqual({ status: "accepted" });
  expect(core.handle({ ...answer, decision: "allow" })).toEqual({ status: "rejected", reason: "already-answered" });
  expect(agent.stats.answers).toBe(1);
  agent.deliver(checkoutRun);
  agent.deliver(checkoutRun);
  expect(run()?.status).toBe("completed");
  expect(reply()).toContain("leave the fixtures alone");
  core.close();
});

test("a disconnect expires the request, and a replay cannot bring it back", () => {
  const { core, agent, deliverUntilRequest, request, run } = start();
  deliverUntilRequest();
  agent.disconnect(checkoutRun);
  agent.replayLast(checkoutRun);
  expect(run()?.status).toBe("interrupted");
  expect(request()?.status).toBe("expired");
  expect(core.handle({ type: "request.answer", runId: checkoutRun, requestId: request()!.id, decision: "allow" })).toEqual({ status: "rejected", reason: "expired" });
  expect(agent.stats.answers).toBe(0);
  core.close();
});

test("a restart interrupts live runs without sending them again", () => {
  const first = start();
  first.deliverUntilRequest();
  const text = first.reply();
  first.core.close();

  const second = start();
  expect(second.run()?.status).toBe("interrupted");
  expect(second.request()?.status).toBe("expired");
  expect(second.reply()).toBe(text);
  expect(second.workspace().runs).toHaveLength(1);
  expect(second.agent.stats.connections).toBe(0);
  second.core.close();
});

test("a missing event interrupts the run instead of showing a reply with a hole", () => {
  let send: (message: AgentMessage) => void = () => {};
  const { core, run, reply } = start({ connector: manual((onMessage) => (send = onMessage)) });
  send({ type: "text", sequence: 1, text: "One" });
  send({ type: "text", sequence: 3, text: "Three" });
  expect(run()?.status).toBe("interrupted");
  expect(reply()).toBe("One");
  core.close();
});

test("agent text loses characters that the database cannot return", () => {
  let send: (message: AgentMessage) => void = () => {};
  const { core, reply } = start({ connector: manual((onMessage) => (send = onMessage)) });
  send({ type: "text", sequence: 1, text: "One\0 two" });
  send({ type: "text", sequence: 2, text: " three" });
  expect(reply()).toBe("One two three");
  core.close();
});

test("events continue exactly where a snapshot ends", () => {
  const { core, agent, workspace, events } = start();
  agent.deliver(checkoutRun);
  const { sequence } = workspace();
  agent.deliver(checkoutRun);
  expect(events.map((event) => event.sequence)).toEqual(events.map((_, index) => index + 1));
  expect(events.at(-1)?.sequence).toBe(sequence + 1);
  core.close();
});

test("the interrupted scenario disconnects on its own while its request is open", () => {
  vi.useFakeTimers();
  const { core, run, request } = start({ scenario: "interrupted-agent", stepDelay: 10 });
  vi.advanceTimersByTime(100);
  expect(request()?.status).toBe("pending");
  vi.advanceTimersByTime(1000);
  expect(run()?.status).toBe("interrupted");
  expect(request()?.status).toBe("expired");
  core.close();
});

test("diagnostics stay below their limit and pick only known fields", () => {
  const file = join(folder, "core.jsonl");
  const settings = { profileId: "a", launchId: "l", databasePath: "/private/octave.db" };
  const record = createDiagnostics(file, settings, 1000);
  for (let sequence = 0; sequence < 100; sequence += 1) record("agent.text", { sequence });
  expect(statSync(file).size).toBeLessThanOrEqual(1000);
  expect(statSync(`${file}.1`).size).toBeLessThanOrEqual(1000);
  expect(JSON.parse(readFileSync(file, "utf8").trim().split("\n").at(-1)!)).toEqual({ at: expect.any(String), name: "agent.text", profileId: "a", launchId: "l", sequence: 99 });
});

const { checkout, diagnostics: diagnosticsId } = fixtureIds;

/** Sends in the diagnostics discussion and collects what the connector receives. */
function startManual(connection?: Partial<AgentConnection>) {
  const connected: { run: AgentRun; send: (message: AgentMessage) => void }[] = [];
  const started = start({ connector: manual((send, run) => connected.push({ run, send }), connection) });
  const submit = (submissionId: string, selection = sampleSelection) => started.core.handle({ type: "message.submit", discussionId: diagnosticsId, submissionId, text: `Text ${submissionId}`, selection });
  const runOf = (submissionId: string) => started.workspace().runs.find((run) => run.id === runIdFor(submissionId));
  return { ...started, connected, submit, runOf };
}

test("sample data keeps its origin, also when the user has chosen another agent", () => {
  const { core, connected, submit } = startManual();
  submit("s");
  expect(connected.map(({ run }) => [run.discussionId, run.origin])).toEqual([
    [checkout, "scenario"],
    [diagnosticsId, "user"],
  ]);
  core.close();
});

test("a choice that no longer works is refused and starts nothing", () => {
  const { core, agent, workspace } = start();
  const submit = (selection: object) => core.handle({ type: "message.submit", discussionId: diagnosticsId, submissionId: "s", text: "Hello", selection: { ...sampleSelection, ...selection } });
  expect(submit({ backendId: "gone" })).toEqual({ status: "rejected", reason: "unknown-backend" });
  expect(submit({ backendId: "sample-missing" })).toEqual({ status: "rejected", reason: "backend-unavailable" });
  expect(submit({ modelId: "gone" })).toEqual({ status: "rejected", reason: "unsupported-model" });
  expect(submit({ modelId: "sample-brief", thinkingId: "high" })).toEqual({ status: "rejected", reason: "unsupported-thinking" });
  agent.setAvailable("sample", false);
  expect(submit({})).toEqual({ status: "rejected", reason: "backend-unavailable" });
  expect(workspace().catalog.backends[0]?.availability.status).toBe("unavailable");
  expect(agent.stats.connections).toBe(1);
  core.close();
});

test("stopping expires the request and ends the run when the agent confirms", () => {
  const { core, agent, deliverUntilRequest, request, run } = start();
  deliverUntilRequest();
  expect(core.handle({ type: "run.cancel", runId: checkoutRun })).toEqual({ status: "accepted" });
  expect(run()?.status).toBe("cancelled");
  expect(request()?.status).toBe("expired");
  expect(core.handle({ type: "run.cancel", runId: checkoutRun })).toEqual({ status: "rejected", reason: "already-finished" });
  expect(core.handle({ type: "run.cancel", runId: "unknown" })).toEqual({ status: "rejected", reason: "unknown-run" });
  expect(agent.stats.cancellations).toBe(1);
  core.close();
});

test("an agent that ignores a stop is disconnected", () => {
  vi.useFakeTimers();
  let closed = 0;
  const { core, connected, submit, runOf } = startManual({ close: () => (closed += 1) });
  submit("s");
  core.handle({ type: "run.cancel", runId: runIdFor("s") });
  connected[1]!.send({ type: "permission", sequence: 1, requestId: "q", title: "Late", detail: "Late" });
  expect(runOf("s")?.status).toBe("stopping");
  vi.advanceTimersByTime(5000);
  expect(runOf("s")?.status).toBe("cancelled");
  expect(closed).toBe(1);
  connected[1]!.send({ type: "text", sequence: 2, text: "Too late" });
  expect(core.handle({ type: "workspace.get" }).requests).toMatchObject([{ id: "q", status: "expired" }]);
  core.close();
});

test("a failure keeps its code, the choice and the reported usage", () => {
  const { core, connected, submit, runOf, diagnostics } = startManual();
  const selection = { backendId: "sample", modelId: "sample-detailed", thinkingId: "high" };
  submit("s", selection);
  const { send } = connected[1]!;
  const usage = { inputTokens: 10, cachedTokens: null, outputTokens: null, totalTokens: 12, costUsd: null, models: null, leftOut: null };
  send({ type: "usage", sequence: 1, usage });
  send({ type: "activity", sequence: 2, activityId: "a", tool: "read", title: "Read a file", status: "running" });
  send({ type: "text", sequence: 3, text: "né" });
  send({ type: "text", sequence: 3, text: "né" });
  send({ type: "failed", sequence: 4, code: "usage-limit" });
  expect(runOf("s")).toMatchObject({ status: "failed", failure: "usage-limit", agent: selection, usage });
  expect(diagnostics.at(-1)).toMatchObject({ name: "run.failed", reason: "usage-limit", eventCount: 4, duplicateCount: 1, bytesWritten: 3 });
  core.close();
});

test("a session continues with its backend, and any other start gets a handoff", () => {
  const { core, connected, submit } = startManual();
  const finish = (reply: string, providerSessionId?: string) => {
    const { send } = connected.at(-1)!;
    let sequence = 0;
    if (providerSessionId) send({ type: "session", sequence: ++sequence, providerSessionId, effective: null });
    send({ type: "text", sequence: ++sequence, text: reply });
    send({ type: "completed", sequence: ++sequence });
  };
  submit("one");
  expect(connected.at(-1)!.run).toMatchObject({ session: { providerSessionId: null }, handoff: null });
  finish("First", "provider-1");
  submit("two");
  expect(connected.at(-1)!.run).toMatchObject({ session: { providerSessionId: "provider-1" }, handoff: null });
  finish("Second");
  submit("three", { ...sampleSelection, backendId: "sample-plain" });
  expect(connected.at(-1)!.run).toMatchObject({
    session: { providerSessionId: null },
    handoff: { isTruncated: false, messages: [{ role: "user", text: "Text one" }, { role: "agent", text: "First" }, { role: "user", text: "Text two" }, { role: "agent", text: "Second" }] },
  });
  finish("x".repeat(20_000), "provider-2");
  submit("four");
  const { session, handoff } = connected.at(-1)!.run;
  expect(session.providerSessionId).toBeNull();
  expect(handoff).toMatchObject({ isTruncated: true, messages: [{ role: "agent" }] });
  expect(handoff!.messages[0]!.text).toHaveLength(12_000);
  connected.at(-1)!.send({ type: "session", sequence: 1, providerSessionId: "provider-3", effective: null });
  connected.at(-1)!.send({ type: "failed", sequence: 2, code: "session-lost" });
  submit("five");
  expect(connected.at(-1)!.run.session.providerSessionId).toBeNull();
  expect(JSON.stringify(core.handle({ type: "workspace.get" }))).not.toContain("provider-");
  core.close();
});

test("a run shows what the backend really uses next to what was chosen", () => {
  const { core, connected, submit, runOf } = startManual();
  submit("s");
  connected[1]!.send({ type: "session", sequence: 1, providerSessionId: "provider", effective: { modelId: "sample-brief", thinkingId: null } });
  expect(runOf("s")).toMatchObject({ agent: sampleSelection, effectiveAgent: { backendId: "sample", modelId: "sample-brief", thinkingId: null } });
  core.close();
});

test("a start restores the last known catalog and asks no backend", () => {
  const first = start();
  first.agent.setAvailable("sample-plain", false);
  first.core.close();

  const calls: string[] = [];
  const connector = { ...manual(() => {}), restoreCatalog: () => calls.push("restore"), refreshCatalog: () => calls.push("refresh") };
  const second = start({ connector });
  expect(calls).toEqual(["restore"]);
  second.core.handle({ type: "catalog.refresh" });
  expect(calls).toEqual(["restore", "refresh"]);
  second.core.close();
});

test("a run keeps waiting until its last open request is answered", () => {
  const { core, connected, submit, runOf } = startManual();
  submit("s");
  for (const sequence of [1, 2]) connected[1]!.send({ type: "permission", sequence, requestId: `q${sequence}`, title: "Read", detail: "Read" });
  const answer = (requestId: string) => core.handle({ type: "request.answer", runId: runIdFor("s"), requestId, decision: "allow" });
  answer("q1");
  expect(runOf("s")?.status).toBe("waiting");
  answer("q2");
  expect(runOf("s")?.status).toBe("streaming");
  core.close();
});

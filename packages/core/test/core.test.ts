import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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
import { databasePath } from "./support/database.ts";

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
  const core = Core.start({
    databasePath: databasePath(folder),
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
    { id: fixtureIds.checkout, title: "Passenger types", isTitleProvisional: false, homeProjectId: fixtureIds.oes, linkedProjectIds: [fixtureIds.octave], closedAt: null, agent: null },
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
  const { core, agent, deliverUntilRequest, request, run, workspace } = start();
  deliverUntilRequest();
  expect(run()?.status).toBe("waiting");
  const answer = { type: "request.answer", runId: checkoutRun, requestId: request()!.id, decision: "deny" } as const;
  expect(core.handle({ ...answer, runId: "another-run" })).toEqual({ status: "rejected", reason: "unknown-request" });
  expect(core.handle({ ...answer, decision: "allow-session" })).toEqual({ status: "rejected", reason: "unsupported-decision" });
  expect(core.handle(answer)).toEqual({ status: "accepted" });
  expect(core.handle({ ...answer, decision: "allow" })).toEqual({ status: "rejected", reason: "already-answered" });
  expect(agent.stats.answers).toBe(1);
  agent.deliver(checkoutRun);
  agent.deliver(checkoutRun);
  expect(run()?.status).toBe("completed");
  const replies = workspace().entries.filter((entry) => entry.runId === checkoutRun && entry.role === "agent");
  expect(replies).toHaveLength(2);
  expect(request()).toMatchObject({ status: "denied", afterEntryId: replies[0]!.id });
  expect(replies[1]!.text).toContain("leave the fixtures alone");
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

test("a new agent message starts a separate entry while streamed paragraphs stay together", () => {
  let send: (message: AgentMessage) => void = () => {};
  const { core, workspace } = start({ connector: manual((onMessage) => (send = onMessage)) });
  send({ type: "text", sequence: 1, text: "Checking." });
  send({ type: "text", sequence: 2, text: "\n\nDone", startsMessage: true });
  send({ type: "text", sequence: 3, text: ".\n\nTests passed." });
  send({ type: "completed", sequence: 4 });
  expect(workspace().entries.filter(({ role }) => role === "agent").map(({ text }) => text)).toEqual(["Checking.", "Done.\n\nTests passed."]);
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

test("logs that cannot be looked at, made, written or put aside stop nobody", () => {
  const settings = { profileId: "a", launchId: "l" };
  // A file where the folder should be: neither a look nor a new file works.
  writeFileSync(join(folder, "file"), "");
  // A folder in place of the log: a look works, writing does not.
  mkdirSync(join(folder, "taken.jsonl"));
  // A folder in place of the older log: it cannot be put aside.
  mkdirSync(join(folder, "full.jsonl.1", "inside"), { recursive: true });
  for (const name of ["file/core.jsonl", "missing/core.jsonl", "taken.jsonl", "full.jsonl"]) {
    const record = createDiagnostics(join(folder, name), settings, 300);
    expect(() => {
      for (let sequence = 0; sequence < 10; sequence += 1) record("agent.text", { sequence });
    }, name).not.toThrow();
  }
  expect(statSync(join(folder, "full.jsonl")).size).toBeLessThanOrEqual(300);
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

function scheduledOctie() {
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(new Date(2026,0,5,8,59));
  const result = startManual();
  const {core,workspace}=result;
  const projectId=workspace().projects[0]!.id;
  const template={id:"review",name:"Scout",role:"Reader",instructions:"Review",read:"Notes",result:"Report",model:sampleSelection,
    schedule:{days:[1],start:"09:00",interval:60 as const,end:"17:00"}};
  core.handle({type:"octies.save",template});
  const assign=(cap:number)=>core.handle({type:"octies.assign",projectId,templateId:template.id,overrides:{cap}});
  assign(10);
  vi.setSystemTime(new Date(2026,0,5,9));
  core.octieRuns.tick();
  return {...result,assign,session:()=>workspace().discussions.find(d=>d.octie)!};
}

const octieUsage = { inputTokens:9,outputTokens:1,totalTokens:10,cachedTokens:null,costUsd:null,models:null,leftOut:null };

test("an unanswered run can be ended without granting a read or reviving on a late answer",()=>{
  const {core,session,connected}=scheduledOctie();
  try {
    const {send,run}=connected[1]!;
    send({type:"permission",sequence:1,requestId:"outside",title:"Read",detail:"One file",canAllowSession:true});
    const discussionId=session().id;
    expect(session().octie?.status).toBe("waiting");
    const answer={type:"request.answer",requestId:"outside",runId:run.runId} as const;
    expect(core.handle({...answer,decision:"allow-session"}).status).toBe("rejected");
    expect(core.handle({type:"discussion.close",discussionId}).status).toBe("accepted");
    expect(core.handle({...answer,decision:"allow"}).status).toBe("rejected");
    core.octieRuns.tick();
    expect(session().octie?.status).toBe("ended");
    expect(session().closedAt).not.toBeNull();
  } finally {core.close();}
});

test("permission answers during a dual limit wait for explicit Continue",()=>{
  const {core,session,connected,assign}=scheduledOctie();
  try {
    const budget={tokens:10,day:1,time:"00:00",zone:"local",concurrency:3};
    core.handle({type:"octies.budget",budget});
    const {send,run}=connected[1]!;
    send({type:"usage",sequence:1,usage:octieUsage});
    send({type:"permission",sequence:2,requestId:"outside",title:"Read",detail:"One file"});
    const discussionId=session().id;
    expect(core.handle({type:"request.answer",runId:run.runId,requestId:"outside",decision:"allow"}).status).toBe("accepted");
    expect(session().octie?.status).toBe("pending");
    assign(25);
    expect(core.handle({type:"octies.continue",discussionId})).toBe(false);
    core.handle({type:"octies.budget",budget:{...budget,tokens:30}});
    expect(session().octie?.status).toBe("pending");
    expect(core.handle({type:"octies.continue",discussionId})).toBe(true);
    expect(session().octie?.status).toBe("running");
    expect(connected).toHaveLength(2);
    send({type:"completed",sequence:3});
    expect(session().octie?.status).toBe("completed");
  } finally {core.close();}
});

test("a failed run keeps its outcome at the cap and blocks the next scheduled time",()=>{
  const {core,session,connected}=scheduledOctie();
  try {
    const {send}=connected[1]!;
    send({type:"text",sequence:1,text:"Partial result"});
    send({type:"usage",sequence:2,usage:octieUsage});
    send({type:"failed",sequence:3,code:"backend-error"});
    vi.setSystemTime(new Date(2026,0,5,10));
    core.octieRuns.tick();
    expect(session().octie).toMatchObject({status:"failed",skipped:1,tokens:10});
    expect(connected).toHaveLength(2);
  } finally {core.close();}
});

test("a completed Octie at its cap remains open and closed follow-ups use regular accounting",async()=>{
  const {core,connected,session}=scheduledOctie();
  try {
    expect(session().octie?.status).toBe("running");
    const { send }=connected[1]!;
    send({type:"usage",sequence:1,usage:octieUsage});
    send({type:"usage",sequence:2,usage:octieUsage});
    send({type:"completed",sequence:3});
    expect(session().octie).toMatchObject({tokens:10,status:"completed"});
    await Promise.resolve();
    await Promise.resolve();
    vi.setSystemTime(new Date(2026,0,5,11,15));
    core.octieRuns.tick();
    expect(session().octie?.skipped).toBe(2);
    expect(connected).toHaveLength(2);
    const discussionId=session().id;
    expect(core.handle({type:"discussion.close",discussionId})).toMatchObject({status:"accepted"});
    core.octieRuns.tick();
    expect(connected).toHaveLength(2);
    expect(core.handle({type:"message.submit",discussionId,submissionId:"more",text:"Explain",selection:sampleSelection})).toMatchObject({status:"accepted"});
    connected[2]!.send({type:"usage",sequence:1,usage:octieUsage});
    connected[2]!.send({type:"completed",sequence:2});
    expect(core.handle({type:"octies.get"}).used).toBe(10);
    expect(session().closedAt).not.toBeNull();
    vi.setSystemTime(new Date(2026,0,5,12));
    core.octieRuns.tick();
    expect(connected).toHaveLength(4);
    core.handle({type:"discussion.reopen",discussionId});
    expect(core.handle({type:"workspace.get"}).discussions.find(d=>d.id===discussionId)?.closedAt).not.toBeNull();
  } finally {core.close();}
});

test("cap recovery requires one explicit continuation of the existing transcript",()=>{
  const {core,connected,session,assign}=scheduledOctie();
  try {
    const { send }=connected[1]!;
    send({type:"usage",sequence:1,usage:octieUsage});
    send({type:"failed",sequence:2,code:"token-limit"});
    const discussionId=session().id;
    expect(session().octie?.status).toBe("pending");
    expect(core.handle({type:"message.submit",discussionId,submissionId:"pending-prompt",text:"Include links",selection:sampleSelection})).toMatchObject({status:"accepted",isQueued:true});
    assign(20);
    expect(connected).toHaveLength(2);
    expect(core.handle({type:"octies.continue",discussionId})).toBe(true);
    expect(core.handle({type:"octies.continue",discussionId})).toBe(false);
    expect(connected[2]?.run.discussionId).toBe(discussionId);
    expect(connected[2]?.run.prompt).toContain("Include links");
  } finally {core.close();}
});

test("sample data keeps its origin, also when the user has chosen another agent", () => {
  const { core, connected, submit } = startManual();
  submit("s");
  expect(connected.map(({ run }) => [run.discussionId, run.origin])).toEqual([
    [checkout, "scenario"],
    [diagnosticsId, "user"],
  ]);
  core.close();
});

test("the next message says which requests nobody answered, and an answer counts as one", () => {
  const { core, connected, submit } = startManual();
  const turn = (name: string, answer?: "deny") => {
    submit(name);
    const { run, send } = connected.at(-1)!;
    send({ type: "session", sequence: 1, providerSessionId: "provider-1", effective: { modelId: null, thinkingId: null } });
    send({ type: "permission", sequence: 2, requestId: `q-${name}`, title: `touch "${name}"`, detail: "" });
    if (answer) core.handle({ type: "request.answer", runId: run.runId, requestId: `q-${name}`, decision: answer });
    send({ type: answer ? "completed" : "disconnected", sequence: 3 });
    return run.prompt;
  };
  expect(turn("first")).not.toContain("Nobody answered");
  const second = turn("second", "deny");
  expect(second).toContain(String.raw`Nobody answered these requests before your last turn ended: ["touch \"first\""]. That is neither a permission nor a denial.`);
  expect(second).toContain("Text second");
  expect(turn("third")).not.toContain("Nobody answered");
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

test("recent activity updates in place and saves one final row after a run", () => {
  const { core, connected, submit, runOf } = startManual();
  submit("s");
  const { send } = connected[1]!;
  const call = { type: "activity", activityId: "a", tool: "read", title: "Read a file" } as const;
  send({ ...call, sequence: 1, status: "running" });
  expect(runOf("s")?.activity).toEqual([{ id: "a", title: call.title, status: "running" }]);
  send({ ...call, sequence: 2, status: "completed" });
  expect(runOf("s")?.activity).toEqual([{ id: "a", title: call.title, status: "completed" }]);
  send({ type: "completed", sequence: 3 });
  expect(runOf("s")?.activity).toBeUndefined();
  expect(core.handle({ type: "activity.list", runId: runOf("s")!.id })).toMatchObject([{ title: call.title, status: "completed" }]);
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
  const connector = { ...manual(() => {}), restoreCatalog: () => calls.push("restore"), refreshCatalog: () => void calls.push("refresh") };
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

test("what Octave blocked keeps its place, asks nobody, and is no answer of the person", () => {
  const { core, connected, submit, runOf, workspace } = startManual();
  submit("s");
  const send = (message: object) => connected[1]!.send(message as AgentMessage);
  send({ type: "text", sequence: 1, text: "Before" });
  send({ type: "blocked", sequence: 2, requestId: "b", title: "Edit /shop/README.md" });
  send({ type: "text", sequence: 3, text: "After" });
  expect(runOf("s")?.status).toBe("streaming");
  const entries = workspace().entries.filter(({ runId, role }) => runId === runIdFor("s") && role === "agent");
  expect(entries.map(({ text }) => text)).toEqual(["Before", "After"]);
  expect(workspace().requests.find(({ id }) => id === "b")).toMatchObject({ status: "blocked", title: "Edit /shop/README.md", afterEntryId: entries[0]!.id });
  expect(core.handle({ type: "request.answer", runId: runIdFor("s"), requestId: "b", decision: "allow" })).toMatchObject({ status: "rejected" });
  send({ type: "permission", sequence: 4, requestId: "o", title: "cp a b", detail: "", outsideSandbox: true });
  send({ type: "permission", sequence: 5, requestId: "i", title: "cp a b", detail: "" });
  expect(workspace().requests.find(({ id }) => id === "o")).toMatchObject({ status: "pending", outsideSandbox: true });
  expect(workspace().requests.find(({ id }) => id === "i")).not.toHaveProperty("outsideSandbox");
  core.close();
});

function titleConversation() {
  const calls: { send: (message: AgentMessage) => void; run: AgentRun }[] = [];
  const { core, workspace } = start({ connector: manual((send, run) => calls.push({ send, run })) });
  const discussionId = "garden";
  core.handle({ type: "discussion.create", projectId: fixtureIds.oes, discussionId });
  return {
    core,
    title: () => workspace().discussions.find(({ id }) => id === discussionId)?.title,
    reply: () => workspace().entries.filter((entry) => entry.discussionId === discussionId && entry.role === "agent").map(({ text }) => text),
    rename: (title: string) => core.handle({ type: "discussion.rename", discussionId, title }),
    submit: (text: string) => {
      const before = calls.length;
      core.handle({ type: "message.submit", discussionId, submissionId: `garden-${before}`, text, selection: sampleSelection });
      expect(calls).toHaveLength(before + 1);
      return calls.at(-1)!;
    },
  };
}

test("a split private title stays out of the reply and a tentative topic can become specific once", () => {
  const { core, title, submit, reply } = titleConversation();
  const first = submit("Any ideas?\nLet's brainstorm");
  expect(title()).toBe("Any ideas?");
  expect(first.run.titleInstruction).toContain("octave-title");
  first.send({ type: "text", sequence: 1, text: "[[octave-ti" });
  expect(reply()).toEqual([]);
  first.send({ type: "text", sequence: 2, text: "tle:?:Ideas for planting]]\r\n\r\nWhere?" });
  expect(reply()).toEqual(["Where?"]);
  first.send({ type: "completed", sequence: 3 });
  expect(title()).toBe("Ideas for planting");
  const second = submit("On my balcony");
  expect(second.run.titleInstruction).toContain("refine");
  second.send({ type: "text", sequence: 1, text: "[[octave-title:?:Balcony herb garden]]\nTry basil." });
  second.send({ type: "completed", sequence: 2 });
  expect(title()).toBe("Balcony herb garden");
  const third = submit("What else?");
  expect(third.run.titleInstruction).toBeUndefined();
  third.send({ type: "text", sequence: 1, text: "[[octave-title:Another new title]]\nMint." });
  third.send({ type: "completed", sequence: 2 });
  expect(title()).toBe("Balcony herb garden");
  expect(reply()).toEqual(["Where?", "Try basil.", "Mint."]);
  core.close();
});

test.each(["rename", "failed", "invalid"])("the title survives %s during generation", (reason) => {
  const { core, title, submit, rename, reply } = titleConversation();
  const { send } = submit("Plants");
  send({ type: "text", sequence: 1, text: `[[octave-title:${reason === "invalid" ? " " : "Indoor herb garden"}]]\nTry mint.` });
  if (reason === "rename") rename("My choice");
  send(reason === "failed" ? { type: "failed", sequence: 2, code: "backend-error" } : { type: "completed", sequence: 2 });
  expect(title()).toBe(reason === "rename" ? "My choice" : "Plants");
  expect(reply()).toEqual(["Try mint."]);
  core.close();
});

test("only a message boundary lets a split private title follow progress", () => {
  const { core, title, submit, reply } = titleConversation();
  const { send } = submit("Plants");
  send({ type: "text", sequence: 1, text: "Checking." });
  send({ type: "text", sequence: 2, text: "\n[[octave-title:Example only]]" });
  send({ type: "text", sequence: 3, startsMessage: true, text: "\n\nComparing." });
  const progress = ["Checking.\n[[octave-title:Example only]]", "Comparing."];
  send({ type: "text", sequence: 4, startsMessage: true, text: "\n\n[[octave-ti" });
  expect(reply()).toEqual(progress);
  send({ type: "text", sequence: 5, text: "tle:Growing basil indoors]]" });
  expect(reply()).toEqual(progress);
  expect(title()).toBe("Plants");
  send({ type: "text", sequence: 6, text: "\nTry basil." });
  send({ type: "completed", sequence: 7 });
  expect(reply()).toEqual([...progress, "Try basil."]);
  expect(title()).toBe("Growing basil indoors");
  core.close();
});

test("replay restores a pending private title and the answer after progress", () => {
  const first = titleConversation();
  const { run, send } = first.submit("Plants");
  const history: AgentMessage[] = [
    { type: "text", sequence: 1, text: "Checking." },
    { type: "text", sequence: 2, startsMessage: true, text: "\n\n[[octave-ti" },
    { type: "text", sequence: 3, text: "tle:Growing basil" },
  ];
  history.forEach(send);
  first.core.close();

  let deliver!: typeof send;
  const connector = manual((receive, request) => {
    if (!request.resume) return;
    history.forEach(request.resume.restore);
    deliver = receive;
  });
  connector.resume = id => id === run.connectionId ? run : undefined;
  const { core, workspace } = start({ connector });
  deliver({ type: "text", sequence: 4, text: " indoors]]\nTry basil." });
  deliver({ type: "completed", sequence: 5 });
  expect(workspace().discussions.find(d => d.id === run.discussionId)?.title).toBe("Growing basil indoors");
  expect(workspace().entries.filter(e => e.runId === run.runId && e.role === "agent").map(e => e.text)).toEqual(["Checking.", "Try basil."]);
  core.close();
});

test("a restart takes up a running agent that accepts tools", () => {
  const first = titleConversation();
  const { run, send } = first.submit("Plants");
  send({ type: "text", sequence: 1, text: "Checking." });
  first.core.close();

  let deliver!: typeof send;
  const connector = manual((receive) => (deliver = receive));
  connector.offersTool = () => true;
  connector.resume = id => id === run.connectionId ? run : undefined;
  const { core, workspace } = start({ connector });
  deliver({ type: "completed", sequence: 2 });
  expect(workspace().runs.find(({ id }) => id === run.runId)?.status).toBe("completed");
  core.close();
});

test("a title example inside a message stays visible and doesn't trigger another request", () => {
  const { core, title, submit, reply } = titleConversation();
  const { send } = submit("Plants");
  send({ type: "text", sequence: 1, text: "Example:\n" });
  send({ type: "text", sequence: 2, text: "[[octave-title:Growing basil indoors]]\n" });
  send({ type: "completed", sequence: 3 });
  expect(reply()).toEqual(["Example:\n[[octave-title:Growing basil indoors]]\n"]);
  expect(title()).toBe("Plants");
  expect(submit("More").run.titleInstruction).toBeUndefined();
  core.close();
});

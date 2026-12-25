import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ScenarioName, WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ScriptedAgent, type AgentConnector, type AgentMessage } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import { createDiagnostics, type DiagnosticDetails } from "../src/diagnostics.ts";
import { runIdFor } from "../src/ids.ts";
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

test("the empty scenario starts without projects", () => {
  const { core, workspace } = start({ scenario: "empty" });
  expect(workspace()).toMatchObject({ projects: [], discussions: [], entries: [], runs: [] });
  core.close();
});

test("a shared discussion exists once, with its home and linked project", () => {
  const { core, workspace } = start();
  expect(workspace().discussions.filter(({ id }) => id === fixtureIds.checkout)).toEqual([
    { id: fixtureIds.checkout, title: "Passenger types", homeProjectId: fixtureIds.oes, linkedProjectIds: [fixtureIds.octave] },
  ]);
  core.close();
});

test("the same submission has one run, and its ID cannot be reused for something else", () => {
  const { core, agent, workspace } = start();
  const submit = (text: string) => core.handle({ type: "message.submit", discussionId: fixtureIds.diagnostics, submissionId: "s", text });
  expect(submit("Hello")).toEqual({ status: "accepted", runId: runIdFor("s"), duplicate: false });
  expect(submit("Hello")).toEqual({ status: "accepted", runId: runIdFor("s"), duplicate: true });
  expect(submit("Other")).toEqual({ status: "rejected", reason: "submission-conflict" });
  expect(workspace().runs).toHaveLength(2);
  expect(agent.stats.connections).toBe(2);
  core.close();
});

test("a discussion has one live run at a time", () => {
  const { core } = start();
  expect(core.handle({ type: "message.submit", discussionId: fixtureIds.checkout, submissionId: "s", text: "More" })).toEqual({ status: "rejected", reason: "run-active" });
  core.close();
});

test("sending clears the draft that was sent, and keeps one that changed since", () => {
  const { core, workspace } = start();
  const { checkout, diagnostics } = fixtureIds;
  core.handle({ type: "draft.save", discussionId: checkout, text: "Other discussion" });
  core.handle({ type: "draft.save", discussionId: diagnostics, text: "Typed later" });
  core.handle({ type: "message.submit", discussionId: diagnostics, submissionId: "s1", text: "Sent" });
  expect(workspace().drafts).toEqual({ [checkout]: "Other discussion", [diagnostics]: "Typed later" });
  core.close();

  const again = start();
  again.core.handle({ type: "message.submit", discussionId: diagnostics, submissionId: "s2", text: "Typed later" });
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
  const { core, run, reply } = start({ connector: { connect: (_run, onMessage) => ((send = onMessage), { answer() {}, close() {} }) } });
  send({ type: "text", sequence: 1, text: "One" });
  send({ type: "text", sequence: 3, text: "Three" });
  expect(run()?.status).toBe("interrupted");
  expect(reply()).toBe("One");
  core.close();
});

test("agent text loses characters that the database cannot return", () => {
  let send: (message: AgentMessage) => void = () => {};
  const { core, reply } = start({ connector: { connect: (_run, onMessage) => ((send = onMessage), { answer() {}, close() {} }) } });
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

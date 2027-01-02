import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { briefLines, briefOf, briefSections, emptyBrief, parkInDocument, renderBrief, type AgentSelection, type Brief, type BriefDraft, type CoreCommand, type WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ScriptedAgent, type AgentMessage, type Step } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import { runIdFor } from "../src/ids.ts";
import { sampleSelection } from "../src/sample-catalog.ts";
import { fixtureIds, scenarios } from "../src/scenarios.ts";
import { databasePath } from "./support/database.ts";

const { checkout, diagnostics, checkoutSubmission } = fixtureIds;
const run = runIdFor(checkoutSubmission);
let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-briefs-"));
});
afterEach(() => rmSync(folder, { recursive: true }));

const sectionsOf = (brief: Brief) => briefSections.map((section) => (section === "goal" ? brief.goal : briefLines(brief[section])));

function start({ cancelTimeout }: { cancelTimeout?: number } = {}) {
  const events: WorkspaceEvent[] = [];
  const records: { name: string; fields: object | undefined }[] = [];
  const scenario = scenarios["busy-workspace"];
  const agent = new ScriptedAgent({ script: scenario.script });
  const core = Core.start({ databasePath: databasePath(folder), scenario, agent, record: (name, fields) => records.push({ name, fields }), onEvent: (event) => events.push(event), ...(cancelTimeout !== undefined && { cancelTimeout }) });
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  const workspace = () => handle({ type: "workspace.get" });
  const deliver = (id: string, steps: number) => {
    for (let step = 0; step < steps; step += 1) agent.deliver(id);
  };
  return {
    deliver,
    core,
    agent,
    events,
    records,
    handle,
    workspace,
    draft: (draftId = "draft", brief: Brief = emptyBrief, selection: AgentSelection = sampleSelection) => handle({ type: "brief.draft", discussionId: checkout, draftId, selection, brief }),
    found: (draftId = "draft") => workspace().briefWork.drafts.find(({ id }) => id === draftId) as BriefDraft,
    /** Ends the first exchange, so there is something to read. */
    finishRun: (steps = 6) => {
      deliver(run, steps);
      const request = workspace().requests.find(({ status }) => status === "pending")!;
      handle({ type: "request.answer", runId: run, requestId: request.id, decision: "deny" });
      deliver(run, 2);
    },
    brief: () => {
      const saved = workspace().briefs[checkout] ?? emptyBrief;
      return briefOf(saved, saved.plan?.current);
    },
    markdown: (brief: Brief) => {
      const { discussions, projects, decisions } = workspace();
      return renderBrief({ discussion: discussions.find(({ id }) => id === checkout)!, projects, decisions: decisions.filter(({ discussionId }) => discussionId === checkout), brief });
    },
  };
}

const answer = (more: object = {}): Step[] => [{ type: "text", text: JSON.stringify({ goal: { text: "Ask for the type", sources: ["m1"] }, openQuestions: [], acceptanceChecks: [], ruledOut: [], parked: [], ...more }) }, { type: "completed" }];

test("a draft suggests, and leaves the brief, the runs and the session of the discussion alone", () => {
  const { core, deliver, draft, found, agent, workspace, finishRun, brief } = start();
  finishRun();
  const before = workspace();
  const mine = { ...emptyBrief, parked: "Mine" };
  expect(draft("draft", mine)).toEqual({ status: "accepted", duplicate: false });
  expect(draft("draft", mine)).toEqual({ status: "accepted", duplicate: true });
  expect(draft("other")).toEqual({ status: "rejected", problem: { reason: "draft-active" } });
  expect(found()).toMatchObject({ status: "running", base: { parked: "Mine" }, agent: sampleSelection });
  agent.setNextDraft(answer());
  deliver("draft", 2);
  expect(found()).toMatchObject({ status: "completed", failure: null });
  expect(found().proposal!.openQuestions.length).toBeGreaterThan(0);
  const { runs, entries, requests, steers } = workspace();
  expect({ runs, entries, requests, steers }).toEqual({ runs: before.runs, entries: before.entries, requests: before.requests, steers: before.steers });
  expect(sectionsOf(brief())).toEqual(sectionsOf(mine));
  core.close();
});

test("a running discussion is neither read nor disturbed", () => {
  const { core, deliver, handle, draft, workspace, agent, finishRun, found } = start();
  deliver(run, 2);
  expect(handle({ type: "brief.inspect", discussionId: checkout, selection: sampleSelection, excludedDecisionIds: [], includedNoteIds: [] })).toMatchObject({ status: "loaded", problem: { reason: "nothing-to-read" }, input: { sources: [], omitted: { unfinishedMessages: 2 } } });
  expect(draft()).toEqual({ status: "rejected", problem: { reason: "nothing-to-read" } });
  handle({ type: "decision.save", decision: { id: "x", discussionId: checkout, sourceEntryId: null, text: "Missing means adult", rationale: "", status: "active" } });
  agent.setNextDraft(answer({ goal: null, parked: [{ text: "Groups", sources: ["d1"] }] }));
  expect(draft()).toMatchObject({ status: "accepted" });
  expect(agent.stats).toMatchObject({ connections: 2, cancellations: 0 });
  expect(agent.lastDraftPrompt).not.toContain("Checkout needs to know");
  deliver("draft", 2);
  expect(found()).toMatchObject({ status: "completed" });
  finishRun(4);
  expect(workspace().runs.find(({ id }) => id === run)?.status).toBe("completed");
  core.close();
});

test("a reply that comes after edits changes none of them", () => {
  const { core, deliver, handle, draft, agent, brief, found, finishRun } = start();
  finishRun();
  agent.setNextDraft(answer());
  draft();
  handle({ type: "brief.save", discussionId: checkout, brief: { ...emptyBrief, goal: "Written meanwhile" } });
  handle({ type: "discussion.choose-agent", discussionId: checkout, agent: { ...sampleSelection, backendId: "sample-plain", modelId: null, thinkingId: null } });
  deliver("draft", 2);
  expect(brief().goal).toBe("Written meanwhile");
  expect(found()).toMatchObject({ status: "completed", base: { goal: "" }, agent: sampleSelection });

  const added = { ...brief(), goal: "Written meanwhile\n\nAsk for the type" };
  expect(handle({ type: "brief.choose", draftId: "draft", section: "goal", choice: "added", brief: added })).toEqual({ status: "accepted" });
  expect(brief()).toEqual(added);
  expect(found().choices).toEqual({ goal: "added" });
  handle({ type: "brief.choose", draftId: "draft", section: "goal", choice: null, brief: added });
  expect(found().choices).toEqual({});
  expect(handle({ type: "brief.choose", draftId: "draft", section: "parked", choice: "kept", brief: added })).toEqual({ status: "rejected", reason: "not-offered" });
  core.close();
});

test.each<[string, Step[], string]>([
  ["is not JSON", [{ type: "text", text: "Sure! Here is a brief." }, { type: "completed" }], "unreadable-reply"],
  ["invents its sources", answer({ goal: { text: "Made up", sources: ["m99"] } }), "unsupported-claims"],
  ["breaks off", [{ type: "text", text: '{"goal":' }, { type: "disconnected" }], "disconnected"],
  ["reports a failure", [{ type: "failed", code: "usage-limit" }], "usage-limit"],
])("a reply that %s fails once, and is not asked for again", (_, steps, failure) => {
  const { core, deliver, draft, agent, found, brief, finishRun, records } = start();
  finishRun();
  agent.setNextDraft(steps);
  const { connections } = agent.stats;
  const mine = { ...emptyBrief, goal: "Mine" };
  draft("draft", mine);
  deliver("draft", steps.length);
  expect(found()).toMatchObject({ status: "failed", failure, proposal: null });
  expect(sectionsOf(brief())).toEqual(sectionsOf(mine));
  expect(agent.stats.connections).toBe(connections + 1);
  expect(JSON.stringify(records)).not.toContain("Made up");
  core.close();
});

test("an agent that reaches for a tool is stopped, and nothing of its reply is used", () => {
  const { core, deliver, draft, agent, found, finishRun, workspace } = start({ cancelTimeout: 20 });
  finishRun();
  const { requests } = workspace();
  agent.setNextDraft([{ type: "permission", title: "Run", detail: "ls", allowed: [], denied: answer() }]);
  draft();
  deliver("draft", 1);
  return vi.waitFor(() => {
    expect(found()).toMatchObject({ status: "failed", failure: "used-tool", proposal: null });
    expect(workspace().requests).toEqual(requests);
  }).finally(() => core.close());
});

test("stopping drops the reply, also one that is complete by then, but keeps what it used", () => {
  const { core, handle, draft, agent, found, finishRun, workspace } = start();
  finishRun();
  let send!: (message: AgentMessage) => void;
  let isAsked = false;
  // Finishes its reply although it was asked to stop.
  vi.spyOn(agent, "connectIsolated").mockImplementationOnce((_run, onMessage) => ((send = onMessage), { answer: () => {}, cancel: () => (isAsked = true), close: () => {} }));
  draft();
  const { sequence } = workspace();
  expect(handle({ type: "brief.cancel-draft", draftId: "draft" })).toEqual({ status: "accepted" });
  expect(found().status).toBe("stopping");
  expect(isAsked).toBe(true);
  const usage = { inputTokens: 10, cachedTokens: 0, outputTokens: 2, totalTokens: 12, costUsd: null, models: null, leftOut: null };
  send({ type: "text", text: '{"goal":null,"openQuestions":[],"acceptanceChecks":[],"ruledOut":[],"parked":[]}', sequence: 1 });
  send({ type: "usage", usage, sequence: 2 });
  send({ type: "completed", sequence: 3 });
  expect(found()).toMatchObject({ status: "cancelled", failure: null, proposal: null, usage });
  expect(workspace().sequence).toBeGreaterThan(sequence);
  send({ type: "failed", code: "backend-error", sequence: 4 });
  expect(found().status).toBe("cancelled");
  expect(handle({ type: "brief.cancel-draft", draftId: "draft" })).toEqual({ status: "rejected", reason: "already-finished" });
  expect(handle({ type: "brief.cancel-draft", draftId: "none" })).toEqual({ status: "rejected", reason: "unknown-draft" });
  expect(draft("again")).toMatchObject({ status: "accepted" });
  core.close();
});

test("a failed draft leaves the suggestions of the one before", () => {
  const { core, deliver, draft, agent, finishRun, workspace } = start();
  finishRun();
  draft("first");
  deliver("first", 2);
  agent.setNextDraft([{ type: "text", text: "No" }, { type: "completed" }]);
  draft("second");
  deliver("second", 2);
  expect(workspace().briefWork.drafts.map(({ id, status, proposal }) => [id, status, proposal !== null])).toEqual([["first", "completed", true], ["second", "failed", false]]);
  core.close();
});

test("an agent that cannot work without tools gets nothing", () => {
  const { core, draft, agent, finishRun, handle } = start();
  finishRun();
  const { connections } = agent.stats;
  expect(draft("draft", emptyBrief, { backendId: "sample-plain", modelId: null, thinkingId: null })).toEqual({ status: "rejected", problem: { reason: "drafting-unsupported" } });
  expect(handle({ type: "brief.inspect", discussionId: checkout, selection: null, excludedDecisionIds: [], includedNoteIds: [] })).toMatchObject({ problem: { reason: "no-agent" } });
  expect(draft("draft", emptyBrief, { backendId: "gone", modelId: null, thinkingId: null })).toMatchObject({ problem: { reason: "unknown-backend" } });
  expect(agent.stats.connections).toBe(connections);
  core.close();
});

test("a draft that was on its way when Octave ended has failed, and is not sent again", () => {
  const first = start();
  first.finishRun();
  first.draft("draft", { ...emptyBrief, goal: "Kept" });
  first.core.close();
  const second = start();
  expect(second.found()).toMatchObject({ status: "failed", failure: "app-stopped" });
  expect(second.brief().goal).toBe("Kept");
  expect(second.agent.stats.connections).toBe(0);
  expect(second.records).toContainEqual({ name: "brief.failed", fields: expect.objectContaining({ reason: "app-stopped" }) });
  second.core.close();
});

test("a discussion with a draft on its way stays open", () => {
  const { core, deliver, handle, draft, finishRun } = start();
  finishRun();
  draft();
  expect(handle({ type: "discussion.close", discussionId: checkout })).toEqual({ status: "rejected", reason: "draft-active" });
  deliver("draft", 2);
  expect(handle({ type: "discussion.close", discussionId: checkout })).toEqual({ status: "accepted" });
  core.close();
});

test("a ready brief never changes, whatever happens to its draft and decisions", () => {
  const first = start();
  first.finishRun();
  const decision = { id: "x", discussionId: checkout, sourceEntryId: `${run}-request`, text: "Missing means adult", rationale: "", status: "active" as const };
  first.handle({ type: "decision.save", decision });
  const references = [{ kind: "message" as const, id: `${run}-request` }];
  const brief: Brief = { ...emptyBrief, goal: "Ask for the type", parked: "Later", evidence: [{ section: "goal", text: "Ask for the type", references }, { section: "parked", text: "Gone", references }] };
  const markdown = first.markdown(brief);
  const approve = { type: "brief.approve", discussionId: checkout, revisionId: "r1", brief, markdown } as const;
  expect(first.handle({ ...approve, brief: { ...brief, goal: " " } })).toEqual({ status: "rejected", reason: "goal-missing" });
  expect(first.handle({ ...approve, markdown: `${markdown} ` })).toEqual({ status: "rejected", reason: "out-of-date" });
  expect(first.handle(approve)).toEqual({ status: "accepted" });
  expect(first.handle(approve)).toEqual({ status: "accepted" });
  const [ready] = first.workspace().briefWork.revisions;
  expect(ready).toMatchObject({ number: 1, title: "Passenger types", markdown, evidence: [{ section: "goal" }], decisions: [{ decisionId: "x", sourceEntryId: `${run}-request` }] });

  first.handle({ type: "brief.save", discussionId: checkout, brief: { ...brief, goal: "Something else" } });
  first.handle({ type: "decision.save", decision: { ...decision, text: "Changed", status: "withdrawn" } });
  first.handle({ type: "discussion.rename", discussionId: checkout, title: "Renamed" });
  first.core.close();

  const second = start();
  expect(second.workspace().briefWork.revisions).toEqual([ready]);
  const next = second.brief();
  expect(second.handle({ ...approve, revisionId: "r2", brief: next, markdown: second.markdown(next) })).toEqual({ status: "accepted" });
  expect(second.workspace().briefWork.revisions.map(({ number }) => number)).toEqual([1, 2]);
  expect(second.handle({ ...approve, discussionId: diagnostics })).toEqual({ status: "rejected", reason: "id-conflict" });
  second.core.close();
  const database = new DatabaseSync(join(folder, "octave.db"));
  expect(() => database.exec("UPDATE brief_revisions SET markdown = 'x'")).toThrow();
  database.close();
});

test("the agent splits a brief with questions, a parked question stays in its own brief, and both survive a restart", () => {
  const first = start();
  const original = { ...emptyBrief, goal: "Retry and check less.", openQuestions: "How many retries?\nHow long to reuse a check?" };
  expect(first.handle({ type: "brief.save", discussionId: diagnostics, brief: original })).toEqual({ status: "accepted" });
  const brief = () => first.workspace().briefs[diagnostics]!;
  const outcomes = [
    { id: "retry", title: "Retry", requires: [], mockups: [], document: "Retry.\n\n## Open questions\n- How many retries?\n\n## Acceptance checks\n- [ ] Retries once" },
    { id: "checks", title: "Checks", requires: [], mockups: [], document: "Check less.\n\n## Open questions\n- How long to reuse a check?" },
  ];
  const save = (next: Brief) => first.handle({ type: "brief.save", discussionId: diagnostics, brief: next });
  expect(save({ ...brief(), plan: { branch: "main", outcomes } })).toEqual({ status: "accepted" });
  const split = brief();

  // Without the plan, it would be the save of a window that does not know about the split.
  const single = { ...briefOf({ ...split, plan: undefined! }, undefined), artifacts: [{ kind: "outcome", id: "brief-1", label: "Retry", revision: null }] };
  expect(save({ ...single, openQuestions: "" })).toEqual({ status: "rejected", reason: "out-of-date" });

  const parked = split.plan!.outcomes.map((outcome) => outcome.id === "retry" ? { ...outcome, document: parkInDocument(outcome.document, "How many retries?") } : outcome);
  expect(save({ ...split, plan: { ...split.plan!, outcomes: parked } })).toEqual({ status: "accepted" });
  // The windows get the new text with the event, so their count follows.
  expect(first.events.findLast(({ type }) => type === "brief.changed")).toMatchObject({ brief: { plan: { outcomes: [{ document: "Retry.\n\n## Acceptance checks\n- [ ] Retries once\n\n## Parked for later\n- How many retries?" }, { document: outcomes[1]!.document }] } } });
  expect(save({ ...split, plan: split.plan! })).toEqual({ status: "rejected", reason: "out-of-date" });
  first.core.close();
  expect(start().workspace().briefs[diagnostics]!.plan!.outcomes.map(({ document }) => document)).toEqual([parked[0]!.document, outcomes[1]!.document]);
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyBrief, type CoreCommand, type ScenarioName, type WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ScriptedAgent } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import { runIdFor } from "../src/ids.ts";
import { sampleSelection } from "../src/sample-catalog.ts";
import { fixtureIds, scenarios } from "../src/scenarios.ts";
import { databasePath } from "./support/database.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-workspace-"));
});
afterEach(() => rmSync(folder, { recursive: true }));

function start(scenario: ScenarioName = "empty") {
  const events: WorkspaceEvent[] = [];
  const agent = new ScriptedAgent({ script: scenarios[scenario].script });
  const core = Core.start({ databasePath: databasePath(folder), scenario: scenarios[scenario], agent, record: () => {}, onEvent: (event) => events.push(event) });
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  return {
    core,
    agent,
    events,
    handle,
    workspace: () => handle({ type: "workspace.get" }),
    submit: (discussionId: string, submissionId: string, text = "Hello") => handle({ type: "message.submit", discussionId, submissionId, text, selection: sampleSelection }),
    finish: (submissionId: string) => {
      for (let step = 0; step < 4; step += 1) agent.deliver(runIdFor(submissionId));
    },
  };
}

const newProject = { type: "project.create", projectId: "p", discussionId: "d", name: "Octave", color: "#6d5bd0", agentOverride: null } as const;

test("a project needs only a name, and starts with one discussion", () => {
  const { core, handle, workspace } = start();
  expect(handle(newProject)).toEqual({ status: "accepted" });
  expect(handle(newProject)).toEqual({ status: "accepted" });
  expect(handle({ ...newProject, discussionId: "other" })).toEqual({ status: "rejected", reason: "id-conflict" });
  expect(workspace()).toMatchObject({ projects: [{ id: "p", name: "Octave" }], discussions: [{ id: "d", homeProjectId: "p" }], older: { d: null } });
  expect(workspace().projects).toHaveLength(1);
  core.close();
});

test("the first message names a discussion, and a name the user gave stays", () => {
  const { core, handle, workspace, submit, finish } = start();
  handle(newProject);
  submit("d", "one", "\n  How should the   sidebar show projects that have no open discussion at the moment?\nMore");
  expect(workspace().discussions[0]?.title).toBe("How should the sidebar show projects that have no open…");
  finish("one");
  submit("d", "two", "Another text");
  expect(workspace().discussions[0]?.title).toMatch(/^How should/);

  handle({ type: "discussion.create", discussionId: "e", projectId: "p" });
  handle({ type: "discussion.rename", discussionId: "e", title: "Mine" });
  submit("e", "three");
  expect(workspace().discussions).toMatchObject([{ id: "e", title: "Mine" }, { id: "d" }]);
  core.close();
});

test("a session note stays with its session and out of the conversation", () => {
  const first = start();
  first.handle(newProject);
  first.handle({ type: "discussion.create", discussionId: "e", projectId: "p" });
  first.submit("d", "one");
  first.finish("one");
  const conversation = ({ entries, runs, drafts, decisions, briefs, sequence: _, ...rest } = first.workspace()) => ({ entries, runs, drafts, decisions, briefs, order: rest.discussions.map(({ id }) => id) });
  const before = conversation();
  const seen = first.events.length;
  const note = (note: string, discussionId = "d") => first.handle({ type: "discussion.note", discussionId, note });
  expect(note("Ask about the copy")).toEqual({ status: "accepted" });
  expect(note("Check the smaller screen")).toEqual({ status: "accepted" });
  expect(note("Lost", "missing")).toEqual({ status: "rejected", reason: "unknown-discussion" });
  expect(first.events.slice(seen)).toMatchObject([{ type: "discussion.changed", discussion: { id: "d", note: "Ask about the copy" } }, { type: "discussion.changed", discussion: { id: "d", note: "Check the smaller screen" } }]);
  expect(conversation()).toEqual(before);
  // Other changes to the session keep it.
  first.handle({ type: "discussion.rename", discussionId: "d", title: "Mine" });
  first.handle({ type: "discussion.close", discussionId: "d" });
  first.core.close();

  const second = start();
  const notes = () => Object.fromEntries(second.workspace().discussions.map(({ id, note }) => [id, note]));
  expect(notes()).toEqual({ d: "Check the smaller screen", e: undefined });
  second.handle({ type: "discussion.reopen", discussionId: "d" });
  second.handle({ type: "discussion.note", discussionId: "d", note: "" });
  expect(second.workspace().discussions.find(({ id }) => id === "d")).not.toHaveProperty("note");
  expect(conversation(second.workspace())).toEqual(before);
  second.core.close();
});

test("an agent never receives the session note", () => {
  const { core, agent, handle, submit } = start();
  const prompts = vi.spyOn(agent, "connectSteerable");
  handle(newProject);
  handle({ type: "discussion.note", discussionId: "d", note: "PRIVATE reminder" });
  submit("d", "one");
  expect(prompts).toHaveBeenCalledOnce();
  expect(JSON.stringify(prompts.mock.calls)).toContain("Hello");
  expect(JSON.stringify(prompts.mock.calls)).not.toContain("PRIVATE");
  core.close();
});

test("messages and replies leave new discussions first without changing the saved order", () => {
  const { core, handle, workspace, submit, finish } = start();
  handle(newProject);
  handle({ type: "discussion.create", discussionId: "e", projectId: "p" });
  handle({ type: "sidebar.order", projectId: "p", discussionIds: ["d", "e"] });
  handle({ type: "discussion.create", discussionId: "f", projectId: "p" });
  const order = () => workspace().discussions.map(({ id }) => id);
  expect(order()).toEqual(["f", "e", "d"]);
  submit("d", "one");
  expect(order()).toEqual(["f", "e", "d"]);
  finish("one");
  expect(order()).toEqual(["f", "e", "d"]);
  expect(workspace().sidebarOrders).toEqual({ p: ["d", "e"] });
  core.close();
});

test("projects keep their order across restarts, and new ones come last", () => {
  const first = start();
  const create = (projectId: string) => first.handle({ ...newProject, projectId, discussionId: `in-${projectId}` });
  const order = ({ workspace }: ReturnType<typeof start>) => workspace().projects.map(({ id }) => id);
  for (const id of ["a", "b", "c"]) create(id);
  expect(order(first)).toEqual(["a", "b", "c"]);
  first.handle({ type: "projects.order", projectIds: ["c", "a", "b"] });
  // One that is unknown stays away, and those that the list misses keep their order.
  expect(first.handle({ type: "projects.order", projectIds: ["gone", "b"] })).toEqual({ status: "accepted" });
  expect(first.events.at(-1)).toMatchObject({ type: "projects.ordered", projectIds: ["b", "c", "a"] });
  create("d");
  expect(order(first)).toEqual(["b", "c", "a", "d"]);
  first.core.close();
  const second = start();
  expect(order(second)).toEqual(["b", "c", "a", "d"]);
  second.core.close();
});

test("closing keeps everything, and reopening brings the same discussion back after a restart", () => {
  const first = start();
  first.handle(newProject);
  first.submit("d", "one", "Kept");
  expect(first.handle({ type: "discussion.close", discussionId: "d" })).toEqual({ status: "rejected", reason: "run-active" });
  first.finish("one");
  first.handle({ type: "draft.save", discussionId: "d", text: "half a thought" });
  expect(first.handle({ type: "discussion.close", discussionId: "d" })).toEqual({ status: "accepted" });
  expect(first.submit("d", "two")).toEqual({ status: "rejected", reason: "discussion-closed" });
  first.core.close();

  const second = start();
  expect(second.workspace()).toMatchObject({ discussions: [{ id: "d", closedAt: expect.any(String) }], older: {}, entries: [], drafts: { d: "half a thought" } });
  second.handle({ type: "discussion.reopen", discussionId: "d" });
  expect(second.workspace()).toMatchObject({ discussions: [{ closedAt: null }], entries: [{ text: "Kept" }, { role: "agent" }], older: { d: null } });
  expect(second.agent.stats.connections).toBe(0);
  second.core.close();
});

test("links refer to one discussion and never include its home", () => {
  const { core, handle, workspace } = start("busy-workspace");
  const { checkout, oes, octave } = fixtureIds;
  handle(newProject);
  handle({ type: "discussion.link", discussionId: checkout, projectIds: ["p", oes, octave] });
  expect(workspace().discussions.filter(({ id }) => id === checkout)).toMatchObject([{ linkedProjectIds: ["p", octave] }]);
  expect(handle({ type: "discussion.link", discussionId: checkout, projectIds: ["missing"] })).toEqual({ status: "rejected", reason: "unknown-project" });
  handle({ type: "discussion.link", discussionId: checkout, projectIds: [] });
  core.close();
  const again = start("busy-workspace");
  expect(again.workspace().discussions.find(({ id }) => id === checkout)?.linkedProjectIds).toEqual([]);
  again.core.close();
});

test("settings persist, and a running reply keeps the choice it started with", () => {
  const { core, handle, workspace, submit } = start("busy-workspace");
  const other = { backendId: "sample-plain", modelId: null, thinkingId: null };
  submit(fixtureIds.diagnostics, "one");
  handle({ type: "default-agent.save", agent: other });
  handle({ type: "project.update", projectId: fixtureIds.octave, name: "Octave", color: "#6d5bd0", agentOverride: { selection: null } });
  handle({ type: "discussion.choose-agent", discussionId: fixtureIds.diagnostics, agent: other });
  expect(workspace().runs.find(({ id }) => id === runIdFor("one"))?.agent).toEqual(sampleSelection);
  core.close();

  // The scenario has its own default, which must not replace a saved one.
  const again = start("busy-workspace");
  expect(again.workspace()).toMatchObject({ defaultAgent: other, projects: [{ agentOverride: null }, { agentOverride: { selection: null } }] });
  expect(again.workspace().discussions[1]?.agent).toEqual(other);
  again.core.close();
});

test("pinned models persist in the order they were pinned and leave the default alone", () => {
  const { core, handle, workspace } = start("busy-workspace");
  const [brief, detailed, other] = ["sample-brief", "sample-detailed", "gone"].map((modelId) => ({ backendId: "sample", modelId }));
  const { defaultAgent } = workspace();
  for (const model of [detailed!, other!, brief!, detailed!]) handle({ type: "model.pin", model, isPinned: true });
  expect(workspace().pinnedModels).toEqual([detailed, other, brief]);
  handle({ type: "model.pin", model: other!, isPinned: false });
  handle({ type: "model.pin", model: other!, isPinned: false });
  core.close();
  const again = start("busy-workspace");
  expect(again.workspace()).toMatchObject({ pinnedModels: [detailed, brief], defaultAgent });
  again.core.close();
});

test("history goes back page by page without gaps or repeats, also while a reply arrives", () => {
  const { core, agent, handle, workspace } = start("long-history");
  const { checkout } = fixtureIds;
  const newest = workspace();
  expect(newest.runs).toHaveLength(30);
  let before = newest.older[checkout]!;
  let runs = newest.runs;
  let entries = newest.entries;
  while (before !== null) {
    agent.deliver(runIdFor(fixtureIds.checkoutSubmission));
    const result = handle({ type: "history.get", discussionId: checkout, before });
    if (result.status !== "loaded") throw new Error("unexpected");
    runs = [...result.page.runs, ...runs];
    entries = [...result.page.entries, ...entries];
    before = result.page.older!;
  }
  expect(runs).toHaveLength(126);
  expect(new Set(runs.map(({ id }) => id)).size).toBe(126);
  expect(entries).toHaveLength(251);
  expect(entries[0]?.text).toBe("Sample question 1");
  expect(entries.filter(({ role }) => role === "user").slice(0, 125).map(({ text }) => text)).toEqual(Array.from({ length: 125 }, (_, index) => `Sample question ${index + 1}`));
  core.close();
});

test("a decision keeps its source, can be withdrawn and returns with its brief", () => {
  const first = start("busy-workspace");
  const { checkout, diagnostics, checkoutSubmission } = fixtureIds;
  const decision = { id: "x", discussionId: checkout, sourceEntryId: `${runIdFor(checkoutSubmission)}-request`, text: "Missing means adult", rationale: "", status: "active" } as const;
  expect(first.handle({ type: "decision.save", decision: { ...decision, discussionId: diagnostics } })).toEqual({ status: "rejected", reason: "unknown-source" });
  first.handle({ type: "decision.save", decision });
  const written = { ...decision, id: "y", sourceEntryId: null, text: "Written down directly" };
  expect(first.handle({ type: "decision.save", decision: written })).toEqual({ status: "accepted" });
  expect(first.handle({ type: "decision.save", decision: { ...written, discussionId: diagnostics } })).toEqual({ status: "rejected", reason: "unknown-source" });
  expect(first.handle({ type: "decision.save", decision: { ...written, id: "z", discussionId: "missing" } })).toEqual({ status: "rejected", reason: "unknown-discussion" });
  first.handle({ type: "decision.save", decision: { ...decision, status: "withdrawn" } });
  const brief = { ...emptyBrief, goal: "Goal", openQuestions: "", acceptanceChecks: "", excludedDecisionIds: ["x"] };
  first.handle({ type: "brief.save", discussionId: checkout, brief });
  first.core.close();
  const second = start("busy-workspace");
  expect(second.workspace()).toMatchObject({ decisions: [{ ...decision, status: "withdrawn" }, written], briefs: { [checkout]: { excludedDecisionIds: ["x"], plan: { outcomes: [{ document: "Goal" }] } } } });
  second.core.close();
});

// @vitest-environment jsdom
import { workspace, discussion } from "../sample-workspace.ts";
import { emptyBrief, outlineOf, type Implementation, type PermissionRequest, type Run, type RunStatus } from "@octave/contracts";
import { expect, test } from "vitest";
import { sessionStatus } from "../../src/renderer/session-status.ts";
import { initialState, reduce } from "../../src/renderer/workspace-state.ts";

let count = 0;
const run = (discussionId: string, backendId: string, status: RunStatus = "streaming"): Run => ({
  id: `r${++count}`, discussionId, submissionId: `s${count}`, status, failure: null, agent: { backendId, modelId: null, thinkingId: null }, effectiveAgent: null, usage: null,
});
const work = (discussionId: string, more: Partial<Implementation> = {}) =>
  ({ discussionId, planningDiscussionId: "plan", status: "started", scope: {}, issue: null, isDropped: false, completion: null, ...more }) as Implementation;

function look(runs: Run[], implementations = [work("one"), work("two")], requests: PermissionRequest[] = []) {
  const discussions = ["plan", "one", "two"].map((id) => discussion(id));
  return sessionStatus(reduce(initialState, { type: "loaded", workspace: { ...workspace, discussions, implementations, runs, requests } }));
}

test("a working session names the agent of its latest run", () => {
  const { agents } = look([run("one", "claude-code", "completed"), run("one", "codex"), run("two", "claude-code", "completed")]);
  expect([...agents]).toEqual([["one", "codex"]]);
});

test("a session that waits for an answer names no agent", () => {
  const { statuses, agents } = look([run("one", "codex")], undefined, [{ discussionId: "one", status: "pending" } as PermissionRequest]);
  expect(statuses.get("one")).toBe("Question");
  expect(agents.has("one")).toBe(false);
});

test.each([
  ["one session", [run("one", "codex")], "codex"],
  ["sessions with the same agent", [run("one", "codex"), run("two", "codex")], "codex"],
  ["sessions with different agents", [run("one", "codex"), run("two", "claude-code")], undefined],
  ["another agent in the brainstorm", [run("plan", "claude-code"), run("two", "codex")], undefined],
  ["an earlier run of another agent", [run("one", "claude-code", "completed"), run("two", "codex")], "codex"],
])("a folded group with %s", (_name, runs, agent) => {
  const { summaries, groupAgents } = look(runs);
  expect(summaries.get("plan")).toBe("Working");
  expect(groupAgents.get("plan")).toBe(agent);
});

test("dropped work does not count for the group", () => {
  const { groupAgents } = look([run("one", "codex"), run("two", "claude-code")], [work("one"), work("two", { isDropped: true })]);
  expect(groupAgents.get("plan")).toBe("codex");
});

test("an experiment stays one in every state of its session", () => {
  const scope = { type: "brief", experiment: { started: false } } as Implementation["scope"];
  for (const state of [{ status: "preparing" }, { status: "setup-failed" }, { isDropped: true }, merged, { scope: { ...scope, experiment: { started: true } } }] as Partial<Implementation>[]) {
    expect([...look([], [work("one", { scope, ...state }), work("two", { scope: { type: "brief" } as Implementation["scope"] })]).experiments]).toEqual(["one"]);
  }
});

const merged = { completion: { status: "merged", cleanup: { state: "done" } } } as unknown as Partial<Implementation>;

test.each([
  ["merged work", [work("one", merged)], "Merged"],
  ["dropped work", [work("one", { isDropped: true })], "Dropped"],
  ["merged and open work", [work("one", merged), work("two")], "Open"],
])("a follow-up beside %s shows until it ends", (_name, implementations, idle) => {
  const working = look([run("plan", "codex")], implementations);
  expect(working.summaries.get("plan")).toBe("Working");
  expect(working.groupAgents.get("plan")).toBe("codex");
  const offline = { ...run("plan", "codex"), outage: {} } as Run;
  expect(look([offline], implementations).summaries.get("plan")).toBe("Offline");
  const unattached = { ...run("plan", "codex"), outage: { state: "unattached", since: "" } } as Run;
  expect(look([unattached], implementations).summaries.get("plan")).toBe("Unreachable");
  const slow = { ...run("plan", "codex"), outage: { state: "slow", since: "" } } as Run;
  expect(look([slow], implementations).summaries.get("plan")).toBe("Working");
  expect(look([run("plan", "codex", "completed")], implementations).summaries.get("plan")).toBe(idle);
});

test("a question of an implementation comes before a follow-up in its discussion", () => {
  const { summaries } = look([run("plan", "codex"), run("two", "codex")], [work("one", merged), work("two")], [{ discussionId: "two", status: "pending" } as PermissionRequest]);
  expect(summaries.get("plan")).toBe("Question");
});

test("merged work beside a brief that nobody started is unfinished, and activity comes first", () => {
  const brief = { ...emptyBrief, goal: "Export the prices." };
  const status = (runs: Run[], implementations: Implementation[]) => sessionStatus(reduce(initialState, { type: "loaded", workspace: { ...workspace, discussions: [discussion("plan"), discussion("one")], briefs: { plan: brief }, implementations, runs } }));
  const fix = work("one", { ...merged, scope: { type: "goal", title: "", markdown: "" } });
  const idle = status([], [fix]);
  expect(idle.summaries.get("plan")).toBe("Unfinished");
  expect(idle.briefCounts.get("plan")).toEqual({ merged: 0, total: 1 });
  expect(idle.briefDrafts.get("plan")).toEqual([{ title: "plan", state: "Draft" }]);
  expect(status([run("plan", "codex")], [fix]).summaries.get("plan")).toBe("Working");
  const active = status([], [work("one", { scope: fix.scope })]);
  expect(active.summaries.get("plan")).toBe("Open");
  expect(active.briefCounts.size).toBe(0);
  expect(active.briefDrafts.get("plan")).toEqual(idle.briefDrafts.get("plan"));
  const dropped = status([], [work("one", { scope: fix.scope, isDropped: true })]);
  expect(dropped.summaries.get("plan")).toBe("Dropped");
  expect(dropped.briefDrafts.has("plan")).toBe(true);
  expect(status([], []).briefDrafts.size).toBe(0);
});

test("the plan of a discussion that nobody opened has the same tree in the sidebar", () => {
  const plan = { branch: "main", outcomes: [["base"], ["next", "base"]].map(([id, ...requires]) => ({ id: id!, title: `Brief ${id}`, document: "", requires, mockups: [], ...(id === "next" && { type: "experiment" as const }) })) };
  const snapshot = { ...workspace, discussions: [discussion("plan"), discussion("one")] };
  for (const implementations of [[], [work("one", { scope: { type: "brief", revisionId: "ready" } as Implementation["scope"] })]]) {
    const revision = { id: "ready", discussionId: "plan", number: 1, title: "Base", markdown: "", evidence: [], decisions: [], artifacts: [{ id: "base", kind: "outcome" as const, label: "", revision: null }], approvedAt: "" };
    const briefs = { plan: { ...emptyBrief, plan } };
    const whole = reduce(initialState, { type: "loaded", workspace: { ...snapshot, implementations, briefs, briefWork: { updates: [], drafts: [], revisions: [revision] } } });
    const outlined = reduce(initialState, { type: "loaded", workspace: { ...snapshot, implementations, details: [], outlines: { plan: outlineOf(briefs.plan, [revision]) } } });
    const { briefTrees, briefDrafts } = sessionStatus(outlined);
    expect(briefTrees.get("plan")?.map(({ id, type, sessionId }) => [id, type, sessionId])).toEqual([["base", undefined, implementations[0]?.discussionId], ["next", "experiment", undefined]]);
    const expected = sessionStatus(whole);
    expect([briefTrees, briefDrafts]).toEqual([expected.briefTrees, expected.briefDrafts]);
  }
});

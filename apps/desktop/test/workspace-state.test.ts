import type { Discussion, HistoryPage, WorkspaceChange, WorkspaceSnapshot } from "@octave/contracts";
import { expect, test } from "vitest";
import { initialState, reduce, type Action, type WorkspaceState } from "../src/renderer/workspace-state.ts";

const discussion = (id: string, more: Partial<Discussion> = {}): Discussion => ({ id, title: id, homeProjectId: "p", linkedProjectIds: [], closedAt: null, agent: null, ...more });
const workspace: WorkspaceSnapshot = {
  sequence: 0,
  projects: [{ id: "p", name: "P", color: "#000000", agentOverride: null }],
  discussions: [discussion("a"), discussion("b", { homeProjectId: "q" }), discussion("c")],
  older: { a: 5, b: null, c: null },
  entries: [{ id: "e2", discussionId: "a", runId: "r2", role: "user", text: "Newer" }],
  runs: [],
  requests: [],
  drafts: {},
  comments: [],
  decisions: [],
  briefs: {},
  sidebarWidth: 246,
  catalog: { backends: [] },
  defaultAgent: null,
};

function play(...actions: (Action | WorkspaceChange)[]) {
  let sequence = 0;
  return actions.reduce<WorkspaceState>(
    (state, action) => reduce(state, action.type.includes(".") ? { type: "event", event: { ...(action as WorkspaceChange), sequence: ++sequence } } : (action as Action)),
    reduce(initialState, { type: "loaded", workspace }),
  );
}

const project: WorkspaceChange = { type: "project.changed", project: { id: "n", name: "New", color: "#000000", agentOverride: null } };
const created: WorkspaceChange = { type: "discussion.changed", discussion: discussion("new", { homeProjectId: "n" }) };
const selected: Action = { type: "selected", discussionId: "new" };

test.each([
  ["before", [selected, project, created]],
  ["between", [project, selected, created]],
  ["after", [project, created, selected]],
])("a new discussion is selected when the answer arrives %s its events", (_name, actions) => {
  expect(play(...actions)).toMatchObject({ selectedId: "new", awaitedId: undefined });
});

test("until the new discussion arrives, the current one stays, and another click wins", () => {
  expect(play(selected, project).selectedId).toBe("a");
  expect(play(selected, { type: "selected", discussionId: "b" }, project, created).selectedId).toBe("b");
});

test("closing moves on to the same project first, and a closed one is never shown", () => {
  const close = (id: string, homeProjectId = "p"): WorkspaceChange => ({ type: "discussion.changed", discussion: discussion(id, { homeProjectId, closedAt: "2026-12-25" }) });
  expect(play(close("a")).selectedId).toBe("c");
  expect(play(close("a"), close("c")).selectedId).toBe("b");
  expect(play(close("a"), close("c"), close("b", "q")).selectedId).toBeUndefined();
});

test("an older page goes in front once, also when it arrives twice", () => {
  const page: HistoryPage = { runs: [], entries: [{ id: "e1", discussionId: "a", runId: "r1", role: "user", text: "Older" }], requests: [], older: null };
  const history: Action = { type: "history", discussionId: "a", page };
  const state = play(history, history);
  expect(state.workspace?.entries.map(({ text }) => text)).toEqual(["Older", "Newer"]);
  expect(state.workspace?.older["a"]).toBeNull();
});

test("a comment is replaced by its newer version, and leaves when it was removed or sent", () => {
  const comment = { id: "c", discussionId: "a", entryId: "e2", start: 0, end: 5, quote: "Newer", place: 1, places: 1, text: "One" };
  const saved: WorkspaceChange = { type: "comment.changed", comment };
  const edited: WorkspaceChange = { type: "comment.changed", comment: { ...comment, text: "Two" } };
  expect(play(saved, edited).workspace?.comments).toMatchObject([{ text: "Two" }]);
  expect(play(saved, { type: "comments.removed", commentIds: ["c", "other"] }).workspace?.comments).toEqual([]);
});

import { workspace, discussion } from "./sample-workspace.ts";
import type { HistoryPage, WorkspaceChange } from "@octave/contracts";
import { expect, test } from "vitest";
import { initialState, reduce, visibleThread, type Action, type WorkspaceState } from "../src/renderer/workspace-state.ts";

test("background replies and snapshot repairs keep the current thread", () => {
  const detail = discussion("detail", { focus: { mainId: "c", question: "Which size?" } });
  const snapshot = { ...workspace, discussions: [...workspace.discussions, detail] };
  const saved = { mainId: "c", threadId: "detail" };
  let state = reduce(initialState, { type: "loaded", workspace: snapshot, saved });
  for (const discussionId of ["a", "c"]) {
    const entry = { ...workspace.entries[0]!, role: "agent" as const, id: discussionId, discussionId };
    state = reduce(state, { type: "event", event: { type: "entry.added", sequence: state.sequence + 1, entry } });
    expect(visibleThread(state)).toBe("detail");
  }
  state = reduce(state, { type: "thread", mainId: "c", id: "c" });
  expect(visibleThread(reduce(state, { type: "loaded", workspace: snapshot, saved }))).toBe("c");
});

test("the first snapshot restores only an open thread of the saved session", () => {
  const saved = { mainId: "c", threadId: "detail" };
  const restore = (...discussions: typeof workspace.discussions) =>
    reduce(initialState, { type: "loaded", workspace: { ...workspace, discussions }, saved });
  const focus = { mainId: "c", question: "Which size?" };
  const detail = discussion("detail", { focus });
  const sessions = workspace.discussions;
  const restored = restore(...sessions, detail);
  expect(restored.selectedId).toBe("c");
  expect(visibleThread(restored)).toBe("detail");
  expect(visibleThread(restore(...sessions))).toBe("c");
  expect(visibleThread(restore(...sessions, { ...detail, closedAt: "2026-12-25" }))).toBe("c");
  expect(visibleThread(restore(...sessions, discussion("detail", { focus: { ...focus, mainId: "a" } })))).toBe("c");
  expect(visibleThread(restore(discussion("b"), detail))).toBe("b");
  expect(visibleThread(restore(discussion("b", { homeProjectId: "q" }), discussion("a"), discussion("c", { closedAt: "2026-12-25" })))).toBe("a");
  expect(visibleThread(restore())).toBeUndefined();
});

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

test("a snapshot can supply the missing discussion selected before its event", () => {
  const repaired = play(selected, { type: "loaded", workspace: { ...workspace, discussions: [...workspace.discussions, discussion("new")] } });
  expect(repaired).toMatchObject({ selectedId: "new", awaitedId: undefined });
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
  const history: Action = { type: "history", discussionId: "a", before: 5, page };
  const state = play(history, history);
  expect(state.transcripts.get("a")?.ids.map(id => state.transcripts.get("a")?.byId.get(id)?.text)).toEqual(["Older", "Newer"]);
  expect(state.workspace?.older["a"]).toBeNull();
});

test("a comment is replaced by its newer version, and leaves when it was removed or sent", () => {
  const comment = { id: "c", discussionId: "a", entryId: "e2", start: 0, end: 5, quote: "Newer", place: 1, places: 1, text: "One" };
  const saved: WorkspaceChange = { type: "comment.changed", comment };
  const edited: WorkspaceChange = { type: "comment.changed", comment: { ...comment, text: "Two" } };
  expect(play(saved, edited).workspace?.comments).toMatchObject([{ text: "Two" }]);
  expect(play(saved, { type: "comments.removed", commentIds: ["c", "other"] }).workspace?.comments).toEqual([]);
});

const steer = { id: "s", discussionId: "b", runId: "r", text: "Text", status: "pending" as const };

test("a message to a working agent leaves when it was read, and one that comes back marks its discussion", () => {
  expect(play({ type: "steer.changed", steer })).toMatchObject({ workspace: { steers: [steer] }, unread: new Set() });
  expect(play({ type: "steer.changed", steer }, { type: "steer.changed", steer: { ...steer, status: "uncertain" } })).toMatchObject({ workspace: { steers: [{ status: "uncertain" }] }, unread: new Set(["b"]) });
  expect(play({ type: "steer.changed", steer }, { type: "steer.removed", steerId: "s" }).workspace?.steers).toEqual([]);
});

test("a returned text goes in front of a draft in the window, and one that is only on disk stays there", () => {
  const typed = (text: string): Action => ({ type: "draft", id: "a", text });
  const returned: WorkspaceChange = { type: "draft.returned", discussionId: "a", text: "Back" };
  expect(play(returned).drafts).toEqual({});
  expect(play(typed(""), returned).drafts["a"]).toBe("Back");
  expect(play(typed("Newer"), returned).drafts["a"]).toBe("Back\n\nNewer");
});

test("each agent has one last word about its subscription", () => {
  const quota = (backendId: string, failedAt: number): WorkspaceChange => ({ type: "quota.changed", quota: { backendId, snapshot: null, failedAt } });
  expect(play(quota("codex", 1), quota("claude-code", 2), quota("codex", 3)).workspace?.quotas).toMatchObject([{ backendId: "claude-code", failedAt: 2 }, { backendId: "codex", failedAt: 3 }]);
});

test("a text that came back during a gap in the events is on screen after the repair", () => {
  const returned = { ...steer, discussionId: "a", status: "returned" as const };
  const gap = (screen: string, core: string, steers = [] as (typeof returned)[]) =>
    play({ type: "steer.changed", steer: returned }, { type: "draft", id: "a", text: screen }, { type: "loaded", workspace: { ...workspace, sequence: 9, steers, drafts: { a: core } } }).drafts["a"];
  expect(gap("Newer", "Back\n\nNewer")).toBe("Back\n\nNewer");
  expect(gap("", "Back")).toBe("Back");
  // Otherwise the screen is ahead of the core.
  expect(gap("Newer and more", "Newer")).toBe("Newer and more");
  expect(gap("", "Old", [returned])).toBe("");
});

test("opening a project wins over late navigation and leaves hidden replies unread", () => {
  const page: Action = { type: "project-opened", place: { projectId: "p", tab: "Settings" } };
  const entry: WorkspaceChange = { type: "entry.added", entry: { ...workspace.entries[0]!, id: "later" } };
  expect(play(selected, page, project, created, entry)).toMatchObject({ projectAt: page.place, selectedId: "a", unread: new Set(["a"]) });
  expect(play(page, entry, { type: "selected", discussionId: "a" })).toMatchObject({ projectAt: undefined, unread: new Set() });
});

test("the New project page covers other work, and closing it uncovers and reads that work", () => {
  const open: Action = { type: "new-project-opened" };
  const shut: Action = { type: "new-project-closed" };
  const entry: WorkspaceChange = { type: "entry.added", entry: { ...workspace.entries[0]!, id: "later" } };
  expect(play(open, entry)).toMatchObject({ selectedId: "a", unread: new Set(["a"]) });
  expect(play(open, entry, shut)).toMatchObject({ newProjectVisit: undefined, selectedId: "a", unread: new Set() });
  const place = { projectId: "p", tab: "History" } as const;
  expect(play({ type: "project-opened", place }, entry, open, shut)).toMatchObject({ projectAt: place, unread: new Set(["a"]) });
  expect(play({ type: "ideas-opened", place: { projectId: "p" } }, open, shut)).toMatchObject({ ideasAt: { projectId: "p" } });
  expect(play(open, { type: "project-opened", place }).newProjectVisit).toBeUndefined();
  expect(play(selected, open, project, created)).toMatchObject({ selectedId: "a", newProjectVisit: 1 });
});

test("appends preserve order and unrelated references, including across overlapping history", () => {
  const agent = { ...workspace.entries[0]!, role: "agent" as const, id: "agent", text: "One" };
  const before = play(
    { type: "entry.added", entry: agent },
    { type: "entry.added", entry: { ...agent, discussionId: "b", id: "other" } },
  );
  const after = reduce(before, { type: "event", event: { type: "entry.appended", sequence: 3, discussionId: "a", entryId: "agent", text: " two" } });
  const a = after.transcripts.get("a")!;
  expect(a.ids).toBe(before.transcripts.get("a")!.ids);
  expect(a.order).toBe(before.transcripts.get("a")!.order);
  expect(a.byId.get("e2")).toBe(before.transcripts.get("a")!.byId.get("e2"));
  expect(after.transcripts.get("b")).toBe(before.transcripts.get("b"));
  expect(after.workspace).toBe(before.workspace);
  const history = reduce(after, { type: "history", discussionId: "a", before: 5, page: { runs: [], requests: [], older: null, entries: [{ ...agent, id: "earlier" }, agent] } });
  expect(history.transcripts.get("a")!.ids).toEqual(["earlier","e2","agent"]);
  expect(history.transcripts.get("a")!.byId.get("agent")?.text).toBe("One two");
});

test("a history result from before a repair cannot skip the intervening page", () => {
  const repaired = play({ type: "loaded", workspace: { ...workspace, older: { a: 10 }, sequence: 12 } });
  const page = { runs: [], requests: [], older: null, entries: [{ ...workspace.entries[0]!, id: "ancient" }] };
  expect(reduce(repaired, { type: "history", discussionId: "a", before: 5, page })).toBe(repaired);
});

test("repair marks a missed background reply unread exactly once", () => {
  const entry = { ...workspace.entries[0]!, role: "agent" as const, discussionId: "b", id: "background" };
  const initial = reduce(initialState, { type: "loaded", workspace: { ...workspace, entries: [entry] } });
  expect(initial.unread.size).toBe(0);
  const loaded: Action = { type: "loaded", workspace: { ...workspace, sequence: 8, entries: [{ ...entry, text: "More" }] } };
  const repaired = reduce(initial, loaded);
  expect(repaired.unread).toEqual(new Set(["b"]));
  const read = reduce(reduce(repaired, { type: "selected", discussionId: "b" }), { type: "selected", discussionId: "a" });
  expect(reduce(read, loaded).unread.size).toBe(0);
});

test("a saved order moves the projects, and one that it does not know stays last", () => {
  const named = (id: string): WorkspaceChange => ({ type: "project.changed", project: { id, name: id, color: "#000000", agentOverride: null } });
  const state = play(named("q"), named("r"), { type: "projects.ordered", projectIds: ["r", "gone", "p"] });
  expect(state.workspace!.projects.map(({ id }) => id)).toEqual(["r", "p", "q"]);
});

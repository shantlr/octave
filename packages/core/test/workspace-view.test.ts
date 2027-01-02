import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { briefOf, emptyBrief, outlineOf, type Brief, type CoreCommand, type WorkspaceEvent, type WorkspaceSnapshot, type WorkspaceView } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ScriptedAgent } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import { runIdFor } from "../src/ids.ts";
import { sampleSelection } from "../src/sample-catalog.ts";
import { scenarios } from "../src/scenarios.ts";
import { databasePath } from "./support/database.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-view-"));
});
afterEach(() => rmSync(folder, { recursive: true }));

const nothing: WorkspaceView = { opened: [], ideas: [], drafts: [] };

function start() {
  const events: WorkspaceEvent[] = [];
  const agent = new ScriptedAgent({ script: scenarios.empty.script });
  const core = Core.start({ databasePath: databasePath(folder), scenario: scenarios.empty, agent, record: () => {}, onEvent: (event) => events.push(event) });
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  return {
    core,
    events,
    handle,
    see: (view: Partial<WorkspaceView> = {}) => handle({ type: "workspace.get", view: { ...nothing, ...view } }),
    talk: (discussionId: string, submissionId: string, isFinished = true) => {
      expect(handle({ type: "message.submit", discussionId, submissionId, text: `Hello ${submissionId}`, selection: sampleSelection })).toMatchObject({ status: "accepted" });
      if (isFinished) for (let step = 0; step < 4; step += 1) agent.deliver(runIdFor(submissionId));
    },
    save: (discussionId: string, brief: Partial<Brief>) => handle({ type: "brief.save", discussionId, brief: { ...emptyBrief, ...brief } }),
  };
}

/** Three projects with four discussions each, called `p0-0` and so on. */
function busy() {
  const octave = start();
  const ids: string[] = [];
  for (const project of ["p0", "p1", "p2"]) {
    for (const number of [0, 1, 2, 3]) {
      const id = `${project}-${number}`;
      if (number === 0) octave.handle({ type: "project.create", projectId: project, discussionId: id, name: project, color: "#6d5bd0", agentOverride: null });
      else octave.handle({ type: "discussion.create", discussionId: id, projectId: project });
      octave.talk(id, `one-${id}`);
      octave.talk(id, `two-${id}`);
      octave.handle({ type: "draft.save", discussionId: id, text: `Draft of ${id}` });
      octave.save(id, { goal: `Goal of ${id}` });
      octave.handle({ type: "design.add", revisionId: `design-${id}`, discussionId: id, title: id, html: `<p>${id}</p>`, source: { kind: "paste" }, place: { type: "separate" } });
      octave.handle({ type: "decision.save", decision: { id: `decision-${id}`, discussionId: id, sourceEntryId: null, text: `Decision of ${id}`, rationale: "", status: "active" } });
      octave.handle({ type: "idea.save", ideaId: `idea-${id}`, projectId: project, text: `Idea of ${id}`, source: { discussionId: id, entryId: null, quote: "", start: null } });
      ids.push(id);
    }
  }
  return { ...octave, ids };
}

const ofDiscussion = (snapshot: WorkspaceSnapshot, id: string) => {
  const own = <Item extends { discussionId: string }>(items: Item[]) => items.filter(({ discussionId }) => discussionId === id);
  return {
    entries: own(snapshot.entries), runs: own(snapshot.runs), requests: own(snapshot.requests), comments: own(snapshot.comments), turns: own(snapshot.turns), decisions: own(snapshot.decisions),
    brief: snapshot.briefs[id], updates: own(snapshot.briefWork.updates), revisions: own(snapshot.briefWork.revisions), designs: own(snapshot.designs.revisions), directions: own(snapshot.designs.directions), older: snapshot.older[id],
  };
};

test("with one session on screen, nothing of the others comes along", () => {
  const { see, handle } = busy();
  const whole = handle({ type: "workspace.get" });
  const view = see({ opened: ["p1-2"] });
  expect(view.discussions).toEqual(whole.discussions);
  expect(ofDiscussion(view, "p1-2")).toEqual(ofDiscussion(whole, "p1-2"));
  expect(view.details).toEqual(["p1-2"]);
  expect(Object.keys(view.older)).toEqual(["p1-2"]);
  expect(view.ideas.notes.map(({ id }) => id)).toEqual(["idea-p1-2"]);
  expect(view.drafts).toEqual({});
  const text = JSON.stringify(view);
  for (const other of ["p1-1", "p0-0", "p2-3"]) for (const private_ of [`Hello two-${other}`, `Draft of ${other}`, `Goal of ${other}`, `Decision of ${other}`, `Idea of ${other}`, `design-${other}`]) expect(text).not.toContain(private_);
  // The last run of each is enough for its status.
  expect(view.runs.filter(({ discussionId }) => discussionId !== "p1-2").map(({ submissionId }) => submissionId).sort()).toEqual(whole.discussions.map(({ id }) => `two-${id}`).filter((id) => id !== "two-p1-2").sort());
});

test("the content of a discussion is exactly what the whole workspace has of it", () => {
  const { handle, events } = busy();
  const whole = handle({ type: "workspace.get" });
  const content = handle({ type: "discussion.get", discussionId: "p2-1" })!;
  expect(content).toMatchObject({ sequence: events.at(-1)!.sequence, details: ["p2-1"], scopes: {}, notes: [{ id: "idea-p2-1" }] });
  expect(ofDiscussion({ ...whole, ...content }, "p2-1")).toEqual(ofDiscussion(whole, "p2-1"));
  expect(content.entries).toHaveLength(4);
  expect(handle({ type: "discussion.get", discussionId: "missing" })).toBeNull();
});

test("a discussion brings its open threads, and a closed one only when it was asked for", () => {
  const { handle, see, talk, save } = busy();
  save("p0-0", { ...handle({ type: "workspace.get" }).briefs["p0-0"]!, openQuestions: "Which thread?\nWhich done?" });
  for (const id of ["thread", "done"]) {
    expect(handle({ type: "discussion.create", discussionId: id, projectId: "p0", focus: { mainId: "p0-0", question: `Which ${id}?` } })).toMatchObject({ status: "accepted" });
    talk(id, `in-${id}`);
  }
  handle({ type: "discussion.close", discussionId: "done" });
  const view = see({ opened: ["thread"] });
  expect(view.details!.toSorted()).toEqual(["done", "p0-0", "thread"]);
  expect(Object.keys(view.older).sort()).toEqual(["p0-0", "thread"]);
  expect(Object.keys(handle({ type: "discussion.get", discussionId: "done" })!.older).sort()).toEqual(["done", "p0-0", "thread"]);
});

test("work that goes on and questions are known without opening their discussion", () => {
  const { see, talk, handle } = busy();
  talk("p0-1", "live", false);
  expect(see().runs.filter(({ discussionId }) => discussionId === "p0-1")).toMatchObject([{ submissionId: "live", status: "streaming" }]);
  expect(see({ opened: ["p0-1"] }).runs.filter(({ submissionId }) => submissionId === "live")).toHaveLength(1);
  // Which ones got a reply since the window last heard anything.
  const since = see().sequence;
  talk("p2-2", "later");
  expect(see({ since })).toMatchObject({ replied: ["p2-2"] });
  expect(see({ since: see().sequence }).replied).toEqual([]);
  expect(handle({ type: "workspace.get" }).replied).toBeUndefined();
});

const briefs: [string, Partial<Brief>][] = [
  ["empty", {}],
  ["only spaces", { goal: " \n\t ", parked: "\u00a0" }],
  ["only a question", { openQuestions: "Which size?" }],
  ["a goal", { goal: "  Show the price.\n" }],
  ["quotes and accents", { goal: `Show “the” price's 'café' % _ "x"` }],
  ["a plan", { goal: "Old", plan: { branch: "main", outcomes: [{ id: "a", type: "experiment", title: "First", document: "Show it.", requires: [], mockups: [] }, { id: "b", title: "Second", document: "Then that.", requires: ["a"], mockups: [] }, { id: "c", type: "implementation", title: "Third", document: "And this.", requires: [], mockups: [] }] } }],
];

test.each(briefs)("the core and the window agree how far a brief is: %s", (_name, brief) => {
  const { see, handle, save, events } = start();
  handle({ type: "project.create", projectId: "p", discussionId: "d", name: "Shop", color: "#6d5bd0", agentOverride: null });
  const compare = () => {
    const { briefs: saved, briefWork } = handle({ type: "workspace.get" });
    const expected = outlineOf(saved.d, { title: "Plan", revisions: briefWork.revisions, launched: new Set() });
    expect(see().outlines!["d"]).toEqual(expected);
    return expected;
  };
  save("d", brief);
  const outline = compare();
  // The window hears of it with the change.
  if (events.some((event) => event.type === "brief.changed")) expect(events.findLast((event) => event.type === "brief.outlined")).toMatchObject({ discussionId: "d", outline });
  // Approved, and then changed again.
  const saved = handle({ type: "workspace.get" }).briefs["d"]!;
  const isPlan = brief.plan !== undefined;
  const approved: Brief = isPlan ? { ...saved, goal: "Show it.", artifacts: [{ id: "a", label: "First", kind: "outcome", revision: null }] } : { ...briefOf(saved, saved.plan?.current), openQuestions: "" };
  const result = handle({ type: "brief.approve", discussionId: "d", revisionId: "ready", brief: approved, markdown: `# Plan\n\n## Goal\n\n${approved.goal.trim()}\n` });
  if (result.status === "accepted") expect(compare()!.outcomes.flatMap(({ revisionIds }) => revisionIds)).toEqual(["ready"]);
  save("d", { ...approved, goal: "Something else" });
  compare();
});

test("the Ideas of a project come on their own, without those of the others", () => {
  const { handle, see } = busy();
  const ideas = handle({ type: "ideas.get", projectId: "p1" });
  expect(ideas.notes.map(({ id }) => id)).toEqual(["idea-p1-0", "idea-p1-1", "idea-p1-2", "idea-p1-3"]);
  expect(see().ideas.notes).toEqual([]);
  expect(see({ ideas: ["p1"], opened: ["p1-0", "p2-0"] }).ideas.notes.map(({ id }) => id)).toEqual(["idea-p1-0", "idea-p1-1", "idea-p1-2", "idea-p1-3", "idea-p2-0"]);
});

test("only an open discussion without anything in it is unused", () => {
  const { handle, talk } = start();
  handle({ type: "project.create", projectId: "p", discussionId: "used", name: "Shop", color: "#6d5bd0", agentOverride: null });
  const unused = () => handle({ type: "discussion.unused", projectId: "p" });
  expect(unused()).toEqual(["used"]);
  talk("used", "one");
  expect(unused()).toEqual([]);
  for (const id of ["brief", "note", "named", "closed", "thread", "fresh"]) handle({ type: "discussion.create", discussionId: id, projectId: "p", ...(id === "thread" && { focus: { mainId: "used", question: "Which size?" } }) });
  handle({ type: "brief.save", discussionId: "brief", brief: { ...emptyBrief, goal: "Show it." } });
  handle({ type: "design.add", revisionId: "design", discussionId: "note", title: "A", html: "<p>A</p>", source: { kind: "paste" }, place: { type: "separate" } });
  handle({ type: "discussion.rename", discussionId: "named", title: "Mine" });
  handle({ type: "discussion.close", discussionId: "closed" });
  expect(unused()).toEqual(["fresh"]);
});

test("a change to a mockup only brings the designs of its own discussion", () => {
  const { handle, events } = busy();
  const seen = events.length;
  handle({ type: "design.set-aside", revisionId: "design-p0-0", isSetAside: true });
  expect(events.slice(seen)).toMatchObject([{ type: "design.synced", discussionId: "p0-0", designs: { directions: [{ discussionId: "p0-0" }], revisions: [{ id: "design-p0-0", isSetAside: true }], reviewed: [{ revisionId: "design-p0-0" }] } }]);
});

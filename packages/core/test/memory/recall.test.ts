import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maxKnowledgeLength, withSelectedDesign, type AgentCatalog, type CoreCommand, type WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentRun } from "../../src/agent.ts";
import { Core } from "../../src/core.ts";
import { runIdFor } from "../../src/ids.ts";
import { fixtureIds, scenarios } from "../../src/scenarios.ts";
import type { SteerableMessage } from "../../src/steering.ts";
import { Recall } from "../../src/memory/recall/recall.ts";
import { Store } from "../../src/store.ts";
import { Records } from "./records.ts";

let folder: string;
let core: Core | undefined;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-recall-"));
});
afterEach(() => {
  core?.close();
  core = undefined;
  rmSync(folder, { recursive: true });
});

const { diagnostics, checkout, octave, oes } = fixtureIds;
const backend = (id: string) => ({ id, name: id, kind: "live" as const, availability: { status: "available" as const }, models: [], thinkingLevels: [], defaults: { modelId: null, thinkingId: null } });
const catalog: AgentCatalog = { backends: [backend("claude-code"), backend("codex")] };
type Agent = "claude-code" | "codex";
const agentOf = (backendId: Agent) => ({ backendId, modelId: null, thinkingId: null });
const inOctave = { kind: "project", projectId: octave } as const;

function start() {
  const connected: { run: AgentRun; send: (message: SteerableMessage) => void }[] = [];
  const events: WorkspaceEvent[] = [];
  const recorded: unknown[] = [];
  const databasePath = join(folder, "octave.db");
  const store = new Store(databasePath);
  const memory = new Records(store, diagnostics);
  const running = (core = Core.start({
    databasePath,
    store,
    // Without the sample submission, only the test starts agents.
    scenario: { ...scenarios["busy-workspace"], submission: undefined as never },
    record: (name, details) => recorded.push({ name, ...details }),
    onEvent: (event) => events.push(event),
    agent: {
      catalog,
      onCatalogChange() {},
      restoreCatalog() {},
      refreshCatalog() {},
      connect: () => {
        throw new Error("Not used");
      },
      connectSteerable(run, send) {
        connected.push({ run, send });
        return { answer() {}, cancel() {}, close() {}, steer() {}, pendingSteers: [] };
      },
    },
  }));
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => running.handle(command);
  const last = () => connected.at(-1)!;
  const preview = (text: string, agent: Agent = "claude-code", discussionId: string = diagnostics) => {
    const result = handle({ type: "memory.preview", discussionId, text, agent: agentOf(agent) });
    if (result.status !== "loaded") throw new Error(result.reason);
    return result.preview;
  };
  return {
    memory,
    store,
    connected,
    events,
    recorded,
    handle,
    last,
    preview,
    prompt: () => last().run.prompt,
    submit: (id: string, text: string, agent: Agent = "claude-code", discussionId: string = diagnostics) => handle({ type: "message.submit", discussionId, submissionId: id, text, selection: agentOf(agent) }),
    /** The agent read the prompt and answered. */
    answer(text: string, providerSessionId = `${last().run.selection.backendId}-1`) {
      const { send } = last();
      send({ type: "session", sequence: 1, providerSessionId, effective: null });
      send({ type: "text", sequence: 2, text });
      send({ type: "completed", sequence: 3 });
    },
    edit(id: string, edit: Extract<CoreCommand, { type: "memory.edit" }>["edit"], discussionId: string = diagnostics) {
      const { version, used, related, excluded } = preview("", "claude-code", discussionId);
      const item = [...used, ...related].find((entry) => entry.item.id === id)?.item ?? excluded.find((entry) => entry.id === id)!;
      return handle({ type: "memory.edit", discussionId, version, ref: { id, revision: item.revision }, edit });
    },
  };
}

test("the selected mockup in front of a message does not change what is looked up", () => {
  const { memory, preview } = start();
  memory.put({ id: "timer", scope: inOctave, topic: "Timer", text: "The timer counts down" });
  memory.put({ id: "words", scope: inOctave, topic: "Studio", text: "The Studio opens beside the discussion" });
  const known = ({ used, related }: ReturnType<typeof preview>) => [used, related].map((items) => items.map(({ item }) => item.id));
  const message = "Make the timer larger";
  const whole = withSelectedDesign({ label: "A1", title: "Studio beside the discussion", path: null }, message, { html: "<h1>Studio</h1>" });
  expect(known(preview(whole))).toEqual(known(preview(message)));
});

test("with nothing recorded, a message goes out as it was written", () => {
  const { submit, answer, prompt, last, handle } = start();
  submit("one", "First");
  expect(prompt()).toBe("First");
  answer("Yes");
  submit("two", "Second");
  expect(last().run).toMatchObject({ prompt: "Second", session: { providerSessionId: "claude-code-1" } });
  expect(handle({ type: "memory.past", discussionId: diagnostics, runId: runIdFor("two") })).toMatchObject({ status: "loaded", used: [] });
});

test("the first proof: another discussion keeps History reachable, and the preview is what goes out", () => {
  const { memory, submit, prompt, preview, answer, handle, connected } = start();
  memory.put({ id: "h", scope: inOctave, topic: "History", text: "History stays reachable, below the main navigation", kind: "preference" });
  const text = "Suggest a redesign of the sidebar";
  const shown = preview(text);
  expect(connected).toHaveLength(0);
  submit("one", text);
  expect(shown.context).toContain("below the main navigation");
  expect(prompt()).toBe(`${shown.context}\n\nThe person now writes:\n\n${text}`);
  // The transcript has only what the person wrote.
  expect(handle({ type: "workspace.get" }).entries.map((entry) => entry.text)).toEqual([text]);

  answer("Here it is");
  expect(preview("And smaller").context).toBe("");
  submit("two", "And smaller");
  expect(prompt()).toBe("And smaller");
});

test("a failed delivery sends it again, and the same submission only once", () => {
  const { memory, submit, last, prompt, connected } = start();
  memory.put({ id: "a", scope: inOctave, text: "Use Grid" });
  submit("one", "First the grid");
  last().send({ type: "failed", sequence: 1, code: "usage-limit" });
  submit("two", "Second, the grid");
  expect(prompt().split("Use Grid")).toHaveLength(2);
  expect(submit("two", "Second, the grid")).toMatchObject({ duplicate: true });
  expect(connected).toHaveLength(2);
});

test("a correction reaches a session that continues, once", () => {
  const { memory, submit, answer, prompt, last, edit, events } = start();
  memory.put({ id: "h", scope: inOctave, topic: "History", text: "Drop History" });
  submit("one", "First the history");
  answer("OK");
  expect(edit("h", { action: "correct", text: "Keep History, less prominent" })).toEqual({ status: "accepted" });
  expect(events.at(-1)).toMatchObject({ type: "memory.changed" });
  submit("two", "Something else");
  expect(last().run.session.providerSessionId).toBe("claude-code-1");
  expect(prompt()).toContain("Changed.");
  expect(prompt()).toContain("less prominent");
  expect(prompt()).not.toContain("Drop History");
  answer("Good");
  submit("three", "Third");
  expect(prompt()).toBe("Third");
});

test("an exclusion starts the session over, and old messages cannot bring it back", () => {
  const { memory, submit, answer, prompt, last, edit, preview, handle, recorded } = start();
  submit("zero", "Hello there");
  answer("Welcome");
  memory.put({ id: "s", scope: inOctave, topic: "Order", text: "Sort discussions by activity" });
  submit("one", "Look at the list of discussions");
  answer("I will reorder rows by latest use");
  submit("two", "Now the header");
  answer("Header is done");
  expect(edit("s", { action: "exclude" })).toEqual({ status: "accepted" });
  expect(preview("Next").session).toBe("renewed");
  submit("three", "Next");
  expect(last().run.session.providerSessionId).toBeNull();
  expect(prompt()).toMatch(/Hello there[^]*Welcome[^]*Look at the list of discussions[^]*Now the header/);
  expect(prompt()).not.toMatch(/activity|latest use|Header is done/);
  expect(prompt()).toContain("Some messages are not shown");
  expect(recorded).toContainEqual(expect.objectContaining({ name: "handoff.renewed" }));

  answer("Fresh", "claude-code-2");
  submit("four", "Go on");
  expect(last().run).toMatchObject({ prompt: "Go on", session: { providerSessionId: "claude-code-2" } });
  answer("Yes");
  // The transcript keeps everything, and including it again tells the agent.
  expect(JSON.stringify(handle({ type: "workspace.get" }).entries)).toContain("latest use");
  edit("s", { action: "include" });
  submit("five", "More");
  expect(prompt()).toContain("by activity");
});

test("an agent switch gets knowledge and history once, without what was withdrawn", () => {
  const { memory, submit, answer, prompt, edit } = start();
  memory.put({ id: "keep", scope: inOctave, text: "Use Grid" });
  memory.put({ id: "gone", scope: inOctave, text: "Drop History" });
  submit("one", "First question about the history grid");
  answer("History is dropped");
  edit("gone", { action: "withdraw" });
  submit("two", "Second question", "codex");
  expect(prompt().split("Use Grid")).toHaveLength(2);
  expect(prompt()).toContain("First question");
  expect(prompt()).not.toMatch(/Drop History|History is dropped/);
  expect(prompt().split("The person now writes:")).toHaveLength(2);
});

test("a comment that was read while the agent worked can be undone, and never comes back", () => {
  const { memory, submit, last, prompt, handle, answer } = start();
  submit("one", "Look at the sidebar");
  last().send({ type: "session", sequence: 1, providerSessionId: "claude-code-1", effective: null });
  const runId = last().run.runId;
  const steer = (id: string, text: string) => handle({ type: "message.steer", discussionId: diagnostics, runId, submissionId: id, text, draft: { text, commentIds: [] } });
  steer("read", "Hide archived rows");
  steer("uncertain", "Uncertain purple");
  steer("returned", "Returned orange");
  last().send({ type: "steer-read", sequence: 2, submissionId: "read", startsRun: false });
  last().send({ type: "steer-uncertain", sequence: 3, submissionId: "uncertain" });
  last().send({ type: "steer-returned", sequence: 4, submissionId: "returned" });
  last().send({ type: "text", sequence: 5, text: "Archived ones are hidden" });
  last().send({ type: "completed", sequence: 6 });
  const source = { excerpt: "Hide archived rows", entryId: "read-message" };
  memory.put({ id: "r", scope: inOctave, topic: "Archive", text: "Archived rows stay hidden" }, source);
  memory.put({ id: "r", scope: inOctave, text: "Archived rows stay hidden", state: "withdrawn" });

  // Until the person decides about it, nothing follows.
  handle({ type: "steer.resolve", steerId: "uncertain", choice: "discard" });
  submit("two", "What is next?");
  expect(last().run.session.providerSessionId).toBeNull();
  expect(prompt()).toContain("Look at the sidebar");
  expect(prompt()).not.toMatch(/rchived|purple|orange/);
  // The same record is no reason to start over twice.
  answer("Fine", "claude-code-2");
  submit("three", "Third");
  expect(last().run.session.providerSessionId).toBe("claude-code-2");
});

test("a handoff to another agent carried the source, so that session starts over as well", () => {
  const { memory, submit, answer, last, prompt } = start();
  submit("one", "Paint everything purple");
  answer("Sure");
  submit("two", "Continue", "codex");
  expect(prompt()).toContain("purple");
  answer("Continued");
  memory.put({ id: "p", scope: inOctave, topic: "Color", text: "Everything is purple" }, { excerpt: "purple", entryId: `${runIdFor("one")}-request` });
  memory.put({ id: "p", scope: inOctave, text: "Everything is purple", state: "withdrawn" });
  submit("three", "Go", "codex");
  expect(last().run.session.providerSessionId).toBeNull();
  expect(prompt()).not.toContain("purple");
});

test("knowledge that is not visible any more counts as taken back", () => {
  const { memory, submit, answer, last, prompt } = start();
  memory.put({ id: "s", scope: { kind: "shared", projectIds: [octave, oes] }, text: "Tickets use UTC" }, { discussionId: checkout });
  submit("one", "First the tickets");
  answer("UTC it is");
  memory.unshare("s", octave);
  submit("two", "Second");
  expect(last().run.session.providerSessionId).toBeNull();
  expect(prompt()).not.toContain("UTC");
});

test("a change between reading and sending is looked up again, before anything reaches an agent", () => {
  const { memory, submit, prompt, connected, handle, recorded } = start();
  memory.put({ id: "a", scope: inOctave, text: "Old rule" });
  memory.changeAfterNextRead(() => memory.put({ id: "a", scope: inOctave, text: "New rule" }));
  expect(submit("one", "First rule")).toMatchObject({ status: "accepted" });
  expect(connected).toHaveLength(1);
  expect(prompt()).toContain("New rule");
  expect(prompt()).not.toContain("Old rule");
  expect(handle({ type: "workspace.get" }).runs).toHaveLength(1);
  expect(JSON.stringify(recorded)).not.toMatch(/rule/);
});

test("knowledge that never settles stops the message and keeps the draft", () => {
  const { submit, connected, handle, store } = start();
  vi.spyOn(store.memory, "stage").mockReturnValue("stale");
  handle({ type: "draft.save", discussionId: diagnostics, text: "First" });
  const before = handle({ type: "workspace.get" });
  expect(submit("one", "First")).toEqual({ status: "rejected", reason: "knowledge-changed" });
  expect(handle({ type: "workspace.get" })).toEqual(before);
  expect(connected).toHaveLength(0);
});

test("a shared fact crosses alone: no source, no name and no ID of another project", () => {
  const { memory, submit, prompt, last, handle, preview } = start();
  handle({ type: "project.create", projectId: "project-reginald", discussionId: "private-design", name: "Reginald", color: "#6d5bd0", agentOverride: null });
  memory.put({ id: "compat", scope: { kind: "shared", projectIds: [octave, "project-reginald"] }, topic: "API", text: "Bookings accept a missing type" }, { excerpt: "PRIVATE quote", discussionId: "private-design" });
  memory.put({ id: "design", scope: { kind: "project", projectId: "project-reginald" }, text: "PRIVATE design" }, { discussionId: "private-design" });
  submit("one", "How does the API treat bookings?");
  expect(prompt()).toContain("missing type");
  const { discussionId, runId, submissionId, session, ...payload } = last().run;
  expect(JSON.stringify(payload)).not.toMatch(/PRIVATE|eginald|private-design|compat/);
  expect(JSON.stringify(preview("bookings"))).not.toMatch(/PRIVATE|eginald|private-design|source-/);
  expect(preview("bookings").used[0]!.item).toMatchObject({ scope: { kind: "shared" }, hasSource: false });
  expect(handle({ type: "memory.source", discussionId: diagnostics, ref: { id: "compat", revision: 1 } })).toEqual({ status: "rejected", reason: "hidden" });
});

test("a personal preference applies in every project", () => {
  const { memory, submit, prompt } = start();
  memory.put({ id: "keys", scope: { kind: "personal" }, kind: "preference", topic: "Keyboard", text: "Cmd+Enter submits" });
  submit("one", "Draft a form", "claude-code", checkout);
  expect(prompt()).toContain("Cmd+Enter submits");
  expect(prompt()).toContain("all projects");
});

test("decisions, knowledge and messages share one limit, and decisions are never refused because of knowledge", () => {
  const { memory, submit, prompt, handle, answer } = start();
  const decide = (id: string, length: number) => handle({ type: "decision.save", decision: { id, discussionId: diagnostics, sourceEntryId: null, text: id.repeat(length), rationale: "", status: "active" } });
  memory.put({ id: "k", scope: inOctave, text: "Use Grid" });
  decide("d", 11_950);
  expect(submit("one", "First grid")).toMatchObject({ status: "accepted" });
  expect(prompt()).not.toContain("Use Grid");
  answer("a".repeat(20_000));
  decide("d", 6000);
  submit("two", `grid ${"x".repeat(50_000)}`, "codex");
  expect(prompt()).toContain("Use Grid");
  expect(prompt().endsWith(`grid ${"x".repeat(50_000)}`)).toBe(true);
  expect(prompt().length).toBeLessThan(50_000 + 13_000);
  decide("e", 7000);
  expect(submit("three", "Third", "claude-code")).toMatchObject({ reason: "run-active" });
  answer("OK");
  expect(submit("three", "Third", "claude-code")).toEqual({ status: "rejected", reason: "decisions-too-long", characters: 13_000, limit: 12_000 });
});

test("a decision excluded here stays out of the handoff too", () => {
  const { memory, submit, prompt, handle, edit } = start();
  handle({ type: "decision.save", decision: { id: "d1", discussionId: diagnostics, sourceEntryId: null, text: "Use Redis", rationale: "", status: "active" } });
  edit(memory.itemOf("d1"), { action: "exclude" });
  submit("one", "First");
  expect(prompt()).not.toContain("Redis");
});

test("a past message says what it brought, and hides what was taken back since", () => {
  const { memory, submit, answer, edit, handle } = start();
  memory.put({ id: "a", scope: inOctave, text: "Rule A" });
  memory.put({ id: "b", scope: inOctave, text: "Rule B" });
  submit("one", "First rule");
  answer("OK");
  edit("a", { action: "correct", text: "Rule A2" });
  edit("b", { action: "withdraw" });
  const past = (runId: string, discussionId: string = diagnostics) => handle({ type: "memory.past", discussionId, runId });
  const result = past(runIdFor("one"));
  expect(result).toMatchObject({ status: "loaded", goneCount: 1, used: [{ item: { id: "a", text: "Rule A2" }, use: "new", isChangedSince: true }] });
  expect(JSON.stringify(result)).not.toContain("Rule B");
  expect(past(runIdFor("one"), checkout)).toEqual({ status: "rejected", reason: "unknown-run" });
});

test("an old view cannot change anything, and a denied change says so", () => {
  const { memory, preview, handle, edit, events } = start();
  memory.put({ id: "a", scope: inOctave, text: "Rule A" });
  memory.put({ id: "s", scope: { kind: "shared", projectIds: [octave, oes] }, text: "Shared" }, { discussionId: checkout });
  const { version } = preview("");
  memory.put({ id: "c", scope: inOctave, text: "Rule C" });
  const before = events.length;
  expect(handle({ type: "memory.edit", discussionId: diagnostics, version, ref: { id: "a", revision: 1 }, edit: { action: "exclude" } })).toEqual({ status: "rejected", reason: "stale" });
  expect(edit("s", { action: "correct", text: "Mine" })).toEqual({ status: "rejected", reason: "denied" });
  expect(events).toHaveLength(before);
});

test("a source leads to its message inside of the project, and the words of another project stay there", () => {
  const { memory, submit, answer, handle } = start();
  submit("one", "Original words");
  answer("OK");
  submit("two", "Other words", "claude-code", checkout);
  answer("OK");
  memory.put({ id: "a", scope: inOctave, text: "Rule" }, { excerpt: "Original words", entryId: `${runIdFor("one")}-request` });
  memory.put({ id: "b", scope: inOctave, text: "Rule B" }, { excerpt: "Other words", entryId: `${runIdFor("two")}-request`, discussionId: checkout });
  handle({ type: "discussion.create", discussionId: "another", projectId: octave, title: "Another" });
  const source = (id: string) => handle({ type: "memory.source", discussionId: "another", ref: { id, revision: 1 } });
  expect(source("a")).toEqual({ status: "loaded", excerpt: "Original words", place: { discussionId: diagnostics, entryId: `${runIdFor("one")}-request` } });
  handle({ type: "discussion.link", discussionId: "another", projectIds: [oes] });
  expect(source("b")).toEqual({ status: "rejected", reason: "hidden" });
});

test("an approved scope stays word for word, and a later change of the project only stands beside it", () => {
  const store = new Store(join(folder, "scope.db"));
  store.addProject({ id: octave, name: "Octave", color: "#6d5bd0", agentOverride: null });
  store.addDiscussion({ id: "work", title: "Sidebar", isTitleProvisional: false, homeProjectId: octave, linkedProjectIds: [], closedAt: null, agent: null });
  const memory = new Records(store, "work");
  memory.put({ id: "h", scope: inOctave, topic: "Sidebar", text: "Build A2" });
  const scope = "The person approved this brief: A2, with the stable order.";
  const recall = new Recall({ store, noteFor: () => "", change: () => {}, introductionFor: () => scope });
  const compose = () => {
    const context = recall.compose({ discussion: store.findDiscussion("work")!, text: "Go", backendId: "codex" });
    if (context.status !== "ready") throw new Error(context.status);
    return context.prompt;
  };
  expect(compose().startsWith(`${scope}\n\nProject knowledge, as context.`)).toBe(true);
  memory.put({ id: "h", scope: inOctave, text: "Build A3" });
  expect(compose().startsWith(`${scope}\n\n`)).toBe(true);
  expect(compose()).toContain("never changes an approved scope");
  expect(compose()).toContain("Build A3");
  store.close();
});

test("corrections that do not fit start a session over, and what has no room there leaves no old words behind", () => {
  const { memory, submit, answer, prompt, last } = start();
  const names = ["apple", "birch", "cedar"];
  for (const name of names) memory.put({ id: name, scope: inOctave, topic: name, text: `Old ${name}` });
  submit("one", "First question on apple, birch and cedar");
  answer("I follow Old apple, Old birch and Old cedar");
  for (const name of names) memory.put({ id: name, scope: inOctave, text: `New ${name} ${"x".repeat(900)}` });
  submit("two", "Second question");
  expect(last().run.session.providerSessionId).toBeNull();
  expect(prompt()).toContain("New ");
  expect(prompt()).toContain("First question on apple, birch and cedar");
  expect(prompt()).not.toContain("Old ");
  // The rest follows with the next message.
  const first = names.filter((name) => prompt().includes(`New ${name}`));
  answer("OK", "claude-code-2");
  submit("three", "Third, on apple, birch and cedar");
  expect(last().run.session.providerSessionId).toBe("claude-code-2");
  expect(names.filter((name) => prompt().includes(`New ${name}`) && !first.includes(name)).length).toBeGreaterThan(0);
});

test("an agent can tell which decision of the handoff changed or ended", () => {
  const { memory, submit, answer, prompt, handle } = start();
  for (const [id, text] of [["d1", "Use Redis"], ["d2", "Use Grid"]] as const) {
    handle({ type: "decision.save", decision: { id, discussionId: diagnostics, sourceEntryId: null, text, rationale: "", status: "active" } });
  }
  submit("one", "First");
  const refOf = (id: string) => /"ref":"(\w+)"/.exec(prompt().split("\n").find((line) => line.includes(`"id":"${id}"`))!)![1]!;
  const [ended, changed] = [refOf("d1"), refOf("d2")];
  answer("OK");
  memory.put({ id: memory.itemOf("d1"), scope: { kind: "discussion", discussionId: diagnostics }, text: "Use Redis", state: "superseded" });
  memory.put({ id: memory.itemOf("d2"), scope: { kind: "discussion", discussionId: diagnostics }, text: "Use Flex" });
  submit("two", "Second");
  expect(prompt()).toContain(`do not follow these refs: ${ended}`);
  expect(prompt()).toMatch(new RegExp(`"ref":"${changed}".*Use Flex`));
});

test("what was withdrawn elsewhere takes no message of this discussion along", () => {
  const { memory, submit, answer, prompt } = start();
  memory.put({ id: "h", scope: inOctave, topic: "History", text: "Keep History navigation below", state: "withdrawn" });
  submit("one", "Keep History below the navigation bar");
  answer("Done");
  submit("two", "Go on", "codex");
  expect(prompt()).toContain("navigation bar");
  expect(prompt()).toContain("Done");
});

test("a withdrawn decision is not in force for a session that continues either", () => {
  const { submit, answer, prompt, handle } = start();
  submit("one", "First");
  answer("OK");
  handle({ type: "decision.save", decision: { id: "d1", discussionId: diagnostics, sourceEntryId: null, text: "Use Redis", rationale: "", status: "withdrawn" } });
  submit("two", "Second");
  expect(prompt()).toBe("Second");
});

test("another topic starts nothing over, and nothing counts as taken back", () => {
  const { memory, submit, answer, last, handle } = start();
  memory.put({ id: "p", scope: inOctave, kind: "problem", topic: "Bookings", text: "Bookings without a type fail" });
  submit("one", "Look at bookings");
  expect(last().run.prompt).toContain("without a type");
  answer("OK");
  submit("two", "Change the button color");
  expect(last().run).toMatchObject({ prompt: "Change the button color", session: { providerSessionId: "claude-code-1" } });
  expect(handle({ type: "memory.past", discussionId: diagnostics, runId: runIdFor("one") })).toMatchObject({ goneCount: 0, used: [{ item: { id: "p" } }] });
});

test("what was dropped can be looked at whatever the message says, and never goes out", () => {
  const { memory, preview, submit, prompt } = start();
  memory.put({ id: "panel", scope: inOctave, topic: "Blocked work", kind: "proposal", state: "abandoned", text: "Show a panel for it" });
  memory.put({ id: "sort", scope: inOctave, topic: "Order", kind: "proposal", text: "Sort by activity" });
  memory.put({ id: "slow", scope: inOctave, topic: "Speed", kind: "problem", text: "Exports take minutes" });
  const { related, before } = preview("Paint the header");
  expect(related.map(({ item, reason }) => [item.id, reason]).toSorted()).toEqual([["panel", "state"], ["slow", "unrelated"], ["sort", "state"]]);
  expect(before).toBe("");
  submit("one", "Paint the header");
  expect(prompt()).toBe("Paint the header");
});

test("a correction may be as long as its field allows", () => {
  const { memory, edit, preview } = start();
  memory.put({ id: "grid", scope: inOctave, text: "Use Grid" });
  const text = "grid ".padEnd(maxKnowledgeLength, "x");
  expect(edit("grid", { action: "correct", text })).toEqual({ status: "accepted" });
  expect(preview("Hello grid").used).toMatchObject([{ item: { text } }]);
});

test("the project page lists only active knowledge scoped to that project", () => {
  const { memory, handle } = start();
  memory.put({ id: "local", scope: inOctave, text: "Use a compact list" });
  memory.put({ id: "old", scope: inOctave, state: "withdrawn", text: "Use cards" });
  memory.put({ id: "shared", scope: { kind: "shared", projectIds: [octave, oes] }, text: "Use short names" });
  expect(handle({ type: "memory.project", projectId: octave })).toEqual([{ id: "local", text: "Use a compact list" }]);
  expect(handle({ type: "memory.project", projectId: oes })).toEqual([]);
});

test("a follow-up stays with the topic of the talk, and an implementation with the title of its brief", () => {
  const { memory, submit, answer, prompt, handle } = start();
  handle({ type: "discussion.create", discussionId: "talk", projectId: octave, title: "Talk" });
  memory.put({ id: "words", scope: inOctave, topic: "Knowledge", text: "Remembered statements stand on their own" });
  memory.put({ id: "rows", scope: inOctave, topic: "Sidebar projects", text: "Projects expand independently" });
  memory.put({ id: "canvas", scope: inOctave, topic: "Project canvas", text: "Use the running application" });
  memory.put({ id: "pane", scope: inOctave, topic: "Review header", text: "Use Select for the merge destination of the review pane" });
  memory.put({ id: "brief", scope: inOctave, topic: "Implementation brief", text: "The inline brief expands smoothly" });
  const send = (id: string, text: string, agent: Agent = "claude-code") => submit(id, text, agent, "talk");
  send("one", "Can you review the knowledge of the project?");
  expect(prompt()).toContain("stand on their own");
  expect(prompt()).not.toMatch(/Sidebar|canvas|Review header/);
  answer("The sidebar, the canvas and the review pane came up");
  send("two", "yep lets imrpove those");
  expect(prompt()).toBe("yep lets imrpove those");
  answer("Done");
  // Another agent joins the same talk.
  send("three", "yep lets imrpove those", "codex");
  expect(prompt()).toContain("stand on their own");
  expect(prompt()).not.toMatch(/"topic":"(?:Sidebar|Project canvas|Review header)/);
  answer("Done");
  handle({ type: "discussion.create", discussionId: "work", projectId: octave, title: "Work" });
  submit("four", "Implement the approved brief “Review the project knowledge” (Ready 1).", "claude-code", "work");
  expect(prompt()).toContain("stand on their own");
  expect(prompt()).not.toMatch(/inline brief|Sidebar|canvas|Review header/);
});

test("a correction beyond the newest records still counts", () => {
  const { memory, submit, prompt } = start();
  memory.put({ id: "exception", scope: inOctave, topic: "Lists", text: "Rows have air" });
  for (let index = 0; index < 120; index += 1) memory.put({ id: `n${index}`, scope: inOctave, topic: `Topic ${index}`, text: `Rule ${index}` });
  memory.put({ id: "general", scope: { kind: "personal" }, topic: "Lists", text: "Everything is dense" });
  submit("one", "Paint the footer");
  expect(prompt()).toContain("Everything is dense");
  expect(prompt()).toContain("Rows have air");
});

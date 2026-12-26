import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentCatalog, CoreCommand, WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentRun } from "../../src/agent.ts";
import { Core } from "../../src/core.ts";
import { runIdFor } from "../../src/ids.ts";
import type { MemoryPort } from "../../src/memory/contract.ts";
import { fixtureIds, scenarios } from "../../src/scenarios.ts";
import type { SteerableMessage } from "../../src/steering.ts";
import { Recall } from "../../src/memory/recall/recall.ts";
import { Store } from "../../src/store.ts";
import { FakeMemory } from "./fake-memory.ts";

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

function start({ hasMemory = true, wrap = (port: MemoryPort) => port, searches = false } = {}) {
  const connected: { run: AgentRun; send: (message: SteerableMessage) => void }[] = [];
  const events: WorkspaceEvent[] = [];
  const recorded: unknown[] = [];
  let memory!: FakeMemory;
  const running = (core = new Core({
    databasePath: join(folder, "octave.db"),
    // Without the sample submission, only the test starts agents.
    scenario: { ...scenarios["busy-workspace"], submission: undefined as never },
    record: (name, details) => recorded.push({ name, ...details }),
    onEvent: (event) => events.push(event),
    ...(hasMemory && {
      memory: (store) => {
        memory = new FakeMemory({
          searches,
          projectsOf: (id) => {
            const { homeProjectId, linkedProjectIds } = store.findDiscussion(id)!;
            return [homeProjectId, ...linkedProjectIds];
          },
        });
        return wrap(memory);
      },
    }),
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
      const { run, send } = last();
      send({ type: "session", sequence: 1, providerSessionId, effective: null });
      send({ type: "text", sequence: 2, text });
      if (hasMemory) memory.deliver(run.runId);
      send({ type: "completed", sequence: 3 });
    },
    edit(id: string, edit: Extract<CoreCommand, { type: "memory.edit" }>["edit"], discussionId: string = diagnostics) {
      const { version, used, related, excluded } = preview("", "claude-code", discussionId);
      const item = [...used, ...related].find((entry) => entry.item.id === id)?.item ?? excluded.find((entry) => entry.id === id)!;
      return handle({ type: "memory.edit", discussionId, version, ref: { id, revision: item.revision }, edit });
    },
  };
}

test("without storage for knowledge, everything stays as it was", () => {
  const { submit, answer, prompt, last, handle } = start({ hasMemory: false });
  submit("one", "First");
  expect(prompt()).toBe("First");
  answer("Yes");
  submit("two", "Second");
  expect(last().run).toMatchObject({ prompt: "Second", session: { providerSessionId: "claude-code-1" } });
  expect(handle({ type: "workspace.get" }).hasMemory).toBeUndefined();
  expect(handle({ type: "memory.preview", discussionId: diagnostics, text: "", agent: null })).toEqual({ status: "rejected", reason: "unavailable" });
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
  submit("one", "First");
  last().send({ type: "failed", sequence: 1, code: "usage-limit" });
  submit("two", "Second");
  expect(prompt().split("Use Grid")).toHaveLength(2);
  expect(submit("two", "Second")).toMatchObject({ duplicate: true });
  expect(connected).toHaveLength(2);
});

test("a correction reaches a session that continues, once", () => {
  const { memory, submit, answer, prompt, last, edit, events } = start();
  memory.put({ id: "h", scope: inOctave, topic: "History", text: "Drop History" });
  submit("one", "First");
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
  submit("one", "Look at the list");
  answer("I will reorder rows by latest use");
  submit("two", "Now the header");
  answer("Header is done");
  expect(edit("s", { action: "exclude" })).toEqual({ status: "accepted" });
  expect(preview("Next").session).toBe("renewed");
  submit("three", "Next");
  expect(last().run.session.providerSessionId).toBeNull();
  expect(prompt()).toMatch(/Hello there[^]*Welcome[^]*Look at the list[^]*Now the header/);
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
  submit("one", "First question");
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
  memory.put({ id: "p", scope: inOctave, topic: "Color", text: "Everything is purple", state: "withdrawn" }, { excerpt: "purple", entryId: `${runIdFor("one")}-request` });
  submit("three", "Go", "codex");
  expect(last().run.session.providerSessionId).toBeNull();
  expect(prompt()).not.toContain("purple");
});

test("knowledge that is not visible any more counts as taken back", () => {
  const { memory, submit, answer, last, prompt } = start();
  memory.put({ id: "s", scope: { kind: "shared", projectIds: [octave, oes] }, text: "Tickets use UTC" });
  submit("one", "First");
  answer("UTC it is");
  memory.drop("s");
  submit("two", "Second");
  expect(last().run.session.providerSessionId).toBeNull();
  expect(prompt()).not.toContain("UTC");
});

test("a change between reading and sending is looked up again, before anything reaches an agent", () => {
  const { memory, submit, prompt, connected, handle, recorded } = start();
  memory.put({ id: "a", scope: inOctave, text: "Old rule" });
  memory.beforeStage = () => memory.put({ id: "a", scope: inOctave, text: "New rule" });
  expect(submit("one", "First")).toMatchObject({ status: "accepted" });
  expect(connected).toHaveLength(1);
  expect(prompt()).toContain("New rule");
  expect(prompt()).not.toContain("Old rule");
  expect(handle({ type: "workspace.get" }).runs).toHaveLength(1);
  expect(JSON.stringify(recorded)).not.toMatch(/rule/);
});

test("knowledge that never settles stops the message and keeps the draft", () => {
  const { submit, connected, handle } = start({ wrap: (memory) => ({ read: (...args) => memory.read(...args), source: (...args) => memory.source(...args), edit: (...args) => memory.edit(...args), manifest: (...args) => memory.manifest(...args), stage: () => "stale" }) });
  handle({ type: "draft.save", discussionId: diagnostics, text: "First" });
  const before = handle({ type: "workspace.get" });
  expect(submit("one", "First")).toEqual({ status: "rejected", reason: "knowledge-changed" });
  expect(handle({ type: "workspace.get" })).toEqual(before);
  expect(connected).toHaveLength(0);
});

test("a shared fact crosses alone: no source, no name and no ID of another project", () => {
  const { memory, submit, prompt, last, handle, preview } = start();
  handle({ type: "project.create", projectId: "project-reginald", discussionId: "private-design", name: "Reginald", color: "#6d5bd0", agentOverride: null });
  memory.put({ id: "compat", scope: { kind: "shared", projectIds: [octave, "project-reginald"] }, topic: "API", text: "Bookings accept a missing type" }, { excerpt: "PRIVATE quote", entryId: null, discussionIds: ["private-design"] });
  memory.put({ id: "design", scope: { kind: "project", projectId: "project-reginald" }, text: "PRIVATE design" });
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
  expect(submit("one", "First")).toMatchObject({ status: "accepted" });
  expect(prompt()).not.toContain("Use Grid");
  answer("a".repeat(20_000));
  decide("d", 6000);
  submit("two", "x".repeat(50_000), "codex");
  expect(prompt()).toContain("Use Grid");
  expect(prompt().endsWith("x".repeat(50_000))).toBe(true);
  expect(prompt().length).toBeLessThan(50_000 + 13_000);
  decide("e", 7000);
  expect(submit("three", "Third", "claude-code")).toMatchObject({ reason: "run-active" });
  answer("OK");
  expect(submit("three", "Third", "claude-code")).toEqual({ status: "rejected", reason: "decisions-too-long", characters: 13_000, limit: 12_000 });
});

test("a decision excluded here stays out of the handoff too", () => {
  const { memory, submit, prompt, handle, edit } = start();
  handle({ type: "decision.save", decision: { id: "d1", discussionId: diagnostics, sourceEntryId: null, text: "Use Redis", rationale: "", status: "active" } });
  memory.put({ id: "m", scope: { kind: "discussion", discussionId: diagnostics }, text: "Use Redis", decisionId: "d1" });
  edit("m", { action: "exclude" });
  submit("one", "First");
  expect(prompt()).not.toContain("Redis");
});

test("a past message says what it brought, and hides what was taken back since", () => {
  const { memory, submit, answer, edit, handle } = start();
  memory.put({ id: "a", scope: inOctave, text: "Rule A" });
  memory.put({ id: "b", scope: inOctave, text: "Rule B" });
  submit("one", "First");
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
  memory.put({ id: "s", scope: { kind: "shared", projectIds: [octave] }, text: "Shared" });
  const { version } = preview("");
  memory.put({ id: "c", scope: inOctave, text: "Rule C" });
  const before = events.length;
  expect(handle({ type: "memory.edit", discussionId: diagnostics, version, ref: { id: "a", revision: 1 }, edit: { action: "exclude" } })).toEqual({ status: "rejected", reason: "stale" });
  expect(edit("s", { action: "correct", text: "Mine" })).toEqual({ status: "rejected", reason: "denied" });
  expect(events).toHaveLength(before);
});

test("a source leads only to a discussion of a project that is shown here", () => {
  const { memory, submit, answer, handle } = start();
  submit("one", "Original words", "claude-code", checkout);
  answer("OK");
  const entryId = `${runIdFor("one")}-request`;
  memory.put({ id: "a", scope: inOctave, text: "Rule" }, { excerpt: "Original words", entryId });
  const source = () => handle({ type: "memory.source", discussionId: diagnostics, ref: { id: "a", revision: 1 } });
  expect(source()).toEqual({ status: "loaded", excerpt: "Original words", place: null });
  handle({ type: "discussion.link", discussionId: diagnostics, projectIds: [oes] });
  expect(source()).toEqual({ status: "loaded", excerpt: "Original words", place: { discussionId: checkout, entryId } });
});

test("an approved scope stays word for word, and a later change of the project only stands beside it", () => {
  const store = new Store(join(folder, "scope.db"));
  store.addProject({ id: octave, name: "Octave", color: "#6d5bd0", agentOverride: null });
  store.addDiscussion({ id: "work", title: "Sidebar", isTitleProvisional: false, homeProjectId: octave, linkedProjectIds: [], closedAt: null, agent: null });
  const memory = new FakeMemory({ projectsOf: () => [octave] });
  memory.put({ id: "h", scope: inOctave, topic: "Sidebar", text: "Build A2" });
  const scope = "The person approved this brief: A2, with the stable order.";
  const recall = new Recall({ store, port: memory, change: () => {}, introductionFor: () => scope });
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
  submit("one", "First question");
  answer("I follow Old apple, Old birch and Old cedar");
  for (const name of names) memory.put({ id: name, scope: inOctave, text: `New ${name} ${"x".repeat(900)}` });
  submit("two", "Second question");
  expect(last().run.session.providerSessionId).toBeNull();
  expect(prompt()).toContain("New ");
  expect(prompt()).toContain("First question");
  expect(prompt()).not.toContain("Old ");
  // The rest follows with the next message.
  const first = names.filter((name) => prompt().includes(`New ${name}`));
  answer("OK", "claude-code-2");
  submit("three", "Third");
  expect(last().run.session.providerSessionId).toBe("claude-code-2");
  expect(names.filter((name) => prompt().includes(`New ${name}`) && !first.includes(name)).length).toBeGreaterThan(0);
});

test("an agent can tell which decision of the handoff changed or ended", () => {
  const { memory, submit, answer, prompt, handle } = start();
  for (const [id, text] of [["d1", "Use Redis"], ["d2", "Use Grid"]] as const) {
    handle({ type: "decision.save", decision: { id, discussionId: diagnostics, sourceEntryId: null, text, rationale: "", status: "active" } });
    memory.put({ id: `m-${id}`, scope: { kind: "discussion", discussionId: diagnostics }, text, decisionId: id });
  }
  submit("one", "First");
  const refOf = (id: string) => /"ref":"(\w+)"/.exec(prompt().split("\n").find((line) => line.includes(`"id":"${id}"`))!)![1]!;
  const [ended, changed] = [refOf("d1"), refOf("d2")];
  answer("OK");
  memory.put({ id: "m-d1", scope: { kind: "discussion", discussionId: diagnostics }, text: "Use Redis", state: "superseded" });
  memory.put({ id: "m-d2", scope: { kind: "discussion", discussionId: diagnostics }, text: "Use Flex" });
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
  const { memory, submit, answer, prompt, handle } = start();
  submit("one", "First");
  answer("OK");
  handle({ type: "decision.save", decision: { id: "d1", discussionId: diagnostics, sourceEntryId: null, text: "Use Redis", rationale: "", status: "withdrawn" } });
  memory.put({ id: "m", scope: { kind: "discussion", discussionId: diagnostics }, text: "Use Redis", decisionId: "d1" });
  submit("two", "Second");
  expect(prompt()).toBe("Second");
});

test("a storage that searches: another topic starts nothing over, and nothing counts as taken back", () => {
  const { memory, submit, answer, last, handle } = start({ searches: true });
  memory.put({ id: "p", scope: inOctave, kind: "problem", topic: "Bookings", text: "Bookings without a type fail" });
  submit("one", "Look at bookings");
  expect(last().run.prompt).toContain("without a type");
  answer("OK");
  submit("two", "Change the button color");
  expect(last().run).toMatchObject({ prompt: "Change the button color", session: { providerSessionId: "claude-code-1" } });
  expect(handle({ type: "memory.past", discussionId: diagnostics, runId: runIdFor("one") })).toMatchObject({ goneCount: 0, used: [{ item: { id: "p" } }] });
});

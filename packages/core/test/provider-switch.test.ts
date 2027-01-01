import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentCatalog, CoreCommand, DecisionRecord } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentMessage, AgentRun } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import { runIdFor } from "../src/ids.ts";
import { fixtureIds, scenarios } from "../src/scenarios.ts";
import { databasePath } from "./support/database.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-switch-"));
});
afterEach(() => rmSync(folder, { recursive: true }));

const { diagnostics, checkout, oes } = fixtureIds;
const backend = (id: string) => ({ id, name: id, kind: "live" as const, availability: { status: "available" as const }, models: [], thinkingLevels: [], defaults: { modelId: null, thinkingId: null } });
const catalog: AgentCatalog = { backends: [backend("claude-code"), backend("codex")] };
type Agent = "claude-code" | "codex";

function start() {
  const connected: { run: AgentRun; send: (message: AgentMessage) => void }[] = [];
  const recorded: string[] = [];
  const core = Core.start({
    databasePath: databasePath(folder),
    scenario: scenarios["busy-workspace"],
    record: (name) => recorded.push(name),
    onEvent: () => {},
    agent: {
      catalog,
      onCatalogChange() {},
      restoreCatalog() {},
      refreshCatalog() {},
      connect(run, send) {
        // The sample submission of the scenario is not part of these tests.
        if (run.origin === "user") connected.push({ run, send });
        return { answer() {}, cancel() {}, close() {} };
      },
    },
  });
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  const last = () => connected.at(-1)!;
  return {
    core,
    connected,
    recorded,
    handle,
    last,
    workspace: () => handle({ type: "workspace.get" }),
    submit: (agent: Agent, submissionId: string, text = `Question ${submissionId}`, discussionId: string = diagnostics) =>
      handle({ type: "message.submit", discussionId, submissionId, text, selection: { backendId: agent, modelId: null, thinkingId: null } }),
    /** Ends the latest run. Without a reply, the agent only reported its session. */
    finish(end: "completed" | "cancelled" | "failed", providerSessionId: string | null, reply?: string) {
      let sequence = 0;
      if (providerSessionId !== null) last().send({ type: "session", sequence: ++sequence, providerSessionId, effective: null });
      if (reply !== undefined) last().send({ type: "text", sequence: ++sequence, text: reply });
      last().send(end === "failed" ? { type: "failed", sequence: ++sequence, code: "usage-limit" } : { type: end, sequence: ++sequence });
    },
    decide: (id: string, text: string, more: Partial<DecisionRecord> = {}) =>
      expect(handle({ type: "decision.save", decision: { id, discussionId: diagnostics, sourceEntryId: null, text, rationale: "", status: "active", ...more } })).toEqual({ status: "accepted" }),
  };
}

const marker = "The person now writes:";
const count = (text: string, part: string) => text.split(part).length - 1;
/** Every quoted record of a handoff. */
const records = (prompt: string) => prompt.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as { id?: string; text: string; omittedCharacters?: number });
const texts = (prompt: string) => records(prompt).map(({ text }) => text);

test("Claude to Codex to Claude: each new session gets decisions and history once", () => {
  const { core, last, submit, finish, decide, workspace } = start();
  submit("claude-code", "one");
  expect(last().run).toMatchObject({ prompt: "Question one", handoff: null, session: { providerSessionId: null } });
  finish("completed", "claude-1", "Answer one");
  decide("d1", "Use SQLite", { rationale: "One file" });

  submit("claude-code", "two");
  // The session goes on, and hears of the decision that was saved in the meantime.
  expect(last().run).toMatchObject({ prompt: expect.stringMatching(/"text":"Use SQLite"}\n\nThe person now writes:\n\nQuestion two$/), handoff: null, session: { providerSessionId: "claude-1" } });
  finish("completed", null, "Answer two");

  submit("codex", "three");
  const toCodex = last().run;
  expect(toCodex).toMatchObject({ handoff: null, session: { providerSessionId: null } });
  expect(texts(toCodex.prompt)).toEqual(["Use SQLite", "Question one", "Answer one", "Question two", "Answer two"]);
  expect(toCodex.prompt.endsWith(`${marker}\n\nQuestion three`)).toBe(true);
  expect(count(toCodex.prompt, marker)).toBe(1);
  expect(count(toCodex.prompt, "Question three")).toBe(1);
  finish("completed", "codex-1", "Answer three");

  submit("codex", "four");
  expect(last().run).toMatchObject({ prompt: "Question four", session: { providerSessionId: "codex-1" } });
  finish("completed", null, "Answer four");

  submit("claude-code", "five");
  // The first Claude session missed what Codex did, so it is not used again.
  expect(last().run.session.providerSessionId).toBeNull();
  expect(texts(last().run.prompt)).toEqual(["Use SQLite", ...["one", "two", "three", "four"].flatMap((name) => [`Question ${name}`, `Answer ${name}`])]);
  expect(count(last().run.prompt, marker)).toBe(1);

  // The transcript has what the person wrote, never the handoff.
  const own = workspace().entries.filter(({ discussionId }) => discussionId === diagnostics);
  expect(own.map(({ text }) => text)).toEqual([...["one", "two", "three", "four"].flatMap((name) => [`Question ${name}`, `Answer ${name}`]), "Question five"]);
  expect(JSON.stringify(workspace())).not.toMatch(/claude-1|codex-1/);
  core.close();
});

test("an oversized reply keeps its end, and the transcript keeps all of it", () => {
  const { core, last, submit, finish, workspace } = start();
  submit("claude-code", "one");
  const reply = `BEGINNING${"x".repeat(50_000)}END`;
  finish("completed", "claude-1", reply);
  submit("codex", "two");
  const [question, answer] = records(last().run.prompt);
  expect(question).toMatchObject({ text: "Question one", omittedCharacters: 0 });
  expect(answer!.text.endsWith("END")).toBe(true);
  expect(answer!.omittedCharacters).toBe(reply.length - answer!.text.length);
  expect(answer!.omittedCharacters).toBeGreaterThan(0);
  expect(last().run.prompt).not.toContain("BEGINNING");
  expect(workspace().entries.find(({ id }) => id === `${runIdFor("one")}-reply`)?.text).toBe(reply);
  core.close();
});

test("a long discussion says how many messages were left out", () => {
  const { core, last, submit, finish } = start();
  for (let turn = 1; turn <= 12; turn += 1) {
    submit("claude-code", `n${turn}`);
    finish("completed", "claude-1", `Answer n${turn}`);
  }
  submit("codex", "next");
  expect(records(last().run.prompt)).toHaveLength(20);
  expect(last().run.prompt).toContain("4 older messages were left out.");
  core.close();
});

test("drafts, unsent comments, withdrawn decisions and other discussions stay out", () => {
  const { core, last, submit, finish, decide, handle } = start();
  submit("claude-code", "elsewhere", "SECRET message", checkout);
  handle({ type: "decision.save", decision: { id: "other", discussionId: checkout, sourceEntryId: null, text: "SECRET decision", rationale: "", status: "active" } });
  submit("claude-code", "one");
  finish("completed", "claude-1", "Answer one");
  handle({ type: "draft.save", discussionId: diagnostics, text: "SECRET draft" });
  const comment = { discussionId: diagnostics, entryId: `${runIdFor("one")}-reply`, start: 0, end: 6, quote: "Answer", place: 1, places: 1 };
  expect(handle({ type: "comment.save", comment: { ...comment, id: "c1", text: "SECRET note" } })).toEqual({ status: "accepted" });
  decide("kept", "Keep this");
  decide("gone", "SECRET withdrawn", { status: "withdrawn" });

  submit("codex", "two");
  expect(texts(last().run.prompt)).toEqual(["Keep this", "Question one", "Answer one"]);
  expect(last().run.prompt).not.toContain("SECRET");
  const { drafts, comments } = handle({ type: "workspace.get" });
  expect(drafts[diagnostics]).toBe("SECRET draft");
  expect(comments).toHaveLength(1);
  core.close();
});

test("a shared discussion hands over its own records once, and nothing else of its projects", () => {
  const { core, last, submit, finish, decide, handle } = start();
  handle({ type: "discussion.link", discussionId: diagnostics, projectIds: [oes] });
  handle({ type: "discussion.create", discussionId: "private", projectId: oes });
  handle({ type: "decision.save", decision: { id: "private", discussionId: "private", sourceEntryId: null, text: "Only for the other discussion", rationale: "", status: "active" } });
  submit("claude-code", "one");
  finish("completed", "claude-1", "Answer one");
  decide("shared", "Shared decision");
  submit("codex", "two");
  expect(texts(last().run.prompt)).toEqual(["Shared decision", "Question one", "Answer one"]);
  core.close();
});

test("a revoked decision is gone from the next session, a changed one has its new text", () => {
  const { core, last, submit, finish, decide } = start();
  submit("claude-code", "one");
  finish("completed", "claude-1", "Answer one");
  decide("d1", "Use Redis");
  decide("d2", "Port 80");
  submit("codex", "two");
  expect(texts(last().run.prompt)).toEqual(expect.arrayContaining(["Use Redis", "Port 80"]));
  finish("completed", "codex-1", "Answer two");
  decide("d1", "Use Redis", { status: "withdrawn" });
  decide("d2", "Port 443");
  submit("claude-code", "three");
  // Codex had read what is withdrawn now, so its answer can rest on that.
  expect(texts(last().run.prompt)).toEqual(["Port 443", "Question one", "Answer one", "Question two"]);
  core.close();
});

test("a restart keeps the session, and a switch after it gets the whole discussion", () => {
  const first = start();
  first.submit("claude-code", "one");
  first.finish("completed", "claude-1", "Answer one");
  first.decide("d1", "Use SQLite");
  first.core.close();

  const second = start();
  second.submit("claude-code", "two");
  expect(second.last().run).toMatchObject({ prompt: expect.stringMatching(/"text":"Use SQLite"}\n\nThe person now writes:\n\nQuestion two$/), session: { providerSessionId: "claude-1" } });
  second.last().send({ type: "text", sequence: 1, text: "Half an " });
  second.last().send({ type: "text", sequence: 2, text: "answer" });
  second.core.close();

  const third = start();
  expect(third.connected).toHaveLength(0);
  third.submit("codex", "three");
  expect(texts(third.last().run.prompt)).toEqual(["Use SQLite", "Question one", "Answer one", "Question two", "Half an answer"]);
  third.finish("completed", "codex-1", "Answer three");
  third.core.close();

  const fourth = start();
  fourth.submit("codex", "four");
  expect(fourth.last().run).toMatchObject({ prompt: "Question four", session: { providerSessionId: "codex-1" } });
  // Sending the same message again after a lost answer starts nothing.
  expect(fourth.submit("codex", "four")).toMatchObject({ status: "accepted", duplicate: true });
  expect(fourth.connected).toHaveLength(1);
  fourth.core.close();
});

test("decisions that do not fit stop the switch and lose nothing", () => {
  const { core, connected, last, submit, finish, decide, handle, workspace, recorded } = start();
  submit("claude-code", "one");
  finish("completed", "claude-1", "Answer one");
  decide("d1", "a".repeat(7000));
  decide("d2", "b".repeat(7000));
  handle({ type: "draft.save", discussionId: diagnostics, text: "Question two" });
  handle({ type: "comment.save", comment: { id: "c1", discussionId: diagnostics, entryId: `${runIdFor("one")}-reply`, start: 0, end: 6, quote: "Answer", place: 1, places: 1, text: "Why?" } });

  const before = workspace();
  expect(submit("codex", "two")).toEqual({ status: "rejected", reason: "decisions-too-long", characters: 14_000, limit: 12_000 });
  expect(workspace()).toEqual(before);
  expect(connected).toHaveLength(1);
  expect(recorded.at(-1)).toBe("handoff.refused");

  // The old session still works, and so does the same submission once the decisions fit.
  submit("claude-code", "same", "Still here");
  expect(last().run).toMatchObject({ session: { providerSessionId: "claude-1" } });
  // It hears of both, because knowledge has a larger limit than a handoff.
  expect(last().run.prompt).toContain("a".repeat(7000));
  expect(last().run.prompt).toContain("b".repeat(7000));
  expect(last().run.prompt).toMatch(/\n\nStill here$/);
  finish("completed", null, "Yes");
  decide("d2", "Short");
  expect(submit("codex", "two")).toMatchObject({ status: "accepted", duplicate: false });
  expect(workspace().drafts[diagnostics]).toBeUndefined();
  core.close();
});

test.each(["failed", "cancelled"] as const)("a session that %s before it read its prompt gets the handoff again", (end) => {
  const { core, last, submit, finish } = start();
  submit("claude-code", "one");
  finish("completed", "claude-1", "Answer one");
  submit("codex", "two");
  finish(end, "codex-unread");
  submit("codex", "three");
  expect(last().run.session.providerSessionId).toBeNull();
  expect(texts(last().run.prompt)).toEqual(["Question one", "Answer one", "Question two"]);
  finish("cancelled", "codex-read", "Part");
  submit("codex", "four");
  expect(last().run).toMatchObject({ prompt: "Question four", session: { providerSessionId: "codex-read" } });
  core.close();
});

test("an agent that only used a tool has read its prompt", () => {
  const { core, last, submit } = start();
  submit("codex", "one");
  last().send({ type: "session", sequence: 1, providerSessionId: "codex-1", effective: null });
  last().send({ type: "activity", sequence: 2, activityId: "a", tool: "read", title: "Read a file", status: "running" });
  last().send({ type: "disconnected" });
  submit("codex", "two");
  expect(last().run).toMatchObject({ prompt: "Question two", session: { providerSessionId: "codex-1" } });
  core.close();
});

test("a lost session starts over with a handoff", () => {
  const { core, last, submit, finish } = start();
  submit("claude-code", "one");
  finish("completed", "claude-1", "Answer one");
  submit("claude-code", "two");
  last().send({ type: "failed", sequence: 1, code: "session-lost" });
  submit("claude-code", "three");
  expect(last().run.session.providerSessionId).toBeNull();
  expect(texts(last().run.prompt)).toEqual(["Question one", "Answer one", "Question two"]);
  core.close();
});

test("decisions written before the first message reach the first session", () => {
  const { core, last, submit, decide } = start();
  decide("d1", "Use SQLite");
  submit("codex", "one");
  expect(texts(last().run.prompt)).toEqual(["Use SQLite"]);
  core.close();
});

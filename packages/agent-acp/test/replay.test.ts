import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Core, type AgentMessage } from "@octave/core";
import { fixtureIds, scenarios } from "@octave/core/scenarios";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AcpConnector } from "../src/connector.ts";
import { readRecording, sanitize, type Frame } from "../src/recording.ts";
import { replay, type ReplayOptions } from "../src/replay.ts";
import { recording, run, textOf, typesOf } from "./support.ts";

const { submission: _, ...withoutSubmission } = scenarios["busy-workspace"];
let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-replay-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const folderOfRecordings = join(import.meta.dirname, "..", "recordings");
const names = readdirSync(folderOfRecordings).map((name) => name.replace(".jsonl", ""));
/** The others only hold the lists of models, without a message. */
const conversations = names.filter((name) => !name.endsWith("-options"));
const choice = { "claude-code": { modelId: "haiku", thinkingId: null }, codex: { modelId: "gpt-6-luna", thinkingId: "low" } };
const isFinal = ({ type }: AgentMessage) => ["completed", "cancelled", "failed", "disconnected"].includes(type);

async function play(name: string, options: ReplayOptions = {}) {
  const recorded = recording(name);
  const backendId = recorded.manifest.backendId as keyof typeof choice;
  const mismatches: string[] = [];
  const messages: AgentMessage[] = [];
  const connector = new AcpConnector({ folder, source: "replay", batchTime: 1, start: (_, cwd) => replay(recorded, cwd, { onMismatch: (reason) => mismatches.push(reason), ...options }) });
  const isResumed = name.endsWith("-2");
  const stops = recorded.manifest.scenario === "cancel";
  const connection = connector.connect(run({ selection: { backendId, ...choice[backendId] }, session: { id: "row", providerSessionId: isResumed ? "session-1" : null } }), (message) => {
    messages.push(message);
    if (message.type === "permission") connection.answer(message.requestId, recorded.manifest.scenario === "allow" ? "allow" : "deny");
    if (stops && textOf(messages).length > 200) connection.cancel();
  });
  await vi.waitFor(() => expect(messages.some(isFinal)).toBe(true), 5000);
  connection.close();
  return { messages, mismatches, end: messages.find(isFinal)!, scenario: recorded.manifest.scenario };
}

const ends: Record<string, string> = { cancel: "cancelled", lose: "disconnected" };

test.each(conversations)("%s plays the same however its bytes and updates arrive", async (name) => {
  const plain = await play(name);
  expect(plain.mismatches).toEqual([]);
  // Codex ends its turn when a request is denied. Claude Code goes on and explains.
  expect(plain.end.type).toBe(name === "codex-deny" ? "cancelled" : (ends[plain.scenario] ?? "completed"));
  for (const options of [{ pieceSize: 7 }, { repeatUpdates: true }]) {
    const other = await play(name, options);
    expect(typesOf(other.messages)).toEqual(typesOf(plain.messages));
    if (plain.scenario !== "cancel") expect(textOf(other.messages)).toBe(textOf(plain.messages));
  }
}, 20_000);

test.each(["claude-code", "codex"] as const)("the recorded lists of %s become choices without a message", async (backendId) => {
  const connector = new AcpConnector({ folder, start: (_, cwd) => replay(recording(`${backendId}-options`), cwd) });
  connector.refreshCatalog();
  const backend = () => connector.catalog.backends.find(({ id }) => id === backendId)!;
  await vi.waitFor(() => expect(backend().availability).toEqual({ status: "available" }), 5000);
  const { models } = backend();
  // Opening the choice again must not block a message in the meantime, and does not start a second check.
  connector.refreshCatalog();
  connector.refreshCatalog();
  expect(backend().availability).toEqual({ status: "available" });
  expect(connector.stats.refreshes).toBe(4);
  expect(models.find(({ id }) => id === choice[backendId].modelId)).toBeDefined();
  expect(models.some(({ thinkingLevels }) => thinkingLevels.length > 1)).toBe(true);
  expect(connector.stats.prompts).toBe(0);
});

test("a reply is cut off at any point without a wrong end", async () => {
  const count = recording("claude-code-read").frames.filter(({ from }) => from === "agent").length;
  for (let stopAfter = 1; stopAfter < count; stopAfter += 1) {
    const { end } = await play("claude-code-read", { stopAfter });
    if (end.type !== "completed") expect(end).toMatchObject(end.type === "failed" ? { code: "start-failed" } : { type: "disconnected" });
  }
}, 30_000);

test("another choice than in the recording ends the replay", async () => {
  const mismatches: string[] = [];
  const connector = new AcpConnector({ folder, start: (_, cwd) => replay(recording("claude-code-read"), cwd, { onMismatch: (reason) => mismatches.push(reason) }) });
  const messages: AgentMessage[] = [];
  connector.connect(run({ selection: { backendId: "claude-code", modelId: "opus", thinkingId: null } }), (message) => messages.push(message));
  await vi.waitFor(() => expect(messages).toEqual([{ type: "failed", code: "start-failed", isUnsent: true, sequence: 1 }]));
  expect(mismatches).toEqual(["Octave sent another configOptions with session/new"]);
});

test("the core stores a recorded reply once, and starting again contacts nobody", async () => {
  const start = vi.fn((_: unknown, cwd: string) => replay(recording("claude-code-read"), cwd));
  const open = () => {
    const connector = new AcpConnector({ folder: join(folder, "agents"), batchTime: 1, start });
    connector.restoreCatalog({ backends: connector.catalog.backends.map((backend) => ({ ...backend, availability: { status: "available" }, models: [{ id: "haiku", name: "Haiku", thinkingLevels: [] }] })) });
    const core = new Core({ databasePath: join(folder, "octave.db"), scenario: withoutSubmission, agent: connector, record: () => {}, onEvent: () => {} });
    return { core, connector };
  };
  const { core } = open();
  const message = { type: "message.submit", discussionId: fixtureIds.diagnostics, submissionId: "s", text: "Hello", selection: { backendId: "claude-code", modelId: "haiku", thinkingId: null } } as const;
  expect(start).not.toHaveBeenCalled();
  expect(core.handle(message)).toMatchObject({ status: "accepted", duplicate: false });
  expect(core.handle(message)).toMatchObject({ status: "accepted", duplicate: true });
  await vi.waitFor(() => expect(core.handle({ type: "workspace.get" }).runs[0]).toMatchObject({ status: "completed", usage: { totalTokens: 15459 } }));
  const { entries } = core.handle({ type: "workspace.get" });
  expect(entries.map(({ role }) => role)).toEqual(["user", "agent"]);
  core.close();

  const again = open();
  expect(again.core.handle({ type: "workspace.get" }).entries).toEqual(entries);
  expect(again.connector.stats).toEqual({ prompts: 0, refreshes: 0 });
  expect(start).toHaveBeenCalledTimes(1);
  again.core.close();
});

test("recordings hold nothing personal", () => {
  for (const name of names) {
    const text = readFileSync(join(folderOfRecordings, `${name}.jsonl`), "utf8");
    expect(/@[\w-]+\.\w{2,}|\/Users\/|\/var\/folders|thought_chunk|organization|credits|[0-9a-f]{8}-[0-9a-f]{4}-/i.exec(text)?.[0]).toBeUndefined();
    expect(readRecording(text).manifest).toMatchObject({ protocolVersion: 2, scenario: expect.any(String) });
  }
});

test("a recording is refused when something personal is left", () => {
  const frame = (text: string): Frame => ({ at: 0, from: "agent", message: { jsonrpc: "2.0", method: "session/update", params: { sessionId: "abc", update: { sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text }, secretField: "gone" } } } as never });
  expect(JSON.stringify(sanitize([frame("in /work/x/note.txt")], "/work/x"))).toContain("in /project/note.txt");
  expect(JSON.stringify(sanitize([frame("fine")], "/work/x"))).not.toMatch(/secretField|gone|"abc"/);
  expect(() => sanitize([frame("write to someone@example.com")], "/work/x")).toThrow("an email address");
  expect(() => sanitize([frame("see /Users/someone/file")], "/work/x")).toThrow("a personal folder");
});

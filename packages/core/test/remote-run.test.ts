import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { attachment, withAttachments } from "@octave/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentRun, AgentTool } from "../src/agent.ts";
import { migrations } from "../src/migrations.ts";
import { RunnerRuntimeError, type CommandRunner, type SharedFiles } from "../src/runners/command.ts";
import { DiscussionLaunches, discussionRunnerMigration, type DiscussionRunners } from "../src/runners/discussions.ts";
import { EndedRuns } from "../src/runners/ended-runs.ts";
import type { SteerableConnection, SteerableMessage } from "../src/steering.ts";
import { RemoteProgram } from "./support/remote-program.ts";

let folder: string;
let db: DatabaseSync;
let launches: DiscussionLaunches;
let program: RemoteProgram;
let files: SharedFiles;
let isFileThere: boolean;
let left: string[];
const fileId = "00000000-0000-4000-8000-000000000001";
const picture = attachment(fileId, "screen.png");

beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-remote-")));
  db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  const from = migrations.indexOf(discussionRunnerMigration);
  for (const step of migrations.slice(from).filter((sql) => /remote_setup|discussion_runners|discussion_sources|discussion_launches|runner_machines|brainstorm_sync/.test(sql))) db.exec(step);
  launches = new DiscussionLaunches(db);
  launches.bind("talk", "paris");
  program = new RemoteProgram();
  files = {};
  isFileThere = true;
  left = [];
});
afterEach(() => {
  launches.close();
  db.close();
  rmSync(folder, { recursive: true, force: true });
});

const host = () => Object.assign(program, {
  attach: async (_session: string, { size }: { size: number }) => {
    if (!program.isReachable) throw new Error("SSH disconnected");
    return { received: size, complete: true };
  },
  brainstorm: async (_session: string, change?: { next: SharedFiles }) => {
    if (!program.isReachable) throw new Error("SSH disconnected");
    if (change) files = change.next;
    return { ...files };
  },
}) as unknown as CommandRunner;
const runners: DiscussionRunners = {
  pollMs: 5,
  resolve: host,
  prepare: async () => {},
  readAttachment: async () => {
    if (!isFileThere) throw new Error("Gone");
    return Buffer.from("bytes");
  },
};

const request = (change: Partial<AgentRun> = {}): AgentRun => ({
  connectionId: "turn", runId: "run-1", discussionId: "talk", submissionId: "first", prompt: "Hello", origin: "user", handoff: null,
  selection: { backendId: "codex", modelId: null, thinkingId: null }, session: { id: "s", providerSessionId: null }, ...change,
});
type Said = SteerableMessage & Record<string, unknown>;

function begin(run = request(), isStaged = false) {
  const received: Said[] = [];
  const contact: boolean[] = [];
  if (!isStaged) launches.stage(run, () => ({ path: "/Users/sample/work", revision: "base" }));
  const connection = launches.connect(run, runners, (message) => received.push(message as Said), (isOnline) => contact.push(isOnline), (runner) => left.push(runner)) as SteerableConnection;
  return { received, contact, connection };
}
/** Octave starts again. */
function again(known: { sequence: number; pending?: string[] }, change: Partial<AgentRun> = {}) {
  launches.close();
  const restored: Said[] = [];
  return { restored, ...begin({ ...launches.resume("turn")!, ...change, resume: { sequence: known.sequence, pending: known.pending ?? [], restore: (message) => restored.push(message as Said) } }, true) };
}
const started = () => vi.waitFor(() => expect(program.received.some(({ type }) => type === "from")).toBe(true));
const typesOf = (messages: Said[]) => messages.map(({ type }) => type);

test("tool activity while offline reaches the Mac once across reconnects", async () => {
  const { received } = begin();
  await started();
  program.disconnect();
  program.say({ type: "activity", activityId: "one", tool: "Read", title: "sample", status: "failed", detail: "missing" });
  program.reconnect();
  const calls = () => received.filter(message => message.type === "activity");
  await vi.waitFor(() => expect(calls()).toMatchObject([{ activityId: "one", detail: "missing" }]));
  program.disconnect();
  program.say({ type: "text", text: "done" });
  program.reconnect();
  await vi.waitFor(() => expect(typesOf(received)).toContain("text"));
  expect(calls()).toHaveLength(1);
});
const read = (submissionId: string, startsRun = false) => program.say({ type: "steer-read", submissionId, startsRun });

test("a runner gets only what the run needs, with its own folders", async () => {
  const tool = { name: "history", title: "History", description: "Reads /Users/sample/work", inputSchema: {}, onOffered() {}, call: () => ({ text: "Found in /Users/sample/work/a.ts", isError: false }) } satisfies AgentTool;
  begin(request({ prompt: `Compare /Users/sample/work/a.ts with /Users/sample/work-2 and ${folder}/brief/brief.md`, brainstormFolder: folder, researchRoots: ["/Users/sample/work"], titleInstruction: "Name it", briefEdit: "The goal changed.", tool }));
  await started();
  const { run, kind } = program.started[0]!;
  expect(kind).toBe("brainstorm");
  expect(run.prompt).toContain("Compare /runner/session/a.ts with /Users/sample/work-2 and /runner/brainstorm/brief/brief.md");
  expect(run.prompt).toContain("The goal changed.");
  expect(run).toMatchObject({ brainstormFolder: "/runner/brainstorm", historyTools: [{ name: "history", description: "Reads /runner/session" }] });
  for (const field of ["researchRoots", "titleInstruction", "briefEdit", "tool", "attachments"]) expect(run).not.toHaveProperty(field);
  // The same holds for what a tool answers.
  program.tell({ type: "call", name: "history", input: {} });
  await vi.waitFor(() => expect(program.received).toContainEqual({ type: "result", id: 1, result: { text: "Found in /runner/session/a.ts", isError: false } }));
});

test("messages from before the start are read in their order", async () => {
  const { connection } = begin();
  connection.steer("a", "One");
  connection.steer("b", "Two");
  await vi.waitFor(() => expect(program.messages).toEqual(["One", "Two"]));
  expect(connection.pendingSteers).toEqual(["a", "b"]);
});

test("a connection that is lost while a message is sent delivers it once, and its outcome comes from the runner", async () => {
  const { connection, contact, received } = begin();
  await started();
  await vi.waitFor(() => expect(contact).toEqual([true]));
  connection.steer("a", "Use tabs");
  await vi.waitFor(() => expect(program.messages).toEqual(["Use tabs"]));
  program.disconnect();
  read("a");
  await vi.waitFor(() => expect(contact.at(-1)).toBe(false));
  program.reconnect();
  await vi.waitFor(() => expect(typesOf(received)).toEqual(["steer-read"]));
  expect(contact.at(-1)).toBe(true);
  expect(program.messages).toEqual(["Use tabs"]);
  expect(connection.pendingSteers).toEqual([]);
});

test("after a restart, a sent message does not go out again and its outcome still arrives", async () => {
  const first = begin();
  await started();
  program.say({ type: "text", text: "Working." });
  first.connection.steer("a", "Use tabs");
  first.connection.steer("b", "And spaces");
  await vi.waitFor(() => expect(program.messages).toHaveLength(2));
  program.disconnect();
  read("a");
  program.reconnect();
  const { received, restored } = again({ sequence: 1, pending: ["a", "b", "never-left"] });
  // The runner knows the first two. The last one never came there.
  await vi.waitFor(() => expect(received).toMatchObject([{ type: "steer-read", submissionId: "a" }, { type: "steer-returned", submissionId: "never-left" }]));
  expect(restored).toMatchObject([{ type: "text", text: "Working." }]);
  expect(program.received.filter(({ type }) => type === "steer")).toHaveLength(2);
  expect(program.started).toHaveLength(1);
});

test("nothing follows a stop, also when the runner was away", async () => {
  const { connection, contact, received } = begin();
  await started();
  await vi.waitFor(() => expect(contact).toEqual([true]));
  program.disconnect();
  connection.steer("a", "Too late");
  connection.cancel();
  await vi.waitFor(() => expect(contact.at(-1)).toBe(false));
  const before = program.received.length;
  program.reconnect();
  await vi.waitFor(() => expect(received).toMatchObject([{ type: "steer-returned", submissionId: "a" }]));
  expect(program.received.slice(before).map(({ type }) => type)).toEqual(["from", "cancel", "return"]);
  expect(program.messages).toEqual([]);
  program.finish({ type: "cancelled" });
  await vi.waitFor(() => expect(typesOf(received)).toEqual(["steer-returned", "cancelled"]));
});

test("a run that is stopped before it began never begins", async () => {
  program.disconnect();
  const { connection, contact, received } = begin();
  await vi.waitFor(() => expect(contact).toEqual([false]));
  connection.steer("a", "And this");
  connection.cancel();
  program.reconnect();
  await vi.waitFor(() => expect(received).toEqual([{ type: "steer-returned", submissionId: "a", sequence: 1 }, { type: "cancelled", isUnsent: true, sequence: 2 }]));
  expect(program.started).toEqual([]);
  expect([...program.cancelled]).toEqual(["turn"]);
});

test("a message whose file is gone comes back with its name, and the next one goes on", async () => {
  const { connection, received } = begin();
  await started();
  isFileThere = false;
  connection.steer("a", withAttachments("Look at this", [picture]));
  connection.steer("b", "And be quick");
  await vi.waitFor(() => expect(received).toMatchObject([{ type: "steer-returned", submissionId: "a", undelivered: { name: "screen.png", reason: "missing" } }]));
  await vi.waitFor(() => expect(program.messages).toEqual(["And be quick"]));
});

test("a message that comes after the end is not lost", async () => {
  const { connection, received } = begin(request({ brainstormFolder: folder }));
  await started();
  program.finish();
  connection.steer("a", "One more thing");
  await vi.waitFor(() => expect(typesOf(received).sort()).toEqual(["completed", "steer-returned"]));
});

test("a brainstorm brings its files before it ends, and a conflict counts the same after a restart", async () => {
  mkdirSync(join(folder, "brief"));
  writeFileSync(join(folder, "brief/brief.md"), "Goal");
  const { received } = begin(request({ brainstormFolder: folder }));
  await started();
  expect(Object.keys(files)).toEqual(["brief/brief.md"]);
  program.say({ type: "text", text: "Done." });
  files = { "brief/brief.md": Buffer.from("From the runner").toString("base64") };
  writeFileSync(join(folder, "brief/brief.md"), "From the person");
  program.say({ type: "completed" });
  // The agent is not gone yet, and can still write.
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(typesOf(received)).toEqual(["text"]);
  program.done();
  await vi.waitFor(() => expect(received.map(({ type, sequence }) => [type, sequence])).toEqual([["text", 1], ["text", 2], ["completed", 3]]));
  expect(received[1]!["text"]).toContain("conflicting edits in brief/brief.md");
  expect(readFileSync(join(folder, "brief/brief.md"), "utf8")).toBe("From the person");
  const { restored, received: later } = again({ sequence: 3 }, { brainstormFolder: folder });
  await vi.waitFor(() => expect(restored.map(({ type, sequence }) => [type, sequence])).toEqual([["text", 1], ["text", 2], ["completed", 3]]));
  expect(later).toEqual([]);
});

test("the files of a brainstorm wait while the agent goes on with a last message", async () => {
  const { connection, received } = begin(request({ brainstormFolder: folder }));
  await started();
  connection.steer("a", "And this");
  program.say({ type: "completed" });
  read("a", true);
  program.say({ type: "text", text: "Sure." });
  await vi.waitFor(() => expect(typesOf(received)).toEqual(["completed", "steer-read", "text"]));
  files = { "brief/brief.md": Buffer.from("New").toString("base64") };
  program.finish();
  await vi.waitFor(() => expect(typesOf(received).at(-1)).toBe("completed"));
  expect(received).toHaveLength(4);
  expect(readFileSync(join(folder, "brief/brief.md"), "utf8")).toBe("New");
});

test("a tool runs once, however often its call arrives", async () => {
  let calls = 0;
  const tool = { name: "save", title: "Save", description: "", inputSchema: {}, onOffered() {}, call: () => ({ text: `Saved ${++calls}`, isError: false }) } satisfies AgentTool;
  const { contact } = begin(request({ tool }));
  await started();
  program.tell({ type: "call", name: "save", input: {} });
  await vi.waitFor(() => expect(program.outputs[0]!.result).toEqual({ text: "Saved 1", isError: false }));
  // Octave closed before the runner had the answer.
  delete program.outputs[0]!.result;
  again({ sequence: 0 }, { tool });
  await vi.waitFor(() => expect(program.outputs[0]!.result).toEqual({ text: "Saved 1", isError: false }));
  expect(calls).toBe(1);
  // A crash in the middle of a call.
  db.exec("INSERT INTO remote_tool_results VALUES('turn', '2', NULL)");
  program.tell({ type: "call", name: "save", input: {} });
  await vi.waitFor(() => expect(program.outputs[1]!.result).toMatchObject({ isError: true }));
  expect(calls).toBe(1);
  expect(contact).toEqual([true]);
});

test("a runner that cannot be set up ends the run unsent, and says why", async () => {
  program.onPrepare = () => { throw new RunnerRuntimeError({ problem: "no-download", detail: "nodejs.org: timed out" }); };
  const { connection, received } = begin();
  connection.steer("a", "And this");
  await vi.waitFor(() => expect(received).toEqual([
    { type: "steer-returned", submissionId: "a", sequence: 1 },
    { type: "failed", code: "runner-setup", runnerSetup: { problem: "no-download", detail: "nodejs.org: timed out" }, isUnsent: true, sequence: 2 },
  ]));
  expect(program.started).toEqual([]);
});

test("an agent that did not start says why, also over the runner", async () => {
  const { received } = begin();
  await started();
  program.finish({ type: "failed", code: "start-failed", startError: { reason: "Sandbox required but unavailable" }, isUnsent: true });
  await vi.waitFor(() => expect(received).toEqual([{ type: "failed", code: "start-failed", startError: { reason: "Sandbox required but unavailable" }, isUnsent: true, sequence: 1 }]));
});

test("after a run, its runner gets a look at the old programs", async () => {
  const { connection } = begin();
  await started();
  program.finish();
  expect(left).toEqual([]);
  connection.close();
  await vi.waitFor(() => expect(left).toEqual(["paris"]));
  expect(launches.ended()).toEqual([]);
});

/** A runner with these runs, all of which are over. */
function ended(...connections: string[]) {
  for (const connectionId of connections) launches.stage(request({ connectionId }), () => undefined);
  const asked: string[] = [];
  const tidied: string[] = [];
  const answers: string[][] = [];
  const machine = {
    isReachable: true,
    broken: new Set<string>(),
    stuck: new Set<string>(),
  };
  const reach = (id = "") => {
    if (!machine.isReachable || machine.broken.has(id)) throw new Error("SSH disconnected");
  };
  const one = Object.assign(new RemoteProgram(), {
    cancelRun: async (id: string) => (asked.push(id), reach(id), "started" as const),
    runState: async () => (reach(), "started" as const),
    follow: (id: string, onMessage: (message: { type: "removed" }) => void, onClosed: () => void) => {
      queueMicrotask(() => (machine.stuck.has(id) ? onClosed() : onMessage({ type: "removed" })));
      return { send() {}, close() {} };
    },
    tidy: async () => (reach(), tidied.push("paris"), answers.shift() ?? []),
  });
  const runs = new EndedRuns({ launches, runners: { ...runners, resolve: (place) => (place.session ? undefined : expect(place.storage).toBeNull(), one as unknown as CommandRunner), retryMs: 10 }, isFollowed: () => false });
  return { runs, machine, asked, tidied, answers, waiting: () => launches.ended().map(({ connection }) => connection) };
}

test("a record that cannot be removed holds up neither the others nor the programs", async () => {
  const { runs, machine, tidied, waiting } = ended("one", "two", "three", "four");
  machine.broken.add("one");
  machine.stuck.add("three");
  await runs.run();
  expect(waiting()).toEqual(["one", "three"]);
  expect(tidied).toEqual(["paris"]);
  machine.broken.clear();
  machine.stuck.clear();
  await vi.waitFor(() => expect(waiting()).toEqual([]));
  runs.close();
});

test("a runner that is away is asked once, and gets everything later", async () => {
  const { runs, machine, asked, tidied, waiting } = ended("one", "two");
  machine.isReachable = false;
  await runs.run();
  expect(asked).toEqual(["one"]);
  machine.isReachable = true;
  await vi.waitFor(() => expect(tidied).toEqual(["paris"]));
  expect(waiting()).toEqual([]);
  runs.close();
});

test("old programs that something keeps are looked at again, and those that wait for the next agent are not", async () => {
  vi.useFakeTimers();
  try {
    const { runs, tidied, answers } = ended();
    answers.push(["process", "next-start"], ["next-start"]);
    runs.soon("paris");
    await vi.advanceTimersByTimeAsync(1000);
    expect(tidied).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(tidied).toHaveLength(2);
    runs.soon("paris");
    runs.close();
    await vi.advanceTimersByTimeAsync(5000);
    expect(tidied).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

test("a start without an answer is asked for, and not repeated", async () => {
  program.onStart = () => {
    program.disconnect();
    setTimeout(() => program.reconnect(), 30);
    throw new Error("SSH disconnected");
  };
  const { received } = begin();
  await started();
  program.finish();
  await vi.waitFor(() => expect(typesOf(received)).toEqual(["completed"]));
  expect(program.started).toHaveLength(1);
});

test("a session that the agent has no longer starts nothing", async () => {
  program.onStart = () => "session-lost";
  const { received } = begin();
  await vi.waitFor(() => expect(received).toEqual([{ type: "failed", code: "session-lost", isUnsent: true, sequence: 1 }]));
});

test("a runner that is back does not say that its agent is", async () => {
  const { contact, received } = begin();
  await started();
  await vi.waitFor(() => expect(contact).toEqual([true]));
  program.say({ type: "connection", state: "lost" });
  program.disconnect();
  await vi.waitFor(() => expect(contact.length).toBeGreaterThan(1));
  program.reconnect();
  program.say({ type: "connection", state: "connected" });
  await vi.waitFor(() => expect(typesOf(received)).toEqual(["connection", "connection"]));
  expect(contact).toEqual([true, false, false]);
});

test("the journal leaves the runner once everything was read, also after Octave was closed", async () => {
  const { connection, received } = begin();
  await started();
  program.finish();
  await vi.waitFor(() => expect(typesOf(received)).toEqual(["completed"]));
  expect(program.isRemoved).toBe(false);
  program.disconnect();
  connection.close();
  await vi.waitFor(() => expect(left).toEqual(["paris"]));
  expect(launches.ended()).toMatchObject([{ connection: "turn", runner: "paris" }]);
  const ended = new EndedRuns({ launches, runners: { ...runners, retryMs: 10 }, isFollowed: () => false });
  await ended.run();
  expect(launches.ended()).toHaveLength(1);
  program.reconnect();
  await vi.waitFor(() => expect(launches.ended()).toEqual([]));
  expect(program.isRemoved).toBe(true);
  ended.close();
});

test("a run that somebody emptied from the runner is interrupted", async () => {
  const { received } = begin();
  await started();
  program.isRemoved = true;
  program.disconnect();
  program.reconnect();
  await vi.waitFor(() => expect(received).toEqual([{ type: "disconnected" }]));
});

test("a run from before the update is followed to its end, and takes no messages", async () => {
  launches.stage(request(), () => undefined);
  db.exec("UPDATE discussion_launches SET kind='worker', confirmed=1");
  let state = "running";
  const events = [{ sequence: 1, text: "Still here." }];
  const old = { status: async (_id: string, after: number) => ({ state, version: "1", events: events.slice(after) }), cancel: async () => {} } as unknown as CommandRunner;
  const received: SteerableMessage[] = [];
  const connection = launches.connect({ ...request(), resume: { sequence: 0, pending: [], restore() {} } }, { ...runners, resolve: () => old }, (message) => received.push(message), () => {}, () => {})!;
  expect(connection).toMatchObject({ queuesMessages: true });
  expect(connection).not.toHaveProperty("steer");
  await vi.waitFor(() => expect(received).toEqual([{ type: "text", sequence: 1, text: "Still here." }]));
  state = "completed";
  await vi.waitFor(() => expect(received.at(-1)).toEqual({ type: "completed", sequence: 2 }));
  expect(launches.ended()).toEqual([]);
});

import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentQuota, CoreCommand, WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentConnector } from "../src/agent.ts";
import { Core, type CoreOptions } from "../src/core.ts";
import { Capture } from "../src/memory/capture/capture.ts";
import { Recall } from "../src/memory/recall/recall.ts";
import { migrations } from "../src/migrations.ts";
import { sampleCatalog, sampleSelection } from "../src/sample-catalog.ts";
import { fixtureIds, scenarios } from "../src/scenarios.ts";
import { Store } from "../src/store.ts";
import { databasePath } from "./support/database.ts";
import { Runners } from "./support/runners.ts";

const { diagnostics, checkout } = fixtureIds;

let folder: string;
let path: string;
let runners: Runners;
let cores: Core[];
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-startup-")));
  path = databasePath(folder);
  runners = new Runners();
  cores = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const core of cores) {
    try {
      core.close();
    } catch {
      // The test closed it, or it never started.
    }
  }
  rmSync(folder, { recursive: true });
});

function prepare(connector: Partial<AgentConnector> = {}, more: Partial<CoreOptions> = {}) {
  const { submission: _, ...scenario } = scenarios["busy-workspace"];
  const records: { name: string; reason?: string | undefined; discussionId?: string | undefined }[] = [];
  const events: WorkspaceEvent[] = [];
  const stages: string[] = [];
  const options: CoreOptions = { databasePath: path, scenario, agent: runners.connector(connector), record: (name, details) => records.push({ name, reason: details?.reason, discussionId: details?.discussionId }), onEvent: (event) => events.push(event), onProgress: (stage) => stages.push(stage), ...more };
  return { options, records, events, stages };
}

function start(connector?: Partial<AgentConnector>, more?: Partial<CoreOptions>) {
  const { options, ...seen } = prepare(connector, more);
  const core = Core.start(options);
  cores.push(core);
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  const workspace = () => handle({ type: "workspace.get" });
  const submit = (discussionId: string, submissionId: string, text = submissionId) => handle({ type: "message.submit", discussionId, submissionId, text, selection: sampleSelection });
  const runOf = (discussionId: string) => workspace().runs.findLast((run) => run.discussionId === discussionId);
  return {
    core, ...seen, handle, workspace, submit, runOf,
    follow: (discussionId: string, submissionId: string) => handle({ type: "message.steer", discussionId, submissionId, runId: runOf(discussionId)!.id, text: submissionId, draft: { text: submissionId, commentIds: [] } }),
    queue: (discussionId: string) => workspace().steers.filter((steer) => steer.discussionId === discussionId).map(({ text, status, hold }) => [text, status, hold].filter(Boolean).join(" ")),
  };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 30));
const until = (check: () => void) => vi.waitFor(check, { timeout: 5000, interval: 10 });

function inDatabase<Result>(work: (database: DatabaseSync) => Result) {
  const database = new DatabaseSync(path);
  try {
    return work(database);
  } finally {
    database.close();
  }
}

/** A message that waits for the end of the run before it, as after a lost connection. */
function queueInStore(discussionId: string, ...texts: string[]) {
  const store = new Store(path);
  const runId = store.latestRunId(discussionId)!;
  for (const text of texts) store.addSteer({ id: `queued-${text}`, discussionId, runId, text, status: "queued" }, text, [], sampleSelection);
  store.close();
}

/** Two agents at work, and nobody connected to them. */
function leaveTwoAtWork() {
  const first = start();
  first.submit(diagnostics, "one");
  first.submit(checkout, "two");
  first.core.close();
  expect(runners.all.map(({ detachments, isOver }) => [detachments, isOver])).toEqual([[1, false], [1, false]]);
}

test("opening connects all services and starts nothing, and no command gets through before the recovery", async () => {
  leaveTwoAtWork();
  queueInStore(checkout, "later");
  const timers = vi.spyOn(globalThis, "setTimeout");
  const intervals = vi.spyOn(globalThis, "setInterval");
  const { options, stages, events } = prepare();
  const core = Core.open(options);
  cores.push(core);
  await settled();
  // The only one belongs to this test.
  expect(timers).toHaveBeenCalledTimes(1);
  expect(intervals).not.toHaveBeenCalled();
  expect(runners.all.map(({ connections }) => connections)).toEqual([1, 1]);
  expect(events).toEqual([]);
  expect(() => core.handle({ type: "workspace.get" })).toThrow("not started");
  expect(new Set(stages)).toEqual(new Set(["storage", "services"]));

  core.recover();
  expect(runners.all.map(({ connections }) => connections)).toEqual([2, 2]);
  expect(core.handle({ type: "workspace.get" }).runs.map(({ status }) => status)).toEqual(["streaming", "streaming"]);
  expect(stages.at(-1)).toBe("recovery");
  expect(() => core.recover()).toThrow();
});

test("the first agent reconnects with everything in place, and queues open only after the last one", async () => {
  const first = start();
  first.submit(diagnostics, "one");
  runners.of(diagnostics).finish();
  await until(() => expect(first.runOf(diagnostics)?.status).toBe("completed"));
  first.submit(checkout, "two");
  first.core.close();
  queueInStore(diagnostics, "waiting");

  const order: string[] = [];
  const connect = runners.connector().connectSteerable!;
  const again = start({ connectSteerable: (run, receive) => {
    order.push(run.resume ? "reconnected" : "sent");
    expect(run.historyTools?.length).toBeGreaterThan(0);
    return connect(run, receive);
  } });
  order.push("ready");
  await until(() => expect(order).toEqual(["reconnected", "ready", "sent"]));
  expect(again.runOf(diagnostics)?.status).toBe("streaming");
});

test("a fresh profile starts through the same steps", () => {
  path = join(folder, "fresh.db");
  const { stages, workspace } = start();
  expect(workspace().discussions.length).toBeGreaterThan(0);
  expect(stages.filter((stage, index) => stage !== stages[index - 1])).toEqual(["storage", "services", "recovery"]);
  // Each migration counts, so a long one is told apart from a stuck one.
  expect(stages.filter((stage) => stage === "storage").length).toBeGreaterThan(migrations.length);
});

test("a missing agent is interrupted and a healthy one goes on, over several restarts and without a repeated prompt", async () => {
  leaveTwoAtWork();
  const [lost] = runners.all.splice(0, 1);
  expect(lost!.run.discussionId).toBe(diagnostics);
  for (let restart = 1; restart <= 2; restart += 1) {
    const { core, runOf } = start();
    await settled();
    expect(runOf(diagnostics)?.status).toBe("interrupted");
    expect(runOf(checkout)?.status).toBe("streaming");
    expect(runners.all.map(({ connections }) => connections)).toEqual([1 + restart]);
    if (restart === 2) {
      runners.of(checkout).finish();
      await until(() => expect(runOf(checkout)?.status).toBe("completed"));
    }
    core.close();
  }
});

test("a failed reconnect stays in its discussion, protects it, and is over with its agent", async () => {
  leaveTwoAtWork();
  queueInStore(diagnostics, "pending");
  const broken = runners.of(diagnostics);
  runners.refused.set(broken.run.connectionId!, new Error("broken"));
  const { core, handle, runOf, submit, follow, queue, records } = start();

  // The other one works as always.
  expect(runOf(checkout)).toMatchObject({ status: "streaming" });
  expect(runOf(checkout)?.outage).toBeUndefined();
  runners.of(checkout).finish();
  await until(() => expect(runOf(checkout)?.status).toBe("completed"));
  submit(checkout, "next");
  expect(runners.startedIn(checkout)).toBe(2);

  // Nobody else gets in here, and what the person writes waits.
  expect(records).toContainEqual({ name: "recovery.unattached", reason: "unexpected", discussionId: diagnostics });
  expect(runOf(diagnostics)).toMatchObject({ status: "streaming", outage: { state: "unattached" } });
  expect(submit(diagnostics, "impatient")).toMatchObject({ status: "rejected", reason: "run-active" });
  expect(follow(diagnostics, "after")).toEqual({ status: "accepted", duplicate: false, isQueued: true });
  await settled();
  expect(queue(diagnostics)).toEqual(["pending queued", "after queued"]);
  expect([broken.connections, broken.detachments, broken.isOver, broken.isStopped]).toEqual([1, 1, false, false]);
  expect(handle({ type: "run.cancel", runId: runOf(diagnostics)!.id })).toEqual({ status: "accepted" });
  expect(broken.isStopped).toBe(true);

  // It said its last words to nobody. They are read now, and the queue goes on in its order.
  runners.refused.clear();
  broken.finish("The end.");
  await until(() => expect(runners.startedIn(diagnostics)).toBe(2));
  expect(core.handle({ type: "workspace.get" }).entries.some(({ text }) => text === "The end.")).toBe(true);
  expect(runners.of(diagnostics).run.prompt).toContain("The person now writes:\n\npending\n");
  expect(queue(diagnostics)).toEqual(["after queued"]);
});

test("a restart while nobody knows more tries once again and still sends nothing", async () => {
  leaveTwoAtWork();
  queueInStore(diagnostics, "pending");
  const broken = runners.of(diagnostics);
  runners.refused.set(broken.run.connectionId!, new Error("broken"));
  for (let restart = 0; restart < 2; restart += 1) {
    const { core, queue } = start();
    await settled();
    expect(queue(diagnostics)).toEqual(["pending queued"]);
    core.close();
  }
  runners.refused.clear();
  const { runOf } = start();
  expect(runOf(diagnostics)?.outage).toBeUndefined();
  expect(broken.connections).toBe(2);
  expect(runners.startedIn(diagnostics)).toBe(1);
});

test("an agent that vanished without a word leaves nothing busy behind", async () => {
  leaveTwoAtWork();
  const broken = runners.of(diagnostics);
  runners.refused.set(broken.run.connectionId!, new Error("broken"));
  const { runOf, submit } = start();
  broken.die();
  await until(() => expect(runOf(diagnostics)).toMatchObject({ status: "interrupted" }));
  expect(runOf(diagnostics)?.outage).toBeUndefined();
  expect(submit(diagnostics, "again")).toMatchObject({ status: "accepted" });
});

test("a connector that cannot tell whether an agent survived keeps its discussion closed", async () => {
  leaveTwoAtWork();
  runners.refused.set(runners.of(diagnostics).run.connectionId!, new Error("broken"));
  const { runOf, submit, handle } = start({ survivor: undefined as never });
  await settled();
  expect(runOf(diagnostics)?.outage?.state).toBe("unattached");
  expect(submit(diagnostics, "impatient")).toMatchObject({ status: "rejected", reason: "run-active" });
  expect(handle({ type: "run.cancel", runId: runOf(diagnostics)!.id })).toEqual({ status: "rejected", reason: "unreachable" });
});

test("a connection that fails after it was registered is taken back with its listener, and the agent goes on", async () => {
  leaveTwoAtWork();
  const partial = runners.of(diagnostics);
  const attach = vi.spyOn(Capture.prototype, "attach").mockImplementationOnce(() => {
    throw new Error("broken");
  });
  const { runOf, submit, events, workspace } = start();
  expect(attach).toHaveBeenCalledTimes(2);
  expect([partial.connections, partial.detachments, partial.isOver, partial.isStopped]).toEqual([2, 2, false, false]);
  expect(partial.listener).toBeUndefined();
  const before = events.length;
  partial.say({ type: "text", text: "Nobody hears this now." });
  expect(events).toHaveLength(before);
  expect(submit(diagnostics, "impatient")).toMatchObject({ status: "rejected", reason: "run-active" });

  partial.finish();
  await until(() => expect(runOf(diagnostics)?.status).toBe("completed"));
  expect(workspace().entries.some(({ text }) => text.includes("Nobody hears this now."))).toBe(true);
  expect(submit(diagnostics, "again")).toMatchObject({ status: "accepted" });
});

test("a start that is cut off after one agent reconnected reads the storage first the next time, and repeats nothing", () => {
  leaveTwoAtWork();
  const { options } = prepare();
  let steps = 0;
  const core = Core.open({ ...options, onProgress: (stage) => {
    if (stage === "recovery" && (steps += 1) === 2) throw new Error("cut off");
  } });
  expect(() => core.recover()).toThrow("cut off");
  expect(runners.all.map(({ connections, detachments, isOver }) => [connections, detachments, isOver])).toEqual([[2, 2, false], [1, 1, false]]);
  expect(inDatabase((database) => database.prepare("PRAGMA application_id").get()!["application_id"])).not.toBe(0);

  const check = vi.spyOn(DatabaseSync.prototype, "prepare");
  const { runOf } = start();
  const asked = check.mock.calls.map(([sql]) => sql);
  expect(asked.indexOf("PRAGMA quick_check(1)")).toBeGreaterThan(-1);
  expect(asked.indexOf("PRAGMA quick_check(1)")).toBeLessThan(asked.findIndex((sql) => sql.includes("FROM runs")));
  expect(runners.all.map(({ connections }) => connections)).toEqual([3, 2]);
  expect([diagnostics, checkout].map((id) => runOf(id)?.status)).toEqual(["streaming", "streaming"]);
  cores.pop()!.close();
  expect(inDatabase((database) => database.prepare("PRAGMA application_id").get()!["application_id"])).toBe(0);
});

test("damage that a cut off start left behind stops the next one before it touches anything", () => {
  leaveTwoAtWork();
  inDatabase((database) => database.exec("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE; PRAGMA application_id = 1331917684"));
  const page = inDatabase((database) => Number(database.prepare("SELECT rootpage FROM sqlite_schema WHERE name = 'entries'").get()!["rootpage"]));
  const bytes = readFileSync(path);
  bytes.fill(0xa5, (page - 1) * 4096, page * 4096);
  writeFileSync(path, bytes);
  const { options, events } = prepare();
  expect(() => Core.start(options)).toThrow("database-damaged");
  // The first page also says how the file is written.
  expect(readFileSync(path).subarray(4096).equals(bytes.subarray(4096))).toBe(true);
  expect(events).toEqual([]);
  expect(runners.all.map(({ connections }) => connections)).toEqual([1, 1]);
});

test("a cut off upgrade keeps its finished steps and checks the storage before the others", () => {
  path = join(folder, "older.db");
  new Store(path, migrations.slice(0, 20)).close();
  let steps = 0;
  expect(() => new Store(path, undefined, false, () => {
    if ((steps += 1) === 6) throw new Error("cut off");
  })).toThrow("cut off");
  const reached = inDatabase((database) => Number(database.prepare("PRAGMA user_version").get()!["user_version"]));
  expect(reached).toBeGreaterThan(20);
  expect(reached).toBeLessThan(migrations.length);
  const check = vi.spyOn(DatabaseSync.prototype, "prepare");
  start();
  expect(check.mock.calls.map(([sql]) => sql)).toContain("PRAGMA quick_check(1)");
});

test.each(["reading", "writing"])("storage that fails while %s stops the start, without a queued message on its way", async (how) => {
  leaveTwoAtWork();
  runners.of(checkout).finish();
  start().core.close();
  await settled();
  queueInStore(checkout, "waiting");
  runners.refused.set(runners.of(diagnostics).run.connectionId!, how === "reading" ? Object.assign(new Error("disk I/O error"), { errcode: 10 }) : new Error("broken"));
  if (how === "writing") vi.spyOn(Store.prototype, "transaction").mockImplementation(() => {
    throw Object.assign(new Error("database or disk is full"), { errcode: 13 });
  });
  const started = runners.all.length;
  const { options, records } = prepare();
  const core = Core.open(options);
  expect(() => core.recover()).toThrow("storage-unavailable");
  await settled();
  expect(() => core.handle({ type: "workspace.get" })).toThrow();
  expect(runners.all).toHaveLength(started);
  expect(records.map(({ name }) => name)).not.toContain("run.started");
  expect(runners.of(diagnostics).isOver).toBe(false);
  // Its lock is free again.
  vi.restoreAllMocks();
  runners.refused.clear();
  expect(start().queue(checkout)).toEqual(["waiting queued"]);
});

test("a queued message that fails keeps its place, is sent once, and holds up no other discussion", async () => {
  const first = start();
  for (const id of [diagnostics, checkout]) {
    first.submit(id, `earlier ${id}`);
    runners.of(id).finish();
    await until(() => expect(first.runOf(id)?.status).toBe("completed"));
  }
  first.core.close();
  queueInStore(diagnostics, "a", "b");
  queueInStore(checkout, "c");

  const compose = Recall.prototype.compose;
  let failures = 0;
  vi.spyOn(Recall.prototype, "compose").mockImplementation(function (this: Recall, message) {
    if (message.discussion.id === diagnostics && failures === 0) {
      failures += 1;
      throw new Error("broken");
    }
    return compose.call(this, message);
  });
  const { queue, records, handle, workspace } = start();
  await until(() => expect(runners.startedIn(checkout)).toBe(2));
  await until(() => expect(queue(diagnostics)).toEqual(["a queued refused", "b queued refused"]));
  expect(records).toContainEqual({ name: "steer.held", reason: "unexpected", discussionId: diagnostics });
  expect(runners.startedIn(diagnostics)).toBe(1);

  const { id } = workspace().steers.find(({ text }) => text === "a")!;
  expect(handle({ type: "steer.resend", steerId: id, selection: null })).toMatchObject({ status: "accepted" });
  expect(handle({ type: "steer.resend", steerId: id, selection: null })).toMatchObject({ status: "accepted", duplicate: true });
  expect(runners.startedIn(diagnostics)).toBe(2);
  expect(queue(diagnostics)).toEqual(["b queued"]);
  runners.of(diagnostics).finish();
  await until(() => expect(runners.startedIn(diagnostics)).toBe(3));
});

test("a discussion with a damaged history is named, takes no message, and keeps its record", async () => {
  const first = start();
  for (const id of [diagnostics, checkout]) {
    first.submit(id, `earlier ${id}`);
    runners.of(id).finish();
  }
  first.handle({ type: "draft.save", discussionId: diagnostics, text: "half a thought" });
  first.core.close();
  inDatabase((database) => database.prepare("UPDATE runs SET usage = '{broken' WHERE discussion_id = ?").run(diagnostics));
  queueInStore(diagnostics, "waiting");
  const saved = () => inDatabase((database) => database.prepare("SELECT * FROM runs WHERE discussion_id = ?").all(diagnostics));
  const before = saved();

  for (let restart = 0; restart < 2; restart += 1) {
    const { core, workspace, submit, handle, queue } = start();
    await settled();
    expect(workspace()).toMatchObject({ unreadable: [diagnostics], drafts: { [diagnostics]: "half a thought" } });
    expect(workspace().runs.map(({ discussionId }) => discussionId)).toEqual([checkout]);
    expect(handle({ type: "history.get", discussionId: diagnostics, before: null })).toEqual({ status: "rejected", reason: "unreadable" });
    expect(handle({ type: "draft.save", discussionId: diagnostics, text: "half a thought" })).toEqual({ status: "saved" });
    expect(submit(diagnostics, "more")).toEqual({ status: "rejected", reason: "discussion-unreadable" });
    expect(queue(diagnostics)).toEqual(["waiting queued refused"]);
    core.close();
    expect(saved()).toEqual(before);
  }
  expect(start().submit(checkout, "more")).toMatchObject({ status: "accepted" });
});

test("an agent whose run cannot be read is left alone, and its discussion opens for nobody else", async () => {
  leaveTwoAtWork();
  inDatabase((database) => database.prepare("UPDATE runs SET usage = '{broken' WHERE discussion_id = ?").run(diagnostics));
  const { runOf, workspace, core } = start();
  expect(runOf(checkout)?.status).toBe("streaming");
  expect(workspace().unreadable).toEqual([diagnostics]);
  expect(runners.of(diagnostics)).toMatchObject({ connections: 1, isOver: false });
  runners.of(diagnostics).finish();
  await settled();
  core.close();
  expect(inDatabase((database) => database.prepare("SELECT status, usage FROM runs WHERE discussion_id = ?").get(diagnostics))).toMatchObject({ status: "interrupted", usage: "{broken" });
});

test("a damaged order of the sidebar counts as none, and stays as it is", () => {
  start().core.close();
  const [one, two] = inDatabase((database) => database.prepare("SELECT id FROM projects ORDER BY position").all().map(({ id }) => String(id))) as [string, string];
  const write = (id: string, order: string) => inDatabase((database) => database.prepare("UPDATE projects SET sidebar_order = ? WHERE id = ?").run(order, id));
  write(two, JSON.stringify([checkout]));
  for (const damaged of ["[1, 2]", "{}", "[\"a\"", "null"]) {
    write(one, damaged);
    const { core, workspace } = start();
    expect(workspace().sidebarOrders).toEqual({ [two]: [checkout] });
    core.close();
    expect(inDatabase((database) => database.prepare("SELECT sidebar_order AS kept FROM projects WHERE id = ?").get(one)!["kept"])).toBe(damaged);
  }
});

const backend = sampleCatalog.backends[0]!;

test.each([
  ["malformed JSON", "{", []],
  ["no list", JSON.stringify({ backends: {} }), []],
  ["one backend with invalid fields", JSON.stringify({ backends: [backend, { ...backend, id: "other", models: "many" }, { ...backend, id: "third", availability: { status: "unavailable", reason: "mood" } }] }), [backend.id]],
])("a stored catalog with %s keeps what is whole and is asked for again", (_, content, kept) => {
  start().core.close();
  inDatabase((database) => database.prepare("INSERT INTO agent_catalog (only_row, content) VALUES (1, ?) ON CONFLICT (only_row) DO UPDATE SET content = excluded.content").run(content));
  const restored: string[][] = [];
  const refresh = vi.fn(() => Promise.resolve());
  const connector: Partial<AgentConnector> = { restoreCatalog: ({ backends }) => void restored.push(backends.map(({ id }) => id)), refreshCatalog: refresh };
  const { options } = prepare(connector);
  const core = Core.open(options);
  cores.push(core);
  core.recover();
  expect(restored).toEqual([kept]);
  expect(core.handle({ type: "workspace.get" }).catalog.backends.length).toBeGreaterThan(0);
  expect(refresh).not.toHaveBeenCalled();
  core.startBackground();
  core.startBackground();
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("agents that never answer for the catalog hold up no reply and no queue", async () => {
  leaveTwoAtWork();
  queueInStore(diagnostics, "pending");
  inDatabase((database) => database.prepare("INSERT INTO agent_catalog (only_row, content) VALUES (1, '{') ON CONFLICT (only_row) DO UPDATE SET content = '{'").run());
  const refreshCatalog = vi.fn(() => new Promise<void>(() => {}));
  const { runOf } = start({ refreshCatalog });
  expect(refreshCatalog).toHaveBeenCalledTimes(1);
  runners.of(diagnostics).finish();
  await until(() => expect(runners.startedIn(diagnostics)).toBe(2));
  runners.of(checkout).finish();
  await until(() => expect(runOf(checkout)?.status).toBe("completed"));
});

test("a whole catalog is not asked for again", () => {
  start().core.close();
  inDatabase((database) => database.prepare("INSERT INTO agent_catalog (only_row, content) VALUES (1, ?)").run(JSON.stringify(sampleCatalog)));
  const refreshCatalog = vi.fn();
  start({ refreshCatalog });
  expect(refreshCatalog).not.toHaveBeenCalled();
});

test("a damaged usage number is unknown and not zero, and the others stay", () => {
  start().core.close();
  const meter = { meterId: "m", label: null, usedPercent: 40, used: null, limit: null, remaining: null, unit: null, status: null, resetsAt: null, window: "PT5H" };
  const whole: AgentQuota = { backendId: "whole", snapshot: { pools: [{ poolId: "p", label: null, state: null, meters: [meter] }], receivedAt: 1 }, failedAt: null };
  const rows: [string, string][] = [
    ["whole", JSON.stringify(whole)],
    ["malformed", "{"],
    ["text", JSON.stringify({ ...whole, backendId: "text", snapshot: { pools: [{ ...whole.snapshot!.pools[0], meters: [{ ...meter, usedPercent: "40" }] }], receivedAt: 1 } })],
    ["foreign", JSON.stringify(whole)],
    ["undated", JSON.stringify({ ...whole, backendId: "undated", snapshot: { pools: [] } })],
  ];
  inDatabase((database) => rows.forEach((row) => database.prepare("INSERT INTO agent_quota (backend_id, content) VALUES (?, ?)").run(...row)));
  const { core, workspace } = start();
  expect(workspace().quotas).toEqual([whole]);
  core.observeQuota({ ...whole, backendId: "malformed" });
  expect(workspace().quotas.map(({ backendId }) => backendId)).toEqual(["malformed", "whole"]);
});

test("background work that fails is noted, and the rest of it starts", () => {
  vi.spyOn(Capture.prototype, "start").mockImplementation(() => {
    throw new Error("broken");
  });
  const { records, workspace } = start();
  expect(records).toContainEqual({ name: "startup.background-failed", reason: "memory", discussionId: undefined });
  expect(workspace().discussions.length).toBeGreaterThan(0);
});

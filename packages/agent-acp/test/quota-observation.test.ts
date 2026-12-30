import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { methods, type AgentContext, type AnyMessage, type QuotaPool } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AcpConnector, type SteerableMessage } from "../src/connector.ts";
import { readObservation, type QuotaObservation } from "../src/quota-meters.ts";
import { replay } from "../src/replay.ts";
import { fakeAdapter, recording, run, type FakeBehavior, type FakeTurn } from "./support.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-quota-"));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

const minute = 60_000;
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * minute).toISOString();
const plan = (usedPercent: number, change: Partial<QuotaPool> = {}): QuotaPool => ({ poolId: "plan", state: "available", meters: [{ meterId: "five_hour", usedPercent, window: "PT5H", resetsAt: inMinutes(3) }], ...change });
const push = (client: AgentContext, pools: QuotaPool[]) => client.notify(methods.client.quota.statusUpdate, { pools });
const unable = () => {
  throw new Error("Private account text");
};

/** One connector whose programs behave one after the other as given. */
function open(...behaviors: FakeBehavior[]) {
  const fakes = behaviors.map((behavior) => fakeAdapter({ identity: "account", ...behavior }));
  const seen: QuotaObservation[] = [];
  let started = 0;
  const connector = new AcpConnector({ folder, start: () => fakes[started++]!.adapter, batchTime: 1, onQuota: (observation) => seen.push(observation) });
  const send = (onMessage: (message: SteerableMessage) => void = () => {}) => {
    const messages: SteerableMessage[] = [];
    const connection = connector.connectSteerable(run({ discussionId: `discussion-${started}`, workspace: { path: folder, gitFolders: [] } }), (message) => (messages.push(message), onMessage(message)));
    const end = () => vi.waitFor(() => messages.find(({ type }) => ["completed", "failed", "cancelled", "disconnected"].includes(type)) ?? expect.fail("not over"));
    return { connection, messages, end };
  };
  const read = (ageMs = 0) => {
    const observation = connector.quota("claude-code");
    return readObservation(observation, (observation.snapshot?.receivedAt ?? Date.now()) + ageMs);
  };
  return { fakes, connector, seen, send, read };
}

test("before the first session nothing is known, and refreshing the catalog does not ask", async () => {
  const onQuota = vi.fn(() => []);
  const { connector, read, seen } = open({ onQuota }, { onQuota });
  expect(read()).toMatchObject({ backendId: "claude-code", status: "none", source: "none", receivedAt: null, failedAt: null });
  connector.refreshCatalog();
  await vi.waitFor(() => expect(connector.catalog.backends.map(({ availability }) => availability.status)).toEqual(["available", "available"]));
  expect(onQuota).not.toHaveBeenCalled();
  expect(seen).toEqual([]);
});

test("the answer and later updates are kept with their time, and only for their own backend", async () => {
  const before = Date.now();
  const onQuota = vi.fn(() => [plan(10)]);
  const { connector, seen, send, read } = open({ onQuota, onPrompt: ({ client }) => push(client, [plan(20)]) });
  const { end, messages } = send();
  expect(await end()).toMatchObject({ type: "completed" });
  expect(seen.map(({ snapshot }) => snapshot?.pools[0]?.meters[0]?.usedPercent)).toEqual([10, 20]);
  expect(connector.quota("claude-code")).toBe(seen[1]);
  expect(read()).toMatchObject({ status: "reported", failedAt: null, account: { state: "available", meters: [{ usedPercent: 20, freshness: "current" }] } });
  expect(read().receivedAt).toBeGreaterThanOrEqual(before);
  expect(connector.quota("codex")).toEqual({ backendId: "codex", snapshot: null, failedAt: null });
  // One question for each session, and nothing about it among the messages of the run.
  expect(onQuota).toHaveBeenCalledTimes(1);
  expect(messages.map(({ type }) => type)).toEqual(["session", "inventory", "completed"]);
});

test("an empty answer, an old one and a window that is over are told apart", async () => {
  const { send, read } = open({ onQuota: () => [] }, { onQuota: () => [plan(100, { state: "exhausted" })] });
  await send().end();
  expect(read()).toMatchObject({ status: "empty", account: null, failedAt: null });
  expect(read(18 * minute)).toMatchObject({ status: "stale", source: "empty" });

  await send().end();
  expect(read()).toMatchObject({ status: "reported", account: { state: "exhausted", meters: [{ usedPercent: 100 }] } });
  expect(read(4 * minute)).toMatchObject({ status: "reported", account: { state: "unknown", meters: [{ usedPercent: null, lastUsedPercent: 100, freshness: "reset-passed" }] } });
  expect(read(18 * minute)).toMatchObject({ status: "stale", account: { state: "unknown" } });
});

test("an agent that cannot answer is unavailable and not empty, and still gets the message", async () => {
  const { fakes, connector, seen, send, read } = open({ onQuota: unable }, { onQuota: () => [plan(30)] }, { onQuota: unable });
  expect(await send().end()).toMatchObject({ type: "completed" });
  expect(fakes[0]!.prompts()).toBe(1);
  expect(read()).toMatchObject({ status: "unavailable", source: "none", receivedAt: null, failedAt: expect.any(Number) });
  expect(JSON.stringify(seen)).not.toContain("Private");

  await send().end();
  expect(read()).toMatchObject({ status: "reported", failedAt: null });
  const known = connector.quota("claude-code").snapshot;

  // What was known stays, with its own time.
  await send().end();
  expect(connector.quota("claude-code").snapshot).toBe(known);
  expect(read()).toMatchObject({ status: "reported", failedAt: expect.any(Number), account: { meters: [{ usedPercent: 30 }] } });
  expect(read(18 * minute)).toMatchObject({ status: "stale", failedAt: expect.any(Number) });

  const empty = open({ onQuota: () => [] }, { onQuota: unable });
  await empty.send().end();
  expect(empty.read()).toMatchObject({ status: "empty", failedAt: null });
  await empty.send().end();
  expect(empty.read()).toMatchObject({ status: "unavailable", source: "empty" });
});

test("an empty answer of a new Claude Code session keeps what is known, because it can hide a failed read", async () => {
  const { connector, send, read } = open({ onQuota: () => [plan(95)] }, { onQuota: () => [] }, { onQuota: () => [plan(96)], onPrompt: ({ client }) => push(client, []) });
  await send().end();
  const known = connector.quota("claude-code").snapshot;
  await send().end();
  expect(connector.quota("claude-code").snapshot).toBe(known);
  expect(read()).toMatchObject({ status: "reported", failedAt: expect.any(Number), account: { meters: [{ usedPercent: 95 }] } });
  // An update is only empty when the values really are gone.
  await send().end();
  expect(read()).toMatchObject({ status: "empty", failedAt: null });
});

test("a listener that fails does not get in the way of the usage limit", async () => {
  const fake = fakeAdapter({ identity: "account", onQuota: () => [plan(90)], onPrompt: async ({ client }) => (await push(client, [plan(100, { state: "exhausted" })]), "open") });
  const connector = new AcpConnector({ folder, start: () => fake.adapter, onQuota: unable });
  const messages: SteerableMessage[] = [];
  connector.connectSteerable(run(), (message) => messages.push(message));
  await vi.waitFor(() => expect(messages.at(-1)).toMatchObject({ type: "failed", code: "usage-limit" }));
  expect(fake.prompts()).toBe(1);
  expect(connector.quota("claude-code").snapshot?.pools[0]?.state).toBe("exhausted");
});

test("an agent that never answers the question is unavailable", async () => {
  const fake = fakeAdapter({ identity: "account", onQuota: () => new Promise<never>(() => {}) });
  const connector = new AcpConnector({ folder, start: () => fake.adapter, limits: { start: 100 } });
  const messages: SteerableMessage[] = [];
  connector.connectSteerable(run(), (message) => messages.push(message));
  await vi.waitFor(() => expect(messages.at(-1)).toMatchObject({ type: "failed", code: "start-timeout" }));
  expect(readObservation(connector.quota("claude-code"), Date.now()).status).toBe("unavailable");
  expect(fake.prompts()).toBe(0);
});

test.each(["message", "refresh"])("a %s that finds nobody signed in forgets the quota of the account", async (way) => {
  const { connector, seen, send, read } = open({ onQuota: () => [plan(100)] }, { identity: "none" }, { identity: "none" });
  await send().end();
  expect(read().status).toBe("reported");
  if (way === "message") expect(await send().end()).toMatchObject({ type: "failed", code: "signed-out" });
  else connector.refreshCatalog();
  await vi.waitFor(() => expect(read().status).toBe("none"));
  expect(seen.at(-1)).toEqual({ backendId: "claude-code", snapshot: null, failedAt: null });
});

test("closing during the question does not make the agent unavailable", async () => {
  const asked = Promise.withResolvers<void>();
  const { connector, seen, send } = open({ onQuota: () => (asked.resolve(), new Promise<never>(() => {})) });
  const { connection } = send();
  await asked.promise;
  connection.close();
  await connector.closeAll();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(seen).toEqual([]);
});

test("an update right behind the answer is not replaced by it", async () => {
  const fake = fakeAdapter({ identity: "account", onQuota: () => [plan(10)] });
  const update = { jsonrpc: "2.0", method: "quota/status_update", params: { pools: [plan(20)] } } as AnyMessage;
  const readable = fake.adapter.stream.readable.pipeThrough(new TransformStream<AnyMessage, AnyMessage>({
    transform(message, controller) {
      controller.enqueue(message);
      if ("result" in message && JSON.stringify(message.result).includes('"pools"')) controller.enqueue(update);
    },
  }));
  const seen: unknown[] = [];
  const connector = new AcpConnector({ folder, start: () => ({ ...fake.adapter, stream: { ...fake.adapter.stream, readable } }), onQuota: ({ snapshot }) => seen.push(snapshot?.pools[0]?.meters[0]?.usedPercent) });
  const messages: string[] = [];
  connector.connect(run(), ({ type }) => messages.push(type));
  await vi.waitFor(() => expect(messages).toContain("completed"));
  expect(seen).toEqual([10, 20]);
});

test("a plan that runs out stops the run, returns the waiting message, and can already be read", async () => {
  let turn!: FakeTurn;
  let outcome: unknown;
  const { fakes, send, read } = open({
    onQuota: () => [plan(90)],
    onPrompt: async (first) => {
      turn = first;
      const request = { sessionId: "session-1", title: "Run?", options: [{ optionId: "yes", name: "Yes", kind: "allow_once" as const }] };
      void first.client.request(methods.client.session.requestPermission, request).then((answer) => (outcome = answer));
      return "open";
    },
  });
  let atEnd: unknown;
  const { connection, messages, end } = send(({ type }) => type === "failed" && (atEnd = read().account?.state));
  await vi.waitFor(() => expect(messages.map(({ type }) => type)).toContain("permission"));
  // Claude Code gets no message while a permission is open.
  connection.steer("B", "B");
  await push(turn.client, [plan(95)]);
  await vi.waitFor(() => expect(read().account?.meters[0]?.usedPercent).toBe(95));
  expect(messages.map(({ type }) => type)).toEqual(["session", "inventory", "permission"]);
  expect(connection.pendingSteers).toEqual(["B"]);

  await push(turn.client, [plan(100, { state: "exhausted" })]);
  expect(await end()).toMatchObject({ type: "failed", code: "usage-limit" });
  expect(atEnd).toBe("exhausted");
  expect(messages.map(({ type }) => type)).toEqual(["session", "inventory", "permission", "request-expired", "steer-returned", "failed"]);
  await vi.waitFor(() => expect(outcome).toEqual({ outcome: { outcome: "cancelled" } }));
  expect(fakes[0]!.prompts()).toBe(1);
});

test.each(["claude-code", "codex"] as const)("the recorded session of %s gives an observation", async (backendId) => {
  const source = recording(`${backendId}-read`);
  const settings = JSON.stringify(source.frames.find(({ message }) => "method" in message && message.method === "session/new")?.message);
  const choice = (name: string) => new RegExp(`"configId":"${name}"[^}]*"value":"([^"]+)"`).exec(settings)?.[1] ?? null;
  const connector = new AcpConnector({ folder, start: (_provider, cwd) => replay(source, cwd) });
  const messages: string[] = [];
  connector.connect(run({ selection: { backendId, modelId: choice("model"), thinkingId: choice(backendId === "codex" ? "reasoning_effort" : "effort") } }), ({ type }) => messages.push(type));
  await vi.waitFor(() => expect(messages).toContain("completed"));
  // The recordings leave out how full the windows were.
  expect(readObservation(connector.quota(backendId), Date.now())).toMatchObject({ backendId, status: "reported", account: { state: "available", meters: [] } });
  await connector.closeAll();
});

test("idle subscriptions refresh independently, without a prompt or a saved session, until shutdown", async () => {
  const { connector, fakes, seen } = open(
    { onQuota: () => [plan(30)] }, { onQuota: unable },
    { onQuota: () => [plan(50, { poolId: "codex" })] },
  );
  const stop = new AbortController();
  vi.useFakeTimers();
  try {
    connector.watchQuotas(stop.signal);
    await vi.advanceTimersByTimeAsync(1);
    expect(seen).toHaveLength(2);
    expect(connector.quota("codex").failedAt).not.toBeNull();
    const temporary = fakes[0]!.calls.find(({ method }) => method === "new");
    expect(temporary?.params).toMatchObject({ _meta: { claudeCode: { options: { persistSession: false, tools: [] } } } });
    expect(fakes[1]!.calls.map(({ method }) => method)).not.toContain("new");
    await vi.advanceTimersByTimeAsync(3 * minute);
    expect(seen).toHaveLength(3);
    expect(connector.quota("codex")).toMatchObject({ failedAt: null, snapshot: { pools: [{ poolId: "codex" }] } });
    expect(connector.quota("claude-code").snapshot?.pools[0]?.meters[0]?.usedPercent).toBe(30);
    expect(fakes.map((fake) => fake.prompts())).toEqual([0, 0, 0]);
    stop.abort();
    await vi.advanceTimersByTimeAsync(6 * minute);
    expect(seen).toHaveLength(3);
  } finally {
    stop.abort();
    vi.useRealTimers();
  }
});

test("a late background answer cannot overwrite a discussion, and shutdown stops a stuck check", async () => {
  const pending = Promise.withResolvers<QuotaPool[]>();
  const asked = Promise.withResolvers<void>();
  const { connector, fakes, send, read, seen } = open(
    { onQuota: () => (asked.resolve(), pending.promise) },
    { isStuck: true },
    { onQuota: () => [plan(70)] },
  );
  const stop = new AbortController();
  try {
    connector.watchQuotas(stop.signal);
    await asked.promise;
    await send().end();
    pending.resolve([plan(20)]);
    await fakes[0]!.adapter.exited;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(read().account?.meters[0]?.usedPercent).toBe(70);
  } finally {
    stop.abort();
  }
  await fakes[1]!.adapter.exited;
  expect(seen).toHaveLength(1);
});

test("Claude waits 15 minutes from the latest discussion report, including after a restart", async () => {
  vi.useFakeTimers();
  const stop = new AbortController();
  const checked = vi.fn(() => [plan(30)]);
  const connector = new AcpConnector({
    folder,
    start: ({ backendId }, _cwd, turn) => fakeAdapter({
      identity: "account",
      onQuota: turn ? () => [plan(40)] : backendId === "claude-code" ? checked : () => [],
    }).adapter,
  });
  try {
    const backendId = "claude-code";
    connector.restoreQuota({ backendId, snapshot: { backendId, pools: [plan(20)], receivedAt: Date.now() - 10 * minute }, failedAt: null });
    connector.watchQuotas(stop.signal);
    await vi.advanceTimersByTimeAsync(4 * minute);
    expect(checked).not.toHaveBeenCalled();
    connector.connect(run(), () => {});
    await vi.advanceTimersByTimeAsync(15 * minute - 1);
    expect(connector.quota(backendId).snapshot?.pools[0]?.meters[0]?.usedPercent).toBe(40);
    expect(checked).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(checked).toHaveBeenCalledTimes(1);
  } finally {
    stop.abort();
    vi.useRealTimers();
    await connector.closeAll();
  }
});

test.each(["failure", "empty"])("Claude waits one hour after a background %s, across restarts", async (failure) => {
  vi.useFakeTimers();
  const first = new AbortController();
  const next = new AbortController();
  const checked = vi.fn(() => [plan(30)]).mockImplementationOnce(failure === "failure" ? unable : () => []);
  const start = () => new AcpConnector({
    folder,
    start: ({ backendId }) => fakeAdapter({ identity: "account", onQuota: backendId === "claude-code" ? checked : () => [] }).adapter,
  });
  try {
    const original = start();
    original.watchQuotas(first.signal);
    await vi.advanceTimersByTimeAsync(20 * minute);
    first.abort();
    const restarted = start();
    restarted.restoreQuota(original.quota("claude-code"));
    restarted.watchQuotas(next.signal);
    await vi.advanceTimersByTimeAsync(40 * minute - 1);
    expect(checked).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(checked).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(15 * minute);
    expect(checked).toHaveBeenCalledTimes(3);
  } finally {
    first.abort();
    next.abort();
    vi.useRealTimers();
  }
});

/** Codex as it is asked in the background. Claude Code is never due. */
function watchCodex(pools: () => QuotaPool[] = () => [plan(30, { poolId: "codex" })]) {
  const checked = vi.fn(pools);
  const seen: QuotaObservation[] = [];
  const connector = new AcpConnector({ folder, start: () => fakeAdapter({ identity: "account", onQuota: checked }).adapter, onQuota: (observation) => seen.push(observation) });
  const at = (backendId: "codex" | "claude-code", usedPercent: number, receivedAt = Date.now()): QuotaObservation => ({ backendId, snapshot: { backendId, pools: [plan(usedPercent, { poolId: "codex" })], receivedAt }, failedAt: null });
  connector.restoreQuota(at("claude-code", 1));
  const stop = new AbortController();
  return { connector, checked, seen, at: (usedPercent: number, receivedAt?: number) => at("codex", usedPercent, receivedAt), stop, used: () => connector.quota("codex").snapshot?.pools[0]?.meters[0]?.usedPercent };
}

test("Codex is not asked for numbers that a message in another process just brought", async () => {
  vi.useFakeTimers();
  const { connector, checked, seen, at, stop, used } = watchCodex();
  try {
    connector.restoreQuota(at(10, Date.now() - 2 * minute));
    connector.watchQuotas(stop.signal);
    // Also right after a start of Octave.
    await vi.advanceTimersByTimeAsync(minute - 1);
    expect(checked).not.toHaveBeenCalled();
    connector.reportQuota(at(20));
    expect(seen).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3 * minute - 1);
    expect([checked.mock.calls.length, used()]).toEqual([0, 20]);
    await vi.advanceTimersByTimeAsync(2);
    expect([checked.mock.calls.length, used()]).toEqual([1, 30]);
  } finally {
    stop.abort();
    vi.useRealTimers();
  }
});

test("a usage check that falls due waits until every message to that agent was sent or failed", async () => {
  vi.useFakeTimers();
  const { connector, checked, at, stop } = watchCodex();
  try {
    const [first, second] = [connector.messageStarts("codex"), connector.messageStarts("codex")];
    connector.messageStarts("claude-code");
    connector.watchQuotas(stop.signal);
    await vi.advanceTimersByTimeAsync(10 * minute);
    first("sent");
    first("failed");
    await vi.advanceTimersByTimeAsync(minute);
    expect(checked).not.toHaveBeenCalled();
    second("failed");
    await vi.advanceTimersByTimeAsync(1);
    expect(checked).toHaveBeenCalledTimes(1);

    const third = connector.messageStarts("codex");
    await vi.advanceTimersByTimeAsync(5 * minute);
    connector.reportQuota(at(40));
    third("sent");
    await vi.advanceTimersByTimeAsync(3 * minute - 1);
    expect(checked).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(checked).toHaveBeenCalledTimes(2);

    connector.messageStarts("codex");
    await vi.advanceTimersByTimeAsync(5 * minute);
    stop.abort();
    expect(checked).toHaveBeenCalledTimes(2);
  } finally {
    stop.abort();
    vi.useRealTimers();
  }
});

test("a message counts as starting until its prompt leaves, and the numbers are known by then", async () => {
  const states: unknown[] = [];
  const connector: AcpConnector = new AcpConnector({
    folder,
    start: () => fakeAdapter({ identity: "account", onQuota: () => [plan(40)], onPrompt: () => states.push("read") }).adapter,
    onSent: ({ runId }) => {
      states.push([runId, connector.quota("claude-code").snapshot?.pools[0]?.meters[0]?.usedPercent]);
      throw new Error("Nothing about the message may fail because of this");
    },
  });
  const messages: string[] = [];
  connector.connect(run(), ({ type }) => messages.push(type));
  await vi.waitFor(() => expect(messages).toContain("completed"));
  expect(states).toEqual([["run-1", 40], "read"]);
  await connector.closeAll();
});

test("a word from another process never takes the place of a newer one, and a failed read keeps the numbers", () => {
  const { connector, seen, at, used } = watchCodex();
  const now = Date.now();
  connector.reportQuota(at(50, now - minute));
  connector.reportQuota(at(10, now - 9 * minute));
  expect(used()).toBe(50);
  expect(seen).toHaveLength(1);
  connector.reportQuota({ backendId: "codex", snapshot: null, failedAt: now });
  expect(connector.quota("codex")).toMatchObject({ failedAt: now, snapshot: { receivedAt: now - minute } });
  connector.reportQuota({ ...at(20, now - 2 * minute), failedAt: now });
  expect(used()).toBe(50);
  // The clock was wrong when these came, so they keep nothing out.
  connector.reportQuota(at(99, now + 60 * minute));
  connector.reportQuota(at(60, now));
  expect(used()).toBe(60);
  connector.reportQuota({ backendId: "codex", snapshot: null, failedAt: null });
  expect(connector.quota("codex").snapshot).toBeNull();
});

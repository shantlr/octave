import { afterEach, expect, test, vi } from "vitest";
import type { BackendId } from "../../src/events.ts";
import { FakeClaude } from "./fake-claude.ts";
import { FakeCodex } from "./fake-codex.ts";
import { connect, settle } from "./stand-in.ts";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

const limits = { quiet: 200, recheck: 50, progress: 700 };
const provider = { isUp: true };
const reach = () => Promise.resolve(provider.isUp);

async function claudeWorks() {
  provider.isUp = true;
  const opened = await connect("claude-code", new FakeClaude(), limits, reach);
  ({ close } = opened);
  const first = await opened.agent.message(1);
  opened.agent.takes(first);
  opened.agent.init();
  opened.agent.says("Before.");
  await opened.until('"Before."');
  return { ...opened, first };
}

async function codexWorks() {
  provider.isUp = true;
  const opened = await connect("codex", new FakeCodex(), limits, reach);
  ({ close } = opened);
  const first = await opened.agent.started(1);
  opened.agent.records(first);
  opened.agent.says(first.turnId, "Before.");
  await opened.until('"Before."');
  return { ...opened, first };
}

const pause = (time: number) => new Promise((resolve) => setTimeout(resolve, time));

test("Claude Code is silent in an outage, so Octave notices it, waits longer than any silence may last, and the same turn goes on", async () => {
  const { agent, first, told, until } = await claudeWorks();
  provider.isUp = false;
  await until("lost");
  await pause(2 * limits.progress);
  provider.isUp = true;
  await until("connected");
  agent.says("After.");
  agent.result([first], 100);
  agent.idle();
  await until("completed");
  expect(told().filter((line) => !line.includes("tokens"))).toEqual(['"Before."', "lost", "connected", '"\n\nAfter."', "completed"]);
  expect(agent.received).toHaveLength(1);
});

test("Codex says that it waits for the network, and the same turn goes on", async () => {
  const { agent, first, told, until } = await codexWorks();
  provider.isUp = false;
  agent.reconnects(first.turnId);
  await until("lost");
  await pause(2 * limits.progress);
  agent.reconnects(first.turnId);
  provider.isUp = true;
  agent.says(first.turnId, "After.");
  await until("connected");
  agent.completes(first.turnId);
  await until("completed");
  expect(told().filter((line) => line === "lost" || line === "connected")).toEqual(["lost", "connected"]);
  expect(agent.starts).toHaveLength(1);
});

test("a short break of Codex is nothing to tell", async () => {
  const { agent, first, told, until } = await codexWorks();
  agent.reconnects(first.turnId);
  agent.says(first.turnId, "After.");
  agent.completes(first.turnId);
  await until("completed");
  expect(told()).not.toContain("lost");
});

test("silence with a connection still has its limit", async () => {
  const { until, told } = await claudeWorks();
  await until("failed no-progress");
  expect(told()).not.toContain("lost");
});

test("Claude Code that gives up is a lost connection and no error of the agent", async () => {
  const { agent, first, until, told } = await claudeWorks();
  agent.losesConnection([first]);
  await until("failed connection-lost");
  expect(told().join()).not.toContain("API Error");
});

test.each<[string, unknown, string]>([
  ["a usage limit", "usageLimitExceeded", "failed usage-limit"],
  ["a wrong sign-in", "unauthorized", "failed signed-out"],
])("%s of Codex is not taken for an outage", async (_, info, end) => {
  const { agent, first, until, told } = await codexWorks();
  agent.fails(first.turnId, info);
  await until(end);
  expect(told()).not.toContain("lost");
});

test.each<[BackendId]>([["claude-code"], ["codex"]])("%s: a stop during an outage ends the run at once", async (backendId) => {
  const { connection, until, agent, first } = await (backendId === "codex" ? codexWorks() : claudeWorks());
  provider.isUp = false;
  await until("lost");
  connection.cancel();
  await agent.interrupted();
  if (agent instanceof FakeCodex) agent.completes((first as { turnId: string }).turnId, "interrupted");
  else {
    agent.aborted([first as never], 1);
    agent.idle();
  }
  await until("cancelled");
  await settle();
});

test.each<[BackendId]>([["claude-code"], ["codex"]])("%s: a program that ended is gone, and its adapter does not speak for it", async (backendId) => {
  const { agent, messages, until, told, first } = await (backendId === "codex" ? codexWorks() : claudeWorks());
  if (agent instanceof FakeCodex) agent.runsCommand((first as { turnId: string }).turnId, "push", "git push");
  else agent.usesTool("push", { name: "Bash", input: { command: "git push" } });
  await vi.waitFor(() => expect(messages.some(({ type }) => type === "activity")).toBe(true));
  agent.crash();
  await until("disconnected");
  expect(told()).toEqual(['"Before."', "disconnected"]);
  // The adapter says this about a tool that nobody knows the outcome of.
  expect(messages.findLast(({ type }) => type === "activity")).toMatchObject({ status: "failed", effect: "unknown" });
});

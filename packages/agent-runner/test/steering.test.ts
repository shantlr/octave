import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { AgentRun, AgentTool } from "@octave/core";
import { describe, expect, test, vi } from "vitest";
import { run as sampleRun } from "../../agent-acp/test/support.ts";
import { aRunner, thisMac, type Followed, type Place } from "./places.ts";

/** Each case has its own agents and folders, so several can run at once. */
const inside = <At extends Place>(open: () => Promise<At>, work: (place: At) => Promise<void>) => async () => {
  const place = await open();
  try {
    await work(place);
  } finally {
    await place.close();
  }
};

const newRun = (backendId: "claude-code" | "codex", change: Partial<AgentRun> = {}) => sampleRun({ connectionId: randomUUID(), selection: { backendId, modelId: null, thinkingId: null }, ...change });
const soon = (check: () => void) => vi.waitFor(check, { timeout: 15_000, interval: 20 });
/** Without what an agent says about itself. */
const told = ({ said }: Followed) => said.flatMap((message) => {
  switch (message.type) {
    case "session": case "inventory": case "usage": case "native": case "activity": return [];
    case "text": return [message.text.trim()];
    default: return ["submissionId" in message ? `${message.type} ${message.submissionId}` : message.type];
  }
});
const sequenceOf = ({ said }: Followed) => Math.max(0, ...said.map((message) => (typeof message.sequence === "number" ? message.sequence : 0)));

/** Claude Code is in the middle of a tool call. */
async function claudeWorks(at: Place, change: Partial<AgentRun> = {}) {
  const run = newRun("claude-code", change);
  const followed = at.start(run);
  const agent = await at.agents.claude("Hello");
  const first = await agent.message(1);
  agent.takes(first);
  agent.init();
  agent.says("Before.");
  agent.usesTool("t1");
  await soon(() => expect(told(followed)).toContain("Before."));
  return { run, followed, agent, first };
}

describe.each([["This Mac", thisMac], ["a runner", aRunner]] as const)("on %s", (name, open) => {
  test.concurrent("Claude Code reads a correction in the running reply", inside(open, async (place) => {
    const { followed, agent, first } = await claudeWorks(place);
    followed.connection.steer("fix", "Use tabs");
    const fix = await agent.message(2);
    expect(fix).toMatchObject({ text: "Use tabs", priority: "next" });
    // It has arrived, and is not read before the tool ends.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(told(followed)).toEqual(["Before."]);
    expect(followed.connection.pendingSteers).toEqual(["fix"]);
    agent.toolEnds("t1");
    agent.folds(fix);
    agent.says("With tabs.");
    agent.result([first, fix], 100);
    agent.idle();
    await soon(() => expect(told(followed)).toEqual(["Before.", "steer-read fix", "With tabs.", "completed"]));
    expect(place.agents.claudes.filter(({ received }) => received.length > 0)).toHaveLength(1);
  }));

  test.concurrent("Codex reads two corrections in the running reply, once each and in order", inside(open, async (place) => {
    const followed = place.start(newRun("codex"));
    const agent = await place.agents.codex("Hello");
    const first = await agent.started(1);
    agent.records(first);
    agent.says(first.turnId, "Before.");
    agent.runsCommand(first.turnId, "c1");
    await soon(() => expect(told(followed)).toContain("Before."));
    followed.connection.steer("one", "Use tabs");
    followed.connection.steer("two", "And short lines");
    const one = await agent.steered(1);
    agent.commandEnds(first.turnId, "c1");
    agent.records(one);
    agent.records(await agent.steered(2));
    expect(agent.steers.map(({ text }) => text)).toEqual(["Use tabs", "And short lines"]);
    agent.says(first.turnId, "With tabs.");
    agent.completes(first.turnId);
    await soon(() => expect(told(followed)).toEqual(["Before.", "steer-read one", "steer-read two", "With tabs.", "completed"]));
    expect(agent.starts).toHaveLength(1);
  }));

  test.concurrent("a message that arrives just as the reply ends is answered", inside(open, async (place) => {
    const { followed, agent, first } = await claudeWorks(place);
    agent.toolEnds("t1");
    followed.connection.steer("late", "And this");
    const late = await agent.message(2);
    agent.result([first], 100);
    agent.takes(late);
    agent.says("That too.");
    agent.result([late], 40);
    agent.idle();
    await soon(() => expect(told(followed).slice(-3)).toEqual(["steer-read late", "That too.", "completed"]));
  }));

  test.concurrent("a message that nobody reads after a stop comes back", inside(open, async (place) => {
    const { followed, agent, first } = await claudeWorks(place);
    followed.connection.steer("waits", "Use tabs");
    await agent.message(2);
    followed.connection.cancel();
    followed.connection.steer("too-late", "And this");
    await agent.interrupted();
    agent.aborted([first], 10);
    agent.idle();
    await soon(() => expect(told(followed).sort()).toEqual(["Before.", "cancelled", "steer-returned too-late", "steer-returned waits"]));
    expect(agent.received.map(({ text }) => text)).not.toContain("And this");
  }));

  test.concurrent("after a restart of Octave, the outcome of a message still arrives and nothing is sent twice", inside(open, async (place) => {
    const { run, followed, agent, first } = await claudeWorks(place);
    followed.connection.steer("fix", "Use tabs");
    const fix = await agent.message(2);
    const restored: string[] = [];
    const later = place.restart(run, { sequence: sequenceOf(followed), pending: ["fix"], restore: (message) => restored.push(message.type) });
    agent.toolEnds("t1");
    agent.folds(fix);
    agent.says("With tabs.");
    agent.result([first, fix], 100);
    agent.idle();
    await soon(() => expect(told(later)).toEqual(["steer-read fix", "With tabs.", "completed"]));
    expect(restored).toContain("text");
    expect(agent.received).toHaveLength(2);
  }));

  test.concurrent("a message answers no question of the agent, and is read after it", inside(open, async (place) => {
    const { followed, agent, first } = await claudeWorks(place);
    // On a runner nobody can answer a permission, so the agent asks with a tool.
    const answer = name === "This Mac" ? agent.asks("t1") : agent.callTool("octave", "request_decision", { question: "Use blue?" });
    let isAnswered = false;
    void answer.then(() => (isAnswered = true));
    await soon(() => expect(told(followed)).toContain("permission"));
    followed.connection.steer("fix", "Use tabs");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(isAnswered).toBe(false);
    const request = followed.said.find(({ type }) => type === "permission")!;
    followed.connection.answer(request["requestId"] as string, "allow");
    await soon(() => expect(isAnswered).toBe(true));
    const fix = await agent.message(2);
    agent.toolEnds("t1");
    agent.folds(fix);
    agent.result([first, fix], 100);
    agent.idle();
    await soon(() => expect(told(followed)).toEqual(["Before.", "permission", "steer-read fix", "completed"]));
  }));

  test.concurrent("an agent that ends by itself leaves the message unknown, and Octave looks for the connection", inside(open, async (place) => {
    const { followed, agent } = await claudeWorks(place);
    followed.connection.steer("fix", "Use tabs");
    await agent.message(2);
    agent.crash();
    await soon(() => expect(told(followed)).toEqual(["Before.", "steer-uncertain fix", "connection"]));
  }));

  test.concurrent("the journal stays until everything was read, and then it is deleted", inside(open, async (place) => {
    const { run, followed, agent, first } = await claudeWorks(place);
    agent.toolEnds("t1");
    agent.result([first], 100);
    agent.idle();
    await soon(() => expect(told(followed)).toContain("completed"));
    expect(existsSync(place.journal(run))).toBe(true);
    followed.connection.close();
    await soon(() => expect(existsSync(place.journal(run))).toBe(false));
  }));
});

describe("only on a runner", () => {
  test.concurrent("a connection that is lost while a message is under way delivers it once", inside(aRunner, async (runner) => {
    const { followed, agent, first } = await claudeWorks(runner);
    followed.connection.steer("fix", "Use tabs");
    const fix = await agent.message(2);
    runner.disconnect();
    agent.toolEnds("t1");
    agent.folds(fix);
    agent.says("With tabs.");
    followed.connection.steer("next", "And this");
    await soon(() => expect(runner.contact.at(-1)).toBe(false));
    runner.reconnect();
    const next = await agent.message(3);
    agent.takes(next);
    agent.result([first, fix, next], 100);
    agent.idle();
    await soon(() => expect(told(followed)).toEqual(["Before.", "steer-read fix", "With tabs.", "steer-read next", "completed"]));
    expect(agent.received.map(({ text }) => text).slice(1)).toEqual(["Use tabs", "And this"]);
  }));

  test.concurrent("a tool of Octave waits for as long as Octave is away, and Stop and messages work after that", inside(aRunner, async (runner) => {
    const tool = { name: "history", title: "History", description: "Reads the history", inputSchema: { type: "object", properties: {} }, onOffered() {}, call: () => ({ text: "Found it", isError: false }) } satisfies AgentTool;
    const { followed, agent } = await claudeWorks(runner, { historyTools: [tool] });
    agent.toolEnds("t1");
    runner.disconnect();
    let result: unknown;
    void agent.callTool("octave", "history", {}).then((answer) => (result = answer));
    // Longer than the limit on This Mac.
    await new Promise((resolve) => setTimeout(resolve, 4000));
    expect(result).toBeUndefined();
    runner.reconnect();
    await soon(() => expect(JSON.stringify(result)).toContain("Found it"));
    followed.connection.steer("fix", "Use tabs");
    await agent.message(2);
    followed.connection.cancel();
    await agent.interrupted();
  }));

  test.concurrent("a silent agent is never ended", inside(aRunner, async (runner) => {
    const { followed, agent, first } = await claudeWorks(runner);
    // The stand-ins count as silent after half a second.
    await new Promise((resolve) => setTimeout(resolve, 5000));
    expect(told(followed)).toEqual(["Before."]);
    agent.toolEnds("t1");
    agent.result([first], 100);
    agent.idle();
    await soon(() => expect(told(followed)).toEqual(["Before.", "completed"]));
  }));

  test.concurrent("after a restart of the runner, the run is interrupted and an unread message is unknown", inside(aRunner, async (runner) => {
    const { run, followed, agent } = await claudeWorks(runner);
    followed.connection.steer("fix", "Use tabs");
    await agent.message(2);
    runner.disconnect();
    const journal = new DatabaseSync(runner.journal(run));
    journal.exec("UPDATE state SET job=json_set(job, '$.settings.runner.boot', 'before')");
    journal.close();
    runner.reconnect();
    await soon(() => expect(told(followed)).toEqual(["Before.", "steer-uncertain fix", "disconnected"]));
    expect(runner.agents.claudes.filter(({ received }) => received.length > 0)).toHaveLength(1);
  }));
});

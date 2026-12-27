import { FakeClaude } from "../../packages/agent-acp/test/steering/fake-claude.ts";
import type { FakeCodex, Input } from "../../packages/agent-acp/test/steering/fake-codex.ts";
import { withoutNote } from "./stand-ins.ts";

/** An agent that nobody writes to waits for ever, which may not keep a script from ending. */
const wait = (time: number) => new Promise<void>((resolve) => setTimeout(resolve, time).unref());
const quote = (text: string) => `“${withoutNote(text).split("\n").join(" ")}”`;
const lookingFor = (text: string, word: string) => new RegExp(`\\b${word}\\b`, "i").test(withoutNote(text).split("The person now writes:").at(-1)!);
const hours = (count: number) => Math.floor(Date.now() / 1000) + count * 3600;

type Step = number | (() => Promise<void>);

/**
 * Stand-ins that work by themselves, for trying things by hand. They take three steps, and read what was written between two of them.
 * "ask" in the first message brings a permission request, and "lose" ends the agent in the middle.
 */
export function playAlone(agent: FakeClaude | FakeCodex, step: Step = 6000, greeting = "I am on it. You can write to me while I work.") {
  void (agent instanceof FakeClaude ? playClaude(agent, step, greeting) : playCodex(agent, step, greeting));
}

async function playClaude(claude: FakeClaude, step: Step, greeting: string) {
  while (claude.received.length === 0) await wait(50);
  const [first] = claude.received;
  const read = [first!];
  claude.takes(first!);
  claude.init();
  claude.limits({ five_hour: { utilization: 0.38, resetsAt: hours(2), status: "allowed" }, seven_day: { utilization: 0.71, resetsAt: hours(70), status: "allowed" } });
  claude.says(greeting);
  for (let count = 1; count <= 3; count += 1) {
    claude.usesTool(`tool-${count}`);
    if (count === 1 && lookingFor(first!.text, "ask")) {
      const answer = await Promise.race([claude.asks("tool-1"), stopped(claude)]);
      if (answer) claude.says(answer["behavior"] === "allow" ? "Thanks for allowing it." : "Then I go on without it.");
    }
    await Promise.race([typeof step === "number" ? wait(step) : step(), stopped(claude)]);
    if (claude.interrupts.length > 0) {
      claude.aborted(read, 400);
      return claude.idle();
    }
    if (count === 2 && lookingFor(first!.text, "lose")) return claude.crash();
    claude.toolEnds(`tool-${count}`);
    // In the "lose" story it reads nothing, so a message stays open until the end.
    const messages = lookingFor(first!.text, "lose") ? [] : claude.received.slice(read.length);
    for (const message of messages) {
      claude.folds(message);
      read.push(message);
    }
    claude.says(messages.length > 0 ? `I read ${messages.map(({ text }) => quote(text)).join(" and ")}, and take it into account.` : `Step ${count} of 3 is done.`);
  }
  claude.result(read, 1200);
  claude.idle();
}

async function playCodex(codex: FakeCodex, step: Step, greeting: string) {
  codex.rateLimits = { ...codex.rateLimits, primary: { usedPercent: 9, windowDurationMins: 300, resetsAt: hours(1) }, secondary: { usedPercent: 12, windowDurationMins: 10_080, resetsAt: hours(100) } };
  while (codex.starts.length === 0) await wait(50);
  const [first] = codex.starts as [Input];
  const { turnId } = first;
  let read = 0;
  codex.records(first);
  codex.says(turnId, greeting);
  for (let count = 1; count <= 3; count += 1) {
    codex.runsCommand(turnId, `command-${count}`);
    if (count === 1 && lookingFor(first.text, "ask")) {
      const answer = await Promise.race([codex.asks(turnId, "command-1"), stopped(codex)]);
      if (answer) codex.says(turnId, answer["decision"] === "accept" ? "Thanks for allowing it." : "Then I go on without it.");
    }
    await Promise.race([typeof step === "number" ? wait(step) : step(), stopped(codex)]);
    if (codex.interrupts.length > 0) return codex.completes(turnId, "interrupted");
    if (count === 2 && lookingFor(first.text, "lose")) return codex.crash();
    codex.commandEnds(turnId, `command-${count}`);
    const messages = lookingFor(first.text, "lose") ? [] : codex.steers.slice(read);
    for (const message of messages) codex.records(message);
    read += messages.length;
    codex.says(turnId, messages.length > 0 ? `I read ${messages.map(({ text }) => quote(text)).join(" and ")}, and take it into account.` : `Step ${count} of 3 is done.`);
  }
  codex.uses(turnId, 900);
  codex.completes(turnId);
}

async function stopped(agent: { interrupts: unknown[] }) {
  while (agent.interrupts.length === 0) await wait(50);
  return undefined;
}

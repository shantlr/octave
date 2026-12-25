import { setTimeout as wait } from "node:timers/promises";
import type { BackendId } from "../../src/events.ts";
import type { SteeringClient, TimedStep } from "./client.ts";

const isIdle = (step: TimedStep) => step.type === "state" && step.state === "idle";

/** Resolves when the agent stays idle and every message has an answer. */
async function finished(client: SteeringClient) {
  const quiet = 3000;
  while (true) {
    // Only the one request that a scenario waits for is allowed.
    for (const id of client.openRequests) client.answer(id, "reject_once");
    const last = client.steps.at(-1)!;
    const sent = client.steps.filter(({ type }) => type === "sent").length;
    const settled = client.steps.filter(({ type }) => type === "answered" || type === "refused").length;
    const state = client.steps.findLast(({ type }) => type === "state");
    const age = performance.now() - client.startedAt - last.at;
    if (last.type === "closed" || (state && isIdle(state) && sent === settled && age > quiet)) return;
    await wait(100);
  }
}

const fetchPage = "Fetch https://example.com with your web tool. Then tell me the heading of the page and what the page is for, in about 60 words.";
const runCurl = "Use curl to get https://example.com and ask for approval, because you need the network. Then tell me the heading of the page in one short sentence.";
const birch = "Also add the word birch at the end of your answer.";
/** Shows whether an earlier message is part of the conversation that the model sees. */
const question = "Do not use any tool. Did a message of mine before this one contain the name of a tree? Reply with yes or no only.";

const asked = (client: SteeringClient) => client.until(({ type }) => type === "asked", 40_000);

/** Every message is short, and the page is public. */
export const scenarios: Record<BackendId, Record<string, (client: SteeringClient, kill: () => void) => Promise<void>>> = {
  "claude-code": {
    /** B during a permission, C while the tool runs, D after the last tool. */
    order: async (client) => {
      client.prompt("A", fetchPage);
      await asked(client);
      client.prompt("B", "Reply with the word maple only.");
      await wait(1500);
      client.answer(1, "allow_once");
      await wait(50);
      client.prompt("C", "Also add the word birch at the end of your answer about the page.");
      const allowed = client.steps.length;
      await client.until((step) => step.type === "text" && client.steps.indexOf(step) >= allowed, 40_000);
      client.prompt("D", "Reply with the word cedar only.");
      await finished(client);
      client.prompt("C");
      await finished(client);
    },
    "stop-permission": async (client) => {
      client.prompt("A", fetchPage);
      await asked(client);
      client.prompt("B", birch);
      await wait(500);
      client.stop();
      client.prompt("C", question);
      await finished(client);
    },
    "stop-tool": async (client) => {
      client.prompt("A", fetchPage);
      await asked(client);
      client.answer(1, "allow_once");
      await wait(50);
      client.prompt("B", birch);
      await wait(300);
      client.stop();
      client.prompt("C", question);
      await finished(client);
    },
    deny: async (client) => {
      client.prompt("A", `${fetchPage} If you may not, say so in one sentence.`);
      await asked(client);
      client.prompt("B", "Reply with the word maple only.");
      await wait(500);
      client.answer(1, "reject_once");
      await finished(client);
    },
    crash: async (client, kill) => {
      client.prompt("A", fetchPage);
      await asked(client);
      client.prompt("B", "Reply with the word maple only.");
      await wait(500);
      kill();
      await client.until(({ type }) => type === "closed");
    },
  },
  codex: {
    /** B as a prompt while a command runs, C through the extension during a permission, D when nothing runs. */
    order: async (client) => {
      client.prompt("A", "First run the command: sleep 8. When it is done, use curl to get https://example.com and ask for approval, because you need the network. Then tell me the heading of the page in one short sentence.");
      await client.until((step) => step.type === "tool", 40_000);
      await wait(1500);
      client.prompt("B", "Also add the word maple at the end of your answer.");
      await client.until(({ type }) => type === "asked", 60_000);
      client.steer("C", birch);
      await wait(1500);
      client.answer(1, "allow_once");
      await finished(client);
      client.steer("D", "Reply with the word cedar only.");
      client.prompt("B");
      await finished(client);
    },
    "stop-permission": async (client) => {
      client.prompt("A", runCurl);
      await asked(client);
      client.steer("B", birch);
      await wait(500);
      client.stop();
      await finished(client);
      client.prompt("C", question);
      await finished(client);
    },
    deny: async (client) => {
      client.prompt("A", runCurl);
      await asked(client);
      client.steer("B", birch);
      await wait(500);
      client.answer(1, "reject_once");
      await finished(client);
      client.prompt("C", question);
      await finished(client);
    },
    /** B while the last words of the answer arrive. */
    ending: async (client) => {
      client.prompt("A", "Do not use any tool. Reply with the word ok only.");
      await client.until(({ type }) => type === "text", 40_000);
      client.steer("B", "Reply with the word birch only.");
      await finished(client);
    },
  },
};

/** After these, a new adapter gets this message with its old key. */
export const repeated: Record<BackendId, Record<string, string>> = { "claude-code": { order: "C", crash: "B" }, codex: { order: "B" } };

/** What a new adapter does with a message that the old one delivered. Stops at once if that starts a turn. */
export async function sendAgain(client: SteeringClient, key: string) {
  const again = client.prompt(key);
  await Promise.race([again.settled, client.until((step) => step.type === "state" && step.state === "running", 20_000).then(() => client.stop())]);
  await wait(1500);
}

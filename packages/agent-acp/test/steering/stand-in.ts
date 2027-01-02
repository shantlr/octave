import { release, temporaryFolder } from "../../../../tests/support/lifetime.ts";
import { join } from "node:path";
import type { AnyMessage, Stream } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { expect, vi } from "vitest";
import { installedAdapter, startAdapter } from "../../src/adapter.ts";
import type { BackendId } from "../../src/events.ts";
import { providers } from "../../src/providers.ts";
import { AcpConnector, type SteerableMessage } from "../../src/connector.ts";
import type { Limits } from "../../src/session.ts";
import { SteeringClient } from "../../live/steering/client.ts";
import { run } from "../support.ts";
import { listen, type Agent } from "./listen.ts";

/**
 * Starts the real, pinned adapter with the settings of Octave. Only the program below it is replaced.
 * Its home is an empty folder, so it cannot reach the settings or the account of a person.
 */
export async function start(backendId: BackendId, agent: Agent, program = join(import.meta.dirname, "bridge.ts")) {
  const temporary = await temporaryFolder("sockets");
  const folder = temporary.root;
  const cleanup: (() => unknown)[] = [];
  try {
    return await setup();
  } catch (error) {
    await release([dispose], [error]);
    throw error;
  }

  async function dispose() {
    await temporary.finish(cleanup);
  }
  async function setup() {
    const socketPath = join(folder, "agent.sock");
    const stopListening = await listen(socketPath, () => agent);

    cleanup.push(stopListening);
    const provider = providers[backendId];
    const command = installedAdapter(provider.packageName, import.meta.url);
    const adapter = startAdapter(
      {
        ...command,
        env: {
          ...command.env,
          ...provider.env,
          HOME: folder,
          OCTAVE_STEERING_SOCKET: socketPath,
          [backendId === "codex" ? "CODEX_PATH" : "CLAUDE_CODE_EXECUTABLE"]: program,
        },
      },
      folder,
    );
    cleanup.unshift(() => adapter.stop());
    const close = (end: () => Promise<unknown>) => release([end, dispose]);
    return { adapter, provider, folder, close };
  }
}

/** A Codex that goes on after its input has ended, until the adapter ends it. The log then has its process and `terminated`. */
export const stuckCodex = (bridge: string, log: string) => `import { appendFileSync } from "node:fs";
const exit = process.exit;
process.exit = () => {};
setTimeout(() => exit(1), 120_000);
appendFileSync(${JSON.stringify(log)}, process.pid + "\\n");
process.on("SIGTERM", () => { appendFileSync(${JSON.stringify(log)}, "terminated\\n"); exit(0); });
await import(${JSON.stringify(bridge)});
`;

/** Speaks to the adapter without the session of Octave, to see what it does by itself. */
export async function open<Played extends Agent>(backendId: BackendId, agent: Played) {
  const { adapter, provider, folder, close: closeAdapter } = await start(backendId, agent);
  const client = new SteeringClient(adapter, provider, folder);
  const close = () => closeAdapter(() => client.close());
  try {
    await client.open();
  } catch (error) {
    await release([close], [error]);
    throw error;
  }
  return { client, agent, adapter, close };
}

/** Everything as in Octave, from the connector down to the real adapter. */
export async function connect<Played extends Agent>(backendId: BackendId, agent: Played, limits: Partial<Limits> = {}, reach?: () => Promise<boolean>) {
  const { adapter, folder, close: closeAdapter } = await start(backendId, agent);
  const messages: SteerableMessage[] = [];
  const gate = gated(adapter.stream);
  const connector = new AcpConnector({ folder, source: "replay", start: () => ({ ...adapter, stream: gate.stream }), batchTime: 1, limits, ...(reach && { reach }) });
  const connection = connector.connectSteerable(
    run({ submissionId: "A", prompt: "A", selection: { backendId, modelId: null, thinkingId: null } }),
    (message) => messages.push(message),
  );
  return {
    agent,
    adapter,
    connection,
    messages,
    gate,
    /** The messages as short words, without tools and settings. */
    told: () => messages.flatMap(tell),
    /** Resolves when one of the messages reads like this. */
    until: (line: string) => vi.waitFor(() => (messages.flatMap(tell).includes(line) ? undefined : expect.fail(`no ${line} in ${messages.flatMap(tell).join(", ")}`)), { timeout: 5000, interval: 5 }),
    close: () => closeAdapter(() => connector.closeAll()),
  };
}

/** Holds back what the adapter says, so that Octave decides without knowing it yet. */
export function gated({ readable, writable }: Stream) {
  let isOpen = true;
  let waiting: AnyMessage[] = [];
  let pass: (message: AnyMessage) => void = () => {};
  const stream: Stream = {
    writable,
    readable: new ReadableStream({
      start: (controller) => {
        pass = (message) => controller.enqueue(message);
        void readable
          .pipeTo(new WritableStream({ write: (message) => (isOpen ? pass(message) : void waiting.push(message)) }))
          .catch(() => {})
          .then(() => controller.close())
          .catch(() => {});
      },
    }),
  };
  return {
    stream,
    shut: () => {
      isOpen = false;
    },
    /** Everything at once, as after a busy moment. */
    open: () => {
      isOpen = true;
      for (const message of waiting) pass(message);
      waiting = [];
    },
    /** Resolves when the adapter has said something with this text. */
    holds: (text: string) => vi.waitFor(() => (waiting.some((message) => JSON.stringify(message).includes(text)) ? undefined : expect.fail(`the adapter never said ${text}`)), { timeout: 5000, interval: 5 }),
  };
}

function tell(message: SteerableMessage) {
  switch (message.type) {
    case "steer-read": return [`${message.submissionId} read${message.startsRun ? ", new run" : ""}`];
    case "steer-returned": return [`${message.submissionId} returned`];
    case "steer-uncertain": return [`${message.submissionId} uncertain`];
    case "text": return [`"${message.text}"`];
    case "permission": return ["asks"];
    case "request-expired": return ["request expired"];
    case "usage": return [`${message.usage.totalTokens} tokens${message.usage.leftOut?.length ? ", incomplete" : ""}`];
    case "connection": return [message.state];
    case "failed": return [`failed ${message.code}`];
    case "completed": case "cancelled": case "disconnected": return [message.type];
    default: return [];
  }
}

/** The steps as short words, without tool states, so a test reads like a story. */
export function story(client: SteeringClient) {
  return client.steps.flatMap((step) => {
    switch (step.type) {
      case "sent": return [`send ${step.key}`];
      case "answered": return [`${step.key} ${step.outcome ?? "answered"}`];
      case "refused": return [`${step.key} refused ${step.code ?? "without a code"}`];
      case "recorded": return [`${step.text} recorded`];
      case "text": return [`"${step.text}"`];
      case "asked": return ["asks"];
      case "withdrawn": return ["takes request back"];
      case "stop": return ["stop"];
      case "state": return [step.state === "idle" ? `idle ${step.stopReason} ${step.tokens}` : step.state];
      default: return [];
    }
  });
}

/** Long enough for everything that is on its way through both programs. Only used to show that something does not happen. */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

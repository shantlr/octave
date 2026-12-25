import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installedAdapter, startAdapter } from "../../src/adapter.ts";
import type { BackendId } from "../../src/events.ts";
import { providers } from "../../src/providers.ts";
import { SteeringClient } from "../../live/steering/client.ts";

export type Frame = Record<string, unknown>;

/** One program that the adapter started, played by the test. */
export interface Program {
  argv: string[];
  send(frame: Frame): void;
  /** Ends the program, as a crash would. */
  end(output?: string): void;
}

interface Agent {
  start(program: Program): void;
  receive(frame: Frame, program: Program): void;
}

/**
 * Starts the real, pinned adapter with the settings of Octave. Only the program below it is replaced.
 * Its home is an empty folder, so it cannot reach the settings or the account of a person.
 */
export async function open<Played extends Agent>(backendId: BackendId, agent: Played) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-steer-")));
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    let program: Program | undefined;
    let text = "";
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    socket.on("data", (bytes) => {
      text += bytes.toString();
      const lines = text.split("\n");
      text = lines.pop()!;
      for (const line of lines.filter((candidate) => candidate !== "")) {
        const frame = JSON.parse(line) as Frame;
        if (program) agent.receive(frame, program);
        else {
          program = { argv: frame["argv"] as string[], send: (message) => socket.write(`${JSON.stringify(message)}\n`), end: (output = "") => socket.end(output) };
          agent.start(program);
        }
      }
    });
  });
  const socketPath = join(folder, "agent.sock");
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));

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
        [backendId === "codex" ? "CODEX_PATH" : "CLAUDE_CODE_EXECUTABLE"]: join(import.meta.dirname, "bridge.ts"),
      },
    },
    folder,
  );
  const client = new SteeringClient(adapter, provider, folder);
  const close = async () => {
    // There is no real agent to end well, and Codex's adapter would take two seconds for it.
    try {
      process.kill(-adapter.pid!, "SIGKILL");
    } catch {
      // A test ended it already.
    }
    await client.close();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(folder, { recursive: true, force: true });
  };
  try {
    await client.open();
  } catch (error) {
    await close();
    throw error;
  }
  return { client, agent, adapter, close };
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

import { createServer, type Socket } from "node:net";

export type Frame = Record<string, unknown>;

/** One program that the adapter started, played by the test. */
export interface Program {
  argv: string[];
  /** Where it works. */
  cwd: string;
  send(frame: Frame): void;
  /** Ends the program, as a crash would. */
  end(output?: string): void;
}

export interface Agent {
  start(program: Program): void;
  receive(frame: Frame, program: Program): void;
}

/** Waits below the adapter. Every program that it starts is played by the agent that `play` returns. */
export async function listen(path: string, play: () => Agent) {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    const agent = play();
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
          program = { argv: frame["argv"] as string[], cwd: frame["cwd"] as string, send: (message) => void (socket.writable && socket.write(`${JSON.stringify(message)}\n`)), end: (output = "") => void socket.end(output) };
          agent.start(program);
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  return async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
}

import { execFile } from "node:child_process";
import { connect, createServer } from "node:net";

const loopback = ["127.0.0.1", "::1"];

/** The processes of this account that listen on a port, or undefined when nobody can say. */
export function listenersOn(port: number): Promise<number[] | undefined> {
  return new Promise((done) => {
    execFile("/usr/sbin/lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { env: { LC_ALL: "C" }, timeout: 5000 }, (error, output) => {
      // It also fails when it finds nothing.
      if (error && (typeof error.code !== "number" || error.killed)) return done(undefined);
      done(output.split("\n").flatMap((line) => (/^\d+$/.test(line) ? [Number(line)] : [])));
    });
  });
}

/** Also finds programs of another account. Never listens to the network, which would make the firewall ask the person. */
export async function isTaken(port: number): Promise<boolean> {
  const answers = await Promise.all(loopback.flatMap((host) => [answersOn(host, port), isRefused(host, port)]));
  return answers.some(Boolean);
}

function answersOn(host: string, port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ host, port });
    const finish = (isThere: boolean) => {
      socket.destroy();
      done(isThere);
    };
    socket.setTimeout(500, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

function isRefused(host: string, port: number): Promise<boolean> {
  return new Promise((done) => {
    const server = createServer();
    // Without IPv6, or for a port that needs more rights, nothing is known, and nothing is in the way.
    server.once("error", (error: NodeJS.ErrnoException) => done(error.code === "EADDRINUSE"));
    server.listen({ host, port, exclusive: true }, () => server.close(() => done(false)));
  });
}

/** One that the system gives out, so two at once are not the same. */
export function freePort(): Promise<number> {
  return new Promise((done, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen({ host: loopback[0], port: 0, exclusive: true }, () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address ? done(address.port) : reject(new Error("No free port"))));
    });
  });
}

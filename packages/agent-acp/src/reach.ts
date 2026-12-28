import { connect } from "node:tls";
import type { BackendId } from "./backends.ts";

/** Where each agent talks to its provider. */
const hosts: Record<BackendId, string> = { "claude-code": "api.anthropic.com", codex: "chatgpt.com" };

export type Reach = (backendId: BackendId) => Promise<boolean>;

/**
 * Whether this process can reach the provider of an agent now. It opens an encrypted connection and closes it again, without
 * any request, so nothing is said about the person. The certificate also tells the provider from the login page of a hotel.
 */
export const reachProvider: Reach = (backendId) =>
  new Promise((resolve) => {
    const host = hosts[backendId];
    const socket = connect({ host, port: 443, servername: host });
    const done = (isReached: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(isReached);
    };
    // A name that cannot be looked up can take longer than any limit of the socket.
    const timer = setTimeout(() => done(false), 5000);
    socket.once("secureConnect", () => done(true));
    socket.once("error", () => done(false));
  });

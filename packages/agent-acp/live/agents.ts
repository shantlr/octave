import { methods } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { BackendId } from "../src/events.ts";
import { startAgent } from "../src/launch.ts";
import { providers } from "../src/providers.ts";
import { connectClient } from "../src/session.ts";

export function startLive(backendId: BackendId, cwd: string) {
  return startAgent(providers[backendId], import.meta.url, cwd);
}

/** Removes a test from the history that the person sees in the agent itself. */
export async function forget(backendId: BackendId, cwd: string, sessionId: string) {
  const adapter = startLive(backendId, cwd);
  const { app, initialize } = connectClient();
  const connection = app.connect(adapter.stream);
  try {
    await initialize(connection.agent);
    await connection.agent.request(methods.agent.session.delete, { sessionId });
    console.log(`       removed the ${backendId} session from its history`);
  } catch (error) {
    console.log("       the session stays in the history:", (error as Error).message);
  }
  connection.close();
  await adapter.stop();
}

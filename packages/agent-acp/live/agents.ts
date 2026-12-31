import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { methods } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { BackendId } from "../src/events.ts";
import type { Ledger, Outcome } from "../src/ledger.ts";
import { startAgent } from "../src/launch.ts";
import { providers } from "../src/providers.ts";
import { connectClient } from "../src/account.ts";
import "./sleep.ts";

export function startLive(backendId: BackendId, cwd: string) {
  return startAgent(providers[backendId], import.meta.url, cwd);
}

/** Claude Code may use the web in a discussion by itself. Reading a file outside of its workspace and the attached repositories still asks. */
export function askToRead(root: string) {
  const file = join(root, "outside.md");
  writeFileSync(file, "# Quiet harbour\n\nA made-up page for a test.\n");
  return `Ask to read the file ${file} with the Read tool, then tell me its heading in one short sentence.`;
}

/** Ends a counted test. One that completed has to say what it used, or the script fails. */
export function settle(ledger: Ledger, attempt: number, outcome: Outcome) {
  if (ledger.finish(attempt, outcome).isReported) return;
  console.error(`       NOT REPORTED: this test (${outcome.end}) did not say all that it used, so it counts as its whole token limit`);
  if (outcome.end === "completed") process.exitCode = 1;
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

import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentQuota } from "@octave/contracts";
import type { AgentConnector, SteerableConnection, SteerableMessage } from "@octave/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { run } from "../../../packages/agent-acp/test/support.ts";
import { Journal, type Output } from "../src/core/journal.ts";
import { supervise } from "../src/core/local-runs.ts";
import type { CoreSettings } from "../src/core/protocol.ts";

let folder: string;
let connection: SteerableConnection | undefined;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-message-watch-")));
});
afterEach(() => {
  connection?.detach?.();
  rmSync(folder, { recursive: true, force: true });
});

const connectionId = "00000000-0000-4000-8000-000000000001";

/** A run in a process of its own, whose journal the test writes. */
function start() {
  const words: string[] = [];
  // Does nothing, so only the test decides what the run says.
  const entry = join(folder, "runner.mjs");
  writeFileSync(entry, "");
  const settings = { profileId: "test", databasePath: join(folder, "octave.db"), agents: { mode: "stand-in" } } as unknown as CoreSettings;
  const connector = { connectSteerable: () => expect.fail("it needs a process of its own") } as unknown as AgentConnector;
  supervise(connector, settings, {
    messageStarts: (backendId) => {
      words.push(`${backendId} starts`);
      let isOver = false;
      return (how) => {
        if (!isOver) words.push(how);
        isOver = true;
      };
    },
    observeQuota: ({ snapshot }: AgentQuota) => words.push(`quota ${snapshot?.receivedAt}`),
  }, entry);
  const messages: SteerableMessage["type"][] = [];
  connection = connector.connectSteerable!(run({ connectionId, selection: { backendId: "codex", modelId: null, thinkingId: null } }), ({ type }) => messages.push(type));
  const journal = new Journal(join(folder, "runners", `${connectionId}.db`));
  const say = (...outputs: Output[]) => outputs.forEach((output) => journal.send("output", output));
  return { words, messages, say, done: () => journal.db.close() };
}
const session: Output = { type: "message", message: { type: "session", sequence: 1, providerSessionId: "s", effective: null } };
const slow: Output = { type: "message", message: { type: "connection", sequence: 2, state: "slow" } };
const quota: Output = { type: "quota", quota: { backendId: "codex", snapshot: { pools: [], receivedAt: 7 }, failedAt: null } };

test("a message in another process counts as starting while its agent is tried again, and brings its numbers first", async () => {
  const { words, messages, say, done } = start();
  say(slow, session);
  await vi.waitFor(() => expect(messages).toEqual(["connection", "session"]));
  expect(words).toEqual(["codex starts"]);
  say(quota, { type: "sent" });
  await vi.waitFor(() => expect(words).toEqual(["codex starts", "quota 7", "sent"]));
  done();
});

test.each<[string, Output, string]>([
  ["a start that failed", { type: "message", message: { type: "failed", sequence: 2, code: "signed-out" } }, "failed"],
  ["a reply in the journal of an older version", { type: "message", message: { type: "text", sequence: 2, text: "Hi" } }, "sent"],
])("%s ends the wait", async (_what, output, how) => {
  const { words, say, done } = start();
  say(session, output);
  await vi.waitFor(() => expect(words).toEqual(["codex starts", how]));
  done();
});

test("a run that is closed or left to its own process holds nothing up", () => {
  const { words, done } = start();
  connection!.close();
  expect(words).toEqual(["codex starts", "failed"]);
  connection!.detach!();
  connection = undefined;
  expect(words).toHaveLength(2);
  done();
});

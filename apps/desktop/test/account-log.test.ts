import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpConnector, type AccountReport } from "@octave/agent-acp";
import { createDiagnostics } from "@octave/core/diagnostics";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeAdapter, run } from "../../../packages/agent-acp/test/support.ts";
import { recordAccountFailure } from "../src/core/agents.ts";

let folder: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-account-log-")));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const secrets = { label: "Ana Example", detail: "sk-secret-key", account: { email: "ana@example.com" } };

test.each([
  ["api_key", true, "account-not-subscription", "reached"],
  ["ana@example.com", false, "account-unknown-kind", "unreachable"],
  [undefined, true, "account-empty", "reached"],
])("a check that failed for the kind %s leaves codes and numbers only", async (kind, isReached, reason, reach) => {
  const reports: AccountReport[] = [];
  const connector = new AcpConnector({ folder: join(folder, "agents"), start: () => fakeAdapter({ accountStatus: { value: { ...secrets, kind } } }).adapter, onAccount: (report) => reports.push(report) });
  connector.connectSteerable(run({ prompt: "Hello from Ana" }), () => {});
  await vi.waitFor(() => expect(reports).toHaveLength(1));

  const log = join(folder, "log.jsonl");
  const record = createDiagnostics(log, { profileId: "test", launchId: "test" });
  expect(await recordAccountFailure(record, () => Promise.resolve(isReached), reports[0]!, 2)).toBe(isReached);
  const text = readFileSync(log, "utf8");
  const number = expect.any(Number);
  expect(JSON.parse(text)).toEqual({
    at: expect.any(String), profileId: "test", launchId: "test", name: "account.check-failed", discussionId: "discussion-1", agentRunId: "run-1",
    backendId: "claude-code", during: "run", attempt: 2, reason, reach, durationMs: number, adapterMs: number, requestMs: number, statusMs: number, reachMs: number,
  });
  expect(text).not.toMatch(/ana|example\.com|secret|hello/i);
  await connector.closeAll();
});

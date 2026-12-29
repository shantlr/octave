import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestError } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { SteerableMessage } from "@octave/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AcpConnector, type AccountReport } from "../src/connector.ts";
import { defaultLimits, type Limits } from "../src/session.ts";
import { fakeAdapter, run, type FakeBehavior } from "./support.ts";

let folder: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-account-")));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

function connect(behavior: FakeBehavior, limits: Partial<Limits> = {}) {
  const fake = fakeAdapter(behavior);
  const messages: SteerableMessage[] = [];
  const reports: AccountReport[] = [];
  const connector = new AcpConnector({ folder, start: () => fake.adapter, limits, onAccount: (report) => reports.push(report) });
  const connection = connector.connectSteerable(run(), (message) => messages.push(message));
  const ended = () => vi.waitFor(() => messages.find(({ type }) => ["completed", "failed", "cancelled"].includes(type)) ?? expect.fail("not over"), 3000);
  return { ...fake, connector, connection, reports, ended };
}

const secrets = { label: "Ana Example", detail: "sk-secret-key", account: { email: "ana@example.com" } };

test.each([
  ["nothing", { identity: undefined }, "billing-unclear", "account-no-status"],
  ["a key", { accountStatus: { value: { kind: "api_key", ...secrets } } }, "billing-unclear", "account-not-subscription"],
  ["a gateway", { identity: "gateway" }, "billing-unclear", "account-not-subscription"],
  ["another provider", { identity: "external" }, "billing-unclear", "account-not-subscription"],
  ["an empty status", { accountStatus: { value: {} } }, "billing-unclear", "account-empty"],
  ["no status at all", { accountStatus: { value: null } }, "billing-unclear", "account-empty"],
  ["an unknown kind", { accountStatus: { value: { ...secrets, kind: "ana@example.com" } } }, "billing-unclear", "account-unknown-kind"],
  ["nobody", { identity: "none" }, "signed-out", "account-signed-out"],
  ["a refusal", { refusesAccount: new RequestError(-32000, "ana@example.com") }, "signed-out", "account-signed-out"],
  ["an error", { refusesAccount: new RequestError(-32603, "sk-secret-key") }, "start-failed", "account-request-failed"],
])("%s as the account has a fixed cause, and nothing is sent", async (_, behavior, code, problem) => {
  const { ended, prompts, reports } = connect(behavior, { identity: 50 });
  const end = await ended();
  expect(end).toEqual({ type: "failed", sequence: expect.any(Number), code, accountProblem: problem, isUnsent: true });
  expect(prompts()).toBe(0);
  expect(reports).toMatchObject([{ problem, backendId: "claude-code", during: "run", adapterMs: expect.any(Number), requestMs: expect.any(Number) }]);
  const { run: _run, ...said } = reports[0]!;
  expect(JSON.stringify([end, said])).not.toMatch(/ana|example|secret/i);
});

test("a status is accepted until 20 seconds, and an early one does not wait", async () => {
  expect(defaultLimits.identity).toBe(20_000);
  const late = connect({ identity: "account", identityDelay: 150 }, { identity: 1000 });
  expect(await late.ended()).toMatchObject({ type: "completed" });
  expect(late.prompts()).toBe(1);
  expect(late.reports).toMatchObject([{ problem: null }]);
  expect(late.reports[0]!.statusMs).toBeGreaterThanOrEqual(130);

  const startedAt = performance.now();
  expect(await connect({ identity: "account" }).ended()).toMatchObject({ type: "completed" });
  expect(performance.now() - startedAt).toBeLessThan(3000);
});

test("a slow start, a slow answer and a missing status can be told apart", async () => {
  const slow = connect({ identity: undefined }, { identity: 200 });
  await slow.ended();
  const [report] = slow.reports;
  expect(report!.statusMs! + report!.requestMs).toBeGreaterThanOrEqual(190);
  expect(report!.adapterMs).toBeLessThan(150);

  const fake = fakeAdapter({ identity: "account" });
  const reports: AccountReport[] = [];
  const connector = new AcpConnector({
    folder,
    start: () => {
      const until = performance.now() + 120;
      while (performance.now() < until);
      return fake.adapter;
    },
    onAccount: (check) => reports.push(check),
  });
  connector.connectSteerable(run(), () => {});
  await vi.waitFor(() => expect(reports).toHaveLength(1));
  expect(reports[0]!.adapterMs).toBeGreaterThanOrEqual(120);
  await connector.closeAll();
});

test("a stop during the check cancels the message and reports no failed check", async () => {
  const { connection, ended, prompts, reports } = connect({ identity: undefined }, { identity: 1000, cancel: 50 });
  await new Promise((resolve) => setTimeout(resolve, 50));
  connection.cancel();
  expect(await ended()).toMatchObject({ type: "cancelled", isUnsent: true });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(reports).toEqual([]);
  expect(prompts()).toBe(0);
});

test("a check from the settings reports the same causes", async () => {
  const reports: AccountReport[] = [];
  const identities: FakeBehavior[] = [{ identity: undefined }, { identity: "api_key" }];
  const connector = new AcpConnector({ folder, limits: { identity: 50 }, start: () => fakeAdapter(identities.shift()).adapter, onAccount: (report) => reports.push(report) });
  await connector.refreshCatalog();
  expect(reports.map(({ during, problem, run: ofRun }) => [during, problem, ofRun]).toSorted()).toEqual([["catalog", "account-no-status", undefined], ["catalog", "account-not-subscription", undefined]]);
});

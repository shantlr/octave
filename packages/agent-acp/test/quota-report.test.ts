import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import { AcpConnector } from "../src/connector.ts";
import { readObservation, type QuotaObservation } from "../src/quota-meters.ts";
import { toAgentQuota, toObservation } from "../src/quota-report.ts";

const observation: QuotaObservation = {
  backendId: "claude-code",
  snapshot: {
    backendId: "claude-code",
    receivedAt: 1000,
    pools: [{ poolId: "plan", label: "Plan usage", state: "available", url: "https://example.com/account", _meta: { account: "someone@example.com" }, meters: [{ meterId: "five_hour", usedPercent: 38, window: "PT5H", _meta: { token: "x" } }] }],
  } as QuotaObservation["snapshot"],
  failedAt: null,
};

test("a window gets numbers and names, and nothing that an adapter added", () => {
  const quota = toAgentQuota(observation);
  expect(JSON.stringify(quota)).not.toMatch(/example\.com|token|_meta/);
  expect(quota.snapshot?.pools[0]).toMatchObject({ poolId: "plan", state: "available", meters: [{ usedPercent: 38, status: null, resetsAt: null }] });
});

test("it reads the same after the way through the database and a window", () => {
  const back = toObservation(JSON.parse(JSON.stringify(toAgentQuota(observation))))!;
  expect(readObservation(back, 2000)).toEqual(readObservation(observation, 2000));
  expect(toObservation({ backendId: "sample", snapshot: null, failedAt: null })).toBeUndefined();
});

test("a restored observation starts no program, tells nobody, and never replaces a newer one", () => {
  const seen: QuotaObservation[] = [];
  const connector = new AcpConnector({ folder: tmpdir(), start: () => expect.fail("nothing may start"), onQuota: (one) => seen.push(one) });
  connector.restoreQuota(observation);
  connector.restoreQuota({ ...observation, failedAt: 5 });
  expect(connector.quota("claude-code")).toBe(observation);
  expect(seen).toEqual([]);
});

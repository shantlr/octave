import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { AcpConnector } from "../src/connector.ts";
import { backendIds } from "../src/backends.ts";
import { startAgent } from "../src/launch.ts";
import { Ledger, sharedLedger } from "../src/ledger.ts";
import { readObservation } from "../src/quota-meters.ts";
import { fakeAdapter } from "../test/support.ts";
import "./sleep.ts";

const { values } = parseArgs({ options: { rehearse: { type: "boolean" } } });
const ledger = values.rehearse ? undefined : new Ledger(sharedLedger);
const folder = mkdtempSync(join(tmpdir(), "octave-quota-"));
const stop = new AbortController();
const ready = Promise.withResolvers<void>();
const seen = new Set<string>();
const connector = new AcpConnector({
  folder,
  start: (provider, cwd) => values.rehearse
    ? fakeAdapter({ identity: "account", onQuota: () => [{ poolId: provider.planPool, meters: [{ meterId: "weekly", window: "P7D", usedPercent: 15 }] }] }).adapter
    : startAgent(provider, import.meta.url, cwd),
  onQuota: ({ backendId }) => {
    seen.add(backendId);
    if (seen.size === backendIds.length) ready.resolve();
  },
});

// No turn or token report. The shared ledger conservatively counts one token per status request.
const attempts = await ledger?.reserveTogether([...backendIds], "Background quota without a prompt", 1);
const started = Date.now();
const timer = setTimeout(() => ready.reject(new Error("Missing quota response")), 45_000);
try {
  connector.watchQuotas(stop.signal);
  await ready.promise;
  assert.equal(connector.stats.prompts, 0);
  for (const id of backendIds) {
    const { account, status } = readObservation(connector.quota(id), Date.now());
    console.log(id, status, account?.meters.map(({ window }) => window), "no prompt or token report");
    assert.ok(account?.meters.some(({ usedPercent }) => usedPercent !== null), `No usage from ${id}`);
  }
} finally {
  clearTimeout(timer);
  stop.abort();
  attempts?.forEach((attempt, i) => ledger!.finish(attempt, { end: readObservation(connector.quota(backendIds[i]!), Date.now()).status, elapsedMs: Date.now() - started, tokens: null, costUsd: 0 }));
  ledger?.close();
  rmSync(folder, { recursive: true, force: true });
}

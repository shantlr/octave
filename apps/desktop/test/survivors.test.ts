import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentConnector } from "@octave/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { run } from "../../../packages/agent-acp/test/support.ts";
import { acquireLease, Journal } from "../src/core/journal.ts";
import { supervise, sweepJournals } from "../src/core/local-runs.ts";
import type { CoreSettings } from "../src/core/protocol.ts";

let folder: string;
const closers: (() => void)[] = [];
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-survivors-")));
  mkdirSync(join(folder, "runners"));
});
afterEach(() => {
  for (const close of closers.splice(0)) close();
  rmSync(folder, { recursive: true, force: true });
});

const connectionId = "00000000-0000-4000-8000-000000000001";
const file = (id = connectionId) => join(folder, "runners", `${id}.db`);
const settings = (profileId = "test") => ({ profileId, databasePath: join(folder, "octave.db"), agents: { mode: "stand-in" } }) as unknown as CoreSettings;

/** What a restarted Octave has to go by. */
function connect() {
  const connector = { connectSteerable: () => expect.fail("nothing starts here") } as unknown as AgentConnector;
  supervise(connector, settings(), { messageStarts: () => () => {}, observeQuota() {} }, join(folder, "runner.mjs"));
  return connector;
}
/** The journal of an agent that an earlier Octave started. */
function leave({ profileId = "test", version = 1, id = connectionId } = {}) {
  const journal = new Journal(file(id), { run: run({ connectionId: id }), settings: settings(profileId) });
  journal.db.exec(`PRAGMA user_version=${version}`);
  journal.db.close();
}
function work() {
  const lease = acquireLease(`${file()}.worker`)!;
  closers.push(() => lease.isOpen && lease.close());
  return () => lease.close();
}
function watch(connector: AgentConnector) {
  const survivor = connector.survivor!(connectionId)!;
  closers.push(() => survivor.close());
  let how: string | undefined;
  void survivor.ended.then((end) => (how = end));
  return { survivor, how: () => how };
}
const state = () => {
  const journal = new Journal(file());
  try {
    return journal.state();
  } finally {
    journal.db.close();
  }
};

test.each([
  ["another version", { version: 2 }],
  ["another profile", { profileId: "other" }],
])("an agent of %s is not attached, and counts as at work until its process has let go", async (_what, how) => {
  leave(how);
  const release = work();
  const connector = connect();
  expect(() => connector.resume!(connectionId)).toThrow("runner-incompatible");
  const { survivor, how: ended } = watch(connector);
  expect(survivor.cancel()).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 4000));
  expect(ended()).toBeUndefined();
  release();
  await vi.waitFor(() => expect(ended()).toBe("gone"), { timeout: 8000 });
  // Whatever it is, it is not ours to change or to delete.
  sweepJournals(settings().databasePath);
  expect(existsSync(file())).toBe(true);
}, 20_000);

test("an agent that was not reached can still be stopped, and tells when it has finished", async () => {
  leave();
  const release = work();
  const { survivor, how } = watch(connect());
  expect(survivor.cancel()).toBe(true);
  expect(state()).toMatchObject({ cancelled: 1, done: 0 });
  const journal = new Journal(file());
  journal.db.exec("UPDATE state SET done=1");
  journal.db.close();
  release();
  await vi.waitFor(() => expect(how()).toBe("finished"), { timeout: 5000 });
});

test("an agent that is gone is settled for good, so one that comes late has nothing to do", async () => {
  leave();
  const { how } = watch(connect());
  await vi.waitFor(() => expect(how()).toBe("gone"), { timeout: 8000 });
  expect(state()).toMatchObject({ cancelled: 1, closed: 1, done: 1 });
}, 15_000);

test("a run without a journal has no survivor", () => {
  const connector = connect();
  expect(connector.survivor!(connectionId)).toBeUndefined();
  expect(connector.survivor!("an-older-id")).toBeUndefined();
});

test("the cleanup removes only what is over, and one broken journal stops nothing", () => {
  const broken = "00000000-0000-4000-8000-000000000000";
  const open = "00000000-0000-4000-8000-000000000002";
  writeFileSync(file(broken), "not a database at all, but long enough to be taken for one by its size");
  leave();
  leave({ id: open });
  const journal = new Journal(file());
  journal.db.exec("UPDATE state SET closed=1, done=1");
  journal.db.close();
  sweepJournals(settings().databasePath);
  expect([broken, connectionId, open].map((id) => existsSync(file(id)))).toEqual([true, false, true]);
});

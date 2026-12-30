import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentMessage, AgentRun } from "../src/agent.ts";
import type { DroppedImplementations } from "../src/cleanup/dropped-implementations.ts";
import { RemoteCheckouts } from "../src/cleanup/remote-checkouts.ts";
import { migrations } from "../src/migrations.ts";
import { RunnerSetupError, type CommandRunner, type DiscardAnswer, type DiscardRequest, type RunnerPlace } from "../src/runners/command.ts";
import { DiscussionLaunches, discussionRunnerMigration, runnerStorageMigration, type DiscussionRunners } from "../src/runners/discussions.ts";
import type { Store } from "../src/store.ts";
import { eventually } from "./completion/fixture.ts";

let db: DatabaseSync;
let launches: DiscussionLaunches;
let cleanup: RemoteCheckouts;
let asked: string[];
let answers: Record<string, (request: DiscardRequest) => DiscardAnswer | Promise<DiscardAnswer>>;
let merged: string[];
const checkoutOf = (discussion: string) => db.prepare("SELECT checkout FROM discussion_runners WHERE discussion=?").get(discussion)!.checkout;
const encode = (value: string) => Buffer.from(value).toString("base64");

beforeEach(() => {
  db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  // The tables of runners do without the rest of the workspace here.
  const from = migrations.indexOf(discussionRunnerMigration);
  for (const step of migrations.slice(from).filter((sql) => /remote_setup|discussion_runners|runner_machines|brainstorm_sync/.test(sql))) db.exec(step);
  launches = new DiscussionLaunches(db);
  asked = [];
  answers = {};
  merged = [];
  const nameOf = (session: string) => String(db.prepare("SELECT discussion FROM discussion_runners WHERE session=?").get(session)!.discussion);
  cleanup = new RemoteCheckouts({
    store: {
      launches,
      findDiscussion: (id: string) => ({ id, homeProjectId: "sample", closedAt: 1 }),
      cleanup: { due: () => () => true },
      implementations: { find: (discussionId: string) => ({ discussionId }), findByDiscussion: (discussionId: string) => ({ discussionId }) },
    } as unknown as Store,
    record: () => {},
    dropped: { isDue: () => false } as unknown as DroppedImplementations,
    isBusy: (id) => id.startsWith("busy"),
    runners: {
      retryMs: 20,
      prepare: () => { throw new Error("Not needed"); },
      resolve: () => ({
        discard: async (session: string, request: DiscardRequest) => {
          asked.push(nameOf(session));
          return (answers[nameOf(session)] ?? (() => true))(request);
        },
      }) as unknown as CommandRunner,
    },
    merged: {
      waiting: () => merged,
      retry: async (id) => {
        asked.push(id);
        merged = [];
        return true;
      },
    },
    bringHome: (_id, collect) => collect("/nowhere"),
  });
  db.exec("INSERT INTO runner_machines(id,name,host) VALUES('paris','Paris','paris'),('oslo','Oslo','oslo')");
});

afterEach(() => {
  cleanup.close();
  db.close();
});

test("a runner that is away is asked again, and keeps no other runner or disk waiting", async () => {
  let isAway = true;
  for (const name of ["first", "second"]) launches.bind(name, "paris");
  launches.saveStorage("paris", "/data/octave");
  launches.bind("second-disk", "paris");
  launches.bind("other-runner", "oslo");
  launches.bind("busy", "oslo");
  answers["first"] = () => {
    if (isAway) throw new Error("No connection");
    return true;
  };
  await cleanup.run();
  // Whether the first one was deleted, nobody knows.
  expect(asked.toSorted()).toEqual(["first", "other-runner", "second-disk"]);
  expect(["first", "second", "second-disk", "other-runner", "busy"].map(checkoutOf)).toEqual(["unsure", null, "removed", "removed", null]);
  isAway = false;
  await eventually(() => checkoutOf("second") === "removed", "the runner to be asked again");
  expect(checkoutOf("first")).toBe("removed");
  const count = asked.length;
  await cleanup.run();
  expect(asked).toHaveLength(count);
});

test("a merged worktree whose runner was away is asked for again", async () => {
  merged = ["merged"];
  launches.bindImplementation("merged", "paris", "/sample", "base");
  cleanup.tryLater();
  await eventually(() => asked.includes("merged"), "another try");
});

test.each<[DiscardAnswer, unknown]>([[false, null], ["process-inspection-denied", null], ["removal-running", "unsure"], ["removal-failed", "unsure"]])("an answer of %s leaves the checkout in the list", async (answer, state) => {
  launches.bind("talk", "paris");
  answers["talk"] = () => answer;
  await cleanup.run();
  expect(checkoutOf("talk")).toBe(state);
  expect(launches.checkouts()).toHaveLength(1);
});

test("nothing is deleted when the files of a cut-off turn cannot come here first", async () => {
  launches.bind("talk", "paris");
  const requests: DiscardRequest[] = [];
  answers["talk"] = (request) => {
    requests.push(request);
    return "changed";
  };
  await cleanup.run();
  expect(requests).toEqual([{ kind: "brainstorm", expected: {} }]);
  expect(checkoutOf("talk")).toBeNull();
});

test("a session keeps the folder that its runner had when it began", () => {
  launches.bind("before", "paris");
  launches.saveStorage("paris", "/data/octave");
  launches.bind("after", "paris");
  launches.saveStorage("paris", null);
  expect(launches.checkouts().map(({ discussionId, storage }) => [discussionId, storage])).toEqual([["before", null], ["after", "/data/octave"]]);
  expect(launches.machines()[0]).not.toHaveProperty("storage");
});

test("runners and sessions from before the setting stay in the folder of the runner", () => {
  const old = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  old.exec(discussionRunnerMigration);
  old.exec("INSERT INTO runner_machines VALUES('paris','Paris','paris',1); INSERT INTO discussion_runners VALUES('talk','paris','session');");
  old.exec(runnerStorageMigration);
  expect(new DiscussionLaunches(old).machines()).toEqual([{ id: "paris", name: "Paris", host: "paris", enabled: true }]);
  expect(old.prepare("SELECT storage, checkout FROM discussion_runners").get()).toEqual({ storage: null, checkout: null });
  old.close();
});

test("a missing disk ends a new turn, and waits when an earlier launch may be at work there", async () => {
  launches.bind("talk", "paris");
  const request = { discussionId: "talk", prompt: "Hello", selection: { backendId: "codex", modelId: null, thinkingId: null }, session: { id: "s", providerSessionId: null } } as unknown as AgentRun;
  const places: RunnerPlace[] = [];
  const runners: DiscussionRunners = {
    pollMs: 5,
    prepare: () => { throw new Error("Not reached"); },
    resolve(place) {
      places.push(place);
      throw new RunnerSetupError("The storage folder is not available");
    },
  };
  const begin = (isResumed: boolean) => {
    const received: AgentMessage[] = [];
    const contact: boolean[] = [];
    const turn = { ...request, connectionId: isResumed ? "resumed" : "fresh" };
    launches.stage(turn, () => ({ path: "/sample", revision: "base" }));
    const connection = launches.connect({ ...turn, ...(isResumed && { resume: { sequence: 0, restore() {} } }) } as AgentRun, runners, (message) => received.push(message), (isOnline) => contact.push(isOnline));
    return { received, contact, connection };
  };
  const fresh = begin(false);
  await eventually(() => fresh.received.length > 0, "the failure");
  expect(fresh.received).toMatchObject([{ type: "failed", code: "start-failed", isUnsent: true }]);
  expect(places[0]).toMatchObject({ runner: "paris", storage: null });
  const resumed = begin(true);
  await eventually(() => resumed.contact.length > 0, "the first try");
  await delay(30);
  expect(resumed.received).toEqual([]);
  expect(resumed.contact).toEqual([false]);
  resumed.connection?.close();
});

test("a checkout that is made again counts as new until its first turn has started", async () => {
  launches.bind("talk", "paris");
  const { session } = launches.checkouts()[0]!;
  db.prepare("INSERT INTO brainstorm_sync VALUES(?,?)").run(session, JSON.stringify({ "brief/brief.md": encode("Goal") }));
  launches.beginRemoval(session);
  expect(launches.sharedFiles(session)).not.toEqual({});
  launches.endRemoval(session, true);
  expect(launches.sharedFiles(session)).toEqual({});
  expect(launches.checkouts()).toEqual([]);
  // A late answer changes nothing after a run has started.
  db.exec("UPDATE discussion_runners SET checkout=NULL");
  launches.endRemoval(session, true);
  expect(launches.checkouts()).toHaveLength(1);
});

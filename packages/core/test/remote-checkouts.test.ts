import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { attachment, type Attachment } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentRun } from "../src/agent.ts";
import type { DroppedImplementations } from "../src/cleanup/dropped-implementations.ts";
import { RemoteCheckouts } from "../src/cleanup/remote-checkouts.ts";
import { migrations } from "../src/migrations.ts";
import { RunnerSetupError, RunnerStorageError, type AttachmentPart, type CommandRunner, type DiscardAnswer, type DiscardRequest, type RunnerPlace } from "../src/runners/command.ts";
import { DiscussionLaunches, discussionRunnerMigration, runnerStorageMigration, type DiscussionRunners } from "../src/runners/discussions.ts";
import type { SteerableMessage } from "../src/steering.ts";
import type { Store } from "../src/store.ts";
import { eventually } from "./completion/fixture.ts";
import { RemoteProgram } from "./support/remote-program.ts";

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
  for (const step of migrations.slice(from).filter((sql) => /remote_setup|discussion_runners|discussion_launches|runner_machines|brainstorm_sync/.test(sql))) db.exec(step);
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
    const received: SteerableMessage[] = [];
    const contact: boolean[] = [];
    const turn = { ...request, connectionId: isResumed ? "resumed" : "fresh" };
    launches.stage(turn, () => ({ path: "/sample", revision: "base" }));
    const connection = launches.connect({ ...turn, ...(isResumed && { resume: { sequence: 0, restore() {} } }) } as AgentRun, runners, (message) => received.push(message), (isOnline) => contact.push(isOnline), () => {});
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

/** A runner that keeps files in memory, and an agent that is done at once. */
function attachmentRunner(files: Map<string, Buffer>) {
  const kept = new Map<string, Buffer>();
  const log: string[] = [];
  const program = new RemoteProgram();
  program.onStart = () => {
    log.push("started");
    program.finish();
    return "started";
  };
  const answers = { attach: undefined as ((part: AttachmentPart) => void) | undefined, prepare: () => {} };
  const runners: DiscussionRunners = {
    pollMs: 5,
    prepare: async () => {
      answers.prepare();
    },
    readAttachment: async ({ id }) => {
      const bytes = files.get(id);
      if (!bytes) throw new Error("Gone");
      return bytes;
    },
    resolve: () => Object.assign(program, {
      attach: async (_session: string, part: AttachmentPart) => {
        answers.attach?.(part);
        const before = kept.get(part.attachment) ?? Buffer.alloc(0);
        if (part.bytes !== undefined && part.offset === before.length) kept.set(part.attachment, Buffer.concat([before, Buffer.from(part.bytes, "base64")]));
        const received = kept.get(part.attachment)?.length ?? 0;
        log.push(`${part.name} ${received}`);
        return { received, complete: received === part.size };
      },
    }) as unknown as CommandRunner,
  };
  const send = (attachments: Attachment[], how: { isResumed?: boolean } = {}) => {
    const received: SteerableMessage[] = [];
    const contact: boolean[] = [];
    const turn = { connectionId: `turn-${log.length}-${Math.random()}`, discussionId: "talk", prompt: "Look", attachments, selection: { backendId: "codex", modelId: null, thinkingId: null }, session: { id: "s", providerSessionId: null } } as unknown as AgentRun;
    launches.stage(turn, () => ({ path: "/sample", revision: "base" }));
    const connection = launches.connect({ ...turn, ...(how.isResumed && { resume: { sequence: 0, restore() {} } }) } as AgentRun, runners, (message) => received.push(message), (isOnline) => contact.push(isOnline), () => {})!;
    return { received, contact, connection };
  };
  return { answers, kept, log, send };
}

const firstId = "00000000-0000-4000-8000-000000000001";
const secondId = "00000000-0000-4000-8000-000000000002";
const small = attachment(firstId, "small.txt");
const large = attachment(secondId, "large.bin");

test("the files of a message are complete on the runner before its agent starts", async () => {
  launches.bind("talk", "paris");
  const files = new Map([[firstId, Buffer.alloc(0)], [secondId, Buffer.alloc(9 * 1024 * 1024, "ab")]]);
  const { kept, log, send } = attachmentRunner(files);
  const { received } = send([small, large]);
  await eventually(() => received.length > 0, "the reply");
  expect(received).toEqual([{ type: "completed", sequence: 1 }]);
  expect(log.at(-1)).toBe("started");
  expect(kept.get(secondId)!.equals(files.get(secondId)!)).toBe(true);
});

test("a connection that is lost in the middle of a file is no failure, and the rest follows", async () => {
  launches.bind("talk", "paris");
  const files = new Map([[secondId, Buffer.alloc(9 * 1024 * 1024, "ab")]]);
  const { answers, kept, log, send } = attachmentRunner(files);
  let failures = 2;
  answers.attach = ({ offset }) => {
    if (offset && failures-- > 0) throw new Error("SSH disconnected");
  };
  const { received, contact } = send([large], { isResumed: true });
  await eventually(() => received.length > 0, "the reply");
  expect(received).toEqual([{ type: "completed", sequence: 1 }]);
  expect(contact).toContain(false);
  expect(contact.at(-1)).toBe(true);
  expect(log.filter((line) => line === "started")).toHaveLength(1);
  expect(kept.get(secondId)!.equals(files.get(secondId)!)).toBe(true);
});

test("a file that is gone, or has no room, ends the turn unsent and by its name", async () => {
  launches.bind("talk", "paris");
  const { answers, log, send } = attachmentRunner(new Map([[firstId, Buffer.from("here")]]));
  const failure = async (attachments: Attachment[]) => {
    const { received } = send(attachments);
    await eventually(() => received.length > 0, "the failure");
    return received;
  };
  expect(await failure([small, large])).toEqual([{ type: "failed", code: "attachment-undelivered", undelivered: { name: "large.bin", reason: "missing" }, isUnsent: true, sequence: 1 }]);
  answers.prepare = () => { throw new RunnerStorageError("Full"); };
  expect(await failure([small])).toMatchObject([{ code: "attachment-undelivered", undelivered: { name: "small.txt", reason: "refused" } }]);
  // Without a file, it is a problem of the runner alone.
  expect(await failure([])).toMatchObject([{ code: "start-failed" }]);
  expect(log).not.toContain("started");
});

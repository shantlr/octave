import { beforeEach, expect, test, vi } from "vitest";
import { Cleanup } from "../src/cleanup/cleanup.ts";
import { Locks } from "../src/worktrees/records.ts";
import { Worktrees, type ImplementationKey } from "../src/worktrees/index.ts";
import { diagnostics, idOf, prepared, start, until, type Crew, type Octave as Whole } from "./support/implementations.ts";
import { Runners } from "./support/runners.ts";

type Octave = Pick<Whole, "core" | "workspace">;

const crewOf = (runners: Runners, more?: Parameters<Runners["connector"]>[0]) => runners.connector(more) as unknown as Crew;
const settled = () => new Promise((resolve) => setTimeout(resolve, 50));
const statusOf = (octave: Octave, discussionId: string) => octave.workspace().runs.findLast((run) => run.discussionId === discussionId)?.status;

const held = new Set<() => void>();
const { tryAcquire } = Locks.prototype;
beforeEach(() => {
  vi.spyOn(Locks.prototype, "tryAcquire").mockImplementation(function (this: Locks, name) {
    const release = tryAcquire.call(this, name);
    if (!release) return undefined;
    const once = () => {
      if (held.delete(once)) release();
    };
    held.add(once);
    return once;
  });
});

/** As its process ends: its locks are free, and its records still name a writer. */
const end = async ({ core }: Octave) => {
  core.close();
  await core.settle(300);
  for (const release of held) release();
};

/** Several implementations, each with an agent that is done with its first message. */
async function withWork(runners: Runners, count: number) {
  const first = await prepared({ crew: crewOf(runners) });
  const ids: string[] = [];
  for (let index = 1; index <= count; index += 1) {
    const id = idOf(first.launch(first.request({ launchId: `launch-${index}`, source: { type: "goal", goal: `Work ${index}`, discussionId: null } })));
    ids.push(id);
    await until(() => expect(runners.startedIn(id)).toBe(1));
  }
  return { first, ids };
}

async function finishAll(runners: Runners, octave: Octave, ids: string[]) {
  for (const id of ids) {
    runners.of(id).finish();
    await until(() => expect(statusOf(octave, id)).toBe("completed"));
  }
}


/** Holds back every look at one checkout until the test lets it go. */
function delayLooks(implementationId: string) {
  const { promise, resolve } = Promise.withResolvers<void>();
  const { recoverOne } = Worktrees.prototype;
  const looks: string[] = [];
  vi.spyOn(Worktrees.prototype, "recoverOne").mockImplementation(async function (this: Worktrees, key: ImplementationKey) {
    looks.push(key.implementationId);
    if (key.implementationId === implementationId) await promise;
    return recoverOne.call(this, key);
  });
  return { looks, release: resolve };
}

test("a checkout that cannot be looked at yet holds up only its own agent", async () => {
  const runners = new Runners();
  const { first, ids } = await withWork(runners, 6);
  await finishAll(runners, first.octave, ids);
  const [slow, ...others] = ids as [string, ...string[]];
  const work = first.found(slow);
  await end(first.octave);

  const { release } = delayLooks(work.id);
  const again = start(crewOf(runners));
  for (const id of others) expect(again.submit(id, `more-${id}`, "Go on")).toMatchObject({ status: "accepted" });
  expect(again.submit(diagnostics, "plain", "Hello")).toMatchObject({ status: "accepted" });
  await until(() => expect([...others.map((id) => runners.startedIn(id)), runners.startedIn(diagnostics)]).toEqual([2, 2, 2, 2, 2, 1]));

  // The message is saved, and nobody gets into the checkout with it.
  const write = vi.spyOn(Worktrees.prototype, "openWriter");
  expect(again.submit(slow, "patient", "Go on")).toMatchObject({ status: "accepted" });
  await settled();
  expect(runners.startedIn(slow)).toBe(1);
  expect(write).not.toHaveBeenCalled();
  release();
  await until(() => expect(runners.startedIn(slow)).toBe(2));
});

test("more slow checkouts than places give way to the others", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { Slots } = await import("../src/slots.ts");
    const slots = new Slots(2, 5000);
    const done: string[] = [];
    const never = () => new Promise<void>(() => {});
    void slots.run(never);
    void slots.run(never);
    for (const name of ["a", "b", "c"]) void slots.run(async () => void done.push(name));
    await vi.advanceTimersByTimeAsync(4999);
    expect(done).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toEqual(["a", "b", "c"]);
  } finally {
    vi.useRealTimers();
  }
});

test("an agent at work is known before any checkout is looked at, and its checkout gets no other one", async () => {
  const runners = new Runners();
  const { first, ids } = await withWork(runners, 2);
  const [busy, idle] = ids as [string, string];
  await finishAll(runners, first.octave, [idle]);
  const works = [first.found(busy).id, first.found(idle).id];
  await end(first.octave);

  const order: string[] = [];
  const connect = runners.connector().connectSteerable!;
  const { recoverOne } = Worktrees.prototype;
  vi.spyOn(Worktrees.prototype, "recoverOne").mockImplementation(async function (this: Worktrees, key: ImplementationKey) {
    order.push(`look ${works.indexOf(key.implementationId)}`);
    return recoverOne.call(this, key);
  });
  const again = start(crewOf(runners, { connectSteerable: (run, receive) => {
    order.push("reconnected");
    return connect(run, receive);
  } }));
  await settled();
  // Whoever is in there says when it can be looked at.
  expect(order).toEqual(["reconnected", "look 1"]);
  expect(again.submit(busy, "second", "Me too")).toMatchObject({ status: "rejected", reason: "run-active" });
  expect(await again.core.resolveImplementationWorkspace(busy)).toMatchObject({ status: "ready" });
  expect(again.found(busy).issue).toBeNull();

  runners.of(busy).finish();
  await until(() => expect(statusOf(again, busy)).toBe("completed"));
  expect(again.submit(busy, "third", "Go on")).toMatchObject({ status: "accepted" });
  await until(() => expect(runners.startedIn(busy)).toBe(2));
});

test("a checkout whose agent could not be reconnected stays taken until the agent is gone", async () => {
  const runners = new Runners();
  const { first, ids } = await withWork(runners, 2);
  const [lost, healthy] = ids as [string, string];
  const { id } = first.found(lost);
  await end(first.octave);
  runners.refused.set(runners.of(lost).run.connectionId!, new Error("broken"));

  const write = vi.spyOn(Worktrees.prototype, "openWriter");
  const recover = vi.spyOn(Worktrees.prototype, "recover");
  const again = start(crewOf(runners));
  const runId = again.workspace().runs.find((run) => run.discussionId === lost)!.id;
  expect(again.handle({ type: "message.steer", discussionId: lost, runId, submissionId: "follow-up", text: "And then this", draft: { text: "And then this", commentIds: [] } })).toMatchObject({ status: "accepted", isQueued: true });
  await settled();
  expect(again.workspace().steers).toMatchObject([{ id: "follow-up", status: "queued" }]);
  expect(again.workspace().steers[0]!.hold).toBeUndefined();
  expect(write).not.toHaveBeenCalled();
  expect(recover.mock.calls.filter(([key]) => key.implementationId === id)).toEqual([]);
  expect(statusOf(again, healthy)).toBe("streaming");
  runners.of(healthy).finish();
  await until(() => expect(statusOf(again, healthy)).toBe("completed"));

  runners.refused.clear();
  runners.of(lost).finish();
  await until(() => expect(runners.startedIn(lost)).toBe(2));
  expect(runners.of(lost).run.prompt).toContain("And then this");
  expect(again.found(lost).issue).toBeNull();
});

test("each kind of discussion gets the tools of its stored state, also after a restart", async () => {
  const runners = new Runners();
  const { first, ids } = await withWork(runners, 1);
  const [implementation] = ids as [string];
  first.submit(diagnostics, "plain", "Hello");
  const experiment = idOf(first.launch(first.request({ launchId: "experiment", source: { type: "goal", experiment: true, goal: "Try it", discussionId: diagnostics } })));
  await until(() => expect(runners.startedIn(experiment)).toBe(1));
  const toolsOf = (id: string) => (runners.of(id).run.historyTools ?? []).map(({ name }) => name).toSorted();
  const others = () => [diagnostics, experiment, implementation].map((id) => [runners.of(id).run.coordinationTool?.name, toolsOf(id).includes("draft_squash_message")]);
  const before = [toolsOf(diagnostics), toolsOf(experiment), toolsOf(implementation)];
  expect(others()).toEqual([[undefined, false], ["implementation_peers", false], ["implementation_peers", true]]);
  await end(first.octave);

  for (const id of [diagnostics, experiment, implementation]) Object.assign(runners.of(id).run, { historyTools: undefined, coordinationTool: undefined });
  start(crewOf(runners));
  expect(runners.all.map(({ connections }) => connections)).toEqual([2, 2, 2]);
  expect(others()).toEqual([[undefined, false], ["implementation_peers", false], ["implementation_peers", true]]);
  expect([toolsOf(diagnostics), toolsOf(experiment), toolsOf(implementation)]).toEqual(before);
});

test("a cleanup that never ends holds up nobody", async () => {
  const run = vi.spyOn(Cleanup.prototype, "run").mockReturnValue(new Promise(() => {}));
  const runners = new Runners();
  const { first } = await withWork(runners, 1);
  void run;
  expect(first.submit(diagnostics, "plain", "Hello")).toMatchObject({ status: "accepted" });
  await until(() => expect(runners.startedIn(diagnostics)).toBe(1));
});

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { sampleCatalog } from "../src/sample-catalog.ts";
import { ImplementationStore } from "../src/implementations/store.ts";
import { Records } from "../src/worktrees/records.ts";
import { Crew, diagnostics, folder, idOf, prepared, reaches, start, until } from "./support/implementations.ts";

test("after a crash nothing is sent or set up again by itself", async () => {
  const crew = new Crew();
  const { octave, request } = await prepared({ crew });
  const count = join(folder, "count");
  const id = idOf(octave.launch(request({ setupCommand: `echo run >> '${count}'; sleep 100` })));
  await until(() => expect(existsSync(count)).toBe(true));
  expect(octave.found(id).setup.state).toBe("running");
  octave.core.close();
  await octave.core.settle(5000);

  const again = start(crew);
  expect(again.found(id)).toMatchObject({ status: "setup-uncertain", setup: { state: "uncertain" } });
  await again.core.settle(1000).catch(() => {});
  expect(readFileSync(count, "utf8")).toBe("run\n");
  expect(crew.workers).toEqual([]);
}, 30_000);

test("a launch that was cut off before the agent goes on only when the person says so", async () => {
  const crew = new Crew();
  const { octave, request } = await prepared({ crew });
  const id = idOf(octave.launch(request()));
  octave.core.close();
  await octave.core.settle(5000);
  expect(crew.workers).toEqual([]);

  const again = start(crew);
  expect(again.found(id).status).toBe("interrupted");
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(crew.workers).toEqual([]);
  expect(again.handle({ type: "implementation.decide", implementationId: again.found(id).id, choice: "continue" })).toEqual({ status: "accepted" });
  await reaches(again, id, "started");
  await until(() => expect(crew.workers).toHaveLength(1));
  again.core.close();
  await again.core.settle(5000);

  // Now it had started, so its run was cut off, and its scope was sent once.
  const third = start(crew);
  expect(third.found(id).status).toBe("started");
  expect(third.workspace().runs.filter((run) => run.discussionId === id)).toMatchObject([{ status: "interrupted" }]);
  expect(third.launch(request())).toEqual({ status: "accepted", discussionId: id, duplicate: true });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(crew.workers).toHaveLength(1);
  // The checkout is free for the next message.
  third.submit(id, "s2", "Go on");
  await until(() => expect(crew.workers).toHaveLength(2));
  expect(crew.workers[1]!.folder).toBe(crew.workers[0]!.folder);
}, 30_000);

test("what was launched cannot be changed, and the discussion stays open while it is prepared", async () => {
  const { octave, request } = await prepared();
  const id = idOf(octave.launch(request({ source: { type: "goal", goal: "Fix the price", discussionId: diagnostics }, setupCommand: "sleep 0.5" })));
  expect(octave.handle({ type: "discussion.close", discussionId: diagnostics, childIds: [id] })).toEqual({ status: "rejected", reason: "run-active" });
  expect(octave.workspace().discussions.find(d => d.id === diagnostics)?.closedAt).toBeNull();
  expect(octave.handle({ type: "discussion.close", discussionId: id })).toEqual({ status: "rejected", reason: "run-active" });
  await reaches(octave, id, "started");
  octave.core.close();
  await octave.core.settle(3000);
  const database = new DatabaseSync(join(folder, "octave.db"));
  expect(() => database.exec(`UPDATE implementations SET scope = '{}'`)).toThrow("What was launched never changes");
  database.close();
});

test("a checkout that is made again gets its setup again before any agent, and the launch message stays the only one", async () => {
  const { octave, request, crew } = await prepared();
  const count = join(folder, "count");
  const id = idOf(octave.launch(request({ setupCommand: `echo run >> '${count}'; echo x > installed.txt; test ! -e '${folder}/broken'` })));
  await until(() => expect(crew.workers).toHaveLength(1));
  const { folder: checkout } = crew.workers[0]!;
  crew.workers[0]!.reply();
  await until(() => expect(octave.records.filter(({ name }) => name === "workspace.released")).toHaveLength(2));
  rmSync(checkout, { recursive: true });
  await octave.core.resolveImplementationWorkspace(id);
  const { id: implementationId, issue } = octave.found(id);
  expect(issue?.code).toBe("checkout-missing");
  writeFileSync(join(folder, "broken"), "");
  octave.handle({ type: "implementation.decide", implementationId, choice: "recreate" });
  await reaches(octave, id, "setup-failed");
  expect(octave.submit(id, "s2", "Go on")).toEqual({ status: "rejected", reason: "workspace-unavailable" });
  rmSync(join(folder, "broken"));
  octave.handle({ type: "implementation.decide", implementationId, choice: "retry-setup" });
  await reaches(octave, id, "started");
  expect(readFileSync(count, "utf8")).toBe("run\nrun\nrun\n");
  expect(existsSync(join(checkout, "installed.txt"))).toBe(true);
  expect(octave.workspace().runs.filter((run) => run.discussionId === id)).toHaveLength(1);
  expect(crew.workers).toHaveLength(1);
});

test("what cannot be saved for a moment ends neither Octave nor the work", async () => {
  const { octave, request, crew } = await prepared();
  const update = ImplementationStore.prototype.update;
  let failures = 0;
  // As on a full disk: every output, and the first word about the end.
  vi.spyOn(ImplementationStore.prototype, "update").mockImplementation(function (this: ImplementationStore, id, changes) {
    const isOutput = Object.keys(changes).join() === "setupOutput";
    if (isOutput || (changes.setupState === "done" && failures === 0) || (changes.status === "blocked" && failures === 1)) {
      if (!isOutput) failures += 1;
      throw new Error("database or disk is full");
    }
    update.call(this, id, changes);
  });
  const id = idOf(octave.launch(request({ setupCommand: "echo on; sleep 1" })));
  await reaches(octave, id, "blocked");
  expect(failures).toBe(2);
  octave.handle({ type: "implementation.decide", implementationId: octave.found(id).id, choice: "continue" });
  // Nobody knows for sure any more, so the person decides.
  await reaches(octave, id, "setup-uncertain");
  octave.handle({ type: "implementation.decide", implementationId: octave.found(id).id, choice: "skip-setup" });
  await until(() => expect(crew.workers).toHaveLength(1));

  let refused = 0;
  const save = Records.prototype.update;
  vi.spyOn(Records.prototype, "update").mockImplementation(function (this: Records, record, changes) {
    if (changes.writer === null && refused < 1) {
      refused += 1;
      throw new Error("database or disk is full");
    }
    return save.call(this, record, changes);
  });
  crew.workers[0]!.reply();
  expect(octave.submit(id, "s2", "Go on")).toMatchObject({ status: "accepted" });
  await until(() => expect(crew.workers).toHaveLength(2));
  expect(refused).toBe(1);
}, 30_000);

test("an agent that answers after the end changes nothing", async () => {
  const crew = new Crew();
  let announce = (_catalog: typeof sampleCatalog) => {};
  crew.onCatalogChange = (listener?: typeof announce) => void (listener && (announce = listener));
  const { core } = start(crew);
  core.close();
  expect(() => announce(sampleCatalog)).not.toThrow();
});

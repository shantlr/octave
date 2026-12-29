import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { git } from "./support/repository.ts";
import { Crew, diagnostics, folder, idOf, otherSelection, prepared, reaches, until } from "./support/implementations.ts";

test("a setup command runs once before the agent, and a failed one waits for the person", async () => {
  const { octave, request, crew } = await prepared();
  const count = join(folder, "count");
  const id = idOf(octave.launch(request({ setupCommand: `echo run >> '${count}'; echo installing; test -f '${folder}/ok'` })));
  const { id: implementationId } = octave.found(id);
  const decide = (choice: "retry-setup" | "skip-setup" | "continue") => octave.handle({ type: "implementation.decide", implementationId, choice });
  await reaches(octave, id, "setup-failed");
  expect(octave.found(id).setup).toEqual({ state: "failed", exitCode: 1, output: expect.stringContaining("installing") });
  expect(crew.workers).toEqual([]);
  expect(decide("continue")).toEqual({ status: "rejected", reason: "not-applicable" });
  expect(octave.submit(id, "s1", "Go")).toEqual({ status: "rejected", reason: "workspace-unavailable" });

  // Two clicks are one more run.
  expect(decide("retry-setup")).toEqual({ status: "accepted" });
  expect(decide("retry-setup")).toEqual({ status: "rejected", reason: "not-applicable" });
  await until(() => expect(readFileSync(count, "utf8")).toBe("run\nrun\n"));
  await reaches(octave, id, "setup-failed");
  writeFileSync(join(folder, "ok"), "");
  decide("retry-setup");
  await reaches(octave, id, "started");
  expect(octave.found(id).setup.state).toBe("done");
  expect(readFileSync(count, "utf8")).toBe("run\nrun\nrun\n");
  await until(() => expect(crew.workers).toHaveLength(1));
  // The next launch in this repository starts with the same command.
  expect((await octave.look(octave.found(id).repositoryId)).setupCommand).toContain("installing");
});

test("a setup can be stopped and skipped, and its programs end before the agent starts", async ({ onTestFinished }) => {
  // This fixture reads $! to track the background process, which requires a POSIX shell.
  vi.stubEnv("SHELL", "/bin/sh");
  onTestFinished(() => { vi.unstubAllEnvs(); });
  const { octave, request, crew } = await prepared();
  const pids = join(folder, "pids");
  const id = idOf(octave.launch(request({ setupCommand: `sleep 100 & echo $! >> '${pids}'; perl -e 'use POSIX; if (!fork) { POSIX::setsid(); exec "sleep", "101" } sleep 3'; echo setup-ready; sleep 100` })));
  const { id: implementationId } = octave.found(id);
  await until(() => expect(octave.found(id).setup.output.split("\n")).toContain("setup-ready"));
  const pid = Number(readFileSync(pids, "utf8"));
  octave.handle({ type: "implementation.decide", implementationId, choice: "stop-setup" });
  await reaches(octave, id, "setup-failed");
  expect(() => process.kill(pid, 0)).toThrow();
  octave.handle({ type: "implementation.decide", implementationId, choice: "skip-setup" });
  await reaches(octave, id, "started");
  expect(octave.found(id).setup.state).toBe("skipped");
  await until(() => expect(crew.workers).toHaveLength(1));
});

test("another agent takes over only after the last one has ended, and gets the scope again", async () => {
  const crew = new Crew();
  crew.program = "sleep 100";
  const { octave, request } = await prepared({ crew });
  const id = idOf(octave.launch(request()));
  await until(() => expect(crew.workers).toHaveLength(1));
  const [first] = crew.workers;
  first!.reply("I changed the price.");
  expect(octave.submit(id, "s2", "Now the test", otherSelection)).toMatchObject({ status: "accepted" });
  await until(() => expect(crew.workers).toHaveLength(2));
  expect(() => process.kill(first!.child!.pid!, 0)).toThrow();
  const { run } = crew.workers[1]!;
  expect(run.workspace).toEqual(first!.run.workspace);
  expect(run.prompt).toContain("<scope>\nFix the price\n</scope>");
  expect(run.prompt).toContain("I changed the price.");
  expect(run.prompt.endsWith("Now the test")).toBe(true);
  crew.workers[1]!.reply();
  // The same agent goes on in its own session, which knows the scope.
  octave.submit(id, "s3", "And the docs", otherSelection);
  await until(() => expect(crew.workers).toHaveLength(3));
  expect(crew.workers[2]!.run.prompt).toBe("And the docs");
});

test("messages and a stop also count while the checkout is still being looked at", async () => {
  const { octave, request, crew } = await prepared();
  const id = idOf(octave.launch(request()));
  await until(() => expect(crew.workers).toHaveLength(1));
  crew.workers[0]!.reply();
  const second = octave.submit(id, "s2", "Go on");
  if (second.status !== "accepted") throw new Error();
  expect(octave.handle({ type: "message.steer", discussionId: id, runId: second.runId, submissionId: "s3", text: "One more", draft: { text: "", commentIds: [] } })).toMatchObject({ status: "accepted" });
  await until(() => expect(crew.workers[1]?.steers).toEqual(["One more"]));
  crew.workers[1]!.reply();

  const third = octave.submit(id, "s4", "Never mind");
  if (third.status !== "accepted") throw new Error();
  octave.handle({ type: "message.steer", discussionId: id, runId: third.runId, submissionId: "s5", text: "Lost?", draft: { text: "", commentIds: [] } });
  octave.handle({ type: "run.cancel", runId: third.runId });
  expect(octave.workspace().runs.find((run) => run.id === third.runId)!.status).toBe("cancelled");
  expect(octave.workspace().steers).toMatchObject([{ id: "s5", status: "returned" }]);
  // The checkout is free again, and no agent was started.
  octave.submit(id, "s6", "Go");
  await until(() => expect(crew.workers).toHaveLength(3));
});

test("a missing checkout refuses, and only comes back when the person wants it", async () => {
  const { octave, request, crew } = await prepared();
  const id = idOf(octave.launch(request()));
  const { id: implementationId } = octave.found(id);
  await until(() => expect(crew.workers).toHaveLength(1));
  const [worker] = crew.workers;
  worker!.reply();
  const aside = `${worker!.folder}-aside`;
  await until(() => expect(octave.records.some(({ name }) => name === "workspace.released")).toBe(true));
  renameSync(worker!.folder, aside);

  const sent = octave.submit(id, "s2", "Go on");
  if (sent.status !== "accepted") throw new Error();
  await until(() => expect(octave.workspace().runs.at(-1)).toMatchObject({ status: "failed", failure: "workspace-unavailable" }));
  expect(crew.workers).toHaveLength(1);
  expect(octave.found(id).issue).toMatchObject({ code: "checkout-missing" });
  expect(existsSync(worker!.folder)).toBe(false);
  expect(await octave.core.resolveImplementationWorkspace(id)).toMatchObject({ status: "unavailable", reason: "blocked", code: "checkout-missing" });
  expect(await octave.files(id)).toEqual({ status: "rejected", reason: "workspace-unavailable" });
  expect(octave.submit(id, "s3", "Go on")).toEqual({ status: "rejected", reason: "workspace-unavailable" });

  const decide = (choice: "continue" | "recreate") => octave.handle({ type: "implementation.decide", implementationId, choice });
  // Put back by the person, with everything in it.
  renameSync(aside, worker!.folder);
  decide("continue");
  await until(() => expect(octave.found(id).issue).toBeNull());
  rmSync(worker!.folder, { recursive: true });
  expect(await octave.files(id)).toEqual({ status: "rejected", reason: "workspace-unavailable" });
  decide("recreate");
  await until(() => expect(octave.found(id).issue).toBeNull());
  expect(readFileSync(join(worker!.folder, "price.txt"), "utf8")).toBe("10\n");
});

test("resolves a checkout from the records of the core, and says why there is none", async () => {
  const { octave, request, crew } = await prepared();
  expect(await octave.core.resolveImplementationWorkspace(diagnostics)).toEqual({ status: "unavailable", reason: "not-an-implementation" });
  const id = idOf(octave.launch(request()));
  expect(await octave.core.resolveImplementationWorkspace(id)).toEqual({ status: "unavailable", reason: "not-prepared" });
  await until(() => expect(crew.workers).toHaveLength(1));
  // Also while the agent works.
  expect(await octave.core.resolveImplementationWorkspace(id)).toMatchObject({ status: "ready", implementationId: octave.found(id).id, binding: { path: crew.workers[0]!.folder, base: request().base, baseRef: "refs/heads/main" } });
});

test("a program that the agent left behind keeps the checkout until it is gone", async () => {
  const crew = new Crew();
  // It leaves the group of the agent, as a server in the background can.
  crew.program = `perl -e 'use POSIX; if (!fork) { POSIX::setsid(); exec "sleep", "102" } sleep 100'`;
  const { octave, request } = await prepared({ crew });
  const id = idOf(octave.launch(request()));
  await until(() => expect(crew.workers).toHaveLength(1));
  // Long enough to be seen at work.
  await new Promise((resolve) => setTimeout(resolve, 2500));
  crew.workers[0]!.reply();
  await until(() => expect(octave.found(id).issue?.code).toBe("processes-left"));
  const sample = () => octave.core.readImplementation({ type: "implementation.processes", implementationId: octave.found(id).id });
  expect(await sample()).toEqual(expect.arrayContaining([expect.objectContaining({ name: "sleep", cpu: expect.any(Number), rssKiB: expect.any(Number), seconds: expect.any(Number), folder: expect.any(String) })]));
  expect(octave.submit(id, "s2", "Go on")).toEqual({ status: "rejected", reason: "workspace-unavailable" });
  octave.handle({ type: "implementation.decide", implementationId: octave.found(id).id, choice: "end-processes" });
  await until(() => expect(octave.found(id).issue).toBeNull());
  crew.program = undefined;
  expect(octave.submit(id, "s3", "Go on")).toMatchObject({ status: "accepted" });
  await until(() => expect(crew.workers).toHaveLength(2));
}, 30_000);

test("compares with the commit it started from: commits, staged, unstaged and new files", async () => {
  const { octave, request, crew } = await prepared();
  const id = idOf(octave.launch(request()));
  await until(() => expect(crew.workers).toHaveLength(1));
  const { folder: checkout } = crew.workers[0]!;
  writeFileSync(join(checkout, "price.txt"), "9\n");
  git(checkout, "commit", "--quiet", "--all", "--message", "Lower the price");
  const { changes } = await octave.files(id);
  expect(git(checkout, "status", "--porcelain")).toBe("");
  expect(changes).toMatchObject({ head: git(checkout, "rev-parse", "HEAD").trim(), base: { name: "main", commit: request().base }, branch: octave.found(id).branch, files: [{ path: "price.txt", status: "changed" }] });
  expect(changes.head).not.toBe(changes.base.commit);

  writeFileSync(join(checkout, "price.txt"), "8\n");
  writeFileSync(join(checkout, "src/keep.txt"), "staged\n");
  git(checkout, "add", "src/keep.txt");
  writeFileSync(join(checkout, "new.txt"), "new\n");
  expect((await octave.files(id)).changes.files.map(({ path, status }) => [path, status])).toEqual([["new.txt", "new"], ["price.txt", "changed"], ["src/keep.txt", "changed"]]);
  const { repositoryId } = octave.found(id);
  const file = await octave.core.review.read({ type: "review.file", discussionId: id, repositoryId, path: "price.txt" });
  // Committed and then edited is not the same as partly staged.
  expect(file).toMatchObject({ status: "loaded", file: { head: changes.head, base: changes.base.commit, original: { text: "10\n" }, current: { text: "8\n" }, notices: [] } });

  // A comment on the original belongs to the start, so another commit does not make it old.
  const version = git(checkout, "rev-parse", `${changes.base.commit}:price.txt`).trim();
  const saved = octave.handle({ type: "code-comment.save", comment: { id: "c1", discussionId: id, repositoryId, repositoryName: "app", path: "price.txt", side: "original", start: 1, end: 1, excerpt: "10", revision: { head: changes.head, base: changes.base.commit, version }, text: "Why 10?", isAdded: true } });
  expect(saved).toEqual({ status: "accepted" });
  git(checkout, "commit", "--quiet", "--all", "--message", "Lower it again");
  expect(await octave.core.review.read({ type: "review.check", discussionId: id })).toEqual({ c1: "current" });
  expect(octave.workspace().codeComments).toMatchObject([{ discussionId: id, revision: { base: changes.base.commit } }]);
});

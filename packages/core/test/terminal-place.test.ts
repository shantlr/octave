import { renameSync } from "node:fs";
import { expect, test } from "vitest";
import { Crew, diagnostics, idOf, prepared, until } from "./support/implementations.ts";

const ask = (octave: Awaited<ReturnType<typeof prepared>>["octave"], discussionId: string, repositoryId: string) => octave.core.terminalPlace({ type: "terminal.place", discussionId, repositoryId });

test("a discussion works in the person's folder, and an implementation in its checkout, also beside an agent", async () => {
  const { octave, request, crew } = await prepared({ crew: new Crew() });
  const { repositoryId } = request();
  const own = await ask(octave, diagnostics, repositoryId);
  expect(own).toMatchObject({ status: "ready", checkout: null, repository: { path: expect.any(String) } });

  const id = idOf(octave.launch(request()));
  expect(await ask(octave, id, repositoryId)).toMatchObject({ status: "unavailable", code: "not-prepared", repository: { path: expect.any(String) } });
  await until(() => expect(crew.workers).toHaveLength(1));
  const place = await ask(octave, id, repositoryId);
  expect(place).toMatchObject({ status: "ready", checkout: { path: crew.workers[0]!.folder, branch: octave.found(id).branch } });
  if (own.status !== "ready" || place.status !== "ready") throw new Error();
  // So both have the same saved commands.
  expect(place.repository).toEqual(own.repository);
  expect(place.checkout!.path).not.toBe(own.repository.path);

  renameSync(crew.workers[0]!.folder, `${crew.workers[0]!.folder}-aside`);
  expect(await ask(octave, id, repositoryId)).toMatchObject({ status: "unavailable", code: "checkout-missing" });
});

test("a repository of another project and a closed discussion get no terminal", async () => {
  const { octave, request } = await prepared();
  const { repositoryId } = request();
  expect(await ask(octave, "unknown", repositoryId)).toMatchObject({ status: "unavailable", code: "unknown-discussion" });
  expect(await ask(octave, diagnostics, "other")).toMatchObject({ status: "unavailable", code: "unknown-repository" });
  expect(octave.handle({ type: "discussion.close", discussionId: diagnostics })).toMatchObject({ status: "accepted" });
  expect(await ask(octave, diagnostics, repositoryId)).toMatchObject({ status: "unavailable", code: "closed" });
});

test("the folder of a repository is known without a discussion, and only in its own project", async () => {
  const { octave, request } = await prepared();
  const { repositoryId } = request();
  const { projectId, path, name } = octave.handle({ type: "workspace.get" }).repositories.find(({ id }) => id === repositoryId)!;
  const place = (project: string, repository: string) => octave.core.repositoryPlace({ type: "repository.place", projectId: project, repositoryId: repository });
  expect(place(projectId, repositoryId)).toEqual({ name, path });
  expect(place("other", repositoryId)).toBeNull();
  expect(place(projectId, "other")).toBeNull();
});

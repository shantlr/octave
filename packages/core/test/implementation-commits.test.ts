import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InvalidCommandError, parseCommand, type CommitsResults } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Commits } from "../src/commits/commits.ts";
import { RemoteSource } from "../src/completion/remote.ts";
import type { StoredImplementation } from "../src/implementations/store.ts";
import type { DiscussionRunners } from "../src/runners/discussions.ts";
import { git as run } from "../src/worktrees/git.ts";
import { writeHistory } from "./support/history.ts";
import { fingerprint, git } from "./support/repository.ts";

let folder: string;
let root: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-implementation-commits-")));
  root = create("app");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function create(name: string) {
  const path = join(folder, name);
  mkdirSync(path);
  git(path, "init", "--quiet", "--initial-branch=main");
  return path;
}

const shared = [{ id: "first", age: 900 }, { id: "base", parents: ["first"], age: 800 }];

/** Main moved on, and the branch took a part of that in. */
const work = [
  { id: "one", subject: "Read links", parents: ["base"], age: 700 },
  { id: "moved", parents: ["base"], age: 650 },
  { id: "two", subject: "Show a preview", parents: ["one"], age: 600, files: ["preview.ts"] },
  { id: "merge", subject: "Merge main", parents: ["two", "moved"], age: 500 },
  { id: "later", parents: ["moved"], age: 450 },
  { id: "three", subject: "Keep fractions", parents: ["merge"], age: 400 },
];

function open(base: string) {
  const commits = new Commits(() => [], (id) => (id === "d" ? { repositoryPath: root, base } : undefined));
  const read = (source: string, target: string | null, discussionId = "d") => commits.handle({ type: "commits.implementation", discussionId, source, target }) as Promise<CommitsResults["commits.implementation"]>;
  const loaded = async (source: string, target: string | null) => {
    const result = await read(source, target);
    if (result.status !== "loaded") throw new Error(result.reason);
    return result;
  };
  return { read, subjects: async (source: string, target: string | null) => (await loaded(source, target)).commits.map(({ subject }) => subject), loaded };
}

test("the commits of the branch since its start, the newest first, without those of the destination", async () => {
  const at = writeHistory(root, [...shared, ...work], { "refs/heads/main": "later", "refs/heads/octave/links": "three" });
  const { subjects, loaded } = open(at["base"]!);
  const before = fingerprint(root);
  expect(await subjects(at["three"]!, at["later"]!)).toEqual(["Keep fractions", "Merge main", "Show a preview", "Read links"]);
  // The merge keeps both of its parents, although one of them is not listed.
  const { commits, start } = await loaded(at["three"]!, at["later"]!);
  expect(commits[1]).toMatchObject({ hash: at["merge"], parents: [at["two"], at["moved"]], author: "Robin Sample", isRemoteOnly: false });
  expect(start).toMatchObject({ hash: at["base"], subject: "base" });
  // Without a destination, nobody can tell where a commit came from.
  expect(await subjects(at["three"]!, null)).toEqual(["Keep fractions", "Merge main", "Show a preview", "moved", "Read links"]);
  expect(await subjects(at["base"]!, at["later"]!)).toEqual([]);
  expect(fingerprint(root)).toEqual(before);
});

test("the commits of a runner are listed once its checkout was looked at, although no branch here has them", async () => {
  const at = writeHistory(root, shared, { "refs/heads/main": "base" });
  const runner = create("runner");
  // Both have the same start, as after a launch.
  git(runner, "fetch", "--quiet", root, "main");
  const tree = git(runner, "rev-parse", "FETCH_HEAD^{tree}").trim();
  const head = git(runner, "-c", "user.name=Robin", "-c", "user.email=robin@example.com", "commit-tree", tree, "-p", at["base"]!, "-m", "Work on the runner").trim();
  const { read, subjects } = open(at["base"]!);
  expect(await read(head, at["base"]!)).toEqual({ status: "rejected", reason: "failed" });

  const { output } = await run(runner, ["pack-objects", "--stdout", "--revs"], { input: `${head}\n^${at["base"]}\n`, isRaw: true });
  const answer = { head, tree, base: at["base"]!, index: tree, files: [], mixed: false, pack: Buffer.from(output, "latin1").toString("base64") };
  const runners = { resolve: async () => ({ delivery: async () => answer }) } as unknown as DiscussionRunners;
  const item = { repositoryPath: root, base: at["base"]!, branch: "octave/session" } as StoredImplementation;
  await new RemoteSource(item, { runner: "r", session: "session", storage: null }, runners).inspect();
  expect(await subjects(head, at["base"]!)).toEqual(["Work on the runner"]);
  expect(git(root, "for-each-ref", "--format=%(refname)").trim()).toBe("refs/heads/main");
});

test("says why nothing can be read, and takes only hashes of commits", async () => {
  const at = writeHistory(root, shared, { "refs/heads/main": "base" });
  const { read } = open(at["base"]!);
  expect(await read(at["base"]!, null, "other")).toEqual({ status: "rejected", reason: "unknown-implementation" });
  const command = { type: "commits.implementation", discussionId: "d", source: at["base"]!, target: null };
  expect(parseCommand(command)).toEqual(command);
  for (const wrong of [{ source: null }, { source: "--all" }, { source: "main" }, { target: "--all" }, { target: undefined }, { path: "/" }]) expect(() => parseCommand({ ...command, ...wrong })).toThrow(InvalidCommandError);
  rmSync(root, { recursive: true });
  expect(await read(at["base"]!, null)).toEqual({ status: "rejected", reason: "missing" });
});

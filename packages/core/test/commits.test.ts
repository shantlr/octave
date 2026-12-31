import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InvalidCommandError, parseCommand, type CommitQuery, type CommitsResults, type ProjectRepository } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Commits } from "../src/commits/commits.ts";
import { createHistory, writeHistory } from "./support/history.ts";
import { createRepository, fingerprint, git, write } from "./support/repository.ts";

let folder: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-commits-")));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function open(path: string) {
  const commits = new Commits((projectId) => (projectId === "p" ? [{ id: "r", projectId, path, name: "app" } as ProjectRepository] : []), () => undefined);
  const place = { projectId: "p", repositoryId: "r" };
  return {
    commits,
    list: (query: Partial<CommitQuery> = {}) => commits.handle({ type: "commits.list", ...place, ref: null, hidesRemotes: false, limit: 100, ...query }) as Promise<CommitsResults["commits.list"]>,
    history: async (query: Partial<CommitQuery> = {}) => {
      const result = (await commits.handle({ type: "commits.list", ...place, ref: null, hidesRemotes: false, limit: 100, ...query })) as CommitsResults["commits.list"];
      if (result.status !== "loaded") throw new Error(result.reason);
      return result.history;
    },
    files: (hash: string) => commits.handle({ type: "commits.files", ...place, hash }),
    fetch: () => commits.handle({ type: "commits.fetch", ...place }),
  };
}

const sample = () => createHistory(join(folder, "app"), join(folder, "remote.git"));

test("reviews an exact fast-forward and publishes a different local tip without checking it out", async () => {
  const { root, remote, commits } = sample();
  const api = open(root).commits;
  const push = (branch: string, tip: string, review: string | null = null) =>
    api.handle({ type: "commits.push", projectId: "p", repositoryId: "r", branch, tip, remote: "origin", review });
  writeFileSync(join(root, "sidebar.tsx"), "unfinished");
  const checkout = () => Object.entries(fingerprint(root)).filter(([path]) => !path.startsWith(".git") || [".git/index", ".git/HEAD"].includes(path));
  const before = checkout();
  const main = await push("main", commits["width"]!);
  if (main.status !== "preview") throw new Error(main.status);
  expect(main.commits.map(({ hash }) => hash)).toEqual([commits["width"]]);
  expect(git(remote, "rev-parse", "main").trim()).toBe(commits["merge"]);
  const sends = await Promise.all([push("main", commits["width"]!, main.review), push("main", commits["width"]!, main.review)]);
  expect(sends.map(({ status }) => status).sort()).toEqual(["blocked", "sent"]);
  const side = await push("sidebar", commits["keyboard"]!);
  if (side.status !== "preview") throw new Error(side.status);
  expect(side.publish).toBe(true);
  expect(await push("sidebar", commits["keyboard"]!, side.review)).toEqual({ status: "sent" });
  expect(git(root, "rev-parse", "sidebar@{upstream}").trim()).toBe(commits["keyboard"]);
  expect(checkout()).toEqual(before);
});

test("publishes only to the chosen remote and refuses a name taken since review", async () => {
  const { root, remote, commits } = sample();
  const api = open(root).commits;
  const second = join(folder, "second.git");
  git(root, "init", "--bare", second);
  git(second, "config", "receive.autogc", "false");
  git(root, "remote", "add", "second", second);
  const request = { type: "commits.push", projectId: "p", repositoryId: "r", branch: "sidebar", tip: commits["keyboard"]!, remote: "second", review: null } as const;
  const plan = await api.handle(request);
  if (plan.status !== "preview") throw new Error(plan.status);
  expect(plan.remotes).toEqual(["origin", "second"]);
  git(root, "push", "--quiet", second, "sidebar");
  expect(await api.handle({ ...request, review: plan.review })).toMatchObject({ status: "blocked", message: expect.stringContaining("already exists") });
  expect(git(root, "for-each-ref", "--format=%(upstream)", "refs/heads/sidebar").trim()).toBe("");
  expect(git(remote, "branch", "--list", "sidebar")).toBe("");
});

test("tracks a differently named upstream and disables unsafe updates", async () => {
  const { root, commits, publish } = sample();
  const api = open(root);
  git(root, "branch", "--set-upstream-to=origin/main", "sidebar");
  const check = (branch: string, tip: string) => api.commits.handle({
    type: "commits.push", projectId: "p", repositoryId: "r", branch, tip, remote: null, review: null,
  });
  expect(await check("sidebar", commits["keyboard"]!)).toMatchObject({ destination: "origin/main", blocked: expect.stringContaining("Behind") });
  publish();
  await api.fetch();
  expect(await check("main", commits["width"]!)).toMatchObject({ blocked: expect.stringContaining("diverged") });
  git(root, "remote", "remove", "origin");
  expect(await check("main", commits["width"]!)).toMatchObject({ status: "blocked", message: expect.stringContaining("No remote") });
});

test("refuses a moved tip and a concurrent change on the server", async () => {
  const { root, remote, commits, publish } = sample();
  const api = open(root).commits;
  const request = { type: "commits.push", projectId: "p", repositoryId: "r", branch: "main", tip: commits["width"]!, remote: null, review: null } as const;
  const plan = await api.handle(request);
  if (plan.status !== "preview") throw new Error(plan.status);
  const confirm = { ...request, review: plan.review };
  git(root, "update-ref", "refs/heads/main", commits["merge"]!);
  expect(await api.handle(confirm)).toMatchObject({ status: "blocked" });
  git(root, "update-ref", "refs/heads/main", request.tip);
  publish();
  const changed = git(remote, "rev-parse", "main");
  expect(await api.handle(confirm)).toMatchObject({ status: "blocked" });
  expect(git(remote, "rev-parse", "main")).toBe(changed);
});

test("lists commits with both parents of a merge, their branches, and what a remote has", async () => {
  const { root, commits } = sample();
  const before = fingerprint(root);
  const history = await open(root).history();
  expect(history.commits.map(({ subject }) => subject)).toEqual(["Keep the sidebar width on restart", "Show worktree removal status", "Merge sidebar into main", "Add keyboard navigation", "Align project icons", "Remember collapsed projects", "Update merge summary", "Group discussions by project", "Add project settings"]);
  const merge = history.commits.find(({ hash }) => hash === commits["merge"])!;
  expect(merge).toMatchObject({ parents: [commits["summary"], commits["keyboard"]], author: "Robin Sample", isRemoteOnly: false });
  expect(merge.shortParents).toEqual(merge.parents.map((hash) => hash.slice(0, 7)));
  expect(Date.now() - merge.at).toBeGreaterThan(59 * 60_000);
  expect(history.branches).toEqual([
    { ref: "refs/heads/main", name: "main", isRemote: false, isDefault: true, tip: commits["width"], upstream: { name: "origin/main", ahead: 1, behind: 0 } },
    { ref: "refs/heads/cleanup", name: "cleanup", isRemote: false, isDefault: false, tip: commits["removal"], upstream: null },
    { ref: "refs/heads/sidebar", name: "sidebar", isRemote: false, isDefault: false, tip: commits["keyboard"], upstream: null },
    { ref: "refs/remotes/origin/main", name: "origin/main", isRemote: true, isDefault: false, tip: commits["merge"], upstream: null },
  ]);
  expect(history).toMatchObject({ hasMore: false, hasRemote: true, fetchedAt: null });
  expect(fingerprint(root)).toEqual(before);
});

test("a fetch brings the counts and commits of the remote and leaves the checkout alone", async () => {
  const { root, publish, commits } = sample();
  write(root, { "sidebar.tsx": "edited\n", "new.txt": "new\n" });
  const status = git(root, "status", "--porcelain");
  const heads = git(root, "for-each-ref", "refs/heads");
  const { notes } = publish();
  const octave = open(root);
  const started = Date.now();
  // Both share one fetch.
  expect(await Promise.all([octave.fetch(), octave.fetch()])).toEqual([{ status: "fetched" }, { status: "fetched" }]);
  const history = await octave.history();
  expect(history.branches[0]!.upstream).toEqual({ name: "origin/main", ahead: 1, behind: 1 });
  expect(history.commits[0]).toMatchObject({ hash: notes, isRemoteOnly: true });
  expect(history.commits.filter(({ isRemoteOnly }) => isRemoteOnly)).toHaveLength(1);
  expect(history.fetchedAt).toBeGreaterThanOrEqual(started);
  expect(git(root, "status", "--porcelain")).toBe(status);
  expect(git(root, "for-each-ref", "refs/heads")).toBe(heads);
  expect(readFileSync(join(root, "sidebar.tsx"), "utf8")).toBe("edited\n");

  // Without remotes, the commits that a local branch shares stay.
  const local = await octave.history({ hidesRemotes: true });
  expect(local.commits.map(({ hash }) => hash)).not.toContain(notes);
  expect(local.commits.map(({ hash }) => hash)).toContain(commits["merge"]);
  expect((await octave.history({ ref: "refs/heads/cleanup" })).commits.map(({ hash }) => hash)).toEqual(["removal", "summary", "group", "settings"].map((id) => commits[id]));
  expect((await octave.history({ ref: "refs/remotes/origin/main" })).commits[0]!.hash).toBe(notes);
  expect(await octave.list({ ref: "refs/heads/gone" })).toEqual({ status: "rejected", reason: "unknown-branch" });
});

test("only a fetch that worked counts as the last one", async () => {
  const { root, remote } = sample();
  git(root, "fetch", "--quiet");
  const record = join(root, ".git/FETCH_HEAD");
  const old = new Date("2026-01-02T03:04:05Z");
  utimesSync(record, old, old);
  const content = readFileSync(record, "utf8");
  renameSync(remote, `${remote}-away`);
  const octave = open(root);
  expect(await octave.fetch()).toEqual({ status: "rejected", reason: "failed" });
  expect((await octave.history()).fetchedAt).toBe(old.getTime());

  renameSync(`${remote}-away`, remote);
  expect(await octave.fetch()).toEqual({ status: "fetched" });
  expect(readFileSync(record, "utf8")).toBe(content);
  // Another start of Octave still knows it.
  expect((await open(root).history()).fetchedAt).toBeGreaterThan(old.getTime());
  // A failed fetch from a terminal leaves this.
  writeFileSync(record, "");
  expect((await open(root).history()).fetchedAt).toBeNull();
});

test("a fetch runs no hook of the repository", async () => {
  const { root, publish } = sample();
  publish();
  const mark = join(folder, "ran");
  write(root, { ".git/hooks/reference-transaction": `#!/bin/sh\ntouch '${mark}'\n` });
  git(root, "config", "core.hooksPath", ".git/hooks");
  // Without the permission, Git would skip it anyway.
  chmodSync(join(root, ".git/hooks/reference-transaction"), 0o755);
  expect(await open(root).fetch()).toEqual({ status: "fetched" });
  expect(existsSync(mark)).toBe(false);
});

test("a repository without a commit, a remote or a main branch still opens", async () => {
  const root = join(folder, "empty");
  createRepository(root, {});
  git(root, "checkout", "--quiet", "--orphan", "work");
  git(root, "branch", "-D", "main");
  const octave = open(root);
  expect(await octave.history()).toEqual({ branches: [], commits: [], hasMore: false, hasRemote: false, fetchedAt: null });
  expect(await octave.fetch()).toEqual({ status: "rejected", reason: "no-remote" });
  git(root, "commit", "--quiet", "--allow-empty", "--message", "Größe: 1\t2");
  expect(await octave.history()).toMatchObject({ branches: [{ name: "work", isDefault: true }], commits: [{ subject: "Größe: 1\t2", parents: [], shortParents: [] }] });
  rmSync(root, { recursive: true });
  expect(await octave.list()).toEqual({ status: "rejected", reason: "missing" });
});

test("older commits come in steps, and a branch that follows a local one has no counts", async () => {
  const { root } = sample();
  git(root, "config", "branch.cleanup.remote", ".");
  git(root, "config", "branch.cleanup.merge", "refs/heads/main");
  const octave = open(root);
  const first = await octave.history({ limit: 4 });
  expect([first.commits.length, first.hasMore]).toEqual([4, true]);
  expect(first.branches.find(({ name }) => name === "cleanup")!.upstream).toBeNull();
  expect(await octave.history({ limit: 9 })).toMatchObject({ hasMore: false });
  // The remote branch went away with a prune.
  git(root, "update-ref", "-d", "refs/remotes/origin/main");
  expect((await octave.history()).branches[0]!.upstream).toBeNull();
});

test("the files of a commit are compared with its first parent", async () => {
  const { root, commits } = sample();
  const octave = open(root);
  expect(await octave.files(commits["merge"]!)).toEqual({ status: "loaded", files: { paths: ["sidebar.css", "sidebar.tsx", "style.css", "workspace-state.ts"], omitted: 0 } });
  expect(await octave.files(commits["settings"]!)).toEqual({ status: "loaded", files: { paths: ["project-page.tsx"], omitted: 0 } });
  const { many } = writeHistory(root, [{ id: "many", age: 1, files: Array.from({ length: 205 }, (_, index) => `f/${index}.txt`) }], { "refs/heads/many": "many" });
  expect(await octave.files(many!)).toMatchObject({ files: { omitted: 5 } });
  expect(await octave.files("0".repeat(40))).toMatchObject({ status: "rejected" });
});

test("only the repositories of the project, and only names and hashes of commits", async () => {
  const { root } = sample();
  const { commits } = open(root);
  expect(await commits.handle({ type: "commits.fetch", projectId: "other", repositoryId: "r" })).toEqual({ status: "rejected", reason: "unknown-repository" });
  const list = { type: "commits.list", projectId: "p", repositoryId: "r", ref: null, hidesRemotes: true, limit: 5 };
  expect(parseCommand(list)).toEqual(list);
  for (const wrong of [{ ...list, ref: "--all" }, { ...list, limit: 0 }, { ...list, limit: 1e9 }, { ...list, hidesRemotes: 1 }, { ...list, path: "/" }, { type: "commits.files", projectId: "p", repositoryId: "r", hash: "--help" }, { type: "commits.fetch", projectId: "p" }]) {
    expect(() => parseCommand(wrong)).toThrow(InvalidCommandError);
  }
});

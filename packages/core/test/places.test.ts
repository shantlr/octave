import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Discussion } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { openBrainstorm } from "../src/designs/workspace.ts";
import { locate, readFolder, readPath } from "../src/review/places.ts";
import { Review } from "../src/review/review.ts";
import { sampleSelection } from "../src/sample-catalog.ts";
import { Store } from "../src/store.ts";
import { databasePath } from "./support/database.ts";
import { createRepository, write } from "./support/repository.ts";

let folder: string, store: Store, review: Review, workspace: string;
const { signal } = new AbortController();

beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave places ")));
  store = new Store(databasePath(folder));
  store.addProject({ id: "p", name: "Sample", color: "#000", agentOverride: null }, 0);
  const discussion: Discussion = { id: "d", homeProjectId: "p", title: "Test", isTitleProvisional: false, linkedProjectIds: [], closedAt: null, agent: null };
  for (const id of ["d", "remote"]) store.addDiscussion({ ...discussion, id });
  store.launches.add("Server", "server.example");
  store.launches.bind("remote", store.launches.machines()[0]!.id);
  workspace = openBrainstorm(join(folder, "projects"), "p", "d");
  review = new Review(store, () => ({ status: "accepted" }), async () => { throw new Error(); }, join(folder, "projects"));
});
afterEach(() => {
  review.close();
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

const find = (path: string, discussionId = "d") => review.read({ type: "review.locate", discussionId, path });
const list = (path: string) => review.read({ type: "review.folder", discussionId: "d", path });
const open = (path: string, discussionId = "d") => review.read({ type: "review.preview", discussionId, path });

test("a path leads to the same place as its content, and folders have one too", async () => {
  const root = createRepository(join(folder, "shop"), { "a.ts": "a\n", "reports/one.csv": "1", "reports/by-month/may.csv": "5" });
  store.review.setRepositories("p", [root]);
  write(workspace, { "notes.md": "Own", "a.ts": "Own copy", "drafts/x.md": "x" });
  const at = (path: string, kind: string) => ({ status: "found", kind, path, isOutside: false });
  expect(await find("notes.md")).toMatchObject(at(join(workspace, "notes.md"), "file"));
  expect(await find("a.ts")).toMatchObject(at(join(workspace, "a.ts"), "file"));
  expect(await find("drafts/")).toMatchObject(at(join(workspace, "drafts"), "folder"));
  for (const path of ["shop/a.ts", join(root, "a.ts"), join(root, "reports/../a.ts")]) expect(await find(path)).toMatchObject(at(join(root, "a.ts"), "file"));
  for (const path of ["reports", "reports/", "./reports/", "shop/reports/", join(root, "reports") + "/"]) expect(await find(path)).toMatchObject(at(join(root, "reports"), "folder"));
  for (const path of ["shop/", root]) expect(await find(path)).toMatchObject(at(root, "folder"));
  for (const path of ["feature/names", "missing.ts", "../shop/a.ts", join(root, "gone.ts"), "cat a.ts"]) expect(await find(path)).toEqual({ status: "missing" });

  const second = createRepository(join(folder, "site"), { "reports/two.csv": "2" });
  store.review.setRepositories("p", [root, second]);
  expect(await find("reports/")).toEqual({ status: "ambiguous" });
  expect(await find("site/reports")).toMatchObject(at(join(second, "reports"), "folder"));
});

test("outside of the project, a path from the root or the home folder leads there, and its content needs a click", async () => {
  write(folder, { "Application Support/old data.sql": "select 1", "pipes/a.bin": Buffer.from([0, 1, 2]) });
  const file = join(folder, "Application Support/old data.sql");
  expect(await find(file)).toMatchObject({ status: "found", kind: "file", path: file, isOutside: true });
  expect(await find(join(folder, "pipes/"))).toMatchObject({ kind: "folder", path: join(folder, "pipes"), isOutside: true });
  expect(await locate("~/Application Support/old data.sql", { repositories: [] }, signal, folder)).toEqual({ status: "found", kind: "file", path: file, shown: "~/Application Support/old data.sql", isOutside: true });
  expect(await locate("~", { repositories: [] }, signal, folder)).toMatchObject({ kind: "folder", path: folder, shown: "~" });
  expect(readPath("~/a//b/")).toBe(join(homedir(), "a/b"));

  // An image request comes from a reply that only mentions the path.
  const inline = await review.read({ type: "review.preview", discussionId: "d", entryId: "m", path: file, image: "inline" });
  expect(inline).toEqual({ type: "binary", bytes: 8 });
  expect(await open(file)).toEqual({ type: "text", text: "select 1" });
  expect(await open(join(folder, "pipes/a.bin"))).toEqual({ type: "binary", bytes: 3 });
  write(folder, { "long.txt": "a\n".repeat(20_001) });
  expect(await open(join(folder, "long.txt"))).toMatchObject({ type: "large" });
  expect(await open(join(folder, "none.txt"))).toEqual({ type: "absent" });

  // A copy comes from the place behind a link, and Finder gets the link itself.
  symlinkSync(file, join(folder, "link.sql"));
  expect(await review.source({ discussionId: "d", path: join(folder, "link.sql") })).toMatchObject({ path: file });
  expect(await find(join(folder, "link.sql"))).toMatchObject({ kind: "file", path: join(folder, "link.sql") });
  expect(await list(join(folder, "pipes"))).toEqual({ status: "unavailable", reason: "missing" });
});

test("a folder of the project is read one level at a time", async () => {
  const root = createRepository(join(folder, "shop"), { "b.ts": "", "a.ts": "", "src/deep/x.ts": "", ".env": "" });
  store.review.setRepositories("p", [root]);
  mkdirSync(join(root, "locked"));
  symlinkSync(folder, join(root, "away"));
  expect(await list(root)).toEqual({ status: "loaded", files: [".env", "a.ts", "away", "b.ts"], folders: ["locked", "src"], omitted: 0 });
  expect(await list(join(root, "src"))).toEqual({ status: "loaded", files: [], folders: ["deep"], omitted: 0 });
  expect(await list("src/deep/")).toMatchObject({ files: ["x.ts"] });
  expect(await list(join(root, "away/shop"))).toEqual({ status: "unavailable", reason: "behind-link" });
  expect(await list("gone")).toEqual({ status: "unavailable", reason: "missing" });
  chmodSync(join(root, "locked"), 0);
  expect(await list("locked")).toEqual({ status: "unavailable", reason: "no-permission" });
  chmodSync(join(root, "locked"), 0o700);

  // Folders lead on, so files are the first to be left out.
  const some = await readFolder(".", { repositories: [{ path: root, name: "shop" }] }, signal, 4);
  expect(some).toEqual({ status: "loaded", files: [".env", "a.ts"], folders: ["locked", "src"], omitted: 2 });
});

test("on a remote runner, no file of this Mac takes the place of the one that is meant", async () => {
  const root = createRepository(join(folder, "shop"), { "a.ts": "Local" });
  store.review.setRepositories("p", [root]);
  write(folder, { "draft.png": Buffer.from("GIF89a-local") });
  for (const path of ["a.ts", join(root, "a.ts"), join(folder, "draft.png"), "~/", "missing.ts"]) {
    expect(await find(path, "remote")).toEqual({ status: "remote" });
    // This one has no connection, so what a person opens stays unanswered.
    expect(await open(path, "remote")).toEqual({ type: "runner-problem", problem: "offline" });
    expect(await review.source({ discussionId: "remote", path })).toEqual({ isOnRunner: true });
  }
  const image = (path: string) => review.read({ type: "review.preview", discussionId: "remote", entryId: "m", path, image: "inline" });
  expect(await image(join(folder, "draft.png"))).toEqual({ type: "remote" });
  // Its mockups are kept the same on both machines.
  write(openBrainstorm(join(folder, "projects"), "p", "remote"), { "studio/a.png": Buffer.from("GIF89a-shared") });
  expect(await image("studio/a.png")).toMatchObject({ type: "image" });
  expect(await find("studio/a.png", "remote")).toEqual({ status: "remote" });
});

test("a saved image outlives its file, but the file has no place any more", async () => {
  store.addRun({ id: "r", discussionId: "d", submissionId: "s", status: "completed", failure: null, agent: sampleSelection, effectiveAgent: null, usage: null }, { connectionId: "c", sessionId: null, origin: "user" });
  store.addEntry({ id: "m", discussionId: "d", runId: "r", role: "agent", text: "See" });
  const path = join(folder, "draft.png");
  write(folder, { "draft.png": Buffer.from("GIF89a-local") });
  const image = { type: "review.preview", discussionId: "d", entryId: "m", path, image: "inline" } as const;
  expect(await review.read(image)).toMatchObject({ type: "image" });
  rmSync(path);
  expect(await review.read(image)).toMatchObject({ type: "image" });
  expect(await find(path)).toEqual({ status: "missing" });
});

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { unzipSync } from "fflate";
import { Archives } from "../src/archives.ts";
import { openBrainstorm } from "../src/designs/workspace.ts";
import { Review } from "../src/review/review.ts";
import { sampleSelection } from "../src/sample-catalog.ts";
import { Store } from "../src/store.ts";

let folder: string, projects: string, workspace: string, archive: string, store: Store, archives: Archives;
const day = 86400000;
const started = Date.now();
const discussion = () => store.findDiscussion("d")!;

beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "storage-")));
  projects = join(folder, "projects");
  store = new Store(join(folder, "test.db"));
  store.addProject({ id: "p", name: "Sample", color: "#000", agentOverride: null }, 0);
  for (const id of ["d", "other"]) store.addDiscussion({ id, homeProjectId: "p", title: "Test", isTitleProvisional: false, linkedProjectIds: [], closedAt: null, agent: null });
  store.addRun({ id: "r", discussionId: "d", submissionId: "s", status: "completed", failure: null, agent: sampleSelection, effectiveAgent: null, usage: null }, { connectionId: "c", sessionId: null, origin: "user" });
  store.addEntry({ id: "m", discussionId: "d", runId: "r", role: "agent", text: "Mockup ![example](sample.png) and icon.svg" });
  workspace = openBrainstorm(projects, "p", "d");
  archive = join(projects, "p/archived/d.zip");
  archives = new Archives(store, projects, () => true, () => { throw new Error("Archive failed"); });
});
afterEach(() => {
  archives.close();
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

test("backfill keeps distinct replies and deduplicates original bytes across restarts", async () => {
  const review = () => new Review(store, () => ({ status: "accepted" }), async () => { throw new Error(); }, projects);
  const original = Buffer.from("GIF89a-hello");
  writeFileSync(join(workspace, "sample.png"), original);
  writeFileSync(join(workspace, "icon.svg"), "<svg/>");
  await review().preserve("d");
  const read = (entryId: string) => review().read({ type: "review.preview", discussionId: "d", entryId, path: "sample.png" });
  await read("second");
  expect(readdirSync(join(folder, "transcript-images"))).toHaveLength(2);
  writeFileSync(join(workspace, "sample.png"), "GIF89a-new");
  const later = await read("later");
  rmSync(workspace, { recursive: true });
  store.close();
  store = new Store(join(folder, "test.db"));
  expect(await review().read({ type: "review.preview", discussionId: "d", entryId: "m", path: "icon.svg" })).toEqual({ type: "text", text: "<svg/>" });
  expect(await read("m")).toMatchObject({ type: "image", data: original.toString("base64") });
  expect(await read("later")).toEqual(later);
  expect(await read("later")).not.toEqual(await read("m"));
});

test("only continuously closed folders compress, stay searchable and restore verified files", async () => {
  expect(existsSync(join(workspace, "studio"))).toBe(false);
  mkdirSync(join(workspace, "studio"));
  writeFileSync(join(workspace, "studio/index.html"), "page");
  writeFileSync(join(workspace, "../notes"), "notes");
  writeFileSync(join(workspace, "asset"), Buffer.alloc(400000, 42));
  writeFileSync(join(workspace, ".tmp/cache"), "scratch");
  await archives.run(started + day);
  expect(existsSync(archive)).toBe(false);
  store.setClosedAt("d", new Date(started).toISOString());
  await archives.run(started + day - 1);
  expect(existsSync(archive)).toBe(false);
  const running = archives.run(started + day);
  archives.restore(discussion());
  store.setClosedAt("d", null);
  store.setClosedAt("d", new Date(started + day).toISOString());
  await running;
  await archives.run(started + day);
  expect(existsSync(archive)).toBe(false);
  await archives.run(started + 2 * day);
  expect(existsSync(workspace)).toBe(false);
  const bytes = readFileSync(archive);
  expect(Object.keys(unzipSync(bytes))).not.toContain("workspace/.tmp/cache");
  const [search, read] = store.historyTools("other", () => true);
  expect(search!.call({ query: "Mockup", status: "closed" }).text).toContain("#session-d");
  expect(read!.call({ session: "d" }).text).toContain("sample.png");
  writeFileSync(archive, "broken");
  expect(() => archives.restore(discussion())).toThrow();
  expect(existsSync(archive)).toBe(true);
  writeFileSync(archive, bytes);
  archives.restore(discussion());
  expect(readFileSync(join(workspace, "studio/index.html"), "utf8")).toBe("page");
  expect(readFileSync(join(workspace, "../notes"), "utf8")).toBe("notes");
  expect(existsSync(archive)).toBe(false);
});

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maxImageBytes } from "@octave/contracts";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { unzipSync } from "fflate";
import { ScriptedAgent, type AgentConnector, type AgentMessage } from "../src/agent.ts";
import { Archives } from "../src/archives.ts";
import { Core } from "../src/core.ts";
import { openBrainstorm } from "../src/designs/workspace.ts";
import { Review } from "../src/review/review.ts";
import { sampleCatalog, sampleSelection } from "../src/sample-catalog.ts";
import { fixtureIds, scenarios } from "../src/scenarios.ts";
import { Store } from "../src/store.ts";
import { trackedFolder } from "../../../tools/run-folders.ts";
import { databasePath } from "./support/database.ts";

let folder: string, projects: string, workspace: string, archive: string, store: Store, archives: Archives;
const day = 86400000;
const started = Date.now();
const discussion = () => store.findDiscussion("d")!;

beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "storage-")));
  projects = join(folder, "projects");
  store = new Store(databasePath(folder, "test.db"));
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

test("saving keeps distinct replies and deduplicates original bytes across restarts", async () => {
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
  store = new Store(databasePath(folder, "test.db"));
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

test("each project can have its own time until its discussions are compressed, and never means never", async () => {
  writeFileSync(join(workspace, "notes"), "notes");
  store.setClosedAt("d", new Date(started).toISOString());
  const isKeptAfter = async (days: number) => {
    await archives.run(started + days * day);
    return existsSync(workspace);
  };
  store.cleanup.save("discussions", "never");
  expect(await isKeptAfter(1000)).toBe(true);
  store.cleanup.saveOverride("p", { discussions: "30d" });
  expect(await isKeptAfter(29)).toBe(true);
  store.cleanup.saveOverride("p", { branches: "24h" });
  store.cleanup.save("discussions", "7d");
  expect(await isKeptAfter(6)).toBe(true);
  expect(await isKeptAfter(7)).toBe(false);
});

const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

test("external images load without a click, use their actual format and survive source removal and restart", async () => {
  const review = () => new Review(store, () => ({ status: "accepted" }), async () => { throw new Error(); }, projects);
  for (const name of ["Downloads", "Desktop", "Other folder"]) {
    mkdirSync(join(folder, name));
    const path = join(folder, name, "draft.jpg");
    writeFileSync(path, bytes);
    const request = { type: "review.preview", discussionId: "d", entryId: "m", path } as const;
    const image = await review().read({ ...request, image: "inline" });
    expect(image).toMatchObject({ type: "image", mediaType: "image/png", data: bytes.toString("base64") });
    rmSync(path);
    store.close();
    store = new Store(databasePath(folder, "test.db"));
    expect(await review().read({ ...request, image: "inline" })).toEqual(image);
    expect(await review().read({ ...request, entryId: "another", image: "inline" })).not.toMatchObject({ type: "image" });
  }
});

test("the end of a reply saves its external images, and only real ones", async () => {
  const review = new Review(store, () => ({ status: "accepted" }), async () => { throw new Error(); }, projects);
  // A path in plain text ends at a space, which the folder of the test can contain.
  const outside = trackedFolder("/tmp", "images-");
  onTestFinished(() => rmSync(outside, { recursive: true, force: true }));
  const path = (name: string) => join(outside, name);
  for (const name of ["shot (1).png", "plain.png", "code+span.png", "no-extension", "defined.png", "example.png", "earlier.png"]) writeFileSync(path(name), bytes);
  writeFileSync(path("notes.png"), "private text");
  writeFileSync(path("large.png"), Buffer.alloc(maxImageBytes + 1));
  store.addRun({ id: "r2", discussionId: "d", submissionId: "s2", status: "completed", failure: null, agent: sampleSelection, effectiveAgent: null, usage: null }, { connectionId: "c2", sessionId: null, origin: "user" });
  store.addEntry({ id: "earlier", discussionId: "d", runId: "r", role: "agent", text: path("earlier.png") });
  store.addEntry({ id: "new", discussionId: "d", runId: "r2", role: "agent", text: [
    `![Shot](<${path("shot (1).png")}>) and ${path("plain.png")}, \`${path("code+span.png")}\``,
    `![Draft](${path("no-extension")}) ![Defined][1] ${path("notes.png")} ${path("large.png")} ${path("missing.png")}`,
    `\`\`\`sh\nopen ${path("example.png")}\n\`\`\``,
    `[1]: ${path("defined.png")}`,
  ].join("\n\n") });
  await review.preserve("d", "r2");
  const isSaved = (name: string, entry = "new") => store.images.read("d", entry, path(name)) !== undefined;
  for (const name of ["shot (1).png", "plain.png", "code+span.png", "no-extension", "defined.png"]) expect(isSaved(name), name).toBe(true);
  for (const name of ["notes.png", "large.png", "missing.png", "example.png"]) expect(isSaved(name), name).toBe(false);
  expect(isSaved("earlier.png", "earlier")).toBe(false);
});

test("starting reads no images of earlier discussions, also of a run that the last end cut off", async () => {
  const scenario = scenarios["busy-workspace"];
  const files = { databasePath: join(folder, "octave.db"), projectsFolder: projects };
  const start = (record: (name: string) => void = () => {}) => Core.start({ ...files, scenario, agent: new ScriptedAgent({ script: scenario.script }), record, onEvent: () => {} });
  start().close();
  const path = join(folder, "earlier.png");
  writeFileSync(path, bytes);
  const saved = new Store(files.databasePath);
  const live = saved.liveRunRefs()[0]!;
  const { discussionId } = live;
  saved.addEntry({ id: "cut-off", discussionId, runId: live.id, role: "agent", text: `![Draft](<${path}>)` });
  saved.close();
  const read = vi.spyOn(Review.prototype, "preserve");
  const recorded: string[] = [];
  const core = start(name => recorded.push(name));
  try {
    expect(recorded).toContain("run.interrupted");
    expect(read).not.toHaveBeenCalled();
    // Its discussion is opened.
    expect(await core.review.read({ type: "review.preview", discussionId, entryId: "cut-off", path, image: "inline" })).toMatchObject({ type: "image" });
    rmSync(path);
    expect(await core.review.read({ type: "review.preview", discussionId, entryId: "cut-off", path, image: "inline" })).toMatchObject({ type: "image" });
  } finally {
    read.mockRestore();
    core.close();
  }
});

test("a finished run saves an external image although nobody looks at it", async () => {
  const scenario = scenarios["busy-workspace"];
  const path = join(folder, "finished.png");
  writeFileSync(path, bytes);
  const databasePath = join(folder, "octave.db");
  let send!: (message: AgentMessage) => void;
  const agent: AgentConnector = {
    catalog: sampleCatalog, onCatalogChange() {}, restoreCatalog() {}, refreshCatalog() {},
    connect: (_, onMessage) => (send = onMessage, { answer() {}, cancel() {}, close() {} }),
  };
  const core = Core.start({ databasePath, projectsFolder: projects, scenario, agent, record: () => {}, onEvent: () => {} });
  const discussionId = fixtureIds.diagnostics;
  core.handle({ type: "message.submit", discussionId, submissionId: "image", text: "Show me", selection: sampleSelection });
  send({ sequence: 1, type: "text", text: `![Draft](<${path}>)` });
  send({ sequence: 2, type: "completed" });
  const entry = core.handle({ type: "workspace.get" }).entries.find(({ text }) => text.includes(path))!;
  await vi.waitFor(() => expect(readdirSync(join(folder, "transcript-images"))).toHaveLength(1));
  core.close();
  rmSync(path);
  const again = Core.start({ databasePath, projectsFolder: projects, scenario, agent, record: () => {}, onEvent: () => {} });
  try {
    expect(await again.review.read({ type: "review.preview", discussionId, entryId: entry.id, path, image: "inline" })).toMatchObject({ type: "image", data: bytes.toString("base64") });
  } finally {
    again.close();
  }
});

test("external image reads never return arbitrary text or follow remote references", async () => {
  const review = new Review(store, () => ({ status: "accepted" }), async () => { throw new Error(); }, projects);
  const read = (path: string) => review.read({ type: "review.preview", discussionId: "d", entryId: "m", path, image: "inline" });
  const path = join(folder, "sample.svg");
  writeFileSync(path, "private text");
  expect(await read(path)).toEqual({ type: "binary", bytes: 12 });
  expect(store.images.read("d", "m", path)).toBeUndefined();
  writeFileSync(path, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  expect(await read(path)).toMatchObject({ type: "image", mediaType: "image/svg+xml" });
  for (const target of ["//example.org/image.png", "https://example.org/image.png", "../sample.png"]) {
    expect(await read(target)).not.toMatchObject({ type: "image" });
  }
});

test("a missing image says that it was temporary, in the folder of the system and in that of the profile, which agents had before", async () => {
  const review = new Review(store, () => ({ status: "accepted" }), async () => { throw new Error(); }, projects);
  const read = (path: string) => review.read({ type: "review.preview", discussionId: "d", entryId: "m", path, image: "inline" });
  const home = "/Users/you/Library/Application Support";
  for (const path of [join(tmpdir(), "shot.png"), "/private/tmp/shot.png", "/var/folders/ab/T/shot.png", `${home}/Octave/personal/tmp/shot.png`, `${home}/Octave Development/profiles/sample-1/tmp/shot.png`]) {
    expect(await read(path), path).toEqual({ type: "temporary-missing" });
  }
  for (const path of [`${home}/Octave/personal/data/shot.png`, "/Users/you/work/octave/tmp/shot.png"]) expect(await read(path), path).not.toEqual({ type: "temporary-missing" });
});

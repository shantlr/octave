import { appendFileSync, existsSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { maxImageBytes, maxImageBytesOnce, maxOpenedImageBytes, parseCommand, type ImageRequest, type ReviewReadCommand } from "@octave/contracts";
import { Review } from "../src/review/review.ts";
import { sampleSelection } from "../src/sample-catalog.ts";
import { Store } from "../src/store.ts";
import { openBrainstorm } from "../src/designs/workspace.ts";
import { databasePath } from "./support/database.ts";
import { createRepository } from "./support/repository.ts";

const header = "GIF89a";
let folder: string;
let project: string;
let outside: string;
let workspace: string;
let store: Store;
let review: Review;

/** Takes no room on the disk, whatever its size. */
function image(path: string, bytes: number) {
  writeFileSync(path, header);
  truncateSync(path, bytes);
  return path;
}
const preview = (path: string, image?: ImageRequest, version?: string, discussionId = "d") =>
  review.read({ type: "review.preview", discussionId, entryId: "m", path, ...(image && { image }), ...(version !== undefined && { version }) } as ReviewReadCommand) as Promise<{ type: string; bytes: number; version: string; data: string }>;
const saved = () => (existsSync(join(folder, "transcript-images")) ? readdirSync(join(folder, "transcript-images")) : []);

beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "image-limits-")));
  outside = join(folder, "outside.gif");
  project = createRepository(join(folder, "shop"), { "a.ts": "" });
  store = new Store(databasePath(folder, "test.db"));
  store.addProject({ id: "p", name: "Sample", color: "#000", agentOverride: null }, 0);
  for (const id of ["d", "remote"]) store.addDiscussion({ id, homeProjectId: "p", title: "Test", isTitleProvisional: false, linkedProjectIds: [], closedAt: null, agent: null });
  store.launches.add("Server", "server.example");
  store.launches.bind("remote", store.launches.machines()[0]!.id);
  store.addRun({ id: "r", discussionId: "d", submissionId: "s", status: "completed", failure: null, agent: sampleSelection, effectiveAgent: null, usage: null }, { connectionId: "c", sessionId: null, origin: "user" });
  store.addEntry({ id: "m", discussionId: "d", runId: "r", role: "agent", text: `![Shot](<${outside}>)` });
  store.review.setRepositories("p", [project]);
  workspace = openBrainstorm(join(folder, "projects"), "p", "d");
  review = new Review(store, () => ({ status: "accepted" }), async () => { throw new Error(); }, join(folder, "projects"));
});
afterEach(() => {
  review.close();
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

test("an opened image loads up to its own limit everywhere, and nothing larger is read or saved by itself", async () => {
  for (const path of [outside, join(project, "shot.gif"), join(workspace, "shot.gif")]) {
    image(path, maxImageBytes + 1);
    for (const request of ["inline", "seen"] as const) expect(await preview(path, request)).toEqual({ type: "large", bytes: maxImageBytes + 1 });
    const opened = await preview(path, "open");
    expect(opened).toMatchObject({ type: "image", bytes: maxImageBytes + 1 });
    expect(Buffer.from(opened.data, "base64").subarray(0, 6).toString()).toBe(header);

    image(path, maxOpenedImageBytes);
    expect(await preview(path, "retry")).toMatchObject({ type: "image", bytes: maxOpenedImageBytes });
    image(path, maxOpenedImageBytes + 1);
    for (const request of ["open", "retry"] as const) expect(await preview(path, request)).toEqual({ type: "oversized", bytes: maxOpenedImageBytes + 1, version: expect.any(String) });
    expect(await preview(path, "inline")).toEqual({ type: "large", bytes: maxOpenedImageBytes + 1 });
  }
  await review.preserve("d");
  expect(saved()).toEqual([]);
  // Picked in the tree of a folder, where nobody says that it is an image.
  expect(await preview(join(project, "shot.gif"))).toMatchObject({ type: "oversized" });
  image(join(project, "backup.bin"), maxOpenedImageBytes + 1);
  expect(await preview(join(project, "backup.bin"))).toMatchObject({ type: "large" });
}, 60_000);

test("loading once takes only the version that the person was asked about", async () => {
  for (const path of [outside, join(project, "shot.gif"), join(workspace, "shot.gif")]) {
    const size = maxOpenedImageBytes + 1;
    image(path, size);
    const { version } = await preview(path, "open");
    expect(await preview(path, "once", version)).toMatchObject({ type: "image", bytes: size });
    expect(await preview(path, "open")).toMatchObject({ type: "oversized" });

    // Another file of the same size takes its place.
    renameSync(image(join(folder, "next.gif"), size), path);
    expect(await preview(path, "once", version)).toEqual({ type: "unavailable", reason: "changing" });
    const fresh = await preview(path, "retry");
    expect(fresh).toMatchObject({ type: "oversized", bytes: size });
    expect(fresh.version).not.toBe(version);
    appendFileSync(path, "x");
    expect(await preview(path, "once", fresh.version)).toEqual({ type: "unavailable", reason: "changing" });
    rmSync(path);
    expect(await preview(path, "once", fresh.version)).not.toMatchObject({ type: "image" });
    image(path, 100);
    expect(await preview(path, "once", fresh.version)).toEqual({ type: "unavailable", reason: "changing" });
  }
  expect(saved()).toEqual([]);
}, 60_000);

test("a large replacement keeps the saved image, and its download is the file", async () => {
  image(outside, 100);
  const small = await preview(outside, "inline");
  expect(saved()).toHaveLength(1);
  image(outside, maxImageBytes + 1);
  expect(await preview(outside, "retry")).toMatchObject({ type: "image", bytes: maxImageBytes + 1 });
  expect(saved()).toHaveLength(1);
  expect(await preview(outside, "inline")).toEqual(small);
  expect(await review.source({ discussionId: "d", path: outside, entryId: "m" })).toMatchObject({ data: small.data });
  expect(await review.source({ discussionId: "d", path: outside, entryId: "m", image: "retry" })).toEqual({ path: outside, identity: expect.any(String) });
});

test("the limits keep what a preview refuses", async () => {
  writeFileSync(outside, "private text");
  truncateSync(outside, maxOpenedImageBytes + 1);
  const { version } = await preview(outside, "open");
  expect(await preview(outside, "once", version)).toEqual({ type: "binary", bytes: maxOpenedImageBytes + 1 });
  writeFileSync(join(project, "shot.png"), "a\n".repeat(1_000_000));
  expect(await preview(join(project, "shot.png"), "open")).toEqual({ type: "binary", bytes: 2_000_000 });
  // Too large for text, and still an image.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg">${" ".repeat(2_000_000)}</svg>`;
  writeFileSync(join(project, "map.svg"), svg);
  expect(await preview(join(project, "map.svg"), "open")).toMatchObject({ type: "image", mediaType: "image/svg+xml", bytes: svg.length });
  // A link in the project could lead anywhere.
  symlinkSync(image(join(folder, "away.gif"), maxOpenedImageBytes + 1), join(project, "link.gif"));
  const away = statSync(join(folder, "away.gif"), { bigint: true });
  const known = [away.dev, away.ino, away.size, away.mtimeNs, away.ctimeNs, away.mode].join(":");
  for (const answer of [await preview(join(project, "link.gif"), "open"), await preview(join(project, "link.gif"), "once", known)]) expect(answer.type).toBe("link");
  image(outside, maxImageBytesOnce + 1);
  expect(await preview(outside, "open")).toEqual({ type: "large", bytes: maxImageBytesOnce + 1 });
}, 60_000);

test("for a session on a runner, only the synchronized folder counts on this Mac, with the same limits", async () => {
  image(outside, maxOpenedImageBytes + 1);
  const { version } = await preview(outside, "open");
  // Without a runner that answers, nothing of this Mac takes its place.
  const offline = { type: "runner-problem", problem: "offline" };
  expect(await preview(outside, "open", undefined, "remote")).toEqual(offline);
  expect(await preview(outside, "once", version, "remote")).toEqual(offline);
  const path = image(join(openBrainstorm(join(folder, "projects"), "p", "remote"), "shot.gif"), maxOpenedImageBytes + 1);
  const offer = await preview("shot.gif", "open", undefined, "remote");
  expect(offer).toMatchObject({ type: "oversized" });
  expect(await preview("shot.gif", "once", offer.version, "remote")).toMatchObject({ type: "image", bytes: maxOpenedImageBytes + 1 });
  expect(await review.source({ discussionId: "remote", path: "shot.gif", image: "retry" })).toEqual({ path, identity: expect.any(String) });
  rmSync(path);
  expect(await preview("shot.gif", "once", offer.version, "remote")).toEqual(offline);
}, 60_000);

test("a request to load once needs the version, and no other request takes one", () => {
  const command = { type: "review.preview", discussionId: "d", path: "a.png" };
  expect(parseCommand({ ...command, image: "once", version: "1:2:3" })).toEqual({ ...command, image: "once", version: "1:2:3" });
  for (const wrong of [{ image: "once" }, { image: "once", version: "any" }, { image: "once", version: 1 }, { image: "open", version: "1:2" }, { version: "1:2" }, { image: "always" }]) expect(() => parseCommand({ ...command, ...wrong })).toThrow();
});

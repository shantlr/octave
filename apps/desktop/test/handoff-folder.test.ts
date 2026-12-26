import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import * as files from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BriefBundle } from "@octave/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { renderOverview, writeHandoffFolder } from "../src/main/handoff-folder.ts";

vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof files>();
  return { ...real, open: vi.fn(real.open), rmdir: vi.fn(real.rmdir) };
});

let parent: string;
beforeEach(() => {
  parent = mkdtempSync(join(tmpdir(), "octave-handoff-"));
});
afterEach(() => {
  vi.mocked(files.open).mockClear();
  chmodSync(parent, 0o755);
  rmSync(parent, { recursive: true });
});

const name = `../../<b>"Näme"</b>`;
const brief: BriefBundle["brief"] = { id: "brief-1", discussionId: "d", number: 3, title: name, markdown: "# Näme\n\nText  \n", evidence: [], decisions: [], artifacts: [{ id: "direction-1", kind: "design", label: "A1", revision: "design-1" }], approvedAt: "2026-12-26T10:00:00.000Z" };
const design: NonNullable<BriefBundle["design"]> = { id: "design-1", directionId: "direction-1", discussionId: "d", number: 1, parentId: null, title: name, source: { kind: "paste" }, createdAt: "2026-12-26T09:00:00.000Z", label: "A1", html: "<script>raw</script>", isApproved: false };
const read = (...path: string[]) => readFileSync(join(parent, ...path), "utf8");

test("the folder has the exact text, the page and an overview, under names of its own", async () => {
  expect(await writeHandoffFolder(parent, { brief, design }, "<p>safe</p>")).toEqual({ status: "saved", folder: "octave-handoff" });
  expect(readdirSync(parent)).toEqual(["octave-handoff"]);
  expect(readdirSync(join(parent, "octave-handoff")).toSorted()).toEqual(["brief.md", "design.html", "index.html"]);
  expect(read("octave-handoff", "brief.md")).toBe(brief.markdown);
  expect(read("octave-handoff", "design.html")).toBe("<p>safe</p>");
  const overview = read("octave-handoff", "index.html");
  for (const present of ["brief-1", "Ready 3", "design-1", "direction-1", "A1"]) expect(overview).toContain(present);
  expect([...overview.matchAll(/href="([^"]*)"/g)].map(([, link]) => link)).toEqual(["brief.md", "design.html"]);
  for (const absent of ["<b>", "raw", parent]) expect(overview).not.toContain(absent);
});

test("a brief without a design says so", async () => {
  await writeHandoffFolder(parent, { brief, design: null }, null);
  expect(readdirSync(join(parent, "octave-handoff")).toSorted()).toEqual(["brief.md", "index.html"]);
  expect(renderOverview({ brief, design: null })).toContain("This brief has no design.");
  expect(renderOverview({ brief, design: null })).not.toContain("design.html");
});

test("nothing that is there is overwritten, neither a folder nor a file", async () => {
  mkdirSync(join(parent, "octave-handoff"));
  writeFileSync(join(parent, "octave-handoff", "brief.md"), "Mine");
  writeFileSync(join(parent, "octave-handoff-2"), "A file");
  expect(await writeHandoffFolder(parent, { brief, design: null }, null)).toEqual({ status: "saved", folder: "octave-handoff-3" });
  expect(await writeHandoffFolder(parent, { brief, design: null }, null)).toEqual({ status: "saved", folder: "octave-handoff-4" });
  expect([read("octave-handoff", "brief.md"), read("octave-handoff-2")]).toEqual(["Mine", "A file"]);
});

test("a place that cannot be written to stays as it was", async () => {
  expect(await writeHandoffFolder(join(parent, "missing"), { brief, design: null }, null)).toEqual({ status: "failed" });
  chmodSync(parent, 0o555);
  expect(await writeHandoffFolder(parent, { brief, design: null }, null)).toEqual({ status: "failed" });
  expect(readdirSync(parent)).toEqual([]);
});

/** The disk is full when the design is written. */
const failAtDesign = (before = () => {}) =>
  vi.mocked(files.open).mockImplementation(async (path, flags) => {
    const real = await vi.importActual<typeof files>("node:fs/promises");
    const file = await real.open(path, flags);
    if (!String(path).endsWith("design.html")) return file;
    file.writeFile = async () => {
      writeFileSync(String(path), "half");
      before();
      throw Object.assign(new Error("No space"), { code: "ENOSPC" });
    };
    return file;
  });
const restore = async () => vi.mocked(files.open).mockImplementation((await vi.importActual<typeof files>("node:fs/promises")).open);

test("a failure halfway removes what was written, and is no success", async () => {
  failAtDesign();
  expect(await writeHandoffFolder(parent, { brief, design }, "<p>safe</p>")).toEqual({ status: "failed" });
  expect(readdirSync(parent)).toEqual([]);
  await restore();
});

test("a folder that cannot be removed again is reported, without an overview and with the files of others", async () => {
  failAtDesign(() => writeFileSync(join(parent, "octave-handoff", "someone.txt"), "Mine"));
  expect(await writeHandoffFolder(parent, { brief, design }, "<p>safe</p>")).toEqual({ status: "incomplete", folder: "octave-handoff" });
  expect(readdirSync(join(parent, "octave-handoff"))).toEqual(["someone.txt"]);
  await restore();
});

test("the folder can disappear while it is written", async () => {
  failAtDesign(() => renameSync(join(parent, "octave-handoff"), join(parent, "elsewhere")));
  expect(await writeHandoffFolder(parent, { brief, design }, "<p>safe</p>")).toEqual({ status: "failed" });
  expect(existsSync(join(parent, "octave-handoff"))).toBe(false);
  await restore();
});

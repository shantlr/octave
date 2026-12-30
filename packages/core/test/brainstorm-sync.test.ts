import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { syncBrainstorm } from "../src/runners/brainstorm.ts";
import type { SharedFiles } from "../src/runners/command.ts";

let folder: string;
let db: DatabaseSync;
let files: SharedFiles;
let disconnect: boolean;
const encode = (value: string) => Buffer.from(value).toString("base64");
const host = {
  async brainstorm(_session: string, change?: { expected: SharedFiles; next: SharedFiles }) {
    if (change) {
      expect(change.expected).toEqual(files);
      files = change.next;
      if (disconnect) throw Error("Lost confirmation");
    }
    return { ...files };
  },
};
const sync = async (mayBeNew = false) => (await syncBrainstorm(db, host, "remote", folder, () => true, mayBeNew))?.conflicts;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "discussion-"));
  db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE brainstorm_sync(session TEXT PRIMARY KEY, files TEXT)");
  files = {};
  disconnect = false;
});
afterEach(() => {
  db.close();
  rmSync(folder, { recursive: true, force: true });
});

for (const name of ["brief/brief.md", "studio/view/v1/index.html"]) {
  test(name + " combines non-overlapping edits once after a lost reply", async () => {
    const path = join(folder, name);
    files[name] = encode("one\n\ntwo\n\nthree\n");
    await sync();
    writeFileSync(path, "first\n\ntwo\n\nthree\n");
    files[name] = encode("one\n\ntwo\n\nlast\n");
    disconnect = true;
    await expect(sync()).rejects.toThrow("Lost confirmation");
    disconnect = false;
    expect(await sync()).toEqual([]);
    expect(await sync()).toEqual([]);
    expect(readFileSync(path, "utf8")).toBe("first\n\ntwo\n\nlast\n");
    expect(files[name]).toBe(encode(readFileSync(path, "utf8")));
  });

  test.each(["both", "Mac", "VPS"])(name + " preserves both sides (%s) with one conflict record", async side => {
    files[name] = encode("original");
    await sync();
    const path = join(folder, name);
    if (side === "Mac") unlinkSync(path);
    else writeFileSync(path, "desktop");
    if (side === "VPS") delete files[name];
    else files[name] = encode("remote");
    expect(await sync()).toEqual([name]);
    expect(await sync()).toEqual([name]);
    const conflicts = join(folder, "sync-conflicts");
    const records = readdirSync(conflicts);
    expect(records).toHaveLength(1);
    const get = (file: string) => readFileSync(join(conflicts, records[0]!, file), "utf8");
    expect(get("Shared")).toBe("original");
    expect(side === "Mac" ? get("Mac.deleted") : get("Mac")).toBe(side === "Mac" ? "" : "desktop");
    expect(side === "VPS" ? get("VPS.deleted") : get("VPS")).toBe(side === "VPS" ? "" : "remote");
  });
}

test("shares only brief and Studio content and refuses traversal", async () => {
  mkdirSync(join(folder, "brief"));
  writeFileSync(join(folder, "brief/history-private.txt"), "not needed");
  writeFileSync(join(folder, "private"), "not needed");
  await sync();
  expect(files).toEqual({});
  files["studio/../private"] = encode("replace");
  await expect(sync()).rejects.toThrow("Invalid remote workspace");
  expect(readFileSync(join(folder, "private"), "utf8")).toBe("not needed");
});

test("a checkout that was made again gets the files, and never counts as deleted files", async () => {
  mkdirSync(join(folder, "brief"));
  const path = join(folder, "brief/brief.md");
  writeFileSync(path, "Goal");
  await sync();
  files = {};
  expect(await sync(true)).toEqual([]);
  expect(files).toEqual({ "brief/brief.md": encode("Goal") });
  expect(readFileSync(path, "utf8")).toBe("Goal");
  // In one that is known to be the same, somebody has deleted them.
  files = {};
  await sync();
  expect(existsSync(path)).toBe(false);
});

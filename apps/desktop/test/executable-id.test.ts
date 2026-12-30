import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { giveOwnUuid } from "../../../tools/executable-id.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-executable-"));
});
afterEach(() => rmSync(folder, { recursive: true }));

/** A header, another command of 16 bytes, the UUID, and code. */
function executable() {
  const file = Buffer.alloc(32 + 16 + 24 + 8, 0xee);
  file.writeUInt32LE(0xfeedfacf, 0);
  file.writeUInt32LE(2, 16);
  file.writeUInt32LE(40, 20);
  file.writeUInt32LE(0x32, 32);
  file.writeUInt32LE(16, 36);
  file.writeUInt32LE(0x1b, 48);
  file.writeUInt32LE(24, 52);
  return file;
}

const changed = (original: Buffer, bundleId: string) => {
  const path = join(folder, "app");
  writeFileSync(path, original);
  giveOwnUuid(path, bundleId);
  return readFileSync(path);
};

test("each app gets a UUID of its own, which stays the same for the next build", () => {
  const original = executable();
  const octave = changed(original, "local.octave.desktop");
  const uuid = (file: Buffer) => file.subarray(56, 72).toString("hex");
  expect(uuid(octave)).not.toBe(uuid(original));
  expect(uuid(changed(original, "local.octave.desktop"))).toBe(uuid(octave));
  expect(uuid(changed(original, "local.octave.test"))).not.toBe(uuid(octave));
  // Nothing else is touched.
  original.copy(octave, 56, 56, 72);
  expect(octave.equals(original)).toBe(true);
});

test("a file without a UUID is refused and stays as it is", () => {
  const path = join(folder, "app");
  const without = executable();
  without.writeUInt32LE(0x32, 48);
  for (const file of [Buffer.from("text"), without]) {
    writeFileSync(path, file);
    expect(() => giveOwnUuid(path, "local.octave.desktop")).toThrow();
    expect(readFileSync(path).equals(file)).toBe(true);
  }
});

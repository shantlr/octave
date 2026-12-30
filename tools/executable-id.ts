import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const magic64 = 0xfeedfacf;
const uuidCommand = 0x1b;

/** Where a Mach-O file for one processor keeps its UUID. */
function findUuid(file: Buffer) {
  if (file.length < 32 || file.readUInt32LE(0) !== magic64) throw new Error("Not an executable for a single 64-bit processor");
  const end = 32 + file.readUInt32LE(20);
  let at = 32;
  for (let left = file.readUInt32LE(16); left > 0 && at + 8 <= Math.min(end, file.length); left--) {
    const size = file.readUInt32LE(at + 4);
    if (file.readUInt32LE(at) === uuidCommand && size === 24 && at + size <= file.length) return file.subarray(at + 8, at + 24);
    if (size < 8) break;
    at += size;
  }
  throw new Error("The executable has no UUID");
}

/**
 * macOS tells apps apart by this UUID when it asks for access to the local network. A copy of Electron keeps the one of
 * Electron, so its answer for Electron would also count for the copy. Sign the app afterwards.
 * The same name and Electron version always give the same UUID, so an update does not have to ask again for that reason.
 */
export function giveOwnUuid(path: string, bundleId: string) {
  const file = readFileSync(path);
  const uuid = findUuid(file);
  const own = createHash("sha256").update(bundleId).update(uuid).digest().subarray(0, 16);
  own[6] = (own[6]! & 0x0f) | 0x80;
  own[8] = (own[8]! & 0x3f) | 0x80;
  own.copy(uuid);
  writeFileSync(path, file);
}

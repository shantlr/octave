import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Far above the longest brief that Octave keeps. */
const maxFileSize = 2_000_000;
const digestOf = (text: string) => createHash("sha256").update(text).digest("hex");

function locate(workspace: string) {
  const folder = join(workspace, "brief");
  const path = join(folder, "brief.md");
  const directory = lstatSync(folder, { throwIfNoEntry: false });
  if (directory && !directory.isDirectory()) throw new Error("Unexpected brief folder");
  const file = lstatSync(path, { throwIfNoEntry: false });
  // Never follow a link out of the workspace, in either direction.
  if (file && (!file.isFile() || file.nlink !== 1 || file.size > maxFileSize)) throw new Error("Unexpected brief file");
  return { folder, path, exists: !!file };
}

/** Undefined while there is none. */
export function readBriefFile(workspace: string) {
  const { path, exists } = locate(workspace);
  if (!exists) return undefined;
  const text = readFileSync(path, "utf8");
  return { text, digest: digestOf(text) };
}

/** Replaces the file as a whole, so an agent never reads half of it. Returns its digest. */
export function writeBriefFile(workspace: string, text: string) {
  const { folder, path } = locate(workspace);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const content = text === "" ? "" : `${text}\n`;
  const temporary = join(workspace, ".tmp", `brief-${randomUUID()}`);
  writeFileSync(temporary, content, { mode: 0o600, flag: "wx" });
  renameSync(temporary, path);
  return digestOf(content);
}

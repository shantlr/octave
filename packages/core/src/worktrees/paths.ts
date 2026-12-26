import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { WorktreeError } from "./errors.ts";
import type { ImplementationKey } from "./records.ts";

/** Git on macOS rewrites accents to their composed form, and the file system keeps the original. */
export function isSamePath(left: string, right: string) {
  return left.normalize("NFC") === right.normalize("NFC");
}

/** Also true for the folder itself. */
export function isInside(folder: string, path: string) {
  const way = relative(folder.normalize("NFC"), path.normalize("NFC"));
  return way === "" || (way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way));
}

export function canonicalPath(path: string) {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

/** Empty when it is gone, which never equals a recorded one. */
export function inodeOf(path: string) {
  return String(statSync(path, { bigint: true, throwIfNoEntry: false })?.ino ?? "");
}

export function checkId(name: string, id: unknown) {
  if (typeof id !== "string" || id.length === 0 || id.length > 200 || hasControlCharacter(id)) {
    throw new WorktreeError("invalid-id", `The ${name} ID must have 1 to 200 characters and no control characters.`);
  }
}

export function checkAbsolute(name: string, path: unknown): asserts path is string {
  if (typeof path !== "string" || !isAbsolute(path) || hasControlCharacter(path)) {
    throw new WorktreeError("unsafe-path", `The ${name} must be an absolute path without control characters.`);
  }
}

function hasControlCharacter(text: string) {
  return /[\u0000-\u001f\u007f]/.test(text);
}

/** Readable for people. The hash keeps two IDs apart when their readable parts are the same. */
export function nameFor({ repositoryId, implementationId }: ImplementationKey) {
  return `${slug(implementationId)}-${hash(JSON.stringify([repositoryId, implementationId]))}`;
}

export function repositoryNameFor(repositoryId: string) {
  return `${slug(repositoryId)}-${hash(repositoryId)}`;
}

/** Starts with the name of the checkout, so its folder is easy to recognize. */
export function proposeRepositoryId(commonDir: string, inode: string) {
  const name = basename(commonDir) === ".git" ? basename(dirname(commonDir)) : basename(commonDir);
  return `${slug(name)}-${hash(JSON.stringify([commonDir, inode]))}`;
}

function slug(text: string) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32).replace(/^-|-$/g, "") || "id";
}

function hash(text: string) {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

/** Creates the root when needed. Others on this computer must not be able to exchange checkouts or read the records. */
export function openRoot(path: string) {
  checkAbsolute("data root", path);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const root = realpathSync.native(path);
  checkFolder(root, 0o022);
  return root;
}

export function privateFolder(parent: string, name: string) {
  const folder = join(parent, name);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  checkFolder(folder, 0o077);
  return folder;
}

function checkFolder(folder: string, forbidden: number) {
  const stats = lstatSync(folder);
  if (!stats.isDirectory()) throw new WorktreeError("unsafe-path", `${folder} is a link or a file. Octave needs a real folder there.`);
  if (process.getuid && stats.uid !== process.getuid()) throw new WorktreeError("unsafe-path", `${folder} belongs to another user. Choose a folder of your own.`);
  if (stats.mode & forbidden) throw new WorktreeError("unsafe-path", `Other users can open ${folder}. Run chmod 700 on it, or choose another folder.`);
}

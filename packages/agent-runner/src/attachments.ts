import { randomUUID } from "node:crypto";
import { accessSync, constants, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { attachmentId, splitAttachments, type Attachment } from "@octave/contracts";

export function attachmentMarker(id: string) {
  return `# Octave attachment ${id}\n*\n`;
}

function owned(folder: string, id: string) {
  const ignore = join(folder, ".gitignore");
  const marker = attachmentMarker(id);
  const existing = lstatSync(ignore, { throwIfNoEntry: false });
  return existing?.isFile() && existing.size === marker.length && readFileSync(ignore, "utf8") === marker;
}

function directory(path: string) {
  // A checkout can already contain .octave, including a link outside the checkout.
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) mkdirSync(path, { mode: 0o700 });
  else if (!entry.isDirectory()) throw new Error("Unsafe attachment directory");
  return !entry;
}

/** Whether a message with this file could be sent now. */
export function isReadable(data: string, { id, name }: Pick<Attachment, "id" | "name">) {
  const source = join(data, "attachments", id, name);
  try {
    accessSync(source, constants.R_OK);
    return lstatSync(source).isFile();
  } catch {
    return false;
  }
}

/** For a runner. It fails like the copy below when the file is gone. */
export async function readAttachment(data: string, { id, name }: Attachment) {
  const source = join(data, "attachments", id, name);
  if (!lstatSync(source, { throwIfNoEntry: false })?.isFile()) throw new Error("Missing attachment");
  return readFile(source);
}

/** Drafts can predate the checkout. Only copy files referenced by the message being sent. */
export function prepareAttachments(data: string, cwd: string, text: string) {
  for (const { id, name } of splitAttachments(text).files) {
    if (name.toLowerCase() === ".gitignore") throw new Error("Reserved attachment name");
    const source = join(data, "attachments", id, name);
    if (!lstatSync(source, { throwIfNoEntry: false })?.isFile()) throw new Error("Missing attachment");

    const root = join(cwd, ".octave");
    const attachments = join(root, "attachments");
    directory(root);
    directory(attachments);
    const folder = join(attachments, id);
    if (directory(folder)) {
      writeFileSync(join(folder, ".gitignore"), attachmentMarker(id), { flag: "wx" });
    } else if (!owned(folder, id)) {
      throw new Error("Attachment folder already in use");
    }

    const target = join(folder, name);
    const file = lstatSync(target, { throwIfNoEntry: false });
    if (file && !file.isFile()) throw new Error("Unsafe attachment file");
    // Replace the working copy atomically. Never write through a link to another file.
    const temp = join(folder, randomUUID());
    copyFileSync(source, temp, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    try {
      renameSync(temp, target);
    } catch (error) {
      unlinkSync(temp);
      throw error;
    }
  }
}

/** Call it before accepting new drafts. A picker or a quick-fix dialog can have files later that no saved text names yet. */
export function listAttachments(data: string) {
  const root = join(data, "attachments");
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && attachmentId.test(entry.name)).map(({ name }) => name);
}

/**
 * Removes those of `ids` that nothing refers to, and returns the ones that could not be removed. `ids` come from
 * `listAttachments`, or from a text that does not name them any more.
 */
export function cleanAttachments(data: string, ids: string[], referenced: () => Set<string>): string[] {
  if (!ids.length) return [];
  const keep = referenced();
  return ids.filter((id) => {
    if (keep.has(id)) return false;
    try {
      removeFolder(join(data, "attachments", id), id);
      return false;
    } catch {
      return true;
    }
  });
}

/** Leaves every folder alone that Octave did not fill by itself. */
function removeFolder(folder: string, id: string) {
  if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) return;
  const entries = readdirSync(folder, { withFileTypes: true });
  const files = entries.filter(({ name }) => name !== ".gitignore");
  if (files.length > 1 || files.some((file) => !file.isFile())) return;
  if (!owned(folder, id)) {
    // An import or an earlier cleanup stopped between two steps. Then there is no file, and at most a part of the marker.
    if (files.length > 0 || (entries.length > 0 && !isStartOfMarker(folder, id))) return;
  }
  for (const { name } of files) unlinkSync(join(folder, name));
  // The marker goes last, so whatever is left is still known to be ours.
  if (entries.length > files.length) unlinkSync(join(folder, ".gitignore"));
  rmdirSync(folder);
}

function isStartOfMarker(folder: string, id: string) {
  const ignore = join(folder, ".gitignore");
  return lstatSync(ignore).isFile() && attachmentMarker(id).startsWith(readFileSync(ignore, "utf8"));
}

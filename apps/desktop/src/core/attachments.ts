import { randomUUID } from "node:crypto";
import { constants, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { attachmentId, splitAttachments } from "@octave/contracts";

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

/** Run before accepting new drafts, when no picker or quick-fix dialog can have unsaved files. */
export function cleanAttachments(data: string, referenced: () => Set<string>) {
  const root = join(data, "attachments");
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return;
  const folders = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && attachmentId.test(entry.name));
  if (!folders.length) return;
  const keep = referenced();
  for (const { name: id } of folders) {
    if (keep.has(id)) continue;
    const folder = join(root, id);
    if (!owned(folder, id)) continue;
    const files = readdirSync(folder, { withFileTypes: true }).filter((file) => file.name !== ".gitignore");
    if (files.length === 1 && files[0]!.isFile()) unlinkSync(join(folder, files[0]!.name));
    else if (files.length) continue;
    unlinkSync(join(folder, ".gitignore"));
    rmdirSync(folder);
  }
}

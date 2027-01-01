import { splitAttachments, type Attachment } from "@octave/contracts";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

export function filesOf(db: DatabaseSync, session: string) {
  const files = new Map<string, Attachment>();
  for (const row of db.prepare("SELECT text FROM entries WHERE discussion_id=? AND role='user' AND instr(text,'Attachment:') ORDER BY position").iterate(session)) {
    for (const file of splitAttachments(String(row["text"])).files) files.set(file.id, file);
  }
  return files;
}

const limit = 4 * 1024 * 1024;
const error = (text: string) => ({ text, isError: true });

export function openImage(db: DatabaseSync, file?: Attachment) {
  if (!file) return error("Attachment not found in this session.");
  const start = Date.now();
  try {
    const database = db.location();
    if (!database) return error("Attachment storage unavailable.");
    const root = join(dirname(database), "attachments");
    const folder = join(root, file.id);
    if (![root, folder].every(path => lstatSync(path).isDirectory())) return error("Unsafe attachment folder.");
    const fd = openSync(join(folder, file.name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.nlink !== 1) return error("Unreadable attachment.");
      if (info.size > limit) return error("Image too large (4 MiB limit).");
      const bytes = Buffer.alloc(info.size);
      let offset = 0;
      while (offset < bytes.length) {
        const count = readSync(fd, bytes, offset, bytes.length - offset, null);
        if (!count) return error("Image changed while reading.");
        offset += count;
        if (Date.now() - start > 10000) return error("Image read timed out.");
      }
      const signature = bytes.toString("hex", 0, 12);
      const mimeType = signature.startsWith("89504e470d0a1a0a") ? "image/png" : signature.startsWith("ffd8ff") ? "image/jpeg"
        : signature.startsWith("47494638") ? "image/gif" : /^52494646.{8}57454250/.test(signature) ? "image/webp" : undefined;
      if (!mimeType) return error("Unsupported image. Use PNG, JPEG, GIF or WebP.");
      return { text: JSON.stringify({ name: file.name, mimeType, bytes: info.size }), isError: false,
        image: { type: "image" as const, mimeType, data: bytes.toString("base64") } };
    } finally {
      closeSync(fd);
    }
  } catch (cause) {
    return error((cause as NodeJS.ErrnoException).code === "ENOENT" ? "Attachment deleted or missing." : "Attachment unreadable.");
  }
}

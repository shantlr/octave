import { constants } from "node:fs";
import { open, stat } from "node:fs/promises";
import { maxImageBytes, type FileContent } from "@octave/contracts";
import { describeContent } from "./files.ts";
import { imageTypeOf } from "./image.ts";

export function isSvg(text: string) {
  const preamble = /^(?:<\?xml[^>]*\?>|<!--[^]*?-->|<!DOCTYPE svg[^>]*>)/;
  let body = text.trim();
  for (let match; (match = preamble.exec(body));) body = body.slice(match[0].length).trimStart();
  return /^<svg(?=[\s/>])/.test(body) && (/^<svg[^>]*\/>$/.test(body) || /<\/svg\s*>$/.test(body));
}

/** Outside of a workspace, nobody has to click for an image. So nothing but the bytes of an image may cross the bridge. */
export async function localImage(path: string, maxBytes = maxImageBytes): Promise<FileContent> {
  const bytes = await readLocal(path, maxBytes);
  if (!Buffer.isBuffer(bytes)) return bytes;
  const mediaType = imageTypeOf(bytes) ?? (isSvg(bytes.toString()) ? "image/svg+xml" : undefined);
  if (!mediaType) return { type: "binary", bytes: bytes.length };
  return { type: "image", mediaType, data: bytes.toString("base64"), bytes: bytes.length };
}

/** Any file on this Mac that a person opened, within the limits of a file in the project. */
export async function localFile(path: string): Promise<FileContent> {
  const bytes = await readLocal(path, maxImageBytes);
  return Buffer.isBuffer(bytes) ? describeContent("100644", bytes.length, bytes).content : bytes;
}

/** Never opens pipes or devices. */
async function readLocal(path: string, maxBytes: number): Promise<Buffer | FileContent> {
  const restricted = { type: "unavailable", reason: "special-file" } as const;
  try {
    if (!(await stat(path)).isFile()) return restricted;
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile()) return restricted;
      if (info.size > maxBytes) return { type: "large", bytes: info.size };
      const bytes = Buffer.alloc(info.size);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
        if (!bytesRead) return { type: "unavailable", reason: "changing" };
        offset += bytesRead;
      }
      if ((await file.stat()).size !== bytes.length) return { type: "unavailable", reason: "changing" };
      return bytes;
    } finally {
      await file.close();
    }
  } catch (error) {
    switch ((error as NodeJS.ErrnoException).code) {
      case "ENOENT": case "ENOTDIR": return { type: "absent" };
      case "EPERM": case "EACCES": return { type: "unavailable", reason: "no-permission" };
      default: return restricted;
    }
  }
}

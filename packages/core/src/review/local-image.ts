import { constants } from "node:fs";
import { open, stat } from "node:fs/promises";
import { maxImageBytes, type FileContent } from "@octave/contracts";
import { imageTypeOf } from "./image.ts";

export function isSvg(text: string) {
  const preamble = /^(?:<\?xml[^>]*\?>|<!--[^]*?-->|<!DOCTYPE svg[^>]*>)/;
  let body = text.trim();
  for (let match; (match = preamble.exec(body));) body = body.slice(match[0].length).trimStart();
  return /^<svg(?=[\s/>])/.test(body) && (/^<svg[^>]*\/>$/.test(body) || /<\/svg\s*>$/.test(body));
}

// Outside a workspace only image bytes may cross the bridge. Never open pipes or devices.
export async function localImage(path: string, maxBytes = maxImageBytes): Promise<FileContent> {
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
      const mediaType = imageTypeOf(bytes) ?? (isSvg(bytes.toString()) ? "image/svg+xml" : undefined);
      if (!mediaType) return { type: "binary", bytes: bytes.length };
      return { type: "image", mediaType, data: bytes.toString("base64"), bytes: bytes.length };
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

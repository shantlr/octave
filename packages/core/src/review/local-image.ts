import { constants } from "node:fs";
import { open, stat } from "node:fs/promises";
import { maxImageBytes, maxImageBytesOnce, maxOpenedImageBytes, type FileContent, type ImageRequest, type ReviewResults } from "@octave/contracts";
import { describeContent, isImageName, stampOf } from "./files.ts";
import { imageTypeOf } from "./image.ts";

export function isSvg(text: string) {
  const preamble = /^(?:<\?xml[^>]*\?>|<!--[^]*?-->|<!DOCTYPE svg[^>]*>)/;
  let body = text.trim();
  for (let match; (match = preamble.exec(body));) body = body.slice(match[0].length).trimStart();
  return /^<svg(?=[\s/>])/.test(body) && (/^<svg[^>]*\/>$/.test(body) || /<\/svg\s*>$/.test(body));
}

export type PreviewContent = FileContent | Extract<ReviewResults["review.preview"], { type: "oversized" }>;

/** How much of a file a preview may load. */
export interface PreviewLimit {
  maxBytes: number;
  /** The person opened an image. Above the limit, they get the choice to load it once. */
  isOpened?: boolean;
  /** Only this state of the file may be loaded. */
  version?: string | undefined;
}

export const automatic: PreviewLimit = { maxBytes: maxImageBytes };

export function limitFor(path: string, image?: ImageRequest, version?: string): PreviewLimit {
  // Without a version, nobody was asked.
  if (image === "once" && version !== undefined) return { maxBytes: maxImageBytesOnce, isOpened: true, version };
  return (image ? image !== "inline" && image !== "seen" : isImageName(path)) ? { maxBytes: maxOpenedImageBytes, isOpened: true } : automatic;
}

const tooLarge = (bytes: number, version: string, { isOpened }: PreviewLimit): PreviewContent => (isOpened && bytes <= maxImageBytesOnce ? { type: "oversized", bytes, version } : { type: "large", bytes });

function imageOf(bytes: Buffer): FileContent {
  const mediaType = imageTypeOf(bytes) ?? (isSvg(bytes.toString()) ? "image/svg+xml" : undefined);
  return mediaType ? { type: "image", mediaType, data: bytes.toString("base64"), bytes: bytes.length } : { type: "binary", bytes: bytes.length };
}

/** Without bytes, the file is larger than the limit. */
export function describePreview(file: { mode: string; size: number; version: string; bytes?: Buffer }, limit: PreviewLimit): PreviewContent {
  if (!file.bytes) return tooLarge(file.size, file.version, limit);
  const { content } = describeContent(file.mode, file.size, file.bytes);
  // It is only too large for text, such as an SVG.
  return content.type === "large" && limit.isOpened ? imageOf(file.bytes) : content;
}

/** Outside of a workspace, nobody has to click for an image. So nothing but the bytes of an image may cross the bridge. */
export async function localImage(path: string, limit = automatic): Promise<PreviewContent> {
  const bytes = await readLocal(path, limit);
  return Buffer.isBuffer(bytes) ? imageOf(bytes) : bytes;
}

/** Any file on this Mac that a person opened, within the limits of a file in the project. */
export async function localFile(path: string, limit = automatic): Promise<PreviewContent> {
  const bytes = await readLocal(path, limit);
  return Buffer.isBuffer(bytes) ? describePreview({ mode: "100644", size: bytes.length, version: "", bytes }, limit) : bytes;
}

/** Never opens pipes or devices. */
async function readLocal(path: string, limit: PreviewLimit): Promise<Buffer | PreviewContent> {
  const restricted = { type: "unavailable", reason: "special-file" } as const;
  try {
    if (!(await stat(path)).isFile()) return restricted;
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await file.stat({ bigint: true });
      if (!info.isFile()) return restricted;
      const version = stampOf(info);
      if (limit.version !== undefined && version !== limit.version) return { type: "unavailable", reason: "changing" };
      const size = Number(info.size);
      if (size > limit.maxBytes) return tooLarge(size, version, limit);
      const bytes = Buffer.alloc(size);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
        if (!bytesRead) return { type: "unavailable", reason: "changing" };
        offset += bytesRead;
      }
      const after = await file.stat({ bigint: true });
      if (limit.version === undefined ? after.size !== info.size : stampOf(after) !== version) return { type: "unavailable", reason: "changing" };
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

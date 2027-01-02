import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { attachmentMarker } from "@octave/agent-runner/attachments";
import { attachment, attachmentId, maxAttachmentBytes, validAttachmentName, type Attachment, type AttachmentPreview } from "@octave/contracts";
import { localImage } from "@octave/core/local-image";
import { openAttachment } from "./session-files.ts";

/** Stores a copy. When that fails, nothing of it stays. */
export async function saveAttachment(data: string, givenName: string, bytes: Uint8Array): Promise<Attachment> {
  const id = randomUUID();
  const folder = join(data, "attachments", id);
  // Reserve the working copy's .gitignore for Octave.
  const name = givenName.toLowerCase() === ".gitignore" ? "attached.gitignore" : givenName;
  try {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await writeFile(join(folder, ".gitignore"), attachmentMarker(id), { flag: "wx" });
    await writeFile(join(folder, name), bytes, { flag: "wx", mode: 0o600 });
    return attachment(id, name);
  } catch (error) {
    // The next start tries again when this fails as well.
    await rm(folder, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

const previewBytes = 100_000;
const scheme = "octave-pdf://attachment/";

/** What the preview of an attachment shows. Reads a long text only at its start, and leaves a PDF to the viewer of the browser. */
export async function previewAttachment(data: string, { id, name }: Pick<Attachment, "id" | "name">): Promise<AttachmentPreview> {
  const source = await openAttachment(data, { id, name }).catch(() => undefined);
  if (!source) return { type: "missing" };
  const { handle, size: bytes } = source;
  let start: Buffer;
  try {
    const buffer = Buffer.alloc(Math.min(bytes, previewBytes));
    start = buffer.subarray(0, (await handle.read(buffer, 0, buffer.length, 0)).bytesRead);
  } finally {
    await handle.close();
  }
  if (isPdf(start)) return { type: "pdf", bytes, address: `${scheme}${id}/${encodeURIComponent(name)}` };
  const image = await localImage(join(data, "attachments", id, name), { maxBytes: maxAttachmentBytes });
  if (image.type === "image") return image;
  const isCut = start.length < bytes;
  const text = textOf(start, isCut);
  return text === undefined ? { type: "other", bytes } : { type: "text", bytes, text, isCut };
}

const isPdf = (bytes: Buffer) => bytes.subarray(0, 5).toString("latin1") === "%PDF-";

function textOf(bytes: Buffer, isCut: boolean) {
  if (bytes.includes(0)) return undefined;
  try {
    // The cut can go through the middle of a character. That one is left out.
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: isCut });
  } catch {
    return undefined;
  }
}

/** The stored file behind the address of a PDF preview. Frames may only show those. */
export function pdfAddress(url: string): Pick<Attachment, "id" | "name"> | undefined {
  const [id, encoded, extra] = url.startsWith(scheme) ? url.slice(scheme.length).replace(/#.*$/, "").split("/") : [];
  if (!id || !encoded || extra !== undefined || !attachmentId.test(id)) return undefined;
  try {
    const name = decodeURIComponent(encoded);
    return validAttachmentName(name) ? { id, name } : undefined;
  } catch {
    return undefined;
  }
}

export async function pdfResponse(data: string, url: string) {
  const file = pdfAddress(url);
  const source = file && (await openAttachment(data, file).catch(() => undefined));
  if (!source) return new Response(null, { status: 404 });
  try {
    const bytes = await source.handle.readFile();
    if (!isPdf(bytes)) return new Response(null, { status: 403 });
    return new Response(bytes, { headers: { "Content-Type": "application/pdf", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" } });
  } finally {
    await source.handle.close();
  }
}

import { randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, rename, stat, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import type { Attachment, SessionFile } from "@octave/contracts";
import type { CoreProcess } from "./core-process.ts";

type Disk = { path: string; identity: string };
const identity = (stats: BigIntStats) => [stats.dev, stats.ino, stats.ctimeNs].join(":");

async function resolveFile(core: Pick<CoreProcess, "handle">, data: string, file: SessionFile) {
  if (file.type === "review.preview") return core.handle({ ...file, type: "session.source" });
  return storedFile(data, file.attachmentId, file.name);
}

async function storedFile(data: string, id: string, name: string): Promise<Disk> {
  const root = join(data, "attachments");
  const folder = join(root, id);
  const path = join(folder, name);
  const info = await lstat(path, { bigint: true });
  if (!info.isFile() || info.nlink !== 1n || !(await lstat(root)).isDirectory() || !(await lstat(folder)).isDirectory()) throw new Error("Restricted attachment");
  return { path, identity: identity(info) };
}

/** The caller closes the handle. */
export async function openAttachment(data: string, { id, name }: Pick<Attachment, "id" | "name">) {
  return verified(await storedFile(data, id, name));
}

async function verified(source: Disk) {
  const handle = await open(source.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || identity(info) !== source.identity) throw new Error("Source changed");
    return { handle, size: Number(info.size) };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

/** Selects a file or a folder in Finder, and never opens it. Without it, Finder would show another place, so it is looked up at the click. */
export async function revealFile(core: Pick<CoreProcess, "handle">, data: string, file: SessionFile, show: (path: string) => void) {
  let path: string;
  if (file.type === "attachment.load") {
    const source = await resolveFile(core, data, file).catch(() => undefined);
    if (!source || !("path" in source)) return { error: "The original is not there any more." };
    path = source.path;
  } else {
    const place = await core.handle({ type: "review.locate", discussionId: file.discussionId, path: file.path });
    if (place.status !== "found") return { error: placeProblems[place.status] };
    path = place.path;
  }
  show(path);
  return { revealed: true as const };
}

const placeProblems = {
  missing: "The original is not there any more.",
  ambiguous: "Several repositories have this file. Include the repository name.",
  remote: "This is on the remote runner.",
};

/** Publish only a complete copy. Keep the existing destination until the last rename. */
export async function saveCopy(source: Disk | { data: string; original: string }, destination: string) {
  const temp = join(dirname(destination), "." + randomUUID());
  const output = await open(temp, "wx", 0o600);
  try {
    try {
      if ("data" in source) {
        if (source.original === destination) throw new Error("Choose a different file");
        await output.writeFile(Buffer.from(source.data, "base64"));
      } else {
        const { handle, size } = await verified(source);
        try {
          const existing = await stat(destination, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
          });
          if (existing && identity(existing) === source.identity) throw new Error("Choose a different file");
          for await (const chunk of handle.createReadStream({ autoClose: false })) await output.writeFile(chunk);
          if ((await output.stat()).size !== size || identity(await handle.stat({ bigint: true })) !== source.identity) throw new Error("Source changed");
        } finally {
          await handle.close();
        }
      }
    } finally {
      await output.close();
    }
    await rename(temp, destination);
  } catch (error) {
    await unlink(temp);
    throw error;
  }
}

const media = new Map<string, SessionFile>();

export async function sessionFile(core: CoreProcess, data: string, file: SessionFile, action: "video" | "download" | "reveal", { pick, reveal }: { pick: (name: string) => Promise<string | undefined>; reveal: (path: string) => void }) {
  if (action === "reveal") return revealFile(core, data, file, reveal);
  if (action === "video") {
    const url = "octave-video://preview/" + randomUUID();
    if (media.size >= 16) media.delete(media.keys().next().value!);
    media.set(url, file);
    return { url };
  }
  const source = await resolveFile(core, data, file).catch(() => ({ error: "File missing or access restricted." }));
  if ("error" in source) return source;
  const path = await pick(file.type === "attachment.load" ? file.name : basename(file.path));
  if (!path) return { saved: false };
  try {
    await saveCopy(source, path);
    return { saved: true };
  } catch {
    return { error: "Could not save. Check the original and choose a different destination." };
  }
}

export async function videoResponse(core: CoreProcess, data: string, request: Request) {
  const file = media.get(request.url);
  if (!file) return new Response(null, { status: 404 });
  const source = await resolveFile(core, data, file);
  if (!("path" in source)) return new Response(null, { status: 403 });
  const { handle, size } = await verified(source);
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("Range") ?? "");
  const start = Number(range?.[1] ?? 0);
  const end = Math.min(size - 1, Number(range?.[2] || size - 1));
  if (start > end) {
    await handle.close();
    return new Response(null, { status: 416 });
  }
  const stream = handle.createReadStream({ start, end, signal: request.signal });
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
    status: range ? 206 : 200,
    headers: {
      "Accept-Ranges": "bytes",
      "Content-Length": String(end - start + 1),
      "Content-Type": /\.webm$/i.test(source.path) ? "video/webm" : /\.og[vg]$/i.test(source.path) ? "video/ogg" : "video/mp4",
      ...(range && { "Content-Range": `bytes ${start}-${end}/${size}` }),
    },
  });
}

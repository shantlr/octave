import { randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdir, open, rename, rm, stat, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { runnerFileProblems, type Attachment, type SessionFile } from "@octave/contracts";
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
  "runner-problem": "This is on the remote runner.",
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

interface Surroundings {
  pick: (name: string) => Promise<string | undefined>;
  reveal: (path: string) => void;
  /** A folder of Octave alone, for what is not complete yet. */
  staging: string;
}

export async function sessionFile(core: Pick<CoreProcess, "handle">, data: string, file: SessionFile, action: "video" | "download" | "cancel" | "reveal", { pick, reveal, staging }: Surroundings) {
  if (action === "reveal") return revealFile(core, data, file, reveal);
  const key = JSON.stringify({ ...file, image: undefined });
  if (action === "cancel") {
    downloads.get(key)?.();
    return { saved: false };
  }
  if (action === "video") {
    const source = await resolveFile(core, data, file).catch(() => undefined);
    if (source && "isOnRunner" in source) {
      // A player only knows that it got nothing, so the reason has to come before it.
      const found = await readPart(core, file, 0, 0);
      if ("problem" in found) return { error: runnerFileProblems[found.problem] };
    }
    const url = "octave-video://preview/" + randomUUID();
    if (media.size >= 16) media.delete(media.keys().next().value!);
    media.set(url, file);
    return { url };
  }
  if (downloads.has(key)) return { error: "This file is already being saved." };
  downloads.set(key, () => {});
  try {
    const source = await resolveFile(core, data, file).catch(() => ({ error: "File missing or access restricted." }));
    if ("error" in source) return source;
    const path = await pick(file.type === "attachment.load" ? file.name : basename(file.path));
    if (!path) return { saved: false };
    if ("isOnRunner" in source) return await saveFromRunner(core, file as Extract<SessionFile, { type: "review.preview" }>, key, path, staging);
    try {
      await saveCopy(source, path);
      return { saved: true };
    } catch {
      return { error: "Could not save. Check the original and choose a different destination." };
    }
  } finally {
    downloads.delete(key);
  }
}

/** Downloads that go on, and how to end each one. A window that loads again still cannot start the same one twice. */
const downloads = new Map<string, () => void>();

/** The destination is only touched once the whole file is on this Mac. */
async function saveFromRunner(core: Pick<CoreProcess, "handle">, { discussionId, path }: { discussionId: string; path: string }, key: string, destination: string, staging: string) {
  const to = join(staging, randomUUID());
  try {
    // What a crash left. Nothing else ever puts files there.
    if (downloads.size === 1) await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true, mode: 0o700 });
    downloads.set(key, () => void core.handle({ type: "session.cancel-fetch", to }).catch(() => {}));
    const fetched = await core.handle({ type: "session.fetch", discussionId, path, to });
    if ("isCancelled" in fetched) return { saved: false };
    if ("problem" in fetched) return { error: fetched.problem === "offline" ? "The connection to the runner was lost, or it did not answer. Nothing was saved." : runnerFileProblems[fetched.problem] };
    if ("isUnwritable" in fetched) return { error: "This Mac could not store the file. Check its free space and try again." };
    await saveCopy(fetched, destination);
    return { saved: true };
  } catch {
    return { error: "Could not save. Check the free space on this Mac, or choose a different destination." };
  } finally {
    await rm(to, { force: true }).catch(() => {});
  }
}

/** In bytes. Agents use the same connection, so no piece may take it for long. */
const partBytes = 512 * 1024;

/** Only a path in a session leads to a runner. */
function readPart(core: Pick<CoreProcess, "handle">, file: SessionFile, offset: number, limit = partBytes) {
  const { discussionId, path } = file as Extract<SessionFile, { type: "review.preview" }>;
  return core.handle({ type: "session.part", discussionId, path, offset, limit });
}

/** The player asks for a place in the file, and then only takes as much as it plays soon. */
async function runnerVideo(core: Pick<CoreProcess, "handle">, file: SessionFile, request: Request) {
  const { start, last, isPart } = rangeOf(request);
  const first = await readPart(core, file, start);
  if ("problem" in first) return new Response(null, { status: 503 });
  const { size, version } = first;
  const end = Math.min(size - 1, last ?? size - 1);
  if (start > end) return new Response(null, { status: 416 });
  let offset = start;
  let part: typeof first | undefined = first;
  let isOver = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = part ?? await readPart(core, file, offset);
      part = undefined;
      if (isOver) return;
      if ("problem" in next || next.version !== version || !next.bytes) throw new Error("The file cannot be read on");
      const bytes = Buffer.from(next.bytes, "base64").subarray(0, end + 1 - offset);
      offset += bytes.length;
      controller.enqueue(new Uint8Array(bytes));
      if (offset > end) controller.close();
    },
    cancel() { isOver = true; },
  });
  return videoOf(file.type === "review.preview" ? file.path : file.name, stream, { start, end, size, isPart });
}

function rangeOf(request: Request) {
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("Range") ?? "");
  return { start: Number(range?.[1] ?? 0), last: range?.[2] ? Number(range[2]) : undefined, isPart: range !== null };
}

function videoOf(path: string, stream: ReadableStream<Uint8Array>, { start, end, size, isPart }: { start: number; end: number; size: number; isPart: boolean }) {
  return new Response(stream, {
    status: isPart ? 206 : 200,
    headers: {
      "Accept-Ranges": "bytes",
      "Content-Length": String(end - start + 1),
      "Content-Type": /\.webm$/i.test(path) ? "video/webm" : /\.og[vg]$/i.test(path) ? "video/ogg" : "video/mp4",
      ...(isPart && { "Content-Range": `bytes ${start}-${end}/${size}` }),
    },
  });
}

export async function videoResponse(core: Pick<CoreProcess, "handle">, data: string, request: Request) {
  const file = media.get(request.url);
  if (!file) return new Response(null, { status: 404 });
  const source = await resolveFile(core, data, file);
  if ("isOnRunner" in source) return runnerVideo(core, file, request);
  if (!("path" in source)) return new Response(null, { status: 403 });
  const { handle, size } = await verified(source);
  const { start, last, isPart } = rangeOf(request);
  const end = Math.min(size - 1, last ?? size - 1);
  if (start > end) {
    await handle.close();
    return new Response(null, { status: 416 });
  }
  const stream = handle.createReadStream({ start, end, signal: request.signal });
  return videoOf(source.path, Readable.toWeb(stream) as ReadableStream<Uint8Array>, { start, end, size, isPart });
}

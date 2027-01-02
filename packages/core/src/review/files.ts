import { imageTypeOf } from "./image.ts";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, readdir, readlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { isRepositoryPath, type FileContent, type FileProblem } from "@octave/contracts";
import { blobHash, blobId } from "./git.ts";

/** Beyond either limit, a file is only named with its size. */
export const maxTextBytes = 1024 * 1024;
export const maxTextLines = 20_000;
export { maxImageBytes } from "@octave/contracts";
/** Without SVG, which is also text. */
export const isImageName = (path: string) => /\.(png|apng|jpe?g|gif|webp|avif|ico|bmp)$/i.test(path);
/** Reading more than this only to know whether it is the same would hold up every look. */
const maxHashedBytes = 100 * 1024 * 1024;

/** As Git writes them. */
export type FileMode = "100644" | "100755" | "120000";

/** What is in the working tree at a path. */
export type WorkingFile =
  | { type: "absent" }
  /** `commit` is what another repository inside of this one has checked out. */
  | { type: "unavailable"; reason: FileProblem; commit?: string }
  /** Without `bytes`, the file is larger than the limit. */
  | ({ type: "file"; mode: FileMode; size: number; bytes?: Buffer } & FileVersion);

export interface FileVersion {
  version: string;
  /** Only for a file with CRLF: its version with the line endings of Git, and whether Git would take it for text by itself. */
  converted?: { version: string; looksLikeText: boolean };
}

export type KnownVersions = Map<string, FileVersion & { stamp: string }>;

const isMissing = (error: unknown) => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

function explain(error: unknown): WorkingFile {
  if (isMissing(error)) return { type: "absent" };
  const { code } = error as NodeJS.ErrnoException;
  return { type: "unavailable", reason: code === "EACCES" || code === "EPERM" ? "no-permission" : code === "ELOOP" ? "changing" : "special-file" };
}

/** Whether a link is among the folders that lead to the file. Behind it could be any place on this computer. */
export async function isBehindLink(root: string, path: string) {
  let folder = root;
  for (const part of path.split("/").slice(0, -1)) {
    folder = join(folder, part);
    if ((await lstat(folder)).isSymbolicLink()) return true;
  }
  return false;
}

/** Whether the folders have exactly this name. A disk that ignores upper and lower case finds a file by its old name as well. */
async function hasExactName(root: string, path: string) {
  let folder = root;
  for (const part of path.split("/")) {
    if (!(await readdir(folder)).some((name) => name.normalize() === part.normalize())) return false;
    folder = join(folder, part);
  }
  return true;
}

function convertLines(bytes: Buffer, idLength: number): FileVersion["converted"] {
  if (!bytes.includes("\r\n")) return undefined;
  // One character for each byte, so nothing but the line endings changes.
  const text = bytes.toString("latin1").replaceAll("\r\n", "\n");
  return { version: blobId(Buffer.from(text, "latin1"), idLength), looksLikeText: !text.includes("\0") && !text.includes("\r") };
}

export const stampOf = ({ dev, ino, size, mtimeNs, ctimeNs, mode }: BigIntStats) => [dev, ino, size, mtimeNs, ctimeNs, mode].join(":");

export type SourceReader = (path: string, stats: BigIntStats) => void;

interface ReadOptions {
  source?: SourceReader;
  imageOnly?: boolean;
  /** Above the limit, nothing is read, and the version names the state on the disk. With a version, only that state is read. */
  preview?: { version?: string | undefined };
  privateWorkspace?: boolean;
  withBytes?: boolean;
  /** Of the bytes that come back. */
  maxBytes?: number;
  /** Another changed path differs only in upper and lower case, and could be the same file on this disk. */
  hasTwin?: boolean;
  sizeBefore?: () => Promise<number | undefined>;
}

/**
 * Reads files of one working tree, and never anything outside of it. Links are read as links.
 * The versions of files that did not change since the last look are remembered, so looking again is cheap.
 */
export class WorkingTree {
  readonly #root: string;
  readonly #idLength: number;
  readonly #versions: KnownVersions;

  constructor(root: string, idLength: number, versions: KnownVersions) {
    this.#root = root;
    this.#idLength = idLength;
    this.#versions = versions;
  }

  /** Only the version, unless the content is asked for. */
  async read(path: string, { source, imageOnly, preview, privateWorkspace = false, withBytes = false, maxBytes = maxTextBytes, hasTwin = false, sizeBefore }: ReadOptions = {}): Promise<WorkingFile> {
    // Git had bytes in this name that are no text, so it cannot be opened by it.
    if (path.includes("\uFFFD")) return { type: "unavailable", reason: "unreadable-name" };
    if (!isRepositoryPath(path)) return { type: "unavailable", reason: "special-file" };
    const full = join(this.#root, path);
    let handle: FileHandle | undefined;
    try {
      if (await isBehindLink(this.#root, path)) return { type: "unavailable", reason: "behind-link" };
      const stats = await lstat(full, { bigint: true });
      if (privateWorkspace && (!stats.isFile() || stats.nlink !== 1n)) return { type: "absent" };
      if (hasTwin && !(await hasExactName(this.#root, path))) return { type: "absent" };
      if (stats.isSymbolicLink()) {
        const target = await readlink(full, { encoding: "buffer" });
        return { type: "file", mode: "120000", version: blobId(target, this.#idLength), size: target.length, bytes: target };
      }
      if (stats.isDirectory()) return { type: "unavailable", reason: "repository" };
      if (!stats.isFile()) return { type: "unavailable", reason: "special-file" };

      const mode: FileMode = (stats.mode & 0o100n) === 0n ? "100644" : "100755";
      const size = Number(stats.size);
      const known = this.#versions.get(path);
      if ((!withBytes || size > maxBytes) && known?.stamp === stampOf(stats)) return { type: "file", mode, size, version: known.version, ...(known.converted && { converted: known.converted }) };
      // Another size is another content, so nobody has to read all of it to know.
      if (!source && !preview && size > maxHashedBytes && size !== (await sizeBefore?.())) return { type: "file", mode, version: `size-${size}-${stats.mtimeNs}`, size };

      // A pipe that takes the place of the file now must not make this wait forever.
      handle = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const opened = await handle.stat({ bigint: true });
      // Checked again with the file open: a folder can have become a link after the first look.
      const isSame = !(await isBehindLink(this.#root, path)) && opened.dev === stats.dev && opened.ino === stats.ino && opened.isFile();
      if (!isSame) return { type: "unavailable", reason: "changing" };

      if (source) {
        if (imageOnly) {
          const header = Buffer.alloc(16);
          const { bytesRead } = await handle.read(header, 0, header.length, 0);
          if (!imageTypeOf(header.subarray(0, bytesRead))) return { type: "absent" };
        }
        source(full, opened);
        return { type: "file", mode, size, version: stampOf(opened) };
      }

      const stamp = stampOf(opened);
      const isExpected = (stats: BigIntStats) => preview?.version === undefined || stampOf(stats) === preview.version;
      if (!isExpected(opened)) return { type: "unavailable", reason: "changing" };
      if (preview && opened.size > maxBytes) return { type: "file", mode, size: Number(opened.size), version: stamp };

      const { bytes, ...version } = await this.#consume(handle, Number(opened.size), maxBytes);
      const after = await handle.stat({ bigint: true });
      // Otherwise the version may be half old and half new. The next look reads it again.
      if (stampOf(after) === stamp) this.#versions.set(path, { stamp, ...version });
      if (!isExpected(after)) return { type: "unavailable", reason: "changing" };
      return { type: "file", mode, ...version, size: bytes?.length ?? size, ...(bytes && withBytes && { bytes }) };
    } catch (error) {
      return explain(error);
    } finally {
      await handle?.close();
    }
  }

  /** Never keeps more than the limit, however much the file grows meanwhile. */
  async #consume(handle: FileHandle, size: number, maxBytes: number): Promise<FileVersion & { bytes?: Buffer }> {
    if (size <= maxBytes) {
      const buffer = Buffer.alloc(size);
      let length = 0;
      while (length < size) {
        const { bytesRead } = await handle.read(buffer, length, size - length, length);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      const bytes = buffer.subarray(0, length);
      const converted = size <= maxTextBytes ? convertLines(bytes, this.#idLength) : undefined;
      return { version: blobId(bytes, this.#idLength), bytes, ...(converted && { converted }) };
    }
    const hash = blobHash(size, this.#idLength);
    const chunk = Buffer.alloc(maxTextBytes);
    for (let position = 0; position < size; ) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, size - position), position);
      if (bytesRead === 0) break;
      hash.update(chunk.subarray(0, bytesRead));
      position += bytesRead;
    }
    return { version: hash.digest("hex") };
  }
}

/** What can be shown of some bytes. Without them, the file was too large to read. */
export function describeContent(mode: string, size: number, bytes: Buffer | undefined): { content: FileContent; isUtf8: boolean } {
  if (!bytes) return { content: { type: "large", bytes: size }, isUtf8: true };
  const mediaType = mode === "120000" ? undefined : imageTypeOf(bytes);
  if (mediaType) return { content: { type: "image", mediaType, bytes: size, data: bytes.toString("base64") }, isUtf8: true };
  if (bytes.length > maxTextBytes) return { content: { type: "large", bytes: size }, isUtf8: true };
  if (mode !== "120000" && bytes.includes(0)) return { content: { type: "binary", bytes: size }, isUtf8: true };
  const text = bytes.toString();
  // Replacement characters take another number of bytes, so only real UTF-8 survives the way back.
  const isUtf8 = Buffer.from(text).equals(bytes);
  if (mode === "120000") return { content: { type: "link", text }, isUtf8 };
  if (text.split("\n", maxTextLines + 2).length > maxTextLines + 1) return { content: { type: "large", bytes: size }, isUtf8 };
  return { content: { type: "text", text: text.replace(/^\uFEFF/, "") }, isUtf8 };
}

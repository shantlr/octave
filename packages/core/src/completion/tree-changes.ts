import type { ChangedFile, ChangedFileStatus, FileContent, ReviewFile, ReviewNotice } from "@octave/contracts";
import { describeContent, maxImageBytes, maxTextBytes } from "../review/files.ts";
import { git, gitText, readBlobs, splitNul, type GitOptions } from "../review/git.ts";

const maxFiles = 3000;

interface Side {
  mode: string;
  id: string;
}
interface Change {
  path: string;
  oldPath: string | null;
  status: ChangedFileStatus;
  before: Side | null;
  after: Side | null;
}

/** What differs between two trees that Git has. Needs no checkout, so it still works after one is gone. */
export async function compareTrees(folder: string, from: string, to: string, options: GitOptions = {}): Promise<Change[]> {
  const parts = splitNul(await git(folder, ["diff-tree", "-r", "-z", "-M", "--raw", "--no-abbrev", "--no-ext-diff", "--no-textconv", from, to], options));
  const changes: Change[] = [];
  for (let index = 0; index < parts.length; ) {
    // ":100644 100644 <id> <id> M", then one path, or two for a rename.
    const [oldMode, newMode, oldId, newId, kind = ""] = parts[index]!.slice(1).split(" ");
    const isRenamed = kind.startsWith("R");
    const first = parts[index + 1]!;
    const side = (mode: string | undefined, id: string | undefined) => (mode === "000000" ? null : { mode: mode!, id: id! });
    changes.push({
      path: isRenamed ? parts[index + 2]! : first,
      oldPath: isRenamed ? first : null,
      status: isRenamed ? "renamed" : kind === "A" ? "new" : kind === "D" ? "deleted" : "changed",
      before: side(oldMode, oldId),
      after: side(newMode, newId),
    });
    index += isRenamed ? 3 : 2;
  }
  return changes;
}

const versionOf = ({ before, after }: Change) => [before, after].map((side) => (side ? `${side.mode}-${side.id}` : "absent")).join("..");

export async function listTreeChanges(folder: string, from: string, to: string): Promise<{ files: ChangedFile[]; omitted: number }> {
  const changes = await compareTrees(folder, from, to);
  return { files: changes.slice(0, maxFiles).map((change) => ({ path: change.path, oldPath: change.oldPath, status: change.status, version: versionOf(change), viewed: "no" })), omitted: Math.max(0, changes.length - maxFiles) };
}

/** Undefined when nothing differs at this path. */
export async function readTreeChange(folder: string, from: string, to: string, path: string): Promise<Omit<ReviewFile, "head" | "base"> | undefined> {
  const change = (await compareTrees(folder, from, to)).find((candidate) => candidate.path === path);
  if (!change) return undefined;
  const maxBytes = /\.(png|apng|jpe?g|gif|webp|avif|ico|bmp)$/i.test(path) ? maxImageBytes : maxTextBytes;
  const ids = [change.before, change.after].flatMap((side) => (side && side.mode !== "160000" ? [side.id] : []));
  const blobs = await readBlobs(folder, [...new Set(ids)], maxBytes, 2 * maxBytes, {});
  const read = async (side: Side | null): Promise<{ content: FileContent; isUtf8: boolean }> => {
    if (!side) return { content: { type: "absent" }, isUtf8: true };
    if (side.mode === "160000") return { content: { type: "unavailable", reason: "repository" }, isUtf8: true };
    const bytes = blobs.get(side.id);
    if (bytes) return describeContent(side.mode, bytes.length, bytes);
    const size = Number(await gitText(folder, ["cat-file", "-s", side.id]).catch(() => undefined));
    return { content: Number.isSafeInteger(size) ? { type: "large", bytes: size } : { type: "unavailable", reason: "missing-object" }, isUtf8: true };
  };
  const [before, after] = await Promise.all([read(change.before), read(change.after)]);
  const notices: ReviewNotice[] = [];
  if (change.before && change.after && change.before.mode !== change.after.mode) notices.push(change.before.mode === "120000" || change.after.mode === "120000" ? "type" : "mode");
  if (!before.isUtf8 || !after.isUtf8) notices.push("encoding");
  return {
    path,
    oldPath: change.oldPath,
    status: change.status,
    version: versionOf(change),
    isViewed: false,
    original: { ...before.content, version: change.before?.id ?? null },
    current: { ...after.content, version: change.after?.id ?? null },
    notices,
  };
}

/** Whether the result brings files that only Git LFS can fetch. Octave runs Git without it, so a checkout would get pointers instead. */
export async function bringsLargeFiles(folder: string, from: string, to: string) {
  const ids = (await compareTrees(folder, from, to)).flatMap(({ after }) => (after && after.mode.startsWith("100") ? [after.id] : []));
  const blobs = await readBlobs(folder, [...new Set(ids)], 1024, 64 * 1024 * 1024, {});
  return [...blobs.values()].some((bytes) => bytes.toString("latin1", 0, 42) === "version https://git-lfs.github.com/spec/v1");
}

import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, normalize } from "node:path";
import { shortPath, type FolderContents, type PathPlace } from "@octave/contracts";
import { isBehindLink } from "./files.ts";
import { findInRepositories, pathInWorkspace, type RepositoryPlace, type Workspace } from "./preview.ts";

/** More rows than this help nobody to find a file. */
export const maxFolderEntries = 10_000;

/** Where a discussion looks for a path before the rest of the disk. */
export interface Scope {
  workspace?: Workspace | undefined;
  repositories: RepositoryPlace[];
}

type Inside = { root: string; file: string; kind: "file" | "folder" };

/** A path as an agent writes it: `~` is the home folder, and a folder can end with a slash. */
export function readPath(path: string, home = homedir()) {
  const full = path === "~" || path.startsWith("~/") ? home + path.slice(1) : path;
  const clean = full.startsWith("/") ? normalize(full) : full;
  return clean.replace(/(?<=.)\/+$/, "");
}

async function kindOf(root: string, file: string, isPrivate = false): Promise<Inside | undefined> {
  try {
    const stats = await lstat(join(root, file));
    if (stats.isDirectory()) return { root, file, kind: "folder" };
    // The preview refuses the same ones, because they can lead into another discussion.
    return isPrivate && (!stats.isFile() || stats.nlink !== 1) ? undefined : { root, file, kind: "file" };
  } catch {
    return undefined;
  }
}

/** The same places in the same order as for the content of a file, so both always mean the same one. */
async function findInside(path: string, { workspace, repositories }: Scope, signal: AbortSignal): Promise<Inside | "ambiguous" | undefined> {
  const file = workspace && pathInWorkspace(workspace, path);
  const own = file === undefined ? undefined : await kindOf(workspace!.root, file, true);
  return own ?? findInRepositories(path, repositories, (root, name) => kindOf(root, name), signal);
}

/** Looks only at the names on the disk. Nothing is opened. */
export async function locate(written: string, scope: Scope, signal: AbortSignal, home = homedir()): Promise<PathPlace> {
  const path = readPath(written, home);
  const inside = await findInside(path, scope, signal);
  if (inside === "ambiguous") return { status: "ambiguous" };
  const found = (full: string, kind: Inside["kind"], isOutside: boolean): PathPlace => ({ status: "found", kind, path: full, shown: shortPath(full, home), isOutside });
  if (inside) return found(join(inside.root, inside.file), inside.kind, false);
  if (!path.startsWith("/")) return { status: "missing" };
  // A link that leads nowhere is still something to show in Finder.
  const stats = await stat(path).catch(() => lstat(path).catch(() => undefined));
  return stats ? found(path, stats.isDirectory() ? "folder" : "file", true) : { status: "missing" };
}

export async function readFolder(written: string, scope: Scope, signal: AbortSignal, limit = maxFolderEntries): Promise<FolderContents> {
  const inside = await findInside(readPath(written), scope, signal);
  if (!inside || inside === "ambiguous" || inside.kind !== "folder") return { status: "unavailable", reason: "missing" };
  const { root, file } = inside;
  try {
    if (file !== "" && (await isBehindLink(root, file))) return { status: "unavailable", reason: "behind-link" };
    const entries = (await readdir(join(root, file), { withFileTypes: true })).filter(({ name }) => name !== ".git" && name !== ".DS_Store");
    const { compare } = new Intl.Collator("en");
    const names = (isFolder: boolean) => entries.filter((entry) => entry.isDirectory() === isFolder).map(({ name }) => name).sort(compare);
    const files = names(false);
    const folders = names(true).slice(0, limit);
    const room = limit - folders.length;
    return { status: "loaded", files: files.slice(0, room), folders, omitted: entries.length - folders.length - Math.min(files.length, room) };
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return { status: "unavailable", reason: code === "ENOENT" || code === "ENOTDIR" ? "missing" : "no-permission" };
  }
}

/** For a copy or a video of a file outside of the project. The place behind a link is used, because the link itself is never opened. */
export async function outsideSource(path: string) {
  const full = path.startsWith("/") ? await realpath(path).catch(() => undefined) : undefined;
  const stats = full === undefined ? undefined : await lstat(full, { bigint: true }).catch(() => undefined);
  return stats?.isFile() ? { path: full!, identity: [stats.dev, stats.ino, stats.ctimeNs].join(":") } : undefined;
}

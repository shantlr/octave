import { lstat, realpath, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isRepositoryPath, type ProjectRepository, type ReviewResults } from "@octave/contracts";
import { brainstormPath } from "../designs/workspace.ts";
import { verifyRepository } from "./git.ts";
import { type SourceReader, WorkingTree } from "./files.ts";
import { automatic, describePreview, type PreviewContent, type PreviewLimit } from "./local-image.ts";

const generated = ".codex/generated_images";
const sessionId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const picture = /^[\w-]+\.(?:png|webp|jpe?g)$/i;

const absent = { type: "absent" } as const;

interface CodexRun {
  sessionId: string;
  runId: string;
  started: number | null;
  finished: number | null;
}

// Codex can finish without mentioning the image. Only inspect this discussion’s image folders.
export async function generatedImages(runs: CodexRun[], home = homedir()): Promise<ReviewResults["review.generated"]> {
  const paths: ReviewResults["review.generated"] = [];
  for (const [id, session] of Map.groupBy(runs, (run) => run.sessionId)) {
    if (!sessionId.test(id)) continue;
    const legacy = session.filter((run) => run.started === null);
    const firstTimed = session.reduce((first, run) => Math.min(first, run.started ?? Infinity), Infinity);
    const folder = join(home, generated, id);
    if (await realpath(folder).catch(() => undefined) !== folder) continue;
    const files = await readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const file of files) {
      if (!file.isFile() || !picture.test(file.name)) continue;
      const path = join(folder, file.name);
      const info = await stat(path).catch(() => undefined);
      if (!info) continue;
      const created = Math.floor(info.birthtimeMs || info.mtimeMs);
      // Old sessions have no run times. Only attribute their images when there is a single possible run.
      const matches = session.filter(({ started, finished }) => started !== null && finished !== null && started <= created && created <= finished);
      const owner = created < firstTimed && legacy.length === 1 ? legacy[0] : matches.length === 1 ? matches[0] : undefined;
      paths.push({ path, runId: owner?.runId ?? null });
    }
  }
  return paths;
}

/** The own folder of a Brainstorm. It is named from the root, so that a redirected folder on the way is noticed. */
export interface Workspace {
  root: string;
  folder: string;
}

export async function findWorkspace(projects: string, discussion: { homeProjectId: string; id: string }): Promise<Workspace | undefined> {
  const root = await realpath(dirname(projects)).catch(() => undefined);
  const parts = brainstormPath(projects, discussion.homeProjectId, discussion.id);
  return root && parts ? { root, folder: join(...parts) } : undefined;
}

/** Below the root of the workspace. Undefined for a path that leads out of it. */
export function pathInWorkspace({ root, folder }: Workspace, path: string) {
  const top = join(root, folder);
  if (path === top || path === ".") return folder;
  const file = path.startsWith(top + "/") ? path.slice(top.length + 1) : path.replace(/^\.\//, "");
  return isRepositoryPath(file) ? join(folder, file) : undefined;
}

export async function previewBrainstorm(workspace: Workspace, path: string, limit = automatic, source?: SourceReader, imageOnly = false): Promise<PreviewContent> {
  const file = pathInWorkspace(workspace, path);
  // Include the workspace itself in the reader's checks for redirected directories.
  return file === undefined ? absent : read(workspace.root, file, limit, { privateWorkspace: true, source, imageOnly });
}

export type RepositoryPlace = Pick<ProjectRepository, "path" | "name">;

/** Asks `look` about each place that a path can mean. The path can also start with the name of its repository. */
export async function findInRepositories<Found>(path: string, repositories: RepositoryPlace[], look: (repository: string, file: string) => Promise<Found | undefined>, signal?: AbortSignal): Promise<Found | "ambiguous" | undefined> {
  const absolute = path.startsWith("/");
  const relative = path === "." ? "" : path.replace(/^\.\//, "");
  async function lookup(qualified: boolean) {
    let found: Found | undefined;
    for (const { path: root, name } of repositories) {
      const start = absolute ? root : qualified ? name : undefined;
      if (start !== undefined && relative !== start && !relative.startsWith(start + "/")) continue;
      const file = start === undefined ? relative : relative.slice(start.length + 1);
      if (file !== "" && !isRepositoryPath(file)) continue;
      // Git is only asked about a repository that has something there.
      if (await isMissing(join(root, file))) continue;
      try {
        await verifyRepository(root, signal);
      } catch {
        continue;
      }
      const next = await look(root, file);
      if (next === undefined) continue;
      if (found !== undefined) return "ambiguous" as const;
      found = next;
    }
    return found;
  }
  // A folder inside a checkout may have the same name as the checkout itself.
  const direct = await lookup(false);
  return direct === undefined && !absolute && !path.startsWith("./") ? lookup(true) : direct;
}

const isMissing = (path: string) => lstat(path).then(() => false, (error: NodeJS.ErrnoException) => error.code === "ENOENT" || error.code === "ENOTDIR");

export async function previewFile(path: string, repositories: RepositoryPlace[], sessions: string[], home = homedir(), signal?: AbortSignal, source?: SourceReader, limit = automatic): Promise<ReviewResults["review.preview"]> {
  const prefix = join(home, generated) + "/";
  if (path.startsWith(prefix)) {
    const [id, name, extra] = path.slice(prefix.length).split("/");
    if (!id || !name || extra !== undefined || !sessionId.test(id) || !sessions.includes(id) || !picture.test(name)) return absent;
    const image = await read(home, path.slice(home.length + 1), limit, { source, imageOnly: true });
    return image.type === "image" || image.type === "oversized" || image.type === "large" || (image.type === "unavailable" && image.reason === "changing") ? image : absent;
  }
  const found = await findInRepositories(path, repositories, async (root, file) => {
    const content = file === "" ? absent : await read(root, file, limit, { source });
    return content.type === "absent" ? undefined : content;
  }, signal);
  return found === "ambiguous" ? { type: "ambiguous" } : (found ?? absent);
}

async function read(root: string, path: string, limit: PreviewLimit, { privateWorkspace = false, source, imageOnly = false }: { privateWorkspace?: boolean; source?: SourceReader | undefined; imageOnly?: boolean }): Promise<PreviewContent> {
  const file = await new WorkingTree(root, 40, new Map()).read(path, { ...(source && { source, imageOnly }), withBytes: true, maxBytes: limit.maxBytes, preview: { version: limit.version }, privateWorkspace });
  return file.type === "file" ? describePreview(file, limit) : file;
}

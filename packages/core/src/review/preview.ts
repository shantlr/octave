import { realpath, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isRepositoryPath, type ProjectRepository, type ReviewResults } from "@octave/contracts";
import { brainstormPath } from "../designs/workspace.ts";
import { verifyRepository } from "./git.ts";
import { describeContent, maxImageBytes, type SourceReader, WorkingTree } from "./files.ts";

const generated = ".codex/generated_images";
const sessionId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const picture = /^[\w-]+\.(?:png|webp|jpe?g)$/i;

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

export async function previewBrainstorm(projects: string, discussion: { homeProjectId: string; id: string }, path: string, source?: SourceReader) {
  const absent = { type: "absent" } as const;
  const root = await realpath(dirname(projects)).catch(() => undefined);
  if (!root) return absent;
  const parts = brainstormPath(projects, discussion.homeProjectId, discussion.id);
  if (!parts) return absent;
  const workspace = join(...parts);
  const prefix = join(root, workspace) + "/";
  const file = path.startsWith(prefix) ? path.slice(prefix.length) : path.replace(/^\.\//, "");
  if (!isRepositoryPath(file)) return absent;
  // Include the workspace itself in the reader's checks for redirected directories.
  return read(root, join(workspace, file), true, source);
}

export async function previewFile(path: string, repositories: Pick<ProjectRepository, "path" | "name">[], sessions: string[], home = homedir(), signal?: AbortSignal, source?: SourceReader): Promise<ReviewResults["review.preview"]> {
  const absent = { type: "absent" } as const;
  const prefix = join(home, generated) + "/";
  if (path.startsWith(prefix)) {
    const [id, name, extra] = path.slice(prefix.length).split("/");
    if (!id || !name || extra !== undefined || !sessionId.test(id) || !sessions.includes(id) || !picture.test(name)) return absent;
    const image = await read(home, path.slice(home.length + 1), false, source, true);
    return image.type === "image" ? image : absent;
  }

  const relative = path.replace(/^\.\//, "");
  const absolute = path.startsWith("/");
  const candidates = repositories.filter((repo) => !absolute || path.startsWith(repo.path + "/"));
  async function lookup(qualified: boolean) {
    let found: ReviewResults["review.preview"] = absent;
    for (const repo of candidates) {
      if (qualified && !relative.startsWith(repo.name + "/")) continue;
      const file = absolute ? path.slice(repo.path.length + 1) : qualified ? relative.slice(repo.name.length + 1) : relative;
      if (!isRepositoryPath(file)) continue;
      try {
        await verifyRepository(repo.path, signal);
      } catch {
        continue;
      }
      const content = await read(repo.path, file, false, source);
      if (content.type === "absent") continue;
      if (found.type !== "absent") return { type: "ambiguous" } as const;
      found = content;
    }
    return found;
  }

  // A folder inside a checkout may have the same name as the checkout itself.
  const direct = await lookup(false);
  return direct.type === "absent" && !absolute && !path.startsWith("./") && isRepositoryPath(relative) ? lookup(true) : direct;
}

async function read(root: string, path: string, privateWorkspace = false, source?: SourceReader, imageOnly = false) {
  const file = await new WorkingTree(root, 40, new Map()).read(path, { ...(source && { source, imageOnly }), withBytes: true, maxBytes: maxImageBytes, privateWorkspace });
  return file.type === "file" ? describeContent(file.mode, file.size, file.bytes).content : file;
}

import { codeFence, readBlocks } from "./sent-blocks.ts";
import type { RepositoryDelivery } from "./completion.ts";
import type { CommandReader } from "./ideas.ts";

/** A local checkout that belongs to a project. Octave only reads it. An implementation works in a checkout of its own. */
export interface ProjectRepository {
  id: string;
  projectId: string;
  /** The top folder of the checkout, without links in it. */
  path: string;
  /** The last part of the path. */
  name: string;
  /** Missing until the person has chosen something. */
  delivery?: RepositoryDelivery;
}

export const reviewViews = ["unified", "split", "current"] as const;
export type ReviewView = (typeof reviewViews)[number];

export const reviewTreeWidths = { min: 160, max: 480, initial: 240 } as const;

/** `original` is the file in HEAD, or in the commit that an implementation started from. `current` is the one in the working tree. */
export type ReviewSide = "original" | "current";

/** What exactly was on screen when a comment was written. */
export interface CodeRevision {
  /** `null` in a repository without a commit. */
  head: string | null;
  /** The Git object ID of the commented side, also when Git does not have it as an object. */
  version: string;
  /** The commit of the original side, when that is not HEAD. */
  base?: string;
}

/** A note on lines of a file. It waits next to the draft of its discussion, like a comment on a reply. */
export interface CodeComment {
  id: string;
  discussionId: string;
  repositoryId: string;
  repositoryName: string;
  /** Below the repository. For the original side of a renamed file, its old path. */
  path: string;
  side: ReviewSide;
  /** Line numbers of that side, from 1. Both belong to the range. */
  start: number;
  end: number;
  /** These lines as they were. */
  excerpt: string;
  revision: CodeRevision;
  text: string;
  /** False while it is being written. It is kept then, but is not part of the draft. */
  isAdded: boolean;
}

/** Whether a comment still fits what is on disk. `lines-changed` also covers lines that moved. */
export type CodeCommentState = "current" | "file-changed" | "lines-changed" | "unavailable";

/** `index-only`: the working tree is like the original, but something else is staged, or committed since then. */
export type ChangedFileStatus = "new" | "changed" | "deleted" | "renamed" | "conflicted" | "index-only" | "unavailable";

export interface ChangedFile {
  path: string;
  oldPath: string | null;
  status: ChangedFileStatus;
  /** Stands for the content of both sides. The same content always has the same version. */
  version: string;
  /** `changed`: another version of this file was viewed, but not this one. */
  viewed: "yes" | "no" | "changed";
}

/** What an implementation is compared with, instead of HEAD. */
export interface ReviewBase {
  /** The branch it was taken from. */
  name: string;
  commit: string;
}

export interface RepositoryChanges {
  /** What is checked out, also when the files are compared with something else. */
  head: string | null;
  /** `null` when the files are compared with HEAD. */
  base: ReviewBase | null;
  /** `null` without a branch. */
  branch: string | null;
  files: ChangedFile[];
  /** Files beyond the limit. They were not compared, so they are not part of `files`. */
  omitted: number;
  /** Of all files together. Missing where nobody counted them. */
  lines?: LineCounts;
}

export interface LineCounts {
  added: number;
  removed: number;
}

/**
 * What one reply of an implementation changed. Kept until the work is merged or its discussion is closed.
 * `working`: still compared with the files on disk. `unavailable`: the files could not be captured, so nobody can say.
 */
export interface ImplementationTurn extends LineCounts {
  runId: string;
  discussionId: string;
  /** From 1. Closing a discussion starts the count again. */
  number: number;
  /** From the message that started it. */
  title: string;
  state: "working" | "finished" | "unavailable";
  /** The net changes of a finished one. Before that, all counts are 0. */
  files: number;
}

/** How a path in a reply is to be understood on this Mac. The content is not read for it. */
export type PathPlace =
  | {
      status: "found";
      kind: "file" | "folder";
      /** From the top of the disk. */
      path: string;
      /** The same, with `~` for the home folder. */
      shown: string;
      /** Neither in a repository of the discussion nor in its own folder. */
      isOutside: boolean;
    }
  | { status: "missing" }
  /** Several repositories have it. */
  | { status: "ambiguous" }
  /** The discussion runs on another machine, so nothing on this Mac is meant. The runner is only asked once somebody opens the path. */
  | { status: "remote" }
  | { status: "runner-problem"; problem: RunnerFileProblem };

/** Why a runner shows nothing for a path. */
export type RunnerFileProblem = "offline" | "not-mounted" | "no-checkout" | "outside" | "missing" | "ambiguous" | "no-permission" | "special-file" | "folder" | "changing";

export const runnerFileProblems: Record<RunnerFileProblem, string> = {
  offline: "The runner did not answer. Check the connection and try again.",
  "not-mounted": "The storage folder of this session is not available on the runner. Check that its disk is mounted and try again.",
  "no-checkout": "The runner has no files of this session. They come with its first message, and go once the work is merged or the session is cleaned up.",
  outside: "This path is not among the files of this session on the runner, so it was not opened.",
  missing: "Nothing was found at this path on the runner.",
  ambiguous: "The session’s own folder and the project both have this path. Only the full path says which one is meant.",
  "no-permission": "The runner has no permission to read this.",
  "special-file": "This is not an ordinary file, so it is not read.",
  folder: "This path leads to a folder, and not to a file.",
  changing: "This file changed while it was read. Try again.",
};

/** What is directly in a folder, by name. */
export type FolderContents =
  | { status: "loaded"; files: string[]; folders: string[]; /** Entries beyond the limit. */ omitted: number }
  | { status: "unavailable"; reason: "missing" | "no-permission" | "behind-link" }
  | { status: "runner-problem"; problem: RunnerFileProblem };

export type FileProblem = "no-permission" | "behind-link" | "special-file" | "repository" | "missing-object" | "unreadable-name" | "changing";

export type FileContent =
  | { type: "text"; text: string }
  /** The target as text. It is never followed. */
  | { type: "link"; text: string }
  /** `data` is Base64. An SVG is text instead. */
  | { type: "image"; mediaType: string; bytes: number; data: string }
  | { type: "binary"; bytes: number }
  | { type: "large"; bytes: number }
  | { type: "absent" }
  | { type: "unavailable"; reason: FileProblem };

export type ReviewNotice = "partly-staged" | "mode" | "line-endings" | "final-newline" | "encoding" | "lfs-pointer" | "type";

export interface ReviewFile extends Omit<ChangedFile, "viewed"> {
  head: string | null;
  base: string | null;
  isViewed: boolean;
  original: FileContent & { version: string | null };
  current: FileContent & { version: string | null };
  notices: ReviewNotice[];
}

/** The part of a review that Octave keeps. */
export interface ReviewState {
  discussion: { title: string; isClosed: boolean };
  /** Its work can be merged from here. */
  isImplementation: boolean;
  /** Once a merge starts the checkout may be gone. */
  mergeStarted: boolean;
  /** Of the home project first, then of the projects it is linked to. */
  repositories: (ProjectRepository & { projectName: string })[];
  /** `null` until one was chosen, and after the chosen one left the project. */
  repositoryId: string | null;
  view: ReviewView;
  path: string | null;
  treeWidth: number;
  /** Also the unfinished ones. Sent ones are missing. */
  comments: CodeComment[];
}

export type RepositoryProblem = "missing" | "not-a-repository" | "git-missing" | "not-trusted" | "failed" | "workspace-unavailable";

/** The whole list of one discussion. */
export type TurnsChange = { type: "turns.changed"; discussionId: string; turns: ImplementationTurn[] };

export type ReviewChange = TurnsChange | { type: "repositories.changed"; projectId: string; repositories: ProjectRepository[] } | { type: "code-comment.changed"; comment: CodeComment };

/** Answered from the database. */
export type ReviewCommand =
  | { type: "repositories.save"; projectId: string; paths: string[] }
  | { type: "review.get"; discussionId: string }
  | { type: "review.choose"; discussionId: string; repositoryId: string; view: ReviewView; path: string | null }
  | { type: "review.mark-viewed"; discussionId: string; repositoryId: string; path: string; version: string; isViewed: boolean; /** The marks of a turn are its own. */ runId?: string }
  | { type: "review.resize"; width: number }
  | { type: "code-comment.save"; comment: CodeComment; recoveryId?: string }
  | { type: "code-comment.remove"; discussionId: string; commentId: string };

/**
 * `inline`, `seen` and `open` use the saved image when there is one. `retry` reads the file again and replaces it. Only `inline`
 * never asks a runner, because it also runs for replies that nobody looks at. `seen` is for one that is on the screen. `once` loads
 * an image above the limit, and only in the version that the person was asked about.
 */
export type ImageRequest = "inline" | "seen" | "open" | "retry" | "once";

export type ReviewReadCommand =
  | { type: "review.preview"; discussionId: string; path: string; entryId?: string; image?: ImageRequest; version?: string }
  /** `isOpened`: a person wants to see it, so a runner is asked as well. */
  | { type: "review.locate"; discussionId: string; path: string; isOpened?: true }
  | { type: "review.folder"; discussionId: string; path: string }
  | { type: "review.generated"; discussionId: string }
  /** With `runId`, only what that turn of an implementation changed. */
  | { type: "review.files"; discussionId: string; repositoryId: string; runId?: string }
  | { type: "review.file"; discussionId: string; repositoryId: string; path: string; listingId?: string; runId?: string }
  | { type: "review.check"; discussionId: string };

/** Only the main process sends it, for a folder that a person has just picked. */
export type InspectCommand = { type: "repository.inspect"; path: string };

/** Answered by the main process. */
export type ChooseRepositoryCommand = { type: "repository.choose"; defaultPath?: string };

type Accepted<Reason extends string> = { status: "accepted" } | { status: "rejected"; reason: Reason };
export type InspectResult = { status: "found"; path: string; name: string } | { status: "rejected"; reason: RepositoryProblem };

export interface ReviewResults {
  "repositories.save": Accepted<"unknown-project" | "unknown-repository">;
  "review.get": { status: "loaded"; review: ReviewState } | { status: "rejected"; reason: "unknown-discussion" };
  "review.choose": Accepted<"unknown-repository">;
  "review.mark-viewed": Accepted<"unknown-repository" | "unknown-turn">;
  "review.resize": null;
  "code-comment.save": Accepted<"unknown-repository" | "unknown-source" | "already-sent"> | { status: "recovered" };
  "code-comment.remove": Accepted<"unknown-discussion">;
  /** `oversized`: nothing was loaded, and the person can decide to load this version. */
  "review.preview": FileContent | { type: "oversized"; bytes: number; version: string } | { type: "ambiguous" } | { type: "temporary-missing" } | { type: "remote" } | { type: "runner-problem"; problem: RunnerFileProblem };
  "review.locate": PathPlace;
  "review.folder": FolderContents;
  "review.generated": { path: string; runId: string | null }[];
  "review.files": { status: "loaded"; listingId?: string; changes: RepositoryChanges } | { status: "rejected"; reason: "unknown-repository" | "unknown-turn" | RepositoryProblem };
  /** `not-changed`: it is like the original, or not there at all. */
  "review.file": { status: "loaded"; file: ReviewFile } | { status: "rejected"; reason: "unknown-repository" | "unknown-turn" | "not-changed" | RepositoryProblem };
  "review.check": Record<string, CodeCommentState>;
  "repository.inspect": InspectResult;
  "repository.choose": InspectResult | { status: "cancelled" };
}

export interface ReviewBridge {
  /** Asks for a folder in a system dialog. */
  chooseRepository(defaultPath?: string): Promise<ReviewResults["repository.choose"]>;
  /** The whole list of a project. A path has to be in it already, or come from `chooseRepository`. */
  saveRepositories(projectId: string, paths: string[]): Promise<ReviewResults["repositories.save"]>;
  get(discussionId: string): Promise<ReviewResults["review.get"]>;
  choose(discussionId: string, repositoryId: string, view: ReviewView, path: string | null): Promise<ReviewResults["review.choose"]>;
  /** Without `image`, this is for a path that the person opened, and also reads files outside the project. */
  preview(discussionId: string, path: string, entryId?: string, image?: ImageRequest, version?: string): Promise<ReviewResults["review.preview"]>;
  /** Looks where a path leads, without reading what is there. Only with `isOpened` does it ask a runner. */
  locate(discussionId: string, path: string, isOpened?: true): Promise<PathPlace>;
  /** One level of a folder in the project. */
  folder(discussionId: string, path: string): Promise<FolderContents>;
  generated(discussionId: string): Promise<ReviewResults["review.generated"]>;
  getFiles(discussionId: string, repositoryId: string, runId?: string): Promise<ReviewResults["review.files"]>;
  getFile(discussionId: string, repositoryId: string, path: string, listingId?: string, runId?: string): Promise<ReviewResults["review.file"]>;
  /** By the ID of each unsent comment. */
  checkComments(discussionId: string): Promise<ReviewResults["review.check"]>;
  markViewed(discussionId: string, repositoryId: string, path: string, version: string, isViewed: boolean, runId?: string): Promise<ReviewResults["review.mark-viewed"]>;
  saveTreeWidth(width: number): Promise<null>;
  /** If the message was sent during editing, keep the change as a private note with this ID. */
  saveComment(comment: CodeComment, recoveryId?: string): Promise<ReviewResults["code-comment.save"]>;
  removeComment(discussionId: string, commentId: string): Promise<ReviewResults["code-comment.remove"]>;
}

export const maxExcerptLength = 20_000;
const maxPathLength = 4096;
const maxRepositories = 100;

const storedCommands: readonly string[] = ["repositories.save", "review.get", "review.choose", "review.mark-viewed", "review.resize", "code-comment.save", "code-comment.remove"] satisfies ReviewCommand["type"][];
const readCommands: readonly string[] = ["review.generated", "review.preview", "review.locate", "review.folder", "review.files", "review.file", "review.check", "repository.inspect"] satisfies (ReviewReadCommand | InspectCommand)["type"][];

export function isReviewCommand<Command extends { type: string }>(command: Command): command is Extract<Command, ReviewCommand> {
  return storedCommands.includes(command.type);
}

export function isReviewRead<Command extends { type: string }>(command: Command): command is Extract<Command, ReviewReadCommand | InspectCommand> {
  return readCommands.includes(command.type);
}

/** The lines as every part of the review counts them. A line break at the end starts no further line. */
export function splitLines(text: string) {
  if (text === "") return [];
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** In the order of the files. */
export function compareCodeComments(one: CodeComment, other: CodeComment) {
  return compare(one.repositoryName, other.repositoryName) || compare(one.path, other.path) || one.start - other.start || one.end - other.end;
}

const compare = (one: string, other: string) => (one < other ? -1 : one > other ? 1 : 0);

export const describeLines = ({ start, end }: Pick<CodeComment, "start" | "end">) => (start === end ? `line ${start}` : `lines ${start}–${end}`);

/** As the agent gets it. The revision tells it which content the line numbers belong to. */
export function renderCodeComment({ path, side, repositoryName, revision, excerpt, text, ...range }: CodeComment) {
  const name = /[`\r\n]/.test(path) ? JSON.stringify(path) : `\`${path}\``;
  const head = revision.head === null ? "no commit yet" : `HEAD ${revision.head.slice(0, 10)}`;
  const base = revision.base === undefined ? "" : `, base ${revision.base.slice(0, 10)}`;
  const where = side === "original" ? "original version" : "current version in the working tree";
  const fence = codeFence(excerpt, 3);
  return `${name}, ${describeLines(range)} of the ${where} (repository ${repositoryName}, ${head}${base}, blob ${revision.version.slice(0, 10)}):\n\n${fence}\n${excerpt}\n${fence}\n\n${text}`;
}

/** What a sent message still says about a comment on code. */
export interface SentCodeComment extends Pick<CodeComment, "path" | "side" | "start" | "end" | "repositoryName" | "excerpt" | "text"> {
  /** The first ten characters of both, as the agent got them. */
  revision: CodeRevision;
}

const sentComment = String.raw`(?:\x60([^\x60\r\n]+)\x60|("(?:[^"\\\r\n]|\\.)+")), lines? (\d+)(?:–(\d+))? of the (original version|current version in the working tree) \(repository ([^\r\n]+), (?:no commit yet|HEAD ([0-9a-f]{1,10}))(?:, base ([0-9a-f]{1,10}))?, blob ([^\s(),]{1,10})\):\n\n(\x60{3,})\n([\s\S]*?)\n\10\n\n`;

/** Reads the comments on code back out of a message. `before` has the comments on replies and mockups. */
export function readCodeComments(message: string): { before: string; comments: SentCodeComment[]; text: string } | undefined {
  return readBlocks(message, sentComment, ([, plain, quoted, start, end, side, repositoryName, head, base, version, , excerpt], text) => ({
    path: plain ?? readName(quoted!),
    side: side === "original version" ? "original" : "current",
    start: Number(start),
    end: Number(end ?? start),
    repositoryName: repositoryName!,
    excerpt: excerpt!,
    revision: { head: head ?? null, version: version!, ...(base !== undefined && { base }) },
    text,
  }));
}

/** Someone can also type such a name by hand, with an escape that does not exist. */
function readName(quoted: string) {
  try {
    return JSON.parse(quoted) as string;
  } catch {
    return quoted;
  }
}

/** Undefined when the command belongs to another part of Octave. */
export function parseReviewCommand(input: Record<string, unknown>, read: CommandReader): ReviewCommand | ReviewReadCommand | ChooseRepositoryCommand | undefined {
  const id = (name: string) => read.id(input[name], name);
  const flag = (value: unknown, name: string) => (typeof value === "boolean" ? value : read.refuse(`Invalid ${name}`));
  const turn = () => ("runId" in input ? { runId: id("runId") } : {});
  const repository = () => ({ discussionId: id("discussionId"), repositoryId: id("repositoryId") });
  switch (input["type"]) {
    case "repository.choose": {
      read.fields("defaultPath");
      const path = input["defaultPath"];
      if (path === undefined) return { type: "repository.choose" };
      if (typeof path !== "string" || !path || path.length > maxPathLength || path.includes("\0")) return read.refuse("Invalid path");
      return { type: "repository.choose", defaultPath: path };
    }
    case "repositories.save": {
      read.fields("projectId", "paths");
      const paths = input["paths"];
      if (!Array.isArray(paths) || paths.length > maxRepositories || !paths.every((path): path is string => typeof path === "string" && path !== "" && path.length <= maxPathLength && !path.includes("\0"))) return read.refuse("Invalid paths");
      return { type: "repositories.save", projectId: id("projectId"), paths: [...new Set(paths)] };
    }
    case "review.preview": {
      read.fields("discussionId", "path", "entryId", "image", "version");
      const { image, version } = input;
      if (image !== undefined && image !== "inline" && image !== "seen" && image !== "open" && image !== "retry" && image !== "once") return read.refuse("Invalid image request");
      if (image === "once" ? typeof version !== "string" || !/^[\d:]{1,200}$/.test(version) : version !== undefined) return read.refuse("Invalid image version");
      return { type: "review.preview", discussionId: id("discussionId"), path: parseDiskPath(input["path"], read), ...(image && { image }), ...(typeof version === "string" && { version }), ...("entryId" in input && { entryId: id("entryId") }) };
    }
    case "review.locate":
      read.fields("discussionId", "path", "isOpened");
      return { type: "review.locate", discussionId: id("discussionId"), path: parseDiskPath(input["path"], read), ...("isOpened" in input && (input["isOpened"] === true ? { isOpened: true } : read.refuse("Invalid request"))) };
    case "review.folder":
      read.fields("discussionId", "path");
      return { type: "review.folder", discussionId: id("discussionId"), path: parseDiskPath(input["path"], read) };
    case "review.generated":
    case "review.get":
    case "review.check":
      read.fields("discussionId");
      return { type: input["type"], discussionId: id("discussionId") };
    case "review.files":
      read.fields("discussionId", "repositoryId", "runId");
      return { type: "review.files", ...repository(), ...turn() };
    case "review.file":
      read.fields("discussionId", "repositoryId", "path", "listingId", "runId");
      return { type: "review.file", ...("listingId" in input && { listingId: id("listingId") }), ...repository(), path: parsePath(input["path"], read), ...turn() };
    case "review.choose": {
      read.fields("discussionId", "repositoryId", "view", "path");
      const view = reviewViews.find((option) => option === input["view"]) ?? read.refuse("Invalid view");
      return { type: "review.choose", ...repository(), view, path: input["path"] === null ? null : parsePath(input["path"], read) };
    }
    case "review.mark-viewed":
      read.fields("discussionId", "repositoryId", "path", "version", "isViewed", "runId");
      return { type: "review.mark-viewed", ...repository(), path: parsePath(input["path"], read), version: id("version"), isViewed: flag(input["isViewed"], "isViewed"), ...turn() };
    case "review.resize": {
      read.fields("width");
      const width = read.count(input["width"], "width", reviewTreeWidths.min);
      if (width > reviewTreeWidths.max) read.refuse("Invalid width");
      return { type: "review.resize", width };
    }
    case "code-comment.save":
      read.fields("comment", "recoveryId");
      return { type: "code-comment.save", comment: parseCodeComment(input["comment"], read, flag), ...("recoveryId" in input && { recoveryId: id("recoveryId") }) };
    case "code-comment.remove":
      read.fields("discussionId", "commentId");
      return { type: "code-comment.remove", discussionId: id("discussionId"), commentId: id("commentId") };
    default:
      return undefined;
  }
}

/** Below the repository, and never in the folder of Git itself. */
export function isRepositoryPath(path: string) {
  const parts = path.split("/");
  return path !== "" && path.length <= maxPathLength && !path.includes("\0") && parts.every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
}

function parsePath(value: unknown, read: CommandReader) {
  return typeof value === "string" && isRepositoryPath(value) ? value : read.refuse("Invalid path");
}

/** As an agent wrote it, so it can lead anywhere. */
function parseDiskPath(value: unknown, read: CommandReader) {
  return typeof value === "string" && value !== "" && value.length <= maxPathLength && !value.includes("\0") ? value : read.refuse("Invalid path");
}

function parseCodeComment(value: unknown, read: CommandReader, flag: (value: unknown, name: string) => boolean): CodeComment {
  const input = read.object(value, "id", "discussionId", "repositoryId", "repositoryName", "path", "side", "start", "end", "excerpt", "revision", "text", "isAdded");
  const revision = read.object(input["revision"], "head", "version", "base");
  const { side } = input;
  const start = read.count(input["start"], "start", 1);
  const excerpt = read.text(input["excerpt"], "excerpt");
  const text = read.text(input["text"], "text").trim();
  if ((side !== "original" && side !== "current") || excerpt.length > maxExcerptLength || text === "") return read.refuse("Invalid comment");
  return {
    id: read.id(input["id"], "id"),
    discussionId: read.id(input["discussionId"], "discussionId"),
    repositoryId: read.id(input["repositoryId"], "repositoryId"),
    repositoryName: read.text(input["repositoryName"], "repositoryName"),
    path: parsePath(input["path"], read),
    side,
    start,
    end: read.count(input["end"], "end", start),
    excerpt,
    revision: { head: revision["head"] === null ? null : read.id(revision["head"], "head"), version: read.id(revision["version"], "version"), ...(revision["base"] !== undefined && { base: read.id(revision["base"], "base") }) },
    text,
    isAdded: flag(input["isAdded"], "isAdded"),
  };
}

/** Local file references recognised in prose and inline code. */
export const pathPattern = /(?<![\w/.:])(?<!~(?=\/))(?:[.~]?\/)?(?:[\w@.-]+\/)*[\w-]+(?:\.[\w-]+)*\.(?:[cm]?[jt]sx?|py|rb|rs|go|java|swift|kt|cpp|h|c|css|scss|html|vue|svelte|mdx?|txt|json|ya?ml|toml|xml|sh|sql|log|csv|pdf|png|jpe?g|gif|webp|svg|avif|ico|bmp)(?:(?:#L|:)\d+(?:C\d+|:\d+|[-–]L?\d+)?)?(?![\w/-])/gi;

import type { CommandReader } from "./ideas.ts";
import type { RepositoryProblem } from "./review.ts";

/** How a local branch compares with the remote branch that it tracks. */
export interface Upstream {
  name: string;
  ahead: number;
  behind: number;
}

export interface CommitBranch {
  /** The full name, such as `refs/remotes/origin/main`. */
  ref: string;
  name: string;
  isRemote: boolean;
  /** The branch that the graph is drawn around. */
  isDefault: boolean;
  tip: string;
  /** Only when it tracks a remote branch that is known here. */
  upstream: Upstream | null;
}

export interface Commit {
  hash: string;
  shortHash: string;
  parents: string[];
  shortParents: string[];
  subject: string;
  author: string;
  /** Milliseconds, from the date of the commit. */
  at: number;
  /** No local branch reaches it. */
  isRemoteOnly: boolean;
}

export interface CommitHistory {
  /** All of them, whatever was asked for. The default one is first, then local ones, then remote ones. */
  branches: CommitBranch[];
  /** The newest first, and children always before their parents. */
  commits: Commit[];
  /** There are older commits than these. */
  hasMore: boolean;
  hasRemote: boolean;
  /** Milliseconds. Null when nothing says when this happened. */
  fetchedAt: number | null;
}

export interface CommitQuery {
  /** Only what this branch reaches. */
  ref: string | null;
  hidesRemotes: boolean;
  limit: number;
}

/** The commits of an implementation that its destination does not have, with the one that they started from. */
export interface ImplementationCommits {
  /** Like those of a history. */
  commits: Commit[];
  start: Commit;
}

/** The files of a commit, compared with its first parent. */
export interface CommitFiles {
  paths: string[];
  /** How many more there are. */
  omitted: number;
}

interface Place {
  projectId: string;
  repositoryId: string;
}

export interface PushRequest {
  branch: string;
  tip: string;
  remote: string | null;
  /** Null requests a preview. */
  review: string | null;
}

export interface PushPreview {
  status: "preview";
  remote: string;
  destination: string;
  publish: boolean;
  remotes: string[];
  commits: { hash: string; subject: string }[];
  blocked: string | null;
  review: string;
}

export type CommitsCommand =
  | ({ type: "commits.push" } & Place & PushRequest)
  | ({ type: "commits.list" } & Place & CommitQuery)
  | ({ type: "commits.files"; hash: string } & Place)
  /** `source` and `target` are where its branch and its destination are. Those of a runner are here once its checkout was looked at. Without a `target`, the destination is gone. */
  | { type: "commits.implementation"; discussionId: string; source: string; target: string | null }
  /** Updates the remote branches. The checkout and the local branches stay as they are. */
  | ({ type: "commits.fetch" } & Place);

type Rejected<Reason extends string = never> = { status: "rejected"; reason: Reason | "unknown-repository" | RepositoryProblem };

export interface CommitsResults {
  "commits.push": PushPreview | { status: "sent" } | { status: "blocked"; message: string } | Rejected;
  "commits.list": { status: "loaded"; history: CommitHistory } | Rejected<"unknown-branch">;
  "commits.files": { status: "loaded"; files: CommitFiles } | Rejected;
  "commits.implementation": ({ status: "loaded" } & ImplementationCommits) | { status: "rejected"; reason: "unknown-implementation" | RepositoryProblem };
  "commits.fetch": { status: "fetched" } | Rejected<"no-remote">;
}

export interface CommitsBridge {
  push(projectId: string, repositoryId: string, request: PushRequest): Promise<CommitsResults["commits.push"]>;
  list(projectId: string, repositoryId: string, query: CommitQuery): Promise<CommitsResults["commits.list"]>;
  files(projectId: string, repositoryId: string, hash: string): Promise<CommitsResults["commits.files"]>;
  implementation(discussionId: string, source: string, target: string | null): Promise<CommitsResults["commits.implementation"]>;
  fetch(projectId: string, repositoryId: string): Promise<CommitsResults["commits.fetch"]>;
}

/** How many commits one step loads. */
export const commitPage = 300;
/** The most that one question can ask for. */
export const maxCommits = 100_000;
const maxRefLength = 1000;

const commands: readonly string[] = ["commits.push", "commits.list", "commits.files", "commits.implementation", "commits.fetch"] satisfies CommitsCommand["type"][];

export function isCommitsCommand<Command extends { type: string }>(command: Command): command is Extract<Command, CommitsCommand> {
  return commands.includes(command.type);
}

/** Undefined when the command belongs to another part of Octave. */
export function parseCommitsCommand(input: Record<string, unknown>, read: CommandReader): CommitsCommand | undefined {
  const place = () => ({ projectId: read.id(input["projectId"], "projectId"), repositoryId: read.id(input["repositoryId"], "repositoryId") });
  // Anything else could be an option or an expression of Git.
  const hash = (name: string) => {
    const value = input[name];
    return typeof value === "string" && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(value) ? value : read.refuse(`Invalid ${name}`);
  };
  switch (input["type"]) {
    case "commits.push": {
      read.fields("projectId", "repositoryId", "branch", "tip", "remote", "review");
      const { branch, remote, review } = input;
      const name = (value: unknown): value is string => typeof value === "string" && value.length <= maxRefLength && /^[^-\s\0][^\s\0]*$/.test(value);
      if (!name(branch) || (remote !== null && !name(remote))) return read.refuse("Invalid branch or remote");
      const tip = hash("tip");
      if (review !== null && (typeof review !== "string" || !/^[a-f0-9]{64}$/.test(review))) return read.refuse("Invalid review");
      return { type: "commits.push", ...place(), branch, tip, remote, review };
    }
    case "commits.list": {
      read.fields("projectId", "repositoryId", "ref", "hidesRemotes", "limit");
      const { ref, hidesRemotes } = input;
      if (ref !== null && (typeof ref !== "string" || !/^refs\/(heads|remotes)\/./.test(ref) || ref.length > maxRefLength || ref.includes("\0"))) return read.refuse("Invalid ref");
      if (typeof hidesRemotes !== "boolean") return read.refuse("Invalid hidesRemotes");
      const limit = read.count(input["limit"], "limit", 1);
      if (limit > maxCommits) return read.refuse("Invalid limit");
      return { type: "commits.list", ...place(), ref, hidesRemotes, limit };
    }
    case "commits.files":
      read.fields("projectId", "repositoryId", "hash");
      return { type: "commits.files", ...place(), hash: hash("hash") };
    case "commits.implementation":
      read.fields("discussionId", "source", "target");
      return { type: "commits.implementation", discussionId: read.id(input["discussionId"], "discussionId"), source: hash("source"), target: input["target"] === null ? null : hash("target") };
    case "commits.fetch":
      read.fields("projectId", "repositoryId");
      return { type: "commits.fetch", ...place() };
    default:
      return undefined;
  }
}

import { utimes } from "node:fs/promises";
import type { CommitsCommand, CommitsResults, ProjectRepository } from "@octave/contracts";
import { git, gitText, RepositoryError, verifyRepository } from "../review/git.ts";
import { disabledHooks } from "../worktrees/git.ts";
import { pushBranch } from "./push.ts";
import { fetchRecord, readFiles, readHistory, readRange } from "./read.ts";

const fetchTimeout = 5 * 60_000;

/** What Git needs to reach a remote like in a terminal. Nobody is there to answer a question, so each one fails at once. */
function networkVariables() {
  const names = ["SSH_AUTH_SOCK", "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy"];
  const inherited = names.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]]));
  return { ...Object.fromEntries(inherited), GIT_ASKPASS: "false", SSH_ASKPASS: "false", SSH_ASKPASS_REQUIRE: "force", GCM_INTERACTIVE: "never" } as Record<string, string>;
}

/** Where an implementation belongs, and the commit that it started from. */
type FindImplementation = (discussionId: string) => { repositoryPath: string; base: string } | undefined;

/** The commits of the repositories of a project. Reads history, fetches and sends reviewed branches. */
export class Commits {
  readonly #repositories: (projectId: string) => ProjectRepository[];
  readonly #implementation: FindImplementation;
  readonly #stop = new AbortController();
  /** Opening the page twice asks the remote once. */
  readonly #fetching = new Map<string, Promise<CommitsResults["commits.fetch"]>>();
  readonly #sending = new Set<string>();
  readonly #fetchedAt = new Map<string, number>();

  constructor(repositories: (projectId: string) => ProjectRepository[], implementation: FindImplementation) {
    this.#repositories = repositories;
    this.#implementation = implementation;
  }

  async handle(command: CommitsCommand): Promise<CommitsResults[CommitsCommand["type"]]> {
    if (command.type === "commits.implementation") return this.#readImplementation(command);
    const repository = this.#repositories(command.projectId).find(({ id }) => id === command.repositoryId);
    if (!repository) return { status: "rejected", reason: "unknown-repository" };
    const { path } = repository;
    try {
      if (command.type === "commits.fetch") return await this.#fetchOnce(path);
      await verifyRepository(path, this.#stop.signal);
      if (command.type === "commits.push") {
        if (this.#sending.has(path)) return { status: "blocked", message: "A push is already running." };
        if (command.review) this.#sending.add(path);
        try {
          return await pushBranch(path, command, { signal: this.#stop.signal, timeout: fetchTimeout, variables: networkVariables(), config: await disabledHooks(path) });
        } finally {
          if (command.review) this.#sending.delete(path);
        }
      }
      if (command.type === "commits.files") return { status: "loaded", files: await readFiles(path, command.hash, this.#stop.signal) };
      const history = await readHistory(path, command, this.#stop.signal);
      if (!history) return { status: "rejected", reason: "unknown-branch" };
      const recorded = (await fetchRecord(path, this.#stop.signal))?.at ?? 0;
      return { status: "loaded", history: { ...history, fetchedAt: Math.max(recorded, this.#fetchedAt.get(path) ?? 0) || null } };
    } catch (error) {
      if (error instanceof RepositoryError) return { status: "rejected", reason: error.reason };
      throw error;
    }
  }

  /** Its worktree and its branch can be on another machine or gone. Only the objects have to be here. */
  async #readImplementation({ discussionId, source, target }: Extract<CommitsCommand, { type: "commits.implementation" }>): Promise<CommitsResults["commits.implementation"]> {
    const implementation = this.#implementation(discussionId);
    if (!implementation) return { status: "rejected", reason: "unknown-implementation" };
    const { repositoryPath, base } = implementation;
    try {
      await verifyRepository(repositoryPath, this.#stop.signal);
      return { status: "loaded", ...(await readRange(repositoryPath, { start: base, source, target }, this.#stop.signal)) };
    } catch (error) {
      if (error instanceof RepositoryError) return { status: "rejected", reason: error.reason };
      throw error;
    }
  }

  close() {
    this.#stop.abort();
  }

  #fetchOnce(path: string) {
    const running = this.#fetching.get(path) ?? this.#fetch(path).finally(() => this.#fetching.delete(path));
    this.#fetching.set(path, running);
    return running;
  }

  async #fetch(path: string): Promise<CommitsResults["commits.fetch"]> {
    const signal = this.#stop.signal;
    await verifyRepository(path, signal);
    if (!(await gitText(path, ["remote"], { signal }))) return { status: "rejected", reason: "no-remote" };
    // A failed fetch would leave FETCH_HEAD empty and new, as if it had worked. So only a finished one marks the time.
    const args = ["fetch", "--all", "--quiet", "--no-write-fetch-head", "--no-auto-maintenance", "--no-recurse-submodules"];
    const done = await git(path, args, { signal, timeout: fetchTimeout, config: await disabledHooks(path), variables: networkVariables() });
    // Git answers with 1 when one of several remotes failed.
    if (done === undefined) return { status: "rejected", reason: "failed" };
    const now = new Date();
    this.#fetchedAt.set(path, now.getTime());
    // Outlives a restart of Octave. Without the file there is nothing to keep.
    const record = await fetchRecord(path, signal);
    if (record) await utimes(record.path, now, now).catch(() => {});
    return { status: "fetched" };
  }
}

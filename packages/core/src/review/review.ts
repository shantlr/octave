import { splitLines, type CodeComment, type InspectCommand, type ProjectRepository, type ReviewCommand, type ReviewReadCommand, type ReviewResults, type ReviewState, type WorkspaceChange } from "@octave/contracts";
import type { Store } from "../store.ts";
import { inspectRepository, RepositoryError } from "./git.ts";
import { Repository } from "./repository.ts";
import type { ReviewStore } from "./store.ts";

/** Repositories that are kept ready for the next look. */
const maxOpen = 8;

/** Local checkouts of projects, and what people think about their changes. Reads repositories and never changes one. */
export class Review {
  readonly #store: Store;
  readonly #review: ReviewStore;
  /** Saves everything `work` does together, and then tells the windows. */
  readonly #accept: (work: () => WorkspaceChange[]) => { status: "accepted" };
  readonly #open = new Map<string, Repository>();
  /** Folders that a person has picked since the start. Only these can join a project. */
  readonly #picked = new Set<string>();
  readonly #stop = new AbortController();

  constructor(store: Store, accept: (work: () => WorkspaceChange[]) => { status: "accepted" }) {
    this.#store = store;
    this.#review = store.review;
    this.#accept = accept;
  }

  handle(command: ReviewCommand): ReviewResults[ReviewCommand["type"]] {
    switch (command.type) {
      case "repositories.save":
        return this.#saveRepositories(command.projectId, command.paths);
      case "review.get": {
        const review = this.#stateOf(command.discussionId);
        return review ? { status: "loaded", review } : { status: "rejected", reason: "unknown-discussion" };
      }
      case "review.choose": {
        const { discussionId, repositoryId, view, path } = command;
        if (!this.#find(discussionId, repositoryId)) return { status: "rejected", reason: "unknown-repository" };
        this.#review.savePlace(discussionId, repositoryId, view, path);
        return { status: "accepted" };
      }
      case "review.mark-viewed": {
        const { discussionId, repositoryId, path, version, isViewed } = command;
        if (!this.#find(discussionId, repositoryId)) return { status: "rejected", reason: "unknown-repository" };
        this.#review.setViewed(discussionId, repositoryId, path, version, isViewed);
        return { status: "accepted" };
      }
      case "review.resize":
        this.#review.saveTreeWidth(command.width);
        return null;
      case "code-comment.save":
        return this.#saveComment(command.comment);
      case "code-comment.remove": {
        const { discussionId, commentId } = command;
        if (!this.#store.hasDiscussion(discussionId)) return { status: "rejected", reason: "unknown-discussion" };
        return this.#accept(() => (this.#review.removeComment(discussionId, commentId) ? [{ type: "comments.removed", commentIds: [commentId] }] : []));
      }
    }
  }

  async read(command: ReviewReadCommand | InspectCommand): Promise<ReviewResults[(ReviewReadCommand | InspectCommand)["type"]]> {
    if (command.type === "repository.inspect") {
      const result = await inspectRepository(command.path, this.#stop.signal);
      if (result.status === "found") this.#picked.add(result.path);
      return result;
    }
    if (command.type === "review.check") return this.#check(command.discussionId);
    const { discussionId, repositoryId } = command;
    const repository = this.#find(discussionId, repositoryId);
    if (!repository) return { status: "rejected", reason: "unknown-repository" };
    try {
      if (command.type === "review.files") {
        const changes = await this.#repository(repository).changes();
        const viewed = this.#review.viewed(discussionId, repositoryId);
        const files = changes.files.map((file) => {
          const versions = viewed.get(file.path);
          return { ...file, viewed: versions === undefined ? ("no" as const) : versions.has(file.version) ? ("yes" as const) : ("changed" as const) };
        });
        return { status: "loaded", changes: { ...changes, files } };
      }
      const file = await this.#repository(repository).file(command.path);
      if (!file) return { status: "rejected", reason: "not-changed" };
      const isViewed = this.#review.viewed(discussionId, repositoryId).get(file.path)?.has(file.version) === true;
      return { status: "loaded", file: { ...file, isViewed } };
    } catch (error) {
      if (error instanceof RepositoryError) return { status: "rejected", reason: error.reason };
      throw error;
    }
  }

  close() {
    this.#stop.abort();
  }

  #saveRepositories(projectId: string, paths: string[]): ReviewResults["repositories.save"] {
    if (!this.#store.findProject(projectId)) return { status: "rejected", reason: "unknown-project" };
    const known = new Set(this.#review.repositories(projectId).map(({ path }) => path));
    if (paths.some((path) => !known.has(path) && !this.#picked.has(path))) return { status: "rejected", reason: "unknown-repository" };
    return this.#accept(() => {
      this.#review.setRepositories(projectId, paths);
      return [{ type: "repositories.changed", projectId, repositories: this.#review.repositories(projectId) }];
    });
  }

  #saveComment(comment: CodeComment): ReviewResults["code-comment.save"] {
    const { id, discussionId, repositoryId } = comment;
    const existing = this.#review.findComment(id);
    // The message has the comment as it was, so a later change would only pretend to change it.
    if (existing?.isSent) return { status: "rejected", reason: "already-sent" };
    // A comment outlives the place of its repository in the project. Only a new one needs it.
    const repository = existing ? undefined : this.#find(discussionId, repositoryId);
    if (!existing && !repository) return { status: "rejected", reason: "unknown-repository" };
    const isMoved = existing && !isSamePlace(existing.comment, comment);
    if (isMoved || (!existing && splitLines(`${comment.excerpt}\n`).length !== comment.end - comment.start + 1)) return { status: "rejected", reason: "unknown-source" };
    const saved = { ...comment, repositoryName: existing?.comment.repositoryName ?? repository!.name, isAdded: comment.isAdded || existing?.comment.isAdded === true };
    return this.#accept(() => {
      this.#review.saveComment(saved);
      return saved.isAdded ? [{ type: "code-comment.changed", comment: saved }] : [];
    });
  }

  async #check(discussionId: string): Promise<ReviewResults["review.check"]> {
    const repositories = new Map(this.#repositoriesOf(discussionId).map((repository) => [repository.id, repository]));
    const groups = Map.groupBy(this.#review.unsentComments(discussionId), ({ repositoryId }) => repositoryId);
    const states = await Promise.all([...groups].map(async ([repositoryId, comments]) => {
      const repository = repositories.get(repositoryId);
      const found = repository && (await this.#repository(repository).check(comments).catch(() => undefined));
      return comments.map(({ id }, index) => [id, found?.[index] ?? "unavailable"] as const);
    }));
    return Object.fromEntries(states.flat());
  }

  #stateOf(discussionId: string): ReviewState | undefined {
    const discussion = this.#store.findDiscussion(discussionId);
    if (!discussion) return undefined;
    const repositories = this.#repositoriesOf(discussionId);
    const place = this.#review.place(discussionId);
    const isThere = repositories.some(({ id }) => id === place?.repositoryId);
    return {
      discussion: { title: discussion.title, isClosed: discussion.closedAt !== null },
      repositories,
      // With only one there is nothing to choose.
      repositoryId: isThere ? place!.repositoryId : repositories.length === 1 ? repositories[0]!.id : null,
      view: place?.view ?? "unified",
      path: isThere ? place!.path : null,
      treeWidth: this.#review.treeWidth(),
      comments: this.#review.unsentComments(discussionId),
    };
  }

  /** A discussion reaches the repositories of its own projects and no others. */
  #repositoriesOf(discussionId: string) {
    const discussion = this.#store.findDiscussion(discussionId);
    if (!discussion) return [];
    return [discussion.homeProjectId, ...discussion.linkedProjectIds].flatMap((projectId) => {
      const projectName = this.#store.findProject(projectId)!.name;
      return this.#review.repositories(projectId).map((repository) => ({ ...repository, projectName }));
    });
  }

  #find(discussionId: string, repositoryId: string) {
    return this.#repositoriesOf(discussionId).find(({ id }) => id === repositoryId);
  }

  #repository({ path }: ProjectRepository) {
    const repository = this.#open.get(path) ?? new Repository(path, this.#stop.signal);
    // The one that was used last goes to the end, and the first one is dropped.
    this.#open.delete(path);
    this.#open.set(path, repository);
    if (this.#open.size > maxOpen) this.#open.delete(this.#open.keys().next().value!);
    return repository;
  }
}

function isSamePlace(one: CodeComment, other: CodeComment) {
  return (
    one.discussionId === other.discussionId &&
    one.repositoryId === other.repositoryId &&
    one.path === other.path &&
    one.side === other.side &&
    one.start === other.start &&
    one.end === other.end &&
    one.excerpt === other.excerpt &&
    one.revision.version === other.revision.version
  );
}

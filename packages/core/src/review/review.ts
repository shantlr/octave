import { tmpdir } from "node:os";
import { imageReferences } from "./image-references.ts";
import { automatic, isSvg, limitFor, localFile, localImage, type PreviewLimit } from "./local-image.ts";
import { describeContent, type SourceReader } from "./files.ts";
import type { RemoteSide } from "../runners/command.ts";
import type { DiscussionRunners } from "../runners/discussions.ts";
import { RunnerFiles } from "./runner-files.ts";
import { locate, outsideSource, readFolder, readPath, type Scope } from "./places.ts";
import { findWorkspace, generatedImages, previewBrainstorm, previewFile } from "./preview.ts";
import { isRepositoryPath, maxImageBytes, type ImageRequest, branchNameOf, splitLines, type CodeComment, type InspectCommand, type ReviewBase, type ReviewCommand, type ReviewReadCommand, type ReviewResults, type ReviewState, type WorkspaceChange } from "@octave/contracts";
import type { ImplementationWorkspace } from "../implementations/implementations.ts";
import type { Store } from "../store.ts";
import { inspectRepository, RepositoryError } from "./git.ts";
import { Repository } from "./repository.ts";
import type { ReviewStore } from "./store.ts";
import type { Turns } from "../turns/turns.ts";

/** Agents worked with the `tmp` folder of the profile before they got that of the system, and older messages still name it. */
const isTemporary = (path: string) => path.startsWith(`${tmpdir()}/`) || /^\/(?:private\/)?(?:tmp|var\/tmp|var\/folders)\/|\/Octave(?: Development\/profiles)?\/[^/]+\/tmp\//.test(path);

/** Repositories that are kept ready for the next look. */
const maxOpen = 8;

/** Local checkouts of projects, and what people think about their changes. Reads repositories and never changes one. */
export class Review {
  readonly #store: Store;
  readonly #review: ReviewStore;
  /** Saves everything `work` does together, and then tells the windows. */
  readonly #accept: (work: () => WorkspaceChange[]) => { status: "accepted" };
  /** Finds and checks the checkout of an implementation. */
  readonly #resolveWorkspace: (discussionId: string) => Promise<ImplementationWorkspace>;
  readonly #projectsFolder: string | undefined;
  /** Without it, there are no turns. */
  readonly #turns: Turns | undefined;
  readonly #open = new Map<string, Repository>();
  /** Folders that a person has picked since the start. Only these can join a project. */
  readonly #picked = new Set<string>();
  readonly #stop = new AbortController();

  readonly #runners: DiscussionRunners | undefined;
  readonly #runnerFiles: RunnerFiles;

  constructor(store: Store, accept: (work: () => WorkspaceChange[]) => { status: "accepted" }, resolveWorkspace: (discussionId: string) => Promise<ImplementationWorkspace>, projectsFolder?: string, turns?: Turns, runners?: DiscussionRunners) {
    this.#runners = runners;
    this.#runnerFiles = new RunnerFiles(store.launches, runners, this.#stop.signal);
    this.#store = store;
    this.#turns = turns;
    this.#projectsFolder = projectsFolder;
    this.#review = store.review;
    this.#resolveWorkspace = resolveWorkspace;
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
        const { discussionId, repositoryId, path, version, isViewed, runId } = command;
        if (!this.#find(discussionId, repositoryId)) return { status: "rejected", reason: "unknown-repository" };
        if (runId !== undefined) {
          if (!this.#turns?.find(discussionId, runId)) return { status: "rejected", reason: "unknown-turn" };
          this.#store.turns.setViewed(runId, path, version, isViewed);
          return { status: "accepted" };
        }
        this.#review.setViewed(discussionId, repositoryId, path, version, isViewed);
        return { status: "accepted" };
      }
      case "review.resize":
        this.#review.saveTreeWidth(command.width);
        return null;
      case "code-comment.save":
        return this.#saveComment(command.comment, command.recoveryId);
      case "code-comment.remove": {
        const { discussionId, commentId } = command;
        if (!this.#store.hasDiscussion(discussionId)) return { status: "rejected", reason: "unknown-discussion" };
        return this.#accept(() => (this.#review.removeComment(discussionId, commentId) ? [{ type: "comments.removed", commentIds: [commentId] }] : []));
      }
    }
  }

  async #generated(id: string) {
    const saved = this.#store.images.generated(id);
    const files = await generatedImages(this.#store.codexRuns(id));
    for (const { path, runId } of files) {
      if (this.#stop.signal.aborted) break;
      if (saved.some(file => file.path === path)) continue;
      await this.#preview(id, path, "generated:" + (runId ?? ""), "inline");
      saved.push({ path, runId });
    }
    return saved;
  }

  /** Saves the images of replies that were not saved yet. With `runId`, only those of that run. */
  async preserve(id: string, runId?: string) {
    for (const entry of this.#store.imageCandidates(id, runId)) {
      for (const path of imageReferences(entry.text)) {
        if (this.#stop.signal.aborted) return;
        try {
          await this.#preview(id, path, entry.id, "inline");
        } catch { /* An image that cannot be read must not prevent later ones being saved. */ }
      }
    }
    if (!this.#stop.signal.aborted) await this.#generated(id);
  }

  async #preview(discussionId: string, path: string, message?: string, image?: ImageRequest, version?: string): Promise<ReviewResults["review.preview"]> {
    const images = this.#store.images;
    const saved = image !== "retry" && image !== "once" && message && images.read(discussionId, message, path);
    if (saved) return !image && saved.mediaType === "image/svg+xml"
      ? { type: "text" as const, text: Buffer.from(saved.data, "base64").toString() }
      : saved;
    const full = readPath(path);
    const absolute = full.startsWith("/");
    const limit = limitFor(path, image, version);
    let content: ReviewResults["review.preview"];
    if (this.#isRemote(discussionId)) {
      content = await this.#synchronized(discussionId, full, image && limit);
      if (content.type === "remote" && image !== "inline") {
        const target = this.#remotePath(discussionId, path);
        content = await (image === "seen" ? this.#runnerFiles.picture(discussionId, target) : this.#runnerFiles.preview(discussionId, target, limit));
      }
    } else content = await this.#original(discussionId, full, limit);
    // The person opened this path, wherever it leads.
    if (!image && absolute && content.type === "absent") content = await localFile(full, limit);
    if (image && content.type === "absent") {
      if (!isRepositoryPath(path.replace(/^\.?\//, "")) || path.includes("/.codex/generated_images/") || !this.#store.hasDiscussion(discussionId)) {
        return { type: "unavailable", reason: "special-file" };
      }
      if (!absolute) return content;
      // Outside the project, only the content decides. Anything but an image stays unread by the window.
      content = await localImage(full, limit);
      if (content.type === "absent" && isTemporary(full)) {
        return { type: "temporary-missing" };
      }
    }
    const picture = asPicture(content, path);
    if (message && !this.#stop.signal.aborted) {
      try {
        // A larger one is loaded each time that somebody opens it. An older saved image stays.
        if (picture.type === "image" && picture.bytes <= maxImageBytes) images.save(discussionId, message, path, picture, image === "retry");
      } catch { /* A full disk should not hide a readable image. */ }
    }
    return image ? picture : content;
  }

  /** On another machine, a path never means a file of this Mac. Only the images of the own folder are kept the same on both. */
  async #synchronized(discussionId: string, path: string, limit?: PreviewLimit): Promise<ReviewResults["review.preview"]> {
    const { workspace } = limit ? await this.#scopeOf(discussionId) : {};
    const content = workspace && (await previewBrainstorm(workspace, path, limit));
    if (content?.type === "oversized" || content?.type === "large" || (content?.type === "unavailable" && content.reason === "changing")) return content;
    return content?.type === "image" || (content?.type === "text" && /\.svg$/i.test(path)) ? content : { type: "remote" };
  }

  #isRemote(discussionId: string) {
    return this.#store.findDiscussion(discussionId)?.runnerId !== undefined;
  }

  #remotePath(discussionId: string, path: string) {
    return { path, names: this.#repositoriesOf(discussionId).map(({ name }) => name) };
  }

  /** Only the main process can request a disk location, for a file that the person wants to copy or play. A saved image goes before the file, except for `retry`. */
  async source({ discussionId, path, entryId, image }: { discussionId: string; path: string; entryId?: string; image?: ImageRequest }) {
    const generated = this.#store.images.generated(discussionId).find(file => file.path === path);
    const message = generated ? "generated:" + (generated.runId ?? "") : entryId;
    const saved = image !== "retry" && message && this.#store.images.read(discussionId, message, path);
    let disk: { path: string; identity: string } | undefined;
    const full = readPath(path);
    const remember: SourceReader = (found, stats) => {
      disk = { path: found, identity: [stats.dev, stats.ino, stats.ctimeNs].join(":") };
    };
    if (this.#isRemote(discussionId)) {
      // The same one that the person sees.
      const content = saved || (await this.#synchronized(discussionId, full, image && limitFor(path, image)));
      if (content.type === "image") return { data: content.data, original: path };
      const { workspace } = content.type === "oversized" || content.type === "large" ? await this.#scopeOf(discussionId) : {};
      // Too large to go through memory.
      if (workspace) await previewBrainstorm(workspace, full, automatic, remember, true);
      return disk ?? { isOnRunner: true as const };
    }
    const result = await this.#original(discussionId, full, automatic, remember);
    if (result.type === "absent") disk = await outsideSource(full);
    if (saved) return { data: saved.data, original: disk?.path ?? path };
    if (result.type === "ambiguous") return { error: "Several repositories have this file. Include the repository name." };
    return disk ?? { error: "File missing or access restricted." };
  }

  /** Brings a file of the runner to this Mac, as a new file at `to`. */
  fetch({ discussionId, path, to }: { discussionId: string; path: string; to: string }) {
    return this.#runnerFiles.fetch(discussionId, this.#remotePath(discussionId, path), to);
  }

  /** A piece of a file of the runner, for a player. */
  part({ discussionId, path, offset, limit }: { discussionId: string; path: string; offset: number; limit: number }) {
    return this.#runnerFiles.part(discussionId, this.#remotePath(discussionId, path), { offset, limit });
  }

  cancelFetch(to: string) {
    this.#runnerFiles.cancel(to);
  }

  /** An implementation works in its checkout, and everything else in a folder of its own beside the repositories. */
  async #scopeOf(discussionId: string): Promise<Scope> {
    const repositories = this.#repositoriesOf(discussionId);
    if (this.#store.implementations.findByDiscussion(discussionId)) {
      const workspace = await this.#resolveWorkspace(discussionId);
      return { repositories: workspace.status === "ready" ? repositories.filter((repo) => repo.path === workspace.binding.path) : [] };
    }
    const discussion = this.#store.findDiscussion(discussionId);
    return { repositories, workspace: discussion && this.#projectsFolder ? await findWorkspace(this.#projectsFolder, discussion) : undefined };
  }

  async #original(discussionId: string, path: string, limit: PreviewLimit, source?: SourceReader) {
    const { workspace, repositories } = await this.#scopeOf(discussionId);
    if (workspace) {
      const content = await previewBrainstorm(workspace, path, limit, source);
      if (content.type !== "absent") return content;
    }
    return previewFile(path, repositories, this.#store.codexRuns(discussionId).map((run) => run.sessionId), undefined, this.#stop.signal, source, limit);
  }

  async read(command: ReviewReadCommand | InspectCommand): Promise<ReviewResults[(ReviewReadCommand | InspectCommand)["type"]]> {
    if (command.type === "repository.inspect") {
      const result = await inspectRepository(command.path, this.#stop.signal);
      if (result.status === "found") this.#picked.add(result.path);
      return result;
    }
    if (command.type === "review.locate" && this.#isRemote(command.discussionId)) return command.isOpened ? this.#runnerFiles.locate(command.discussionId, this.#remotePath(command.discussionId, command.path)) : { status: "remote" };
    if (command.type === "review.folder" && this.#isRemote(command.discussionId)) return this.#runnerFiles.folder(command.discussionId, this.#remotePath(command.discussionId, command.path));
    if (command.type === "review.locate") return locate(command.path, await this.#scopeOf(command.discussionId), this.#stop.signal);
    if (command.type === "review.folder") return readFolder(command.path, await this.#scopeOf(command.discussionId), this.#stop.signal);
    if (command.type === "review.generated") return this.#generated(command.discussionId);
    if (command.type === "review.preview") {
      const { discussionId, path, entryId } = command;
      const generated = path.includes("/.codex/generated_images/") && this.#store.images.generated(discussionId).find(file => file.path === path);
      const message = generated ? "generated:" + (generated.runId ?? "") : entryId;
      return this.#preview(discussionId, path, message, command.image, command.version);
    }
    if (command.type === "review.check") return this.#check(command.discussionId);
    const { discussionId, repositoryId, runId } = command;
    const scope = this.#store.implementations.findByDiscussion(discussionId)?.scope;
    if (scope?.experiment?.started === false) return { status: "rejected", reason: "unknown-repository" };
    const repository = this.#find(discussionId, repositoryId);
    if (!repository) return { status: "rejected", reason: "unknown-repository" };
    if (runId !== undefined) return this.#turns?.read({ discussionId, runId, ...(command.type === "review.file" && { path: command.path }) }) ?? { status: "rejected", reason: "unknown-turn" };
    const remote = this.#store.launches.implementation(discussionId);
    if (remote) {
      const item = this.#store.implementations.findByDiscussion(discussionId);
      if (!item || item.repositoryId !== repositoryId) return { status: "rejected", reason: "unknown-repository" };
      try {
        const host = await this.#runners?.resolve(remote);
        const snapshot = await host?.listing?.(remote.session, command.type === "review.file" ? command.path : undefined);
        if (!snapshot || snapshot.base !== item.base || this.#stop.signal.aborted) return { status: "rejected", reason: "workspace-unavailable" };
        const viewed = this.#review.viewed(discussionId, repositoryId);
        const { head, base, tree } = snapshot;
        if (command.type === "review.files") {
          const files = snapshot.files.map(({ path, status, version }) => {
            const versions = viewed.get(path);
            return { path, oldPath: null, status, version, viewed: !versions ? "no" as const : versions.has(version) ? "yes" as const : "changed" as const };
          });
          return { status: "loaded", listingId: tree, changes: { head, base: { name: branchNameOf(item.baseRef), commit: base }, branch: item.branch, files, omitted: 0 } };
        }
        const file = snapshot.files.find(entry => entry.path === command.path);
        if (!file || command.listingId && command.listingId !== tree) return { status: "rejected", reason: "not-changed" };
        const side = (part: RemoteSide | undefined) => part ?
          { ...describeContent(part.mode, part.size, part.bytes === undefined ? undefined : Buffer.from(part.bytes, "base64")).content, version: part.oid } :
          { type: "absent" as const, version: null };
        return { status: "loaded", file: { ...file, head, base, oldPath: null, notices: [],
          original: side(file.original), current: side(file.current), isViewed: !!viewed.get(file.path)?.has(file.version) } };
      } catch {
        return { status: "rejected", reason: "workspace-unavailable" };
      }
    }
    try {
      if (command.type === "review.files") {
        const listingId = crypto.randomUUID();
        const checkout = await this.#repository(discussionId, repository.path);
        // Only beside turns does somebody compare the numbers.
        const changes = await (this.#store.implementations.findByDiscussion(discussionId) ? checkout.countedChanges(listingId) : checkout.changes(undefined, listingId));
        const viewed = this.#review.viewed(discussionId, repositoryId);
        const files = changes.files.map((file) => {
          const versions = viewed.get(file.path);
          return { ...file, viewed: versions === undefined ? ("no" as const) : versions.has(file.version) ? ("yes" as const) : ("changed" as const) };
        });
        return { status: "loaded", listingId, changes: { ...changes, files } };
      }
      const file = await (await this.#repository(discussionId, repository.path)).file(command.path, command.listingId);
      if (!file) return { status: "rejected", reason: "not-changed" };
      const isViewed = this.#review.viewed(discussionId, repositoryId).get(file.path)?.has(file.version) === true;
      return { status: "loaded", file: { ...file, isViewed } };
    } catch (error) {
      if (error instanceof RepositoryError) return { status: "rejected", reason: error.reason };
      throw error;
    }
  }

  /** How many files of a checkout differ from its last commit. Undefined when that cannot be read. */
  async countChanges(path: string) {
    const changes = await this.#at(path, undefined).changes().catch(() => undefined);
    return changes && changes.files.length + changes.omitted;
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

  #saveComment(comment: CodeComment, recoveryId?: string): ReviewResults["code-comment.save"] {
    const { id, discussionId, repositoryId } = comment;
    const existing = this.#review.findComment(id);
    // The pane may already be closing, so recovery cannot depend on a second request.
    if (existing?.isSent) {
      if (!recoveryId || existing.comment.text === comment.text) return { status: "rejected", reason: "already-sent" };
      if (!isSamePlace(existing.comment, comment)) return { status: "rejected", reason: "unknown-source" };
      // Closing while a save is in flight can submit the same edit twice.
      if (this.#review.findComment(recoveryId)) return { status: "rejected", reason: "already-sent" };
      this.#accept(() => {
        this.#review.saveComment({ ...existing.comment, id: recoveryId, text: comment.text, isAdded: false });
        return [];
      });
      return { status: "recovered" };
    }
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
      const found = repository && (await this.#repository(discussionId, repository.path).then((checkout) => checkout.check(comments)).catch(() => undefined));
      return comments.map(({ id }, index) => [id, found?.[index] ?? "unavailable"] as const);
    }));
    return Object.fromEntries(states.flat());
  }

  #stateOf(discussionId: string): ReviewState | undefined {
    const discussion = this.#store.findDiscussion(discussionId);
    if (!discussion) return undefined;
    const repositories = this.#repositoriesOf(discussionId);
    const place = this.#review.place(discussionId);
    const implementation = this.#store.implementations.findByDiscussion(discussionId);
    const isThere = repositories.some(({ id }) => id === place?.repositoryId);
    return {
      discussion: { title: discussion.title, isClosed: discussion.closedAt !== null },
      isImplementation: implementation !== undefined,
      mergeStarted: !!implementation?.completion,
      repositories,
      // With only one there is nothing to choose.
      repositoryId: isThere ? place!.repositoryId : repositories.length === 1 ? repositories[0]!.id : null,
      view: place?.view ?? "unified",
      path: isThere ? place!.path : null,
      treeWidth: this.#review.treeWidth(),
      comments: this.#review.unsentComments(discussionId),
    };
  }

  /** A discussion reaches the repositories of its own projects and no others. An implementation only reaches its own checkout. */
  #repositoriesOf(discussionId: string): ReviewState["repositories"] {
    const discussion = this.#store.findDiscussion(discussionId);
    if (!discussion) return [];
    const implementation = this.#store.implementations.findByDiscussion(discussionId);
    if (implementation) {
      const { repositoryId: id, repositoryName: name } = implementation;
      const remote = this.#store.launches.implementation(discussionId);
      const path = remote && implementation.branch ? "Runner · " +
        (this.#store.launches.machines().find(machine => machine.id === remote.runner)?.name ?? name) : implementation.path;
      // The place is only for the person to read. Each look asks for it again.
      return path === null ? [] : [{ id, projectId: discussion.homeProjectId, path, name, projectName: this.#store.findProject(discussion.homeProjectId)!.name }];
    }
    return [discussion.homeProjectId, ...discussion.linkedProjectIds].flatMap((projectId) => {
      const projectName = this.#store.findProject(projectId)!.name;
      return this.#review.repositories(projectId).map((repository) => ({ ...repository, projectName }));
    });
  }

  #find(discussionId: string, repositoryId: string) {
    return this.#repositoriesOf(discussionId).find(({ id }) => id === repositoryId);
  }

  /** `path` counts only for a project. Where an implementation is, and what it started from, comes from the records of its checkout. */
  async #repository(discussionId: string, path: string) {
    if (!this.#store.implementations.findByDiscussion(discussionId)) return this.#at(path, undefined);
    const workspace = await this.#resolveWorkspace(discussionId);
    if (workspace.status !== "ready") throw new RepositoryError("workspace-unavailable");
    const { binding } = workspace;
    return this.#at(binding.path, { name: branchNameOf(binding.baseRef), commit: binding.base });
  }

  #at(path: string, base: ReviewBase | undefined) {
    const key = JSON.stringify([path, base?.commit]);
    const repository = this.#open.get(key) ?? new Repository(path, this.#stop.signal, base);
    // The one that was used last goes to the end, and the first one is dropped.
    this.#open.delete(key);
    this.#open.set(key, repository);
    if (this.#open.size > maxOpen) this.#open.delete(this.#open.keys().next().value!);
    return repository;
  }
}

/** An SVG is text until somebody wants to see it as a picture. */
function asPicture<Content extends ReviewResults["review.preview"]>(content: Content, path: string) {
  if (content.type !== "text" || !/\.svg$/i.test(path) || !isSvg(content.text)) return content;
  const svg = Buffer.from(content.text);
  return { type: "image" as const, mediaType: "image/svg+xml", bytes: svg.length, data: svg.toString("base64") };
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
    one.revision.version === other.revision.version &&
    one.revision.base === other.revision.base
  );
}

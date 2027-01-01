import { createHash } from "node:crypto";
import { isLive, type ImplementationResults, type RepositoryChanges, type WorkspaceChange } from "@octave/contracts";
import type { Record as RecordDiagnostic } from "../../diagnostics.ts";
import { toView, type StoredImplementation } from "../../implementations/store.ts";
import type { Store } from "../../store.ts";
import { BranchMonitor, type WatchFolder } from "./branch-monitor.ts";
import { standingOf, unmergedIn, type LifecycleEvent, type Merge } from "./events.ts";
import { contains, countCommits, findEffect, isShallow, readBranches, wasAt } from "./git-evidence.ts";
import { briefsOf } from "./progress.ts";
import { describeBrief, describeWork, listEvidence, topicOf } from "./words.ts";

interface Host {
  store: Store;
  record: RecordDiagnostic;
  change: (work: () => WorkspaceChange[]) => void;
  /** An agent works there, or the checkout is being made. */
  isBusy: (discussionId: string) => boolean;
  /** The changed files with the marks of the person. */
  readFiles: (discussionId: string, repositoryId: string) => Promise<RepositoryChanges | undefined>;
  /** Only for tests. */
  watchFolder?: WatchFolder | undefined;
}

/** Who merges says what was approved. Git decides whether it happened. */
export interface MergeClaim {
  implementationId: string;
  /** The commit of the implementation that the destination got. After a squash, that is the one that was made from it. */
  source: string;
  /** The full name of the branch that got it, and where it was before. */
  targetRef: string;
  target: string;
}

/** Files are often marked one right after the other. */
const viewPause = 500;
/** Somebody who reads the knowledge asks for it again with each key. By repository. */
const interestPause = 2000;

/**
 * Follows approved work to its end. Writes down what the person decided, what Octave did, and what Git shows, and turns it into
 * items of the project memory. What was agreed and what is implemented stay apart, and each repository has its own outcome.
 * No message, reply or test is ever read here.
 */
export class Lifecycle {
  readonly #host: Host;
  /** By implementation: what the last look was about. The same refs give the same answer. */
  readonly #looked = new Map<string, string>();
  readonly #views = new Map<string, NodeJS.Timeout>();
  /** A person can also merge or revert outside of Octave. */
  readonly #monitor: BranchMonitor;
  #queue: Promise<void> = Promise.resolve();
  /** The checkouts that the next look is about. */
  #wanted: Set<string> | "all" | undefined;
  /** Work whose repository is among the watched ones. */
  readonly #followed = new Set<string>();
  /** By checkout. */
  readonly #lastInterest = new Map<string, number>();
  #isClosed = false;

  constructor(host: Host) {
    this.#host = host;
    this.#monitor = new BranchMonitor({
      paths: () => host.store.implementations.repositoryPaths(),
      changed: (paths) => this.#lookSoon(paths),
      watchFolder: host.watchFolder,
    });
  }

  /** Also covers what happened before this version, and what a crash cut off. */
  start() {
    const { store, change } = this.#host;
    change(() => {
      for (const discussionId of store.lifecycle.planned()) this.#followBriefs(discussionId);
      for (const implementation of store.implementations.all()) {
        this.#follow(implementation);
        this.#followCompletion(implementation);
      }
      return [];
    });
    this.#monitor.start();
  }

  close() {
    this.#isClosed = true;
    this.#monitor.close();
    for (const timer of this.#views.values()) clearTimeout(timer);
  }

  /** After `close`: the look that was at work. */
  settle() {
    return this.#queue;
  }

  /** Part of every change of the core. Returns what windows have to hear besides. */
  observe(changes: readonly WorkspaceChange[]): WorkspaceChange[] {
    const { store } = this.#host;
    const touched = new Set<string>();
    const more: WorkspaceChange[] = [];
    for (const change of changes) {
      switch (change.type) {
        case "brief.approved":
          this.#followBriefs(change.revision.discussionId);
          break;
        case "implementation.changed":
          touched.add(change.implementation.discussionId);
          this.#followCompletion(change.implementation);
          this.#followRepository(change.implementation);
          break;
        case "run.changed":
          touched.add(change.run.discussionId);
          if (!isLive(change.run.status)) this.#lookSoon(this.#sharing(store.implementations.findByDiscussion(change.run.discussionId)?.repositoryPath));
          break;
        case "feature.changed":
          // The shared branch of a plan went into main.
          if (change.feature.merge?.status === "merged") this.#lookSoon(this.#sharing(store.review.findRepository(change.feature.repositoryId)?.path));
          break;
        case "entry.added": {
          touched.add(change.entry.discussionId);
          const implementation = change.entry.role === "user" ? store.implementations.findByDiscussion(change.entry.discussionId) : undefined;
          // Whoever writes to its agent has not given it up.
          if (implementation?.isDropped) more.push(this.#setDropped(implementation, false));
          break;
        }
      }
    }
    for (const discussionId of touched) {
      const implementation = store.implementations.findByDiscussion(discussionId);
      if (implementation) this.#follow(implementation);
    }
    return more;
  }

  /** Only the person can say this. Closing a discussion does not. */
  drop(implementationId: string, isDropped: boolean): ImplementationResults["implementation.drop"] {
    const { store, change, isBusy } = this.#host;
    const implementation = store.implementations.find(implementationId);
    if (!implementation) return { status: "rejected", reason: "unknown-implementation" };
    if (isDropped && isBusy(implementation.discussionId)) return { status: "rejected", reason: "run-active" };
    if (implementation.isDropped !== isDropped) change(() => [this.#setDropped(implementation, isDropped)]);
    return { status: "accepted" };
  }

  /** Somebody is reading what is known, so it should be of now. What is new arrives as a change. */
  noteInterest(discussionId: string) {
    const { store } = this.#host;
    const discussion = store.findDiscussion(discussionId);
    if (!discussion) return;
    const now = Date.now();
    const paths = store.implementations.repositoryPaths([discussion.homeProjectId, ...discussion.linkedProjectIds]).filter((path) => now - (this.#lastInterest.get(path) ?? 0) >= interestPause);
    for (const path of paths) this.#lastInterest.set(path, now);
    this.#lookSoon(new Set(paths));
  }

  /** The person marked a file. Whether that was the last one takes a look at the checkout. */
  noteViewed(discussionId: string) {
    const implementation = this.#host.store.implementations.findByDiscussion(discussionId);
    if (!implementation) return;
    clearTimeout(this.#views.get(discussionId));
    const check = () => {
      this.#views.delete(discussionId);
      void this.#enqueue(() => this.#checkViewed(implementation));
    };
    this.#views.set(discussionId, setTimeout(check, viewPause).unref());
  }

  /**
   * For whatever in the core merges, after it has. The claim only says what to look for: nothing is recorded that Git does not
   * confirm. The same claim can come again.
   */
  confirmMerge({ implementationId, source, targetRef, target }: MergeClaim) {
    return this.#enqueue(async () => {
      const implementation = this.#host.store.implementations.find(implementationId);
      if (!implementation) return;
      const { merges, seen } = standingOf(this.#host.store.lifecycle.events(implementationId));
      const isKnown = merges.some((merge) => merge.source === source && merge.targetRef === targetRef) || seen.some(({ tip, targetRef: ref }) => tip === source && ref === targetRef);
      const { repositoryPath } = implementation;
      const isWhole = !(await isShallow(repositoryPath));
      if (!isKnown && isWhole && !(await contains(repositoryPath, target, source))) {
        const commits = await countCommits(repositoryPath, target, source);
        this.#save(implementation, [{ kind: "ahead", detail: { tip: source, targetRef, target, commits } }]);
      }
      await this.#lookAt(implementation, await readBranches(repositoryPath), isWhole);
    });
  }

  /** Asks Git about the implementations of these checkouts, or about every one. Only reads. */
  look(paths?: ReadonlySet<string>) {
    return this.#enqueue(async () => {
      const { store, isBusy, record } = this.#host;
      const works = (paths ? store.implementations.inRepositories([...paths]) : store.implementations.all()).filter(({ branch, discussionId }) => branch !== null && !isBusy(discussionId));
      // Worktrees of one repository have the same branches, whichever of them a project names.
      for (const group of Map.groupBy(works, ({ repositoryPath }) => this.#monitor.repositoryOf(repositoryPath)).values()) {
        const state = await this.#readRefs(new Set(group.map(({ repositoryPath }) => repositoryPath)));
        let hasFailed = state === undefined;
        for (const implementation of state ? group : []) {
          try {
            await this.#lookAt(implementation, state!.branches, state!.isWhole);
          } catch {
            hasFailed = true;
          }
        }
        // The repository was moved or cannot be read. That says nothing about the work, so everything stays as it was.
        if (hasFailed && !this.#isClosed) record("lifecycle.look-failed");
      }
    });
  }

  /** One answer for all work in a repository, because each question starts a process. Any of its checkouts can give it. */
  async #readRefs(paths: ReadonlySet<string>) {
    for (const path of paths) {
      try {
        return { branches: await readBranches(path), isWhole: !(await isShallow(path)) };
      } catch {
        // Another worktree may still be there.
      }
    }
    return undefined;
  }

  /** What waits already is looked at together. */
  #lookSoon(paths?: ReadonlySet<string>) {
    if (this.#isClosed || paths?.size === 0) return;
    const isWaiting = this.#wanted !== undefined;
    if (!paths || this.#wanted === "all") this.#wanted = "all";
    else this.#wanted = new Set([...(this.#wanted ?? []), ...paths]);
    if (isWaiting) return;
    // Never in the middle of a change.
    queueMicrotask(() => {
      void this.#queue.then(() => {
        const wanted = this.#wanted;
        this.#wanted = undefined;
        return this.look(wanted === "all" ? undefined : wanted);
      });
    });
  }

  /** Every checkout that shares its branches with this one. */
  #sharing(path: string | undefined) {
    return path === undefined ? new Set<string>() : this.#monitor.sharing(path);
  }

  /** The first work in a repository makes its branches matter. */
  #followRepository({ id, branch }: Pick<StoredImplementation, "id" | "branch">) {
    if (branch === null || this.#followed.has(id)) return;
    this.#followed.add(id);
    // The change is not saved yet.
    queueMicrotask(() => !this.#isClosed && void this.#monitor.follow());
  }

  /** One at a time, so no two looks write down the same thing. */
  #enqueue(work: () => Promise<void>) {
    const next = this.#queue.then(async () => {
      if (this.#isClosed) return;
      try {
        await work();
      } catch {
        if (!this.#isClosed) this.#host.record("lifecycle.look-failed");
      }
    });
    this.#queue = next;
    return next;
  }

  /** `isWhole`: the history of the repository is complete, so what is missing there is really missing. */
  async #lookAt(implementation: StoredImplementation, branches: ReadonlyMap<string, string>, isWhole: boolean) {
    const { id, branch, base, baseRef, completion, repositoryPath: repository } = implementation;
    const events = this.#host.store.lifecycle.events(id);
    const squash = completion?.status === "merged" && completion.kind === "squash" ? completion : undefined;
    const standing = standingOf(events);
    const tip = branches.get(`refs/heads/${branch}`);
    const watched = new Set([...standing.merges, ...standing.seen].map(({ targetRef }) => targetRef));
    const targets = watched.size > 0 ? [...watched] : [baseRef];
    const subject = JSON.stringify([tip, targets.map((ref) => [ref, branches.get(ref)]), isWhole, events.length]);
    if (this.#looked.get(id) === subject) return;

    // A question that Git could not answer proves nothing, neither way. It is asked again with the next look.
    let isAnswered = true;
    const ask = <Answer>(question: Promise<Answer>) =>
      question.catch(() => {
        isAnswered = false;
        return undefined;
      });
    const has = (head: string, commit: string) => ask(contains(repository, head, commit));
    const found: LifecycleEvent[] = [];
    const lookForReversion = async (merge: { source: string; before: string; targetRef: string }, target: string, now: Pick<Merge, "state" | "by">) => {
      const { source } = merge;
      // A merge that is proven stays proven, also when the search for a reversion fails.
      const effect = await ask(findEffect(repository, { source, before: merge.before, target }));
      if (!effect) return;
      const detail = { source, targetRef: merge.targetRef, target };
      if (effect.state === "present") {
        if (now.state === "reverted" || now.state === "partly-reverted") found.push({ kind: "restored", detail });
      } else if (effect.state !== now.state || effect.by.join() !== now.by.join()) found.push({ kind: effect.state, detail: { ...detail, by: effect.by } });
    };

    for (const merge of standing.merges) {
      const target = branches.get(merge.targetRef);
      if (target === undefined) continue;
      const { source, targetRef, before, state } = merge;
      const isThere = await has(target, source);
      if (isThere === false && state !== "lost" && isWhole) found.push({ kind: "lost", detail: { source, targetRef, target } });
      if (!isThere) continue;
      if (state === "lost") found.push({ kind: "merged", detail: { source, targetRef, target, before } });
      await lookForReversion(merge, target, state === "lost" ? { state: "present", by: [] } : merge);
    }

    for (const targetRef of targets) {
      const target = branches.get(targetRef);
      if (target === undefined) continue;
      // Only commits that were seen outside of the destination before can turn out to be merged.
      let isMerged = false;
      for (const seen of standing.seen.filter((commits) => commits.targetRef === targetRef).toReversed()) {
        if (!(await has(target, seen.tip))) continue;
        // Commits that no look has seen can have been merged with it. Where the destination itself was at the tip, the branch may only have followed it, and then the tip can be the work of others.
        const isNewer = tip !== undefined && tip !== seen.tip && (await has(tip, seen.tip)) === true && (await has(target, tip)) === true && (await ask(wasAt(repository, target, tip, seen.tip))) === false;
        const merge = { source: isNewer ? tip : seen.tip, targetRef, before: seen.target };
        found.push({ kind: "merged", detail: { ...merge, target } });
        await lookForReversion(merge, target, { state: "present", by: [] });
        isMerged = true;
        break;
      }
      // Its commits never reach the destination. What stands for them there is among the merges above.
      if (tip === undefined || (tip === squash?.source && targetRef === squash.targetRef)) continue;
      const isThere = await has(target, tip);
      const open = unmergedIn(standing, targetRef);
      const isKnown = open?.tip === tip || standing.merges.some((merge) => merge.source === tip && merge.targetRef === targetRef);
      // The destination can also have moved back behind the start, and then the branch still has nothing of its own.
      if (isThere === false && !isKnown && isWhole && (await has(base, tip)) === false) found.push({ kind: "ahead", detail: { tip, targetRef, target, commits: await countCommits(repository, target, tip) } });
      else if (isThere && !isMerged && open) found.push({ kind: "level", detail: { tip, targetRef, target } });
    }

    const { merges } = standingOf([...events, ...found]);
    for (const event of found) {
      if (event.kind !== "merged") continue;
      const { source, targetRef } = event.detail;
      const replaces: string[] = [];
      for (const merge of merges) {
        if (merge.targetRef !== targetRef || merge.source === source || merge.state === "present" || merge.isReplaced) continue;
        // Neither of the two has the other one, so the work was made anew. The same holds when it was built on what took the old one back.
        const isAnew = (await has(source, merge.source)) === false && (await has(merge.source, source)) === false;
        if (isAnew || (merge.by.length > 0 && (await Promise.all(merge.by.map((commit) => has(source, commit)))).every(Boolean))) replaces.push(merge.source);
      }
      if (replaces.length > 0) event.detail.replaces = replaces;
    }
    if (this.#isClosed) return;
    if (found.length > 0) this.#save(implementation, found);
    if (isAnswered) this.#looked.set(id, subject);
  }

  async #checkViewed({ id, discussionId, repositoryId }: StoredImplementation) {
    const changes = await this.#host.readFiles(discussionId, repositoryId);
    if (this.#isClosed || !changes || changes.omitted > 0 || changes.files.length === 0 || changes.files.some(({ viewed }) => viewed !== "yes")) return;
    const version = createHash("sha256").update(JSON.stringify([changes.head, changes.files.map(({ path, version }) => [path, version]).sort()])).digest("hex").slice(0, 32);
    this.#save(this.#host.store.implementations.find(id)!, [{ kind: "viewed", detail: { head: changes.head, files: changes.files.length } }], `viewed:${version}`);
  }

  #save(implementation: StoredImplementation, events: LifecycleEvent[], key?: string) {
    const { store, change, record } = this.#host;
    const added: LifecycleEvent[] = [];
    change(() => {
      for (const event of events) if (store.lifecycle.add(implementation.id, event, { ...(key !== undefined && { key }) })) added.push(event);
      this.#publish(implementation);
      return [];
    });
    for (const { kind } of added) record("lifecycle.observed", { implementationId: implementation.id, reason: kind });
  }

  #setDropped(implementation: StoredImplementation, isDropped: boolean): WorkspaceChange {
    const { store } = this.#host;
    store.lifecycle.add(implementation.id, { kind: isDropped ? "dropped" : "resumed", detail: {} });
    this.#publish(implementation);
    return { type: "implementation.changed", implementation: toView(store.implementations.find(implementation.id)!) };
  }

  /** Everything that the profile itself knows. Doing it again changes nothing. */
  #follow(implementation: StoredImplementation) {
    const { lifecycle } = this.#host.store;
    const { id, discussionId, base, baseRef, branch, status } = implementation;
    let isNew = lifecycle.add(id, { kind: "launched", detail: { baseRef, base } }, { key: "launched", at: lifecycle.launchedAt(id) });
    if (status === "started") isNew = lifecycle.add(id, { kind: "started", detail: { base, branch } }, { key: "started" }) || isNew;
    for (const { runId, steerId, count, heads } of lifecycle.sentComments(discussionId)) isNew = lifecycle.add(id, { kind: "commented", detail: { count, heads } }, { key: `commented:${runId}${steerId === null ? "" : `:${steerId}`}` }) || isNew;
    if (isNew) this.#publish(implementation);
  }

  /** Octave has merged it. Its record says where to look, and Git still decides. */
  #followCompletion({ id, completion }: Pick<StoredImplementation, "id" | "completion">) {
    if (completion?.status !== "merged") return;
    const { kind, source, targetRef, target, result } = completion;
    void this.confirmMerge({ implementationId: id, source: kind === "squash" ? result : source, targetRef, target });
  }

  /** The latest approval of each brief counts. Another brief of the same discussion leaves it alone, and work that started from an earlier approval keeps that one. */
  #followBriefs(discussionId: string) {
    const { store } = this.#host;
    const { homeProjectId: projectId } = store.findDiscussion(discussionId)!;
    for (const brief of briefsOf(store.lifecycle.approvals(discussionId), store.lifecycle.plan(discussionId)?.originals)) {
      // The newest first, because an older one names what took its place.
      for (const [index, { id, title, number, approvedAt }] of [...brief.entries()].toReversed()) {
        store.lifecycle.addApproval(id, approvedAt);
        const excerpt = `${approvedAt.slice(0, 16).replace("T", " ")} UTC · “${topicOf(title)}” approved as Ready ${number}`;
        const next = brief[index + 1];
        store.memory.observe({ revisionId: id }, { projectId, discussionId, topic: topicOf(title), state: next ? "superseded" : "active", text: describeBrief({ title, number }), excerpt, replacedBy: next });
      }
    }
  }

  #publish(implementation: StoredImplementation) {
    const { store } = this.#host;
    const { id, discussionId, scope } = implementation;
    const events = store.lifecycle.events(id);
    const standing = standingOf(events);
    const isInUse = standing.merges.some(({ state }) => state === "present" || state === "partly-reverted");
    store.memory.observe(
      { implementationId: id },
      { projectId: store.findDiscussion(discussionId)!.homeProjectId, discussionId, topic: topicOf(scope.title), state: standing.isDropped && !isInUse ? "abandoned" : "active", text: describeWork(implementation, standing), excerpt: listEvidence(events) },
    );
  }
}

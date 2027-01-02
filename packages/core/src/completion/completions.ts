import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  branchNameOf,
  defaultDelivery,
  destinationOf,
  isFree,
  mergeMethodFor,
  resolveAgent,
  type AgentCatalog,
  type AgentSelection,
  type Completion,
  type CompletionCommand,
  type CompletionIssue,
  type CompletionResults,
  type MergeKind,
  type MergePreview,
  type RepositoryDelivery,
  type SubmitResult,
  type WorkspaceChange,
} from "@octave/contracts";
import type { Snapshots } from "../cleanup/snapshots.ts";
import type { Record as RecordDiagnostic } from "../diagnostics.ts";
import type { Implementations } from "../implementations/implementations.ts";
import { toView, type StoredImplementation } from "../implementations/store.ts";
import { RepositoryError } from "../review/git.ts";
import { captureTree } from "../review/snapshot.ts";
import type { DiscussionRunners } from "../runners/discussions.ts";
import { RemoteSource, RunnerUnreachable, type Inspection } from "./remote.ts";
import type { Store } from "../store.ts";
import { findUnsavedWork } from "../worktrees/cleanup-checks.ts";
import { commitOf, git } from "../worktrees/git.ts";
import { WorktreeError, type CleanupBlockerCode, type WorktreeBinding, type WorktreeInspection } from "../worktrees/index.ts";
import { inodeOf } from "../worktrees/paths.ts";
import { isInArguments } from "../worktrees/processes.ts";
import { commitEdits, pendingEdits } from "./commit-edits.ts";
import { lookAtDestination, type Block, type Destination } from "./destination.ts";
import { combine, countCommits, countOwnCommits, findIdentity, isAncestor, isIntegrated, makeCommit, markOf, mergeBase, moveDestination, parentsOf, treeOf, type Combined } from "./merge-git.ts";
import { nameChanges, type SquashMessages } from "./squash-messages.ts";
import { askForCheck, askForCommit, askForResolution } from "./messages.ts";
import { runnerUnreachable, type MergeIntent, type StoredCompletion } from "./store.ts";
import { bringsLargeFiles, compareTrees, listTreeChanges, readTreeChange } from "./tree-changes.ts";

/** Tests stop Octave here, to see what the next start makes of it. */
export type CompletionStep = "recorded" | "moved" | "settled";

interface Host {
  snapshots: Snapshots;
  runners: DiscussionRunners | undefined;
  store: Store;
  record: RecordDiagnostic;
  implementations: Implementations;
  /** A runner did not answer, so its cleanup has to be tried again. */
  runnerAway: () => void;
  messages: SquashMessages;
  /** Resolves when the last turn was captured, so the message that it wrote belongs to its files. */
  captured: (implementationId: string) => Promise<void>;
  catalog: () => AgentCatalog;
  change: (work: () => WorkspaceChange[]) => void;
  submit: (message: { discussionId: string; submissionId: string; text: string; selection: AgentSelection }) => SubmitResult;
  /** An agent has something to do in this discussion, or may still have. */
  isBusy: (discussionId: string) => boolean;
  afterStep?: ((step: CompletionStep) => void | Promise<void>) | undefined;
}

/** Octave is ending. Git and the saved intent tell the rest to the next start. */
class Closed extends Error {}

/** Everything that a merge needs, as it is right now. */
interface Examined {
  preview: MergePreview;
  /** What the destination would get. Also there when something else is in the way. */
  outcome: { source: string; target: string; tree: string; kind: MergeKind } | undefined;
  destination: Destination | undefined;
}

const maxNames = 100;
const missingIdentity: Block = {
  code: "identity-missing",
  message: 'Git could not identify the author. Check user.name and user.email in Git settings. To commit without an email, run git config user.email "" in this repository.',
};
const maxCombined = 50;
/** For a Git that outlived the Octave that had started it. */
const gitWait = 10_000;

/** Brings finished work into a local branch and tidies up after it, each only when the person said so. */
export class Completions {
  readonly #host: Host;
  /** By operation. */
  readonly #merges = new Map<string, Promise<CompletionResults["completion.merge"]>>();
  readonly #work = new Set<Promise<unknown>>();
  /** By implementation, so a second click does not start a second one. */
  readonly #cleanups = new Map<string, Promise<void>>();
  /** By implementation: how many commits there are between the two ends of the last look. */
  readonly #counts = new Map<string, { key: string; count: number }>();
  /** What was on screen last, by implementation. */
  readonly #shown = new Map<string, { source: string; target: string; tree: string }>();
  /** Two commits always give the same result, and a window asks again and again. */
  readonly #combined = new Map<string, Combined>();
  /** Unfinished work of the last start, by implementation. */
  readonly #recoveries = new Map<string, { repositoryId: string; work: Promise<void> }>();
  readonly #begun = Promise.withResolvers<void>();
  #isClosed = false;

  constructor(host: Host) {
    this.#host = host;
  }

  /** Once after the start. Each merge waits for its own checkout. */
  recover() {
    const { store } = this.#host;
    const repositories = new Map(store.implementations.all().map(({ id, repositoryId }) => [id, repositoryId]));
    for (const stored of store.completions.unfinished()) {
      const { implementationId } = stored;
      const repositoryId = repositories.get(implementationId);
      // Its record cannot be read, so its discussion is closed to all work.
      if (repositoryId === undefined) continue;
      this.#recoveries.set(implementationId, { repositoryId, work: this.#track(this.#recoverOne(stored)) });
    }
    this.#begun.resolve();
  }

  /** Every answer takes a moment, because Git is asked. */
  async handle(command: CompletionCommand): Promise<CompletionResults[CompletionCommand["type"]]> {
    if (command.type === "delivery.save") return this.#saveDelivery(command.repositoryId, command.delivery);
    const implementation = this.#host.implementations.find(command.discussionId);
    if (implementation?.scope.experiment?.started === false) return { status: "rejected", reason: "unknown-implementation" };
    if (command.type === "completion.files" || command.type === "completion.file") return this.#readChanges(implementation, command);
    if (!implementation) return { status: "rejected", reason: "unknown-implementation" };
    switch (command.type) {
      case "completion.snapshot":
      case "completion.snapshot-status":
        return this.#host.snapshots.access(implementation.discussionId, command.type === "completion.snapshot");
      case "completion.choose-mode": {
        const { repositoryId } = implementation;
        const known = this.#host.store.completions.delivery(repositoryId) ?? defaultDelivery;
        return this.#keepDelivery(repositoryId, { ...known, mode: command.mode });
      }
      case "completion.choose-target":
        return this.#chooseTarget(implementation, command.targetRef);
      case "completion.look":
        return this.#look(implementation);
      case "completion.message":
        return this.#message(implementation, command);
      case "completion.merge":
        return this.#merge(implementation, command);
      case "completion.check":
        return this.#check(implementation);
      case "completion.discard":
        return this.#discard(implementation);
      case "completion.clean-up":
        return this.#startCleanUp(implementation);
      case "completion.keep":
        return this.#keep(implementation);
      case "completion.restore":
        return this.#restore(implementation);
      case "completion.ask-check":
      case "completion.ask-commit":
      case "completion.ask-resolution":
        return this.#askAgent(implementation, command);
    }
  }

  /** A merge or a cleanup is at work. */
  isBusy(discussionId: string) {
    const implementation = this.#host.implementations.find(discussionId);
    return implementation !== undefined && (implementation.completion?.status === "merging" || this.#cleanups.has(implementation.id));
  }

  close() {
    this.#isClosed = true;
    this.#begun.resolve();
  }

  /** After `close`: Git is not stopped in the middle. */
  async settle() {
    await Promise.allSettled([...this.#work]);
  }

  // Settings

  async #saveDelivery(repositoryId: string, delivery: RepositoryDelivery): Promise<CompletionResults["delivery.save"]> {
    const repository = this.#host.store.review.repositories().find(({ id }) => id === repositoryId);
    if (!repository) return { status: "rejected", reason: "unknown-repository" };
    // One that is gone may stay as it was, so another setting can still be changed.
    const isNew = delivery.targetRef !== null && delivery.targetRef !== repository.delivery?.targetRef;
    if (isNew && !(await this.#canReceive(repository.path, delivery.targetRef!))) return { status: "rejected", reason: "unknown-branch" };
    return this.#keepDelivery(repositoryId, delivery);
  }

  #keepDelivery(repositoryId: string, delivery: RepositoryDelivery): { status: "accepted" } {
    this.#requireOpen();
    const { store, change } = this.#host;
    change(() => {
      store.completions.saveDelivery(repositoryId, delivery);
      const projectId = store.review.findRepository(repositoryId)!.projectId;
      return [{ type: "repositories.changed", projectId, repositories: store.review.repositories(projectId) }];
    });
    return { status: "accepted" };
  }

  async #canReceive(repositoryPath: string, ref: string) {
    const branches = await this.#host.implementations.branches(repositoryPath);
    return "found" in branches && branches.found.some((branch) => branch.ref === ref && branch.canReceive);
  }

  /** Undefined when the person can choose. */
  #plannedTarget({ planningDiscussionId, scope, targetRef }: StoredImplementation) {
    if (scope.type === "goal" && scope.conflict) return targetRef!;
    if (!planningDiscussionId || scope.type !== "brief") return undefined;
    const plan = this.#host.store.briefs.find(planningDiscussionId)?.plan;
    const feature = this.#host.store.features.find(planningDiscussionId);
    return plan && !isFree(plan, feature) ? destinationOf(plan, feature) : undefined;
  }

  async #chooseTarget(implementation: StoredImplementation, targetRef: string): Promise<CompletionResults["completion.choose-target"]> {
    const { id, repositoryPath } = implementation;
    if (!(await this.#canReceive(repositoryPath, targetRef))) return { status: "rejected", reason: "unknown-branch" };
    this.#requireOpen();
    const planned = this.#plannedTarget(implementation);
    if (this.#current(id) || (planned && planned !== targetRef)) return notApplicable;
    this.#change(id, () => this.#host.store.implementations.update(id, { targetRef }));
    return { status: "accepted" };
  }

  // Looking

  async #look(implementation: StoredImplementation): Promise<CompletionResults["completion.look"]> {
    const { completion, branch } = implementation;
    const access = this.#source(implementation);
    if (!access || branch === null) return { status: "rejected", reason: "not-prepared" };
    if (completion) return { status: "found", look: { status: "started", branch, targetRef: completion.targetRef, completion } };
    const inspection = await access.inspect().catch((error: unknown) => {
      if (access instanceof RemoteSource && error instanceof WorktreeError) return undefined;
      throw error;
    });
    if (!inspection) return { status: "rejected", reason: "not-prepared" };
    const { preview, outcome } = await this.#examine(implementation, inspection);
    if (outcome) this.#shown.set(implementation.id, outcome);
    else this.#shown.delete(implementation.id);
    return { status: "found", look: { status: "open", preview } };
  }

  /** Reads everything again. The token covers all that a person agrees to, so a merge can tell whether anything is different. */
  async #examine(implementation: StoredImplementation, inspection: Inspection): Promise<Examined> {
    const { store, isBusy } = this.#host;
    const { id, discussionId, baseRef, repositoryId } = implementation;
    const { binding, head } = inspection;
    const { commonDir } = binding.repository;
    const planned = this.#plannedTarget(implementation);
    const targetRef = planned ?? implementation.targetRef ?? baseRef;
    const targetName = branchNameOf(targetRef);
    const delivery = store.completions.delivery(repositoryId);
    const method = mergeMethodFor(implementation.scope, delivery);
    const path = "remote" in inspection ? commonDir : inspection.binding.path;
    const own = "remote" in inspection ? await this.#host.implementations.ownBranches(implementation.repositoryPath) : store.implementations.branchRefs(inspection.binding.repository.id);
    if (!own) throw new WorktreeError("records-unreadable", "Octave cannot confirm which branches belong to implementations.");
    const isReachable = !["repository-missing", "repository-replaced", "root-moved"].includes(inspection.issue?.code ?? "");
    const target = isReachable ? await commitOf(commonDir, targetRef) : undefined;
    const branches = isReachable ? (await git(commonDir, ["for-each-ref", "--sort=-committerdate", "--count=1000", "--format=%(refname)", "refs/heads"])).output.split("\n").filter((ref) => ref !== "" && !own.has(ref)) : [];
    const preview: MergePreview = {
      branch: binding.branch,
      source: head,
      target: { ref: targetRef, commit: target ?? null, isSuggested: implementation.targetRef === null },
      branches: planned ? branches.filter(ref => ref === planned) : branches,
      delivery,
      method,
      commits: head === null || !isReachable ? null : await this.#countOwn(id, commonDir, { start: implementation.base, source: head, target: target ?? null }),
      result: null,
      blocked: null,
      token: null,
      uncommitted: null,
      checkout: !("remote" in inspection) && inspection.state === "ready" ? path : null,
    };
    let outcome: Examined["outcome"];
    let destination: Destination | undefined;
    // The first one is what the person has to settle first. The rest is still looked at, because it is shown.
    const block = (found: Block) => (preview.blocked ??= { code: found.code, message: found.message, files: found.files ?? [], count: found.count ?? found.files?.length ?? 0 });

    if (isBusy(discussionId) || inspection.writer === "active" || this.#host.implementations.isBusy(discussionId)) block({ code: "agent-working", message: "The agent is still working in this checkout. Wait for it, or stop it." });
    if (inspection.state !== "ready" || inspection.writer === "unconfirmed" || implementation.status !== "started" || head === null) {
      block({ code: "checkout-unavailable", message: "The checkout of this implementation cannot be used now. Its discussion says why." });
      return { preview, outcome, destination };
    }

    if ("remote" in inspection) {
      const { files, tree, index, mixed } = inspection.snapshot;
      if (files.length || mixed) {
        preview.uncommitted = { files: files.slice(0, maxNames), count: files.length, version: tokenOf([head, tree, index]), hasMixedEdits: mixed, commitToken: null };
        if (mixed) block({ code: "staged-only", message: "Commit the staged changes separately or update the staging area on the runner first." });
      }
    } else await this.#examineCheckout(inspection.binding, preview, block);
    if (!preview.uncommitted && head === binding.base) block({ code: "no-commits", message: "There is no commit yet, so there is nothing to merge." });
    if (delivery?.mode === "manual") block({ code: "manual", message: `This repository is merged by hand, for example with a pull request. Octave changes nothing in ${targetName}.` });
    if (own.has(targetRef)) block({ code: "target-is-implementation", message: `${targetName} belongs to another implementation. Choose another destination.` });
    if (target === undefined) {
      block({ code: "target-missing", message: `There is no local branch ${targetName}. Create it again, or choose another destination.` });
      return { preview, outcome, destination };
    }

    const base = await mergeBase(commonDir, target, head);
    if (base === undefined) block({ code: "unrelated-history", message: `${targetName} and this branch have no commit in common, so Octave does not join them.` });
    else if (base === head && !preview.uncommitted) block({ code: "already-contained", message: `${targetName} already has every commit of this branch. Octave did not merge it, so it does not count it as merged here.` });
    // Pending edits can resolve conflicts between the current tips. Compare
    // the actual commits on the second examination, after confirmation.
    else if (!preview.uncommitted) {
      const isAhead = base === target;
      const kind = method === "squash" ? "squash" : isAhead ? "fast-forward" : "merge";
      const combined = isAhead ? { tree: await treeOf(commonDir, head) } : await this.#combine(path, target, head);
      if ("isUnsupported" in combined) block({ code: "git-unsupported", message: `${targetName} has moved on, and this version of Git cannot show the result before a merge. Update Git to 2.38 or later.` });
      else if ("conflicts" in combined) block({ code: "conflicts", message: `${targetName} and this branch changed the same places. Nothing was merged.`, files: combined.conflicts.slice(0, maxNames), count: combined.conflicts.length });
      else {
        const { tree } = combined;
        outcome = { source: head, target, tree, kind };
        const [commits, advanced, changes] = await Promise.all([countCommits(commonDir, target, head), countCommits(commonDir, head, target), this.#compare(commonDir, target, tree)]);
        preview.result = { kind, commits, advanced, files: changes.length };
        if (kind !== "fast-forward" && !(await findIdentity(commonDir))) block(missingIdentity);
      }
    }

    if (preview.blocked?.code === "conflicts") preview.conflict = { ref: targetRef, version: tokenOf([id, binding.branch, head, targetRef, target]) };
    const place = await lookAtDestination(commonDir, targetRef);
    if ("block" in place) block(place.block);
    else {
      ({ destination } = place);
      if (outcome && destination.path !== null && (await bringsLargeFiles(commonDir, target, outcome.tree))) block({ code: "large-files", message: `This changes files in Git LFS, which Octave cannot write into ${destination.path}. Merge ${binding.branch} there by hand.` });
    }
    if (!delivery?.mode) block({ code: "undecided", message: `Nobody has decided yet how work in this repository gets into ${targetName}.` });
    if (preview.uncommitted) {
      const edits = preview.uncommitted;
      if (!preview.blocked && destination) {
        if (!(await findIdentity(path))) block(missingIdentity);
        else edits.commitToken = tokenOf(["commit", id, path, inodeOf(path), binding.branch, head, targetRef, target, destination, edits.version, method]);
      }
      block({ code: "uncommitted", message: edits.count === 1 ? "One file has changes that are not committed." : `${edits.count} files have changes that are not committed.`, files: edits.files, count: edits.count });
    }
    if (!preview.blocked && outcome && destination) preview.token = tokenOf([id, path, inodeOf(path), binding.branch, targetRef, outcome, destination]);
    return { preview, outcome, destination };
  }

  /** The look repeats itself, and two commits always have the same ones between them. */
  async #countOwn(id: string, commonDir: string, ends: { start: string; source: string; target: string | null }) {
    const key = JSON.stringify(ends);
    const known = this.#counts.get(id);
    if (known?.key === key) return known.count;
    const count = await countOwnCommits(commonDir, ends).catch(() => null);
    if (count !== null) this.#counts.set(id, { key, count });
    return count;
  }

  async #examineCheckout({ path }: WorktreeBinding, preview: MergePreview, block: (found: Block) => void) {
    const [{ entries, version, stagedOnly, hasMixedEdits }, folder] = await Promise.all([pendingEdits(path), git(path, ["rev-parse", "--absolute-git-dir"])]);
    const work = await findUnsavedWork(path, folder.output.trim());
    const has = (code: CleanupBlockerCode) => work.some((blocker) => blocker.code === code);
    if (has("git-operation-unfinished")) block({ code: "checkout-busy", message: "A merge, rebase or other Git operation is not finished in this checkout. Finish or abort it first." });
    // "XY path"
    if (entries.length > 0) {
      const files = entries.slice(0, maxNames).map((entry) => entry.slice(3));
      preview.uncommitted = { files, count: entries.length, version, hasMixedEdits, commitToken: null };
      if (stagedOnly.length) block({
        code: "staged-only",
        message: "Committing the working files would discard staged changes. Commit those changes separately or update the staging area first.",
        files: stagedOnly.slice(0, maxNames),
        count: stagedOnly.length,
      });
    }
    if (has("hidden-edits-possible")) block({ code: "hidden-edits", message: "Some files are marked assume-unchanged or skip-worktree, so nobody can tell whether they have changes. Remove the marks first." });
  }

  async #combine(checkout: string, target: string, source: string) {
    const key = `${target} ${source}`;
    const known = this.#combined.get(key);
    if (known) return known;
    const combined = await combine(checkout, target, source);
    // After an update of Git, the answer is another one.
    if (!("isUnsupported" in combined)) this.#combined.set(key, combined);
    if (this.#combined.size > maxCombined) this.#combined.delete(this.#combined.keys().next().value!);
    return combined;
  }

  // These object IDs are immutable. Keep only the most recent review comparison.
  #comparison: { key: string; changes: Awaited<ReturnType<typeof compareTrees>> } | undefined;

  async #compare(folder: string, target: string, tree: string) {
    const key = JSON.stringify([folder, target, tree]);
    if (this.#comparison?.key === key) return this.#comparison.changes;
    const changes = await compareTrees(folder, target, tree);
    this.#comparison = { key, changes };
    return changes;
  }

  /** The files of the destination before and after. Comes from Git alone, so it is still there when the checkout is not. */
  async #readChanges(implementation: StoredImplementation | undefined, command: Extract<CompletionCommand, { type: "completion.files" | "completion.file" }>): Promise<CompletionResults["completion.files"] | CompletionResults["completion.file"]> {
    const access = implementation && this.#source(implementation);
    if (!access) return { status: "rejected", reason: "unknown-repository" };
    const { id, completion, branch, targetRef, baseRef } = implementation;
    try {
      const stored = completion && this.#current(id);
      if (!stored && !this.#shown.has(id)) await this.#look(implementation);
      const compared = stored ?? this.#shown.get(id);
      if (!compared) return { status: "rejected", reason: "failed" };
      const commonDir = access instanceof RemoteSource ? await access.commonDir() : (await access.inspect()).binding.repository.commonDir;
      const { target, source, tree } = compared;
      const changes = await this.#compare(commonDir, target, tree);
      if (command.type === "completion.files") return { status: "loaded", changes: { head: source, base: { name: branchNameOf(completion?.targetRef ?? targetRef ?? baseRef), commit: target }, branch, ...listTreeChanges(changes) } };
      const file = await readTreeChange(commonDir, changes, command.path);
      return file ? { status: "loaded", file: { ...file, head: source, base: target } } : { status: "rejected", reason: "not-changed" };
    } catch (error) {
      if (error instanceof RepositoryError) return { status: "rejected", reason: error.reason };
      if (error instanceof WorktreeError) return { status: "rejected", reason: "failed" };
      throw error;
    }
  }

  // The message of a squash

  async #message(implementation: StoredImplementation, { token, isRefresh }: Extract<CompletionCommand, { type: "completion.message" }>): Promise<CompletionResults["completion.message"]> {
    const access = this.#source(implementation);
    if (!access || implementation.completion) return notApplicable;
    await this.#host.captured(implementation.id);
    const stale = { status: "rejected", reason: "stale" } as const;
    try {
      const { preview, tree, commonDir } = await this.#squashed(implementation, await access.inspect(), token) ?? {};
      if (!preview) return stale;
      const { source, target, result } = preview;
      const changes = await nameChanges(commonDir!, target.commit!, source!, tree!);
      if (!changes) return stale;
      // Octave commits the edits first, so they count as one more commit.
      const amount = { changes: changes.name, commits: result?.commits ?? (await countCommits(commonDir!, target.commit!, source!)) + 1, files: result?.files ?? changes.files };
      this.#requireOpen();
      const answer = await this.#host.messages.get({ implementation, folder: commonDir!, target: target.commit!, tree: tree!, changes, isRefresh });
      return "message" in answer ? { status: "ready", message: answer.message, ...amount } : { status: "failed", problem: answer.problem, ...amount };
    } catch (error) {
      if (error instanceof WorktreeError || error instanceof RepositoryError || error instanceof Closed) return stale;
      throw error;
    }
  }

  /** What a squash with this token would bring, with the files that are not committed yet. Undefined when something is different by now. */
  async #squashed(implementation: StoredImplementation, inspection: Inspection, token: string) {
    const { preview } = await this.#examine(implementation, inspection);
    const { commonDir } = inspection.binding.repository;
    if (preview.method !== "squash" || !preview.source || !preview.target.commit) return undefined;
    if (preview.token === token) return { preview, commonDir, tree: await treeOf(commonDir, preview.source) };
    return preview.uncommitted?.commitToken === token ? { preview, commonDir, tree: "remote" in inspection ? inspection.snapshot.tree : await captureTree(inspection.binding.path) } : undefined;
  }

  // Merging

  async #merge(implementation: StoredImplementation, command: Extract<CompletionCommand, { type: "completion.merge" }>): Promise<CompletionResults["completion.merge"]> {
    const { operationId } = command;
    const known = this.#host.store.completions.find(operationId);
    if (known && known.implementationId !== implementation.id) return { status: "rejected", reason: "operation-conflict" };
    const running = this.#merges.get(operationId);
    if (running) return asDuplicate(await running);
    if (known) return asDuplicate(this.#answer(operationId));
    const merge = this.#track(this.#mergeOnce(implementation, command));
    this.#merges.set(operationId, merge);
    try {
      return await merge;
    } finally {
      this.#merges.delete(operationId);
    }
  }

  async #mergeOnce(implementation: StoredImplementation, { operationId, token, removesCheckout, message }: Extract<CompletionCommand, { type: "completion.merge" }>): Promise<CompletionResults["completion.merge"]> {
    const { store, isBusy, implementations } = this.#host;
    const { id, discussionId, scope } = implementation;
    await this.#begun.promise;
    // One that was cut off can still be changing the same repository.
    await Promise.all([implementations.recovered(id), ...[...this.#recoveries.values()].filter(({ repositoryId }) => repositoryId === implementation.repositoryId).map(({ work }) => work)]);
    const access = this.#source(implementation);
    if (!access) return { status: "rejected", reason: "unknown-implementation" };
    const stale = { status: "rejected", reason: "stale" } as const;
    try {
      const merge = async (inspection: Inspection): Promise<CompletionResults["completion.merge"]> => {
        let current = inspection;
        this.#requireOpen();
        if (this.#current(id)) return { status: "rejected", reason: "already-started" };
        let examined = await this.#examine(implementations.find(discussionId)!, inspection);
        const before = examined.preview;
        // Before the edits are committed, so a refusal changes nothing.
        if (before.method === "squash" && !message?.trim()) return { status: "rejected", reason: "message-missing" };
        if (before.uncommitted?.commitToken === token && before.source) {
          const canCommit = () => {
            this.#requireOpen();
            return !isBusy(discussionId) && !implementations.isBusy(discussionId) && !this.#current(id);
          };
          const committed = "remote" in inspection ? await inspection.remote.commit(inspection.snapshot, scope.title, canCommit) : await commitEdits(inspection.binding.path, before.branch, before.source, before.uncommitted.version, scope.title, canCommit);
          if (!committed) return stale;
          const fresh = await access.inspect();
          current = fresh;
          const next = await this.#examine(implementations.find(discussionId)!, fresh);
          if (!next.preview.token || next.preview.source !== committed || next.preview.target.ref !== before.target.ref || next.preview.target.commit !== before.target.commit || tokenOf(next.destination) !== tokenOf(examined.destination)) {
            return { status: "rejected", reason: "not-merged", ...(next.preview.conflict && { conflict: next.preview.conflict }), message: `Changes committed on ${before.branch}. ${next.preview.blocked?.message ?? "Review the updated branches."}` };
          }
          examined = next;
        } else if (before.token !== token) return before.conflict ? { ...stale, conflict: before.conflict } : stale;
        const { preview, outcome, destination } = examined;
        if (!outcome || !destination) return stale;
        const { commonDir } = inspection.binding.repository;
        const { kind, source, target, tree } = outcome;
        const targetRef = preview.target.ref;
        const result =
          kind === "fast-forward" ? source
          : kind === "squash" ? await makeCommit(commonDir, tree, [target], `${message!.trim()}\n`)
          : await makeCommit(commonDir, tree, [target, source], `Merge branch '${preview.branch}' into ${branchNameOf(targetRef)}\n\n${scope.title}\n`);
        if (result === undefined || ("remote" in current && !(await current.remote.unchanged(current.snapshot)))) return stale;
        if (this.#current(id)) return stale;
        this.#requireOpen();
        // Nothing can come between this look and the next save. From there on, the discussion takes no message.
        if (isBusy(discussionId) || implementations.isBusy(discussionId)) return stale;
        const planned = this.#plannedTarget(implementation);
        if (planned && planned !== targetRef) return stale;
        const intent: MergeIntent = { id: operationId, implementationId: id, kind, sourceRef: `refs/heads/${preview.branch}`, source, targetRef, target, result, tree };
        this.#change(id, () => {
          store.completions.add(intent, removesCheckout ? "pending" : "none");
          store.implementations.update(id, { targetRef });
        });
        this.#host.record("completion.started", { implementationId: id, discussionId, reason: kind });
        await this.#host.afterStep?.("recorded");
        this.#requireOpen();
        store.completions.markGitStarted(operationId);
        let refusal: string | undefined;
        try {
          await moveDestination(intent, commonDir, destination.path);
        } catch (error) {
          refusal = error instanceof WorktreeError ? (error.gitOutput?.trim() || error.message) : "Git could not be started.";
        }
        await this.#host.afterStep?.("moved");
        // Whatever Git said, only what is there now counts.
        await this.#settleMerge(intent, commonDir, "finished");
        const settled = this.#answer(operationId);
        return settled.status === "rejected" && refusal !== undefined ? { ...settled, message: refusal } : settled;
      };
      const answer = access instanceof RemoteSource ? await merge(await access.inspect()) : await access.exclusive(merge);
      if (answer.status === "merged" && removesCheckout) {
        await this.#host.afterStep?.("settled");
        void this.#cleanUp(id);
      }
      return answer;
    } catch (error) {
      // The next start, or the person, finds out from what was saved.
      if (error instanceof Closed) return { status: "rejected", reason: "uncertain" };
      if (error instanceof WorktreeError) return store.completions.find(operationId) ? { status: "rejected", reason: "uncertain", message: error.message } : { status: "rejected", reason: "not-merged", message: error.message };
      throw error;
    }
  }

  #answer(operationId: string): CompletionResults["completion.merge"] {
    this.#requireOpen();
    const { status, issue } = this.#host.store.completions.find(operationId)!;
    if (status === "merged") return { status, duplicate: false };
    return { status: "rejected", reason: status === "not-merged" ? "not-merged" : "uncertain", ...(issue && { message: issue.message }) };
  }

  /** Asks Git what became of a merge, and never repeats it. Only runs while nothing else happens to the repository. */
  async #settleMerge(intent: MergeIntent, commonDir: string, process: "finished" | "unknown") {
    const { id, implementationId, kind, source, targetRef, target, result, tree } = intent;
    const name = branchNameOf(targetRef);
    const found = await this.#findOutcome(intent, commonDir, name, process).catch((error: unknown): Outcome => {
      if (!(error instanceof WorktreeError)) throw error;
      return { status: "uncertain", issue: { code: "unreadable", message: `Octave cannot read the repository, so it does not know whether ${name} has the change. Bring the repository back, then check again.` } };
    });
    // It continues from the approved commits, and its files are the ones that were shown. A squash only has the destination behind it.
    if (found.status === "merged") {
      const hasBoth = kind === "squash" ? (await parentsOf(commonDir, result)).join() === target : (await isAncestor(commonDir, source, result)) && (await isAncestor(commonDir, target, result));
      const isRight = hasBoth && (await treeOf(commonDir, result)) === tree;
      if (!isRight) Object.assign(found, { status: "uncertain", issue: { code: "other-result", message: `${name} did not get what was shown. Look at its history before you go on.` } });
    }
    this.#requireOpen();
    const isMerged = found.status === "merged";
    this.#change(implementationId, () => this.#host.store.completions.update(id, { status: found.status, issue: found.issue ?? null, ...(isMerged && { mergedAt: new Date().toISOString() }) }));
    this.#host.record("completion.settled", { implementationId, reason: found.issue?.code ?? found.status });
  }

  async #findOutcome({ id, targetRef, target, result }: MergeIntent, commonDir: string, name: string, process: "finished" | "unknown"): Promise<Outcome> {
    // Only a restart can leave an outstanding Git child. A confirmed move is
    // conclusive even when the runner has since disconnected.
    if (process === "unknown" && !(await isIntegrated(commonDir, { targetRef, result }))) {
      const end = Date.now() + gitWait;
      try {
        while (await isInArguments(markOf(id))) {
          if (Date.now() > end) return { status: "uncertain", issue: { code: "still-running", message: `Git is still working on ${name}. Check again in a moment.` } };
          await sleep(100);
        }
      } catch {
        return { status: "uncertain", issue: { code: "unreadable", message: `Octave could not check whether Git is still working on ${name}. Check again before retrying.` } };
      }
    }
    const current = await commitOf(commonDir, targetRef);
    if (current === undefined) return { status: "uncertain", issue: { code: "target-missing", message: `The branch ${name} is not there any more, so Octave cannot tell whether it got the change.` } };
    if (await isAncestor(commonDir, result, current)) return { status: "merged" };
    if (current !== target) return { status: "uncertain", issue: { code: "target-moved", message: `${name} moved to ${current.slice(0, 7)} in the meantime, and does not have the change. Look at its history before you go on.` } };
    const place = await lookAtDestination(commonDir, targetRef);
    // It was clean before, so Git may have been stopped while it wrote the files.
    if ("block" in place) return { status: "uncertain", issue: { code: "files-uncertain", message: `${name} did not get the change, but its folder is not as it was. Maybe Git was stopped while it wrote the files. ${place.block.message}` } };
    return { status: "not-merged" };
  }

  async #check({ id, completion }: StoredImplementation): Promise<CompletionResults["completion.check"]> {
    if (completion?.status !== "uncertain") return notApplicable;
    await this.#track(this.#reconcile(this.#current(id)!));
    return { status: "accepted" };
  }

  async #reconcile(stored: StoredCompletion) {
    const { implementationId: id } = stored;
    const access = this.#source(this.#host.store.implementations.find(id)!);
    try {
      if (!access) throw new WorktreeError("records-unreadable", "The records are not there.");
      const process = stored.gitStarted === 0 ? "finished" : "unknown";
      if (access instanceof RemoteSource) await this.#settleMerge(stored, await access.commonDir(), process);
      else await access.exclusive(({ binding }) => this.#settleMerge(stored, binding.repository.commonDir, process));
    } catch (error) {
      if (!(error instanceof WorktreeError)) throw error;
      this.#requireOpen();
      this.#change(id, () => this.#host.store.completions.update(stored.id, { status: "uncertain", issue: { code: error.code, message: `Octave could not look at the repository. ${error.message}` } }));
    }
    const { status, cleanup, cleanupIssue } = this.#host.store.completions.find(stored.id)!;
    if (status === "merged" && cleanup === "pending" && cleanupIssue === null) await this.#cleanUp(id);
  }

  /** Only words of the person can say this, and never against what Git says. */
  async #discard(implementation: StoredImplementation): Promise<CompletionResults["completion.discard"]> {
    const checked = await this.#check(implementation);
    if (checked.status === "rejected") return checked;
    this.#requireOpen();
    const { id } = implementation;
    const current = this.#current(id);
    if (current?.status === "uncertain") this.#change(id, () => this.#host.store.completions.update(current.id, { status: "not-merged", issue: null }));
    return { status: "accepted" };
  }

  // Tidying up

  #startCleanUp({ id, completion }: StoredImplementation): CompletionResults["completion.clean-up"] {
    if (completion?.status !== "merged" || completion.cleanup.state === "removed") return notApplicable;
    if (this.#cleanups.has(id)) return { status: "accepted" };
    this.#change(id, () => this.#host.store.completions.update(completion.operationId, { cleanup: "pending", cleanupIssue: null }));
    void this.#cleanUp(id);
    return { status: "accepted" };
  }

  #keep({ id, completion }: StoredImplementation): CompletionResults["completion.keep"] {
    if (completion?.status !== "merged" || completion.cleanup.state !== "pending" || this.#cleanups.has(id)) return notApplicable;
    this.#change(id, () => this.#host.store.completions.update(completion.operationId, { cleanup: "kept", cleanupIssue: null }));
    return { status: "accepted" };
  }

  /** For a person who wants to look at merged work again. No agent gets into it. */
  async #restore(implementation: StoredImplementation): Promise<CompletionResults["completion.restore"]> {
    const { id, completion } = implementation;
    const access = this.#accessTo(implementation);
    if (!access || completion?.status !== "merged" || completion.cleanup.state !== "removed") return notApplicable;
    try {
      let inspection = await access.worktrees.inspect(access.key);
      // An earlier attempt can have been finished by the next start.
      if (inspection.state !== "ready") inspection = await this.#track(access.worktrees.recover(access.key, "recreate", completion.source));
      if (inspection.state !== "ready") return { status: "rejected", reason: "failed", ...(inspection.issue && { message: inspection.issue.message }) };
    } catch (error) {
      if (error instanceof WorktreeError) return { status: "rejected", reason: "failed", message: error.message };
      throw error;
    }
    this.#requireOpen();
    this.#change(id, () => this.#host.store.completions.update(completion.operationId, { cleanup: "kept", cleanupIssue: null }));
    this.#host.record("completion.restored", { implementationId: id });
    return { status: "accepted" };
  }

  #cleanUp(id: string) {
    const running = this.#cleanups.get(id);
    if (running) return running;
    const work = this.#track(this.#cleanUpOnce(id)).finally(() => this.#cleanups.delete(id));
    this.#cleanups.set(id, work);
    return work;
  }

  /** The merge stays as it is, whatever happens here. */
  async #cleanUpOnce(id: string) {
    const { store, implementations, record } = this.#host;
    const stored = this.#current(id)!;
    let issue: CompletionIssue | null = null;
    try {
      const item = store.implementations.find(id)!;
      const remote = this.#remote(item);
      if (remote) await remote.cleanup(stored);
      else {
        const access = this.#accessTo(item);
        if (!access) throw new WorktreeError("records-unreadable", "Octave cannot use its folder for checkouts.");
        await implementations.free(id);
        await access.worktrees.cleanup(access.key, (binding) => requireDelivered(stored, binding));
      }
    } catch (error) {
      if (this.#isClosed) return;
      if (error instanceof RunnerUnreachable) issue = { code: runnerUnreachable, message: error.message };
      else if (error instanceof WorktreeError) issue = { code: error.blockers[0]?.code ?? error.code, message: error.message };
      else issue = { code: "unexpected", message: "Something went wrong that Octave does not know. The checkout may still be there. Try again." };
    }
    // The next start finds the checkout gone, and says so then.
    if (this.#isClosed) return;
    if (issue?.code === runnerUnreachable) this.#host.runnerAway();
    // Another try that found the same.
    if (issue && JSON.stringify(issue) === JSON.stringify(stored.cleanupIssue)) return;
    this.#change(id, () => store.completions.update(stored.id, issue ? { cleanupIssue: issue } : { cleanup: "removed", cleanupIssue: null }));
    record("completion.cleaned", { implementationId: id, reason: issue?.code ?? "removed" });
  }

  /** Worktrees on runners that did not answer. Everything else that is in the way waits for the person. */
  waitingForRunner() {
    return this.#host.store.completions.unfinished().filter(({ status, cleanupIssue }) => status === "merged" && cleanupIssue?.code === runnerUnreachable).map(({ implementationId }) => implementationId);
  }

  /** Resolves to whether the runner answered. */
  async retryCleanUp(id: string) {
    if (!this.waitingForRunner().includes(id)) return true;
    await this.#cleanUp(id);
    return this.#isClosed || !this.waitingForRunner().includes(id);
  }

  // Asking the agent

  async #askAgent(implementation: StoredImplementation, { type, submissionId, version }: Extract<CompletionCommand, { type: "completion.ask-check" | "completion.ask-commit" | "completion.ask-resolution" }>): Promise<CompletionResults["completion.ask-commit"]> {
    const { store, submit } = this.#host;
    const access = this.#source(implementation);
    if (!access || implementation.completion) return notApplicable;
    const { discussionId } = implementation;
    // The answer to the first command can have been lost.
    const sent = store.findRunBySubmission(submissionId);
    if (sent) return sent.discussionId === discussionId ? { status: "accepted", runId: sent.id, duplicate: true } : { status: "rejected", reason: "submission-conflict" };
    const inspection = await access.inspect();
    const { preview } = await this.#examine(implementation, inspection);
    const { uncommitted, blocked, target } = preview;
    let text: string;
    if (type === "completion.ask-check") {
      if (blocked?.code !== "checkout-busy" || !preview.checkout || preview.source !== version) return { status: "rejected", reason: "stale" };
      text = askForCheck(inspection.binding.repository.commonDir, preview.checkout);
    } else if (type === "completion.ask-commit") {
      if (!uncommitted) return notApplicable;
      if (uncommitted.version !== version) return { status: "rejected", reason: "stale" };
      text = askForCommit(uncommitted, preview.branch);
    } else {
      if (blocked?.code !== "conflicts" || !target.commit) return notApplicable;
      if (preview.conflict?.version !== version) return { status: "rejected", reason: "stale" };
      if ("remote" in inspection && !(await inspection.remote.sendTarget(inspection.head, target.commit))) return { status: "rejected", reason: "stale" };
      text = askForResolution(`commit ${target.commit}`);
    }
    this.#requireOpen();
    const discussion = store.findDiscussion(discussionId)!;
    const selection = resolveAgent({ catalog: this.#host.catalog(), defaultAgent: store.defaultAgent() }, store.findProject(discussion.homeProjectId)!, discussion);
    if (!selection) return { status: "rejected", reason: "no-agent" };
    return submit({ discussionId, submissionId, text, selection });
  }

  // Starting again

  async #recoverOne(stored: StoredCompletion) {
    try {
      await this.#host.implementations.recovered(stored.implementationId);
      if (this.#isClosed) return;
      if (stored.status === "merging") await this.#reconcile(stored);
      else await this.#cleanUp(stored.implementationId);
    } catch (error) {
      if (error instanceof Closed || this.#isClosed) return;
      this.#host.record("completion.settled", { implementationId: stored.implementationId, reason: "unexpected" });
    }
  }

  // Saving

  #remote(item: StoredImplementation) {
    const pinned = this.#host.store.launches.implementation(item.discussionId);
    return pinned && new RemoteSource(item, pinned, this.#host.runners);
  }

  #source(item: StoredImplementation) {
    const remote = this.#remote(item);
    if (remote) return remote;
    const access = this.#accessTo(item);
    return access && {
      inspect: () => access.worktrees.inspect(access.key),
      exclusive: <T>(work: (inspection: WorktreeInspection) => Promise<T>) => access.worktrees.exclusively(access.key, work),
    };
  }

  #accessTo(implementation: StoredImplementation) {
    return this.#host.implementations.accessTo(implementation);
  }

  #current(id: string) {
    return this.#host.store.completions.current(id);
  }

  #requireOpen() {
    if (this.#isClosed) throw new Closed();
  }

  #change(id: string, work: () => void) {
    const { change, store } = this.#host;
    change(() => {
      work();
      return [{ type: "implementation.changed", implementation: toView(store.implementations.find(id)!) }];
    });
  }

  #track<Result>(work: Promise<Result>) {
    const settled = work.catch(() => {}).finally(() => this.#work.delete(settled));
    this.#work.add(settled);
    return work;
  }
}

type Outcome = { status: Exclude<Completion["status"], "merging"> | "not-merged"; issue?: CompletionIssue };

const notApplicable = { status: "rejected", reason: "not-applicable" } as const;
const asDuplicate = (answer: CompletionResults["completion.merge"]) => (answer.status === "merged" ? { ...answer, duplicate: true } : answer);
const tokenOf = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Runs right before the removal. Being clean is not enough: the work has to be where the person sent it. */
async function requireDelivered({ sourceRef, source, targetRef, result }: StoredCompletion, { repository: { commonDir } }: WorktreeBinding) {
  const refuse = (code: CleanupBlockerCode, message: string) => new WorktreeError("cleanup-refused", `The checkout stays. ${message}`, { blockers: [{ code, message }] });
  const name = branchNameOf(targetRef);
  if ((await commitOf(commonDir, sourceRef)) !== source) throw refuse("branch-advanced", `${branchNameOf(sourceRef)} has other commits than the ones that were merged.`);
  if (!(await isIntegrated(commonDir, { targetRef, result }))) throw refuse("not-integrated", `${name} does not have the merged work any more.`);
}

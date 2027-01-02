import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  branchNameOf,
  findTakenBranch,
  mainRef,
  openResolution,
  planProgress,
  planRows,
  resolveAgent,
  type AgentCatalog,
  type FeatureBranch,
  type FeatureCommand,
  type FeatureIssue,
  type FeatureResults,
  type ImplementationCommand,
  type LaunchResult,
  type SharedBranchProblem,
  type WorkspaceChange,
} from "@octave/contracts";
import { lookAtDestination } from "../completion/destination.ts";
import { combine, findIdentity, isAncestor, makeCommit, markOf, mergeBase, moveDestination, treeOf } from "../completion/merge-git.ts";
import { bringsLargeFiles } from "../completion/tree-changes.ts";
import type { Record as RecordDiagnostic } from "../diagnostics.ts";
import type { Implementations } from "../implementations/implementations.ts";
import { resolutionTask } from "../implementations/scope.ts";
import type { StoredImplementation } from "../implementations/store.ts";
import type { StoredFeature } from "./store.ts";
import type { Store } from "../store.ts";
import { changeGit, commitOf } from "../worktrees/git.ts";
import { WorktreeError } from "../worktrees/index.ts";
import { isInArguments } from "../worktrees/processes.ts";

type LaunchCommand = Extract<ImplementationCommand, { type: "implementation.launch" }>;
type MergeCommand = Extract<FeatureCommand, { type: "feature.merge" }>;
type MergeResult = FeatureResults["feature.merge"];
type ResolveResult = FeatureResults["feature.resolve"];

interface Host {
  store: Store;
  record: RecordDiagnostic;
  implementations: Implementations;
  catalog: () => AgentCatalog;
  change: (work: () => WorkspaceChange[]) => void;
  /** Tests stop Octave here, to see what the next start makes of it. */
  afterStep?: ((step: FeatureStep) => void | Promise<void>) | undefined;
}

export type FeatureStep = "branch-recorded" | "branch-created" | "merge-recorded" | "main-moved";

/** Octave is ending. What was saved tells the rest to the next start. */
class Closed extends Error {}

/** Nothing was merged. The message is for the person. */
class Blocked extends Error {
  readonly issue: FeatureIssue;
  constructor(code: string, message: string, conflicts?: Pick<FeatureIssue, "files" | "count">) {
    super(message);
    this.issue = { code, message, ...conflicts };
  }
}

/** For a Git that outlived the Octave that had started it. */
const gitWait = 10_000;
const maxNames = 5;
const maxFiles = 100;
const underway = "implementations-open";

/** The branch that the briefs of a plan share: its creation at the first Handoff, the work that settles conflicts with main, and its final merge into main. All of them only when the person said so. */
export class FeatureBranches {
  readonly #host: Host;
  /** Unfinished work of the last start. */
  #recoveries: { repositoryId: string; work: Promise<void> }[] = [];
  readonly #begun = Promise.withResolvers<void>();
  readonly #work = new Set<Promise<unknown>>();
  /** By discussion. The second of two Handoffs finds the branch that the first one created, and a second click the work that the first one started. */
  readonly #launches = new Map<string, Promise<unknown>>();
  /** By discussion, so a second click does not start a second one. */
  readonly #merges = new Map<string, Promise<MergeResult>>();
  /** By discussion: the last two commits that were compared. A window asks again and again. */
  readonly #compared = new Map<string, { key: string; conflicts: string[] | null }>();
  #isClosed = false;

  constructor(host: Host) {
    this.#host = host;
  }

  /** Once after the start. */
  recover() {
    const { store } = this.#host;
    // From before shared branches had records of their own.
    for (const { discussionId } of store.briefs.plannedBranches()) adoptFeature(store, discussionId);
    this.#recoveries = store.features.unfinished().map((feature) => ({ repositoryId: feature.repositoryId, work: this.#track(this.#recoverOne(feature)) }));
    this.#begun.resolve();
  }

  /** One that was cut off can still be changing the same repository. Others wait for nothing. */
  async #recovered(repositoryId: string | undefined) {
    await this.#begun.promise;
    await Promise.all(this.#recoveries.filter((recovery) => recovery.repositoryId === repositoryId).map(({ work }) => work));
  }

  close() {
    this.#isClosed = true;
    this.#begun.resolve();
  }

  /** After `close`: Git is not stopped in the middle. */
  async settle() {
    await Promise.allSettled([...this.#work]);
  }

  handle(command: FeatureCommand): Promise<FeatureResults[FeatureCommand["type"]]> {
    switch (command.type) {
      case "feature.merge":
        return this.#merge(command);
      case "feature.look":
        return this.#track(this.#look(command.discussionId).then(() => ({ status: "looked" })));
      case "feature.resolve":
        return this.#inTurn(command.discussionId, () => this.#resolve(command.discussionId, command.launchId));
    }
  }

  // The first Handoff

  /** Every launch goes through here, because the first one of a plan needs its branch to be there. */
  async launch(command: LaunchCommand): Promise<LaunchResult> {
    const { store, implementations } = this.#host;
    const { source } = command;
    const id = source.type === "brief" ? store.briefs.findRevision(source.revisionId)?.discussionId : undefined;
    if (id === undefined) return implementations.handle(command) as LaunchResult;
    return this.#inTurn(id, () => this.#launchBrief(id, command));
  }

  async #inTurn<Result>(id: string, work: () => Promise<Result>) {
    const before = this.#launches.get(id) ?? Promise.resolve();
    const launch = this.#track(before.catch(() => {}).then(work));
    this.#launches.set(id, launch);
    try {
      return await launch;
    } finally {
      if (this.#launches.get(id) === launch) this.#launches.delete(id);
    }
  }

  async #launchBrief(id: string, command: LaunchCommand): Promise<LaunchResult> {
    const { store, implementations } = this.#host;
    await this.#recovered(command.repositoryId);
    const plan = store.briefs.find(id)?.plan;
    const start = () => implementations.handle(command) as LaunchResult;
    if (!plan || plan.branch === branchNameOf(mainRef) || store.features.find(id)) return start();
    // Whatever else is wrong comes first, so a refused launch leaves Git alone.
    const refused = implementations.refuseLaunch(command);
    if (refused) return refused;
    const opened = await this.#open(id, command);
    if (typeof opened === "string") return { status: "rejected", reason: opened };
    let result: LaunchResult | undefined;
    try {
      result = start();
      // Not before, so no window shows a branch that goes away again.
      if (result.status === "accepted") this.#change(id, () => {});
      return result;
    } finally {
      if (result?.status !== "accepted") await this.#undoOpen(id, opened);
    }
  }

  /** Makes the planned branch, or takes the existing one that the person chose. Returns the commit of a new one. */
  async #open(id: string, { repositoryId, base }: LaunchCommand): Promise<SharedBranchProblem | { created: string | null; path: string; ref: string }> {
    const { store, implementations, record } = this.#host;
    const { branch, destination } = store.briefs.find(id)!.plan!;
    if (!destination || destination.repositoryId !== repositoryId) return "branch-unsaved";
    const { path } = store.review.findRepository(repositoryId)!;
    const ref = `refs/heads/${branch}`;
    const branches = await implementations.branches(path);
    if ("problem" in branches) return "branch-failed";
    const feature = { id, repositoryId, ref };
    if (destination.kind === "existing") {
      if (!branches.found.some((found) => found.ref === ref && found.canReceive)) return "branch-missing";
      this.#requireOpen();
      store.features.add(feature, true);
      return { created: null, path, ref };
    }
    if (findTakenBranch(branch, branches.found.map(({ name }) => name)) !== undefined) return "branch-taken";
    const main = await commitOf(path, mainRef);
    if (main === undefined) return "main-missing";
    if (main !== base) return "main-moved";
    this.#requireOpen();
    store.features.add(feature, false);
    await this.#host.afterStep?.("branch-recorded");
    try {
      // The zeros let Git refuse when somebody else made this branch in the meantime.
      await changeGit(path, ["update-ref", "-m", "octave: create a shared feature branch", ref, base, "0".repeat(base.length)]);
    } catch (error) {
      if (!(error instanceof WorktreeError)) throw error;
      store.features.remove(id);
      return (await commitOf(path, ref).catch(() => undefined)) === undefined ? "branch-failed" : "branch-taken";
    }
    await this.#host.afterStep?.("branch-created");
    this.#requireOpen();
    store.features.open(id);
    record("feature.opened", { discussionId: id });
    return { created: base, path, ref };
  }

  /** The Handoff did not happen after all. A branch goes only while it is still where Octave had just put it. */
  async #undoOpen(id: string, { created, path, ref }: { created: string | null; path: string; ref: string }) {
    // The next Handoff finds both, the branch and its record.
    if (this.#isClosed) return;
    this.#host.store.features.remove(id);
    if (created !== null) await changeGit(path, ["update-ref", "-d", ref, created]).catch(() => {});
  }

  // Conflicts with main

  /** Keeps what is saved about conflicts as Git has it now. Everything else that was in the way of the last merge stays. */
  async #look(id: string) {
    const { store } = this.#host;
    await this.#recovered(store.features.find(id)?.repositoryId);
    const feature = store.features.find(id);
    // Then it is no longer Octave that would merge it.
    if (feature?.merge?.issue?.code === conflictCode && store.completions.delivery(feature.repositoryId)?.mode === "manual") return this.#change(id, () => store.features.clearMerge(id));
    if (!feature || !this.#canConflict(feature)) return;
    const found = await this.#findConflicts(feature);
    // Git took a moment.
    const now = store.features.find(id);
    if (this.#isClosed || !found || !now || !this.#canConflict(now)) return;
    const issue = found.conflicts && conflictIssue(now, found.conflicts);
    if (issue && JSON.stringify(issue) !== JSON.stringify(now.merge?.issue)) this.#change(id, () => store.features.endMerge(id, issue));
    else if (!issue && now.merge?.issue?.code === conflictCode) this.#change(id, () => store.features.clearMerge(id));
  }

  /** Nothing else decides first: work that is under way, a merge, or a person who merges by hand. */
  #canConflict({ id, repositoryId, merge }: FeatureBranch) {
    const { store } = this.#host;
    return merge?.status !== "merging" && merge?.status !== "merged" && !this.#merges.has(id) && !!store.briefs.find(id)?.plan && store.completions.delivery(repositoryId)?.mode !== "manual" && this.#progress(id).canMerge;
  }

  /** `null` without any. Undefined when Git cannot tell. */
  async #findConflicts({ id, repositoryId, ref }: FeatureBranch): Promise<{ main: string; conflicts: string[] | null } | undefined> {
    const path = this.#host.store.review.findRepository(repositoryId)?.path;
    if (path === undefined) return undefined;
    try {
      const [source, main] = await Promise.all([commitOf(path, ref), commitOf(path, mainRef)]);
      if (source === undefined || main === undefined) return undefined;
      const key = `${main} ${source}`;
      const known = this.#compared.get(id);
      if (known?.key === key) return { main, conflicts: known.conflicts };
      if ((await mergeBase(path, main, source)) === undefined) return undefined;
      const combined = await combine(path, main, source);
      if ("isUnsupported" in combined) return undefined;
      const conflicts = "conflicts" in combined ? combined.conflicts : null;
      this.#compared.set(id, { key, conflicts });
      return { main, conflicts };
    } catch (error) {
      if (error instanceof WorktreeError) return undefined;
      throw error;
    }
  }

  /** An implementation like any other, from the shared branch and back to it. */
  async #resolve(id: string, launchId: string): Promise<ResolveResult> {
    const { store, implementations, catalog } = this.#host;
    const refuse = (reason: Extract<ResolveResult, { status: "rejected" }>["reason"]): ResolveResult => ({ status: "rejected", reason });
    await this.#recovered(store.features.find(id)?.repositoryId);
    const open = openResolution(id, store.implementations.outlines());
    if (open) return { status: "accepted", discussionId: open.discussionId };
    const feature = store.features.find(id);
    if (!feature || !store.briefs.find(id)?.plan) return refuse("unknown-feature");
    await this.#look(id);
    const found = await this.#findConflicts(feature);
    const path = store.review.findRepository(feature.repositoryId)?.path;
    const base = path && (await commitOf(path, feature.ref));
    if (this.#isClosed || !found || !base) return refuse("branch-failed");
    if (this.#merges.has(id) || store.features.find(id)?.merge?.status === "merging") return refuse("feature-merging");
    if (!found.conflicts) return refuse("no-conflict");
    const { merged, canMerge } = this.#progress(id);
    if (!canMerge) return refuse("unfinished-work");
    const discussion = store.findDiscussion(id)!;
    const project = store.findProject(discussion.homeProjectId)!;
    const selection = resolveAgent({ catalog: catalog(), defaultAgent: store.defaultAgent() }, project, discussion);
    if (!selection) return refuse("no-agent");
    const { projectId } = store.review.findRepository(feature.repositoryId)!;
    const result = implementations.handle({
      type: "implementation.launch",
      launchId,
      source: { type: "goal", conflict: { commit: found.main }, goal: resolutionTask(found.main, merged.map((run) => store.implementations.find(run)!.scope.markdown)), discussionId: id },
      repositoryId: feature.repositoryId,
      baseRef: feature.ref,
      base,
      targetRef: feature.ref,
      selection,
      setupCommand: (store.findProject(projectId)?.setupCommand ?? store.implementations.lastSetupCommand(feature.repositoryId)) || null,
    }) as LaunchResult;
    return result.status === "accepted" ? { status: "accepted", discussionId: result.discussionId } : result;
  }

  // The final merge

  async #merge(command: MergeCommand): Promise<MergeResult> {
    const running = this.#merges.get(command.discussionId);
    if (running) return running;
    const merge = this.#track(this.#mergeOnce(command));
    this.#merges.set(command.discussionId, merge);
    try {
      return await merge;
    } finally {
      this.#merges.delete(command.discussionId);
    }
  }

  async #mergeOnce({ discussionId: id, drafts }: MergeCommand): Promise<MergeResult> {
    const { store, implementations } = this.#host;
    await this.#recovered(store.features.find(id)?.repositoryId);
    const feature = store.features.find(id);
    if (!feature || !store.briefs.find(id)?.plan) return { status: "rejected", reason: "unknown-feature" };
    if (feature.merge?.status === "merged") return { status: "merged" };
    const name = branchNameOf(feature.ref);
    try {
      const { merged } = this.#requireReady(id);
      if (JSON.stringify(this.#progress(id).drafts) !== JSON.stringify(drafts)) return { status: "rejected", reason: "stale", message: "The remaining drafts have changed. Look at them again before you merge." };
      if (store.completions.delivery(feature.repositoryId)?.mode === "manual") throw new Blocked("manual", `This repository is merged by hand, for example with a pull request. Octave changes nothing in main.`);
      const work = merged.map((run) => store.implementations.find(run)!);
      if (work.some(({ repositoryId }) => repositoryId !== feature.repositoryId)) throw new Blocked("several-repositories", `The briefs were merged in more than one repository. Merge ${name} into main by hand in each of them.`);
      const access = implementations.accessTo(work[0]!);
      if (!access) throw new Blocked("storage-unavailable", "Octave cannot use its folder for checkouts. Look at the free space of the disk, then start Octave again.");
      // Nothing else happens to this repository until the end, in no Octave.
      await access.worktrees.exclusively(access.key, async ({ binding, issue }) => {
        if (issue && ["repository-missing", "repository-replaced", "root-moved"].includes(issue.code)) throw new Blocked(issue.code, issue.message);
        await this.#mergeInto(id, feature.ref, binding.repository.commonDir, work);
      });
      return { status: "merged" };
    } catch (error) {
      if (error instanceof Closed) return { status: "rejected", reason: "blocked", message: "Octave is closing. The next start finds out whether main got the change." };
      const issue = error instanceof Blocked ? error.issue
        : error instanceof WorktreeError ? { code: error.code, message: error.gitOutput?.trim() || error.message }
        : { code: "unexpected", message: "Something went wrong that Octave does not know. Look at main, then try again." };
      // Work that is under way is no failure of this merge, and the briefs show it.
      if (issue.code !== underway) this.#end(id, issue);
      return { status: "rejected", reason: "blocked", message: issue.message };
    }
  }

  async #mergeInto(id: string, ref: string, commonDir: string, work: StoredImplementation[]) {
    const { store, record } = this.#host;
    const name = branchNameOf(ref);
    const [source, target] = await Promise.all([commitOf(commonDir, ref), commitOf(commonDir, mainRef)]);
    if (source === undefined) throw new Blocked("branch-missing", `There is no local branch ${name} any more. Bring it back, then try again.`);
    if (target === undefined) throw new Blocked("target-missing", "There is no local branch main. Create it, then try again.");
    // Otherwise a brief would say that it is in main when it is not.
    for (const { completion, scope } of work) {
      if (!(await isAncestor(commonDir, completion!.result, source))) throw new Blocked("work-missing", `${name} does not have the merged work of “${scope.title}” any more. Look at its history before you go on.`);
    }
    const base = await mergeBase(commonDir, target, source);
    if (base === undefined) throw new Blocked("unrelated-history", `main and ${name} have no commit in common, so Octave does not join them.`);
    if (base === source) return this.#end(id, null);

    const place = await lookAtDestination(commonDir, mainRef);
    if ("block" in place) throw new Blocked(place.block.code, place.block.message);
    const { path } = place.destination;
    let result = source;
    let tree: string;
    if (base === target) tree = await treeOf(commonDir, source);
    else {
      const combined = await combine(commonDir, target, source);
      if ("isUnsupported" in combined) throw new Blocked("git-unsupported", "main has moved on, and this version of Git cannot join the two without a checkout. Update Git to 2.38 or later.");
      if ("conflicts" in combined) {
        const { code, message, ...files } = conflictIssue({ ref }, combined.conflicts);
        throw new Blocked(code, message, files);
      }
      ({ tree } = combined);
      if (!(await findIdentity(commonDir))) throw new Blocked("identity-missing", "Git could not identify the author. Check user.name and user.email in Git settings.");
      result = (await makeCommit(commonDir, tree, [target, source], `Merge branch '${name}'\n`))!;
    }
    if (path !== null && (await bringsLargeFiles(commonDir, target, tree))) throw new Blocked("large-files", `This changes files in Git LFS, which Octave cannot write into ${path}. Merge ${name} there by hand.`);

    this.#requireOpen();
    // Nothing can come between this look and the next save. From there on, no Handoff starts from this branch.
    this.#requireReady(id);
    const operationId = `feature-${randomUUID()}`;
    this.#change(id, () => store.features.startMerge(id, operationId, result));
    record("feature.merging", { discussionId: id });
    await this.#host.afterStep?.("merge-recorded");
    let refusal: string | undefined;
    try {
      await moveDestination({ id: operationId, targetRef: mainRef, target, result }, commonDir, path, "octave: merge a feature branch");
    } catch (error) {
      if (!(error instanceof WorktreeError)) throw error;
      refusal = error.gitOutput?.trim() || error.message;
    }
    await this.#host.afterStep?.("main-moved");
    // Whatever Git said, only what is there now counts.
    if (await this.#hasArrived(commonDir, result)) return this.#end(id, null);
    throw new Blocked("not-merged", refusal ?? "main did not get the change. Try again.");
  }

  async #hasArrived(folder: string, result: string) {
    const main = await commitOf(folder, mainRef);
    return main !== undefined && isAncestor(folder, result, main);
  }

  #progress(id: string) {
    const { briefs, implementations } = this.#host.store;
    const { merged, drafts, canMerge } = planProgress(planRows(briefs.find(id)!.plan!, id, briefs.revisions(id), implementations.outlines()));
    return { merged: merged.map(({ run }) => run!.id), drafts: drafts.map(({ node }) => node.id), canMerge };
  }

  #requireReady(id: string) {
    const progress = this.#progress(id);
    if (!progress.canMerge) throw new Blocked(underway, progress.merged.length ? "Another implementation is running or waits for its merge. Merge or drop it first." : "No brief is merged into this branch yet.");
    return progress;
  }

  #end(id: string, issue: FeatureIssue | null) {
    this.#requireOpen();
    this.#change(id, () => this.#host.store.features.endMerge(id, issue));
    this.#host.record("feature.settled", { discussionId: id, reason: issue?.code ?? "merged" });
  }

  // Starting again

  async #recoverOne({ id, repositoryId, ref, isOpen, operationId, result }: StoredFeature) {
    const { store } = this.#host;
    const path = store.review.findRepository(repositoryId)?.path;
    try {
      if (!isOpen) {
        // Octave looked that nobody had this name before it wrote this down, so a branch that is there is its own.
        const isThere = path !== undefined && (await commitOf(path, ref)) !== undefined;
        this.#requireOpen();
        if (isThere) this.#change(id, () => store.features.open(id));
        else store.features.remove(id);
        return;
      }
      const end = Date.now() + gitWait;
      while ((await isInArguments(markOf(operationId!))) && Date.now() < end) await sleep(100);
      const hasArrived = path !== undefined && (await this.#hasArrived(path, result!));
      this.#end(id, hasArrived ? null : { code: "interrupted", message: "Octave ended during the merge, and main did not get the change. Try again." });
    } catch (error) {
      if (error instanceof Closed || this.#isClosed) return;
      // Trying again looks at Git first, and finds a merge that did happen.
      if (isOpen) this.#end(id, { code: "unreadable", message: "Octave ended during the merge and cannot read the repository now. Bring it back, then try again." });
    }
  }

  #requireOpen() {
    if (this.#isClosed) throw new Closed();
  }

  #change(id: string, work: () => void) {
    this.#host.change(() => {
      work();
      const feature = this.#host.store.features.find(id);
      return feature ? [{ type: "feature.changed", feature }] : [];
    });
  }

  #track<Result>(work: Promise<Result>) {
    const settled = work.catch(() => {}).finally(() => this.#work.delete(settled));
    this.#work.add(settled);
    return work;
  }
}

const conflictCode = "conflicts";

function conflictIssue({ ref }: Pick<FeatureBranch, "ref">, conflicts: string[]): FeatureIssue {
  const name = branchNameOf(ref);
  const names = conflicts.slice(0, maxNames).join(", ") + (conflicts.length > maxNames ? ` and ${conflicts.length - maxNames} more` : "");
  return { code: conflictCode, message: `main and ${name} changed the same places: ${names}. Merge main into ${name} and settle them there, then try again.`, files: conflicts.slice(0, maxFiles), count: conflicts.length };
}

/** A plan can get its branch from work that was launched before: a single brief that grew, or a plan from before these records. */
export function adoptFeature(store: Store, id: string): WorkspaceChange[] {
  const plan = store.briefs.find(id)?.plan;
  const ref = plan && `refs/heads/${plan.branch}`;
  if (!ref || ref === mainRef || store.features.find(id)) return [];
  const run = planRows(plan, id, store.briefs.revisions(id), store.implementations.snapshot()).find((row) => row.run?.targetRef === ref)?.run;
  if (!run) return [];
  store.features.add({ id, repositoryId: run.repositoryId, ref }, true);
  return [{ type: "feature.changed", feature: store.features.find(id)! }];
}

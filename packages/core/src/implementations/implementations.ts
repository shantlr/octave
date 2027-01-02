import { setupSuggestions } from "./setup-suggestions.ts";
import { MissingSource, type DiscussionRunners } from "../runners/discussions.ts";
import { ProjectToolsError, RunnerAccountError, RunnerSetupError, type CommandRunner, type RunnerPlace } from "../runners/command.ts";
import { isAncestor } from "../completion/merge-git.ts";
import { RemoteSource } from "../completion/remote.ts";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  blocksPrompt, canStartEarlier, destinationOf, isCurrentApproval, isFree, isOfOutcome, mainRef, planRows,
  branchNameOf,
  canSetUp,
  choicesFor,
  findSelectionProblem,
  effectiveRunner,
  isPreparing,
  nameOfTool,
  resolveAgent,
  type AgentCatalog,
  type AgentSelection,
  type Discussion,
  type ImplementationChoice,
  type ImplementationCommand,
  type ImplementationIssue,
  type ImplementationReadCommand,
  type ImplementationResults,
  type ImplementationScope,
  type LaunchRequest,
  type LaunchResult,
  type ProjectRepository,
  type SubmitResult,
  type ToolProblem,
  type WorkspaceChange,
} from "@octave/contracts";
import type { AgentConnection } from "../agent.ts";
import type { Record as RecordDiagnostic } from "../diagnostics.ts";
import { Slots } from "../slots.ts";
import type { Store } from "../store.ts";
import { WorktreeError, Worktrees, type ImplementationKey, type Resolution, type WorktreeBinding, type WorktreeInspection, type WorktreeWriter } from "../worktrees/index.ts";
import { commitOfBranch, listBranches } from "./branches.ts";
import type { OpenedWorkspace } from "./connection.ts";
import { approvedMockup, exportMockup } from "./mockup.ts";
import { OwnedProcesses } from "./owned-processes.ts";
import { firstMessage, introduce, titleOf } from "./scope.ts";
import { runSetup, type SetupRun } from "./setup.ts";
import { toView, type Progress, type StoredImplementation } from "./store.ts";

/**
 * Where the files of an implementation are. Looked up and checked again for each question, so use it at once and do not keep it.
 * `not-prepared`: there is no checkout yet, or it is just being made. `blocked`: `code` and `message` say what is wrong with it.
 */
export type ImplementationWorkspace =
  | { status: "ready"; implementationId: string; binding: WorktreeBinding }
  | { status: "unavailable"; reason: "not-an-implementation" | "not-prepared" }
  | { status: "unavailable"; reason: "blocked"; code: string; message: string };

type LaunchCommand = Extract<ImplementationCommand, { type: "implementation.launch" }>;

interface Host {
  remote?: DiscussionRunners | undefined;
  runner?: (discussionId: string) => Promise<void> | undefined;
  /** An agent works there, also on a runner. */
  isRunning: (discussionId: string) => boolean;
  store: Store;
  record: RecordDiagnostic;
  catalog: () => AgentCatalog;
  change: (work: () => WorkspaceChange[]) => void;
  /** A message like any other of the person, with an ID that stays the same. */
  submit: (message: { discussionId: string; submissionId: string; text: string; selection: AgentSelection }) => SubmitResult;
  /** In the same transaction, once the launch of this approved brief is saved. */
  onBriefStarted: (revisionId: string) => WorkspaceChange[];
  /** Undefined when the repository cannot be read. */
  countEdits: (repositoryPath: string) => Promise<number | undefined>;
  /** Belongs to this profile alone. Without it, nothing can be implemented. */
  folder: string | undefined;
}

/** An agent that Octave ended a moment ago can take this long. */
const settleTime = 15_000;
const endTime = 2000;
/** After the start: how many checkouts are looked at together, and how long one of them counts. */
const looksAtOnce = 4;
const lookPatience = 5000;
const lookPause = 3000;
/** After something could not be saved, as on a full disk. */
const savePause = 2000;

/** Octave is ending. Whatever is half done is found again at the next start. */
class Closed extends Error {}

class Blocked extends Error {
  readonly issue: ImplementationIssue;
  constructor(issue: ImplementationIssue) {
    super(issue.code);
    this.issue = issue;
  }
}

const resolutions: Partial<Record<ImplementationChoice, Resolution>> = { recreate: "recreate", "accept-checkout": "accept-checkout", "accept-repository": "accept-repository", "writer-stopped": "writer-stopped" };

/** Brings approved work to an agent in a checkout of its own. Every step is saved before it is done, and no step with an unknown outcome is repeated by itself. */
export class Implementations {
  readonly #host: Host;
  readonly #worktrees: Worktrees | undefined;
  /** Why there are none. */
  readonly #storageIssue: ImplementationIssue | undefined;
  /** By implementation, while Octave works on it by itself. */
  readonly #jobs = new Map<string, Promise<void>>();
  readonly #setups = new Map<string, SetupRun>();
  /** By implementation, while an agent that was told to end is still there. */
  readonly #releasing = new Map<string, Promise<void>>();
  /** By implementation: programs that outlived their agent. The checkout stays taken until they are gone. */
  readonly #left = new Map<string, OwnedProcesses>();
  /** By implementation: the look at its checkout after the start. A slow one only holds up its own agent. */
  readonly #looks = new Map<string, Promise<void>>();
  readonly #begun = Promise.withResolvers<void>();
  #isClosed = false;

  constructor(host: Host) {
    this.#host = host;
    if (host.folder !== undefined) {
      try {
        this.#worktrees = new Worktrees({
          root: host.folder,
          record: ({ outcome, implementationId, step, reason, durationMs }) => host.record(`worktree.${outcome}`, { ...(implementationId !== undefined && { implementationId }), ...((step ?? reason) !== undefined && { reason: (step ?? reason)! }), ...(durationMs !== undefined && { durationMs }) }),
        });
      } catch (error) {
        // Discussions work without it, whatever is wrong with the folder.
        this.#storageIssue = error instanceof WorktreeError ? issueOf(error) : { ...noStorage, message: "Octave cannot use its folder for checkouts. Look at the permissions and the free space of the disk, then start Octave again." };
        host.record("worktree.failed", { reason: this.#storageIssue.code });
      }
    }
  }

  /** Once after the start, when the agents that are still at work are connected again, because a checkout with one is left alone. */
  recover() {
    this.#settleInterrupted();
    if (this.#worktrees) this.#recoverAll(this.#worktrees);
    this.#begun.resolve();
    // A runner prepares its own checkout, so this only waits until the rest of the start is done.
    void this.#begun.promise.then(() => {
      if (this.#isClosed) return;
      for (const item of this.#host.store.implementations.all()) {
        if (isPreparing(item) && this.#host.store.launches.implementation(item.discussionId)) this.#work(item.id);
      }
    });
  }

  /** Resolves when this checkout was looked at after the start. Until then, nobody may work in it. */
  async recovered(id: string) {
    await this.#begun.promise;
    await this.#looks.get(id);
  }

  handle(command: Exclude<ImplementationCommand, { type: "implementation.drop" | "implementation.experiment" }>): ImplementationResults["implementation.launch" | "implementation.decide" | "implementation.setup"] {
    if (command.type === "implementation.setup") return this.#setUpAgain(command.implementationId, command.command);
    return command.type === "implementation.launch" ? this.#launch(command) : this.#decide(command.implementationId, command.choice);
  }

  async ownBranches(path: string) {
    if (!this.#worktrees) return undefined;
    return this.#host.store.implementations.branchRefs(await this.#worktrees.repositoryIdFor(path));
  }

  branches(path: string) {
    return listBranches(path, () => this.ownBranches(path));
  }

  async read(command: ImplementationReadCommand): Promise<ImplementationResults[ImplementationReadCommand["type"]]> {
    if (command.type === "implementation.processes") {
      const owned = this.#left.get(command.implementationId);
      return owned ? owned.details() : null;
    }
    const { repositoryId } = command;
    const { store, countEdits } = this.#host;
    const repository = store.review.repositories().find(({ id }) => id === repositoryId);
    if (command.type === "implementation.suggestions") return repository ? setupSuggestions(repository.path) : [];
    if (!repository) return { status: "rejected", reason: "unknown-repository" };
    const [branches, edits] = await Promise.all([this.branches(repository.path), countEdits(repository.path)]);
    if ("problem" in branches) return { status: "rejected", reason: branches.problem };
    return { status: "found", base: { branches: branches.found, editedFiles: edits ?? null, setupCommand: (store.findProject(repository.projectId)?.setupCommand ?? store.implementations.lastSetupCommand(repositoryId)) || null } };
  }

  /** For everything in the core that needs the files of an implementation. The answer never comes from a window. */
  async resolve(discussionId: string): Promise<ImplementationWorkspace> {
    const implementation = this.#host.store.implementations.findByDiscussion(discussionId);
    if (!implementation) return { status: "unavailable", reason: "not-an-implementation" };
    if (this.#host.store.launches.implementation(discussionId)) return blocked({ code: "remote", message: "This checkout is on the remote runner." });
    const key = keyOf(implementation);
    if (!this.#worktrees) return blocked(this.#storageIssue ?? noStorage);
    if (!key || implementation.branch === null) return { status: "unavailable", reason: "not-prepared" };
    try {
      const inspection = await this.#worktrees.inspect(key);
      // Its branch may be deleted by now, so the words about it would be wrong.
      if (inspection.state === "removed" && implementation.completion?.status === "merged") return blocked({ code: "removed", message: `The checkout was cleaned up. Its work was merged into ${branchNameOf(implementation.completion.targetRef)}.` });
      const issue = inspection.writer === "unconfirmed" && this.#host.runner?.(discussionId)
        ? problemOf({ ...inspection, writer: "active" }) : problemOf(inspection);
      if (!issue) {
        // Git can pass through a state that looks wrong, as in a rebase. A look that finds it well also says so.
        const keepsWarning = implementation.issue?.code === "writer-unconfirmed" && inspection.writer !== "none";
        if (!keepsWarning && implementation.status === "started" && implementation.issue && implementation.issue.code !== processesLeft.code && !this.#jobs.has(implementation.id)) this.#setIssue(implementation.id, null);
        return { status: "ready", implementationId: implementation.id, binding: inspection.binding };
      }
      if (this.#jobs.has(implementation.id)) return { status: "unavailable", reason: "not-prepared" };
      // The person sees it in the discussion, also when it was found somewhere else.
      // An agent at work can be in the middle of something, so it counts only when it is still there afterwards.
      if (implementation.status === "started" && inspection.writer !== "active" && !implementation.completion) this.#setIssue(implementation.id, issue);
      return blocked(issue);
    } catch (error) {
      if (error instanceof WorktreeError) return blocked(issueOf(error));
      throw error;
    }
  }

  find(discussionId: string) {
    return this.#host.store.implementations.findByDiscussion(discussionId);
  }

  /** Why a message cannot go to its agent now. */
  refuses(discussionId: string, submissionId: string) {
    const implementation = this.find(discussionId);
    if (!implementation || submissionId === submissionIdOf(implementation)) return false;
    // Merged work is over, and an agent would write into a checkout that may be going away.
    if (implementation.completion) return true;
    return implementation.status !== "started" || blocksPrompt(implementation.issue) || this.#jobs.has(implementation.id);
  }

  /** For the merge and the cleanup, which both need the records of the checkouts. Undefined before there is a checkout. */
  accessTo(implementation: StoredImplementation) {
    const key = keyOf(implementation);
    return this.#worktrees && key && { worktrees: this.#worktrees, key };
  }

  /** Resolves when the last agent has left the checkout, or when that is not going to happen by itself. */
  async free(id: string) {
    await this.recovered(id);
    await this.#releasing.get(id);
  }

  /** What a new session has to know first. */
  introductionFor(discussionId: string) {
    const implementation = this.find(discussionId);
    if (!implementation) return;
    const { scope } = implementation;
    const labels = scope.type === "brief" ? this.#host.store.briefs.findRevision(scope.revisionId)?.artifacts.filter(a => a.kind === "design").map(a => a.label) : undefined;
    return introduce(implementation, labels);
  }

  isBusy(discussionId: string) {
    const implementation = this.find(discussionId);
    return implementation !== undefined && this.#jobs.has(implementation.id);
  }

  /** The only way for an agent to get to the files. Throws when it must not start. */
  async open(discussionId: string, runId: string): Promise<OpenedWorkspace> {
    const { id } = this.find(discussionId)!;
    const refuse = (issue: ImplementationIssue) => {
      this.#host.record("workspace.refused", { implementationId: id, agentRunId: runId, reason: issue.code });
      this.#setIssue(id, issue);
      return new Blocked(issue);
    };
    await this.recovered(id);
    // The last agent of this discussion can be of another provider, and still be ending.
    await this.#releasing.get(id);
    this.#requireOpen();
    if (this.#left.has(id)) throw refuse(processesLeft);
    if (this.find(discussionId)!.completion) throw new Blocked(finished);
    const key = keyOf(this.find(discussionId)!);
    if (!this.#worktrees || !key) throw refuse(this.#storageIssue ?? noStorage);
    let writer: WorktreeWriter;
    try {
      writer = await this.#worktrees.openWriter(key, "prompt");
    } catch (error) {
      this.#requireOpen();
      throw refuse(error instanceof WorktreeError ? issueOf(error) : unexpected);
    }
    this.#host.record("workspace.opened", { implementationId: id, agentRunId: runId });
    let owned: OwnedProcesses | undefined;
    return {
      workspace: { path: writer.binding.path, gitFolders: writer.gitFolders },
      follow: ({ processId }) => {
        if (processId !== undefined) owned = new OwnedProcesses(processId);
      },
      release: (connection) => {
        this.#waitFor(id, this.#release(id, writer, connection, owned));
      },
    };
  }

  /** Nothing new starts, and running setups end. Agents are closed by the core before. */
  close() {
    this.#isClosed = true;
    this.#begun.resolve();
    for (const setup of this.#setups.values()) setup.stop();
  }

  /** After `close`: gives agents a moment to end, so the next start finds free checkouts. What takes longer is settled there. */
  async settle(time: number) {
    const all = Promise.allSettled([...this.#releasing.values(), ...this.#jobs.values()]);
    await Promise.race([all, sleep(time)]);
    try {
      this.#worktrees?.close();
    } catch {
      // One is still taken. The system frees it with this process.
    }
  }

  // Launching

  /** What a launch would answer without starting anything. Undefined when it can go on, once its shared branch is there. */
  refuseLaunch({ type: _, prompt: __, ...request }: LaunchCommand): LaunchResult | undefined {
    const examined = this.#examineLaunch(request);
    return "status" in examined ? examined : undefined;
  }

  #examineLaunch(request: LaunchRequest): LaunchResult | { repository: ProjectRepository; scope: ImplementationScope } {
    const { store, catalog } = this.#host;
    const known = store.implementations.findByLaunch(request.launchId);
    if (known) return JSON.stringify(known.request) === JSON.stringify(request) ? { status: "accepted", discussionId: known.discussionId, duplicate: true } : { status: "rejected", reason: "launch-conflict" };

    const { source, selection } = request;
    const repository = store.review.repositories().find(({ id }) => id === request.repositoryId);
    if (!repository) return { status: "rejected", reason: "unknown-repository" };
    const runner = effectiveRunner(store.launches.preferences(), repository.projectId, "implementation", request.runner);
    if (runner === "local" && !this.#worktrees) return { status: "rejected", reason: "storage-unavailable" };
    if (runner !== "local" && (!this.#host.remote || !store.launches.machines().some(m => m.id === runner && m.enabled))) {
      return { status: "rejected", reason: "runner-unavailable" };
    }
    let scope: ImplementationScope;
    if (source.type === "brief") {
      const revision = store.briefs.findRevision(source.revisionId);
      if (!revision) return { status: "rejected", reason: "unknown-brief" };
      const saved = store.briefs.find(revision.discussionId);
      const plan = saved?.plan;
      if (plan) {
        const feature = store.features.find(revision.discussionId);
        const destination = destinationOf(plan, feature);
        // Another repository has another branch of this name.
        if (feature && destination === feature.ref && feature.repositoryId !== repository.id) return { status: "rejected", reason: "unknown-repository" };
        if (feature?.merge?.status === "merging") return { status: "rejected", reason: "feature-merging" };
        const implementations = store.implementations.snapshot();
        const row = planRows(plan, revision.discussionId, store.briefs.revisions(revision.discussionId), implementations).find(item => isOfOutcome(plan, item.node.id, revision));
        // What was launched cannot change any more. It can still go to another repository, which has its own merge.
        const canStart = row?.run
          ? isFree(plan, feature) && !implementations.some(item => !item.isDropped && item.scope.type === "brief" && item.scope.revisionId === revision.id && item.repositoryId === repository.id)
          : row && (isCurrentApproval(plan, row.node.id, saved.agentVersion, revision) || canStartEarlier(plan, feature, row.node, revision));
        if (!row || !canStart || row.blocked || row.parents.some(parent => !parent?.scope.experiment && parent?.repositoryId !== repository.id) ||
            (!isFree(plan, feature) && (request.baseRef !== destination || request.targetRef !== request.baseRef))) return { status: "rejected", reason: "unknown-brief" };
      }
      const { id, number, title, markdown } = revision;
      const experiment = revision.artifacts.some(ref => ref.kind === "outcome" && ref.briefType === "experiment");
      scope = { type: "brief", revisionId: id, number, title, markdown,
        ...(experiment && { experiment: { question: markdown, revision: 0, requirements: "", started: false, shares: [] } }) };
      if (!this.#belongsTo(revision.discussionId, repository.projectId)) return { status: "rejected", reason: "unknown-repository" };
    } else {
      if (source.discussionId !== null && !store.hasDiscussion(source.discussionId)) return { status: "rejected", reason: "unknown-discussion" };
      if (source.discussionId !== null && !this.#belongsTo(source.discussionId, repository.projectId)) return { status: "rejected", reason: "unknown-repository" };
      scope = { type: "goal", title: source.conflict ? "Resolve conflicts with main" : titleOf(source.goal), markdown: source.goal,
        ...(source.conflict && { conflict: source.conflict }),
        ...(source.experiment && { experiment: { question: source.goal, revision: 0, requirements: "", started: false, shares: [] } }) };
    }
    const problem = findSelectionProblem(catalog(), selection);
    if (problem) return { status: "rejected", reason: problem };
    return { repository, scope };
  }

  #launch({ type: _, prompt, ...request }: LaunchCommand): LaunchResult {
    const { store, record, change } = this.#host;
    const examined = this.#examineLaunch(request);
    if ("status" in examined) return examined;
    const { repository, scope } = examined;
    const runner = effectiveRunner(store.launches.preferences(), repository.projectId, "implementation", request.runner);
    const { source, selection } = request;
    const planningDiscussionId = source.type === "brief" ? store.briefs.findRevision(source.revisionId)!.discussionId : source.discussionId;
    const plan = source.type === "brief" && store.briefs.find(planningDiscussionId!)?.plan;
    if (plan && destinationOf(plan, undefined) !== mainRef && !store.features.find(planningDiscussionId!)) return { status: "rejected", reason: "branch-missing" };
    const id = `${slug(scope.title)}-${randomUUID().slice(0, 8)}`;
    const discussion: Discussion = { id: `discussion-${randomUUID()}`, title: scope.title, isTitleProvisional: false, homeProjectId: repository.projectId, linkedProjectIds: [], closedAt: null, agent: selection };
    change(() => {
      const created = store.createDiscussion(discussion, planningDiscussionId === null ? "first" : "last");
      if (runner !== "local") {
        discussion.runnerId = runner;
        store.launches.bindImplementation(discussion.id, runner, repository.path, request.base);
      }
      store.setDiscussionAgent(discussion.id, selection);
      store.implementations.add({ id, request, discussionId: discussion.id, planningDiscussionId, repositoryId: repository.id, scope, baseRef: request.baseRef, agent: selection, setupCommand: (scope.type === "brief" ? store.findProject(repository.projectId)?.setupCommand ?? request.setupCommand : request.setupCommand) || null, base: request.base, targetRef: request.targetRef ?? null });
      if (prompt) store.clearSubmittedPrompt(prompt);
      const changes: WorkspaceChange[] = [created, this.#changed(id), ...(source.type === "brief" ? this.#host.onBriefStarted(source.revisionId) : [])];
      if (request.autoPermissions !== undefined) {
        store.setProjectPermissions(repository.projectId, request.autoPermissions);
        changes.push({ type: "project.changed", project: store.findProject(repository.projectId)! });
      }
      return changes;
    });
    record("implementation.launched", { implementationId: id, discussionId: discussion.id, backendId: selection.backendId });
    this.#work(id);
    return { status: "accepted", discussionId: discussion.id, duplicate: false };
  }

  #belongsTo(discussionId: string, projectId: string) {
    const { homeProjectId, linkedProjectIds } = this.#host.store.findDiscussion(discussionId)!;
    return homeProjectId === projectId || linkedProjectIds.includes(projectId);
  }

  #decide(id: string, choice: ImplementationChoice): ImplementationResults["implementation.decide"] {
    const implementation = this.#host.store.implementations.find(id);
    if (!implementation) return { status: "rejected", reason: "unknown-implementation" };
    // A check during a follow-up would see the new writer instead of the interrupted one.
    if (implementation.issue?.code === "writer-unconfirmed" && this.#host.runner?.(implementation.discussionId)) return { status: "rejected", reason: "not-applicable" };
    // A window can be behind, and a second click must not repeat what the first one started.
    if (!choicesFor(implementation).includes(choice) || (this.#jobs.has(id) && choice !== "stop-setup")) return { status: "rejected", reason: "not-applicable" };
    switch (choice) {
      case "stop-setup":
        this.#host.store.launches.stopSetup(implementation.discussionId);
        this.#setups.get(id)?.stop();
        break;
      case "retry-setup":
        this.#save(id, { setupState: "waiting", setupExitCode: null, setupOutput: "" },
          () => this.#host.store.launches.retrySetup(implementation.discussionId));
        this.#work(id);
        break;
      case "skip-setup":
        this.#save(id, { setupState: "skipped" });
        this.#work(id);
        break;
      case "skip-tools":
        this.#save(id, { withoutTools: [...new Set([...implementation.withoutTools, ...implementation.issue!.tools!.map(({ key }) => key)])] });
        this.#work(id);
        break;
      case "accept-base":
        this.#save(id, { base: implementation.issue!.base! },
          () => this.#host.store.launches.updateRevision(implementation.discussionId, implementation.issue!.base!));
        this.#work(id);
        break;
      case "end-processes":
        void this.#left.get(id)?.end();
        break;
      default:
        this.#work(id, resolutions[choice]);
    }
    return { status: "accepted" };
  }

  /** In a checkout that is there already, with everything that the agent changed. */
  #setUpAgain(id: string, setupCommand: string): ImplementationResults["implementation.setup"] {
    const { store } = this.#host;
    const implementation = store.implementations.find(id);
    if (!implementation) return { status: "rejected", reason: "unknown-implementation" };
    const { discussionId } = implementation;
    if (!store.launches.implementation(discussionId) || !canSetUp(implementation) || this.#jobs.has(id) || store.findDiscussion(discussionId)?.closedAt) return { status: "rejected", reason: "not-applicable" };
    if (this.#host.isRunning(discussionId)) return { status: "rejected", reason: "run-active" };
    // It is also another try for the tools that were left out.
    this.#save(id, { status: "preparing", issue: null, tools: null, withoutTools: [], setupCommand, setupState: "waiting", setupExitCode: null, setupOutput: "" },
      () => store.launches.retrySetup(discussionId));
    this.#work(id);
    return { status: "accepted" };
  }

  /**
   * Before the setup command and before each run, because the checkout can name another version by now. A tool that is missing then
   * keeps the agent from starting until the person has decided.
   */
  async prepareTools(discussionId: string, host: CommandRunner, session: string) {
    const { id, withoutTools, tools } = this.find(discussionId)!;
    if (!host.prepareTools) return;
    const answer = await host.prepareTools(session, withoutTools);
    this.#requireOpen();
    if ("failed" in answer) {
      this.#host.record("implementation.tools-missing", { implementationId: id, reason: answer.failed[0]!.problem });
      this.#setIssue(id, missingTools(answer.failed));
      throw new ProjectToolsError();
    }
    if (JSON.stringify(answer) !== JSON.stringify(tools)) this.#save(id, { tools: answer });
  }

  /** The agent of this one has started before, and waits only for its tools. */
  async #retryTools(id: string, remote: RunnerPlace) {
    const { discussionId, issue } = this.#find(id);
    if (issue?.code !== toolsMissing) return;
    try {
      await this.prepareTools(discussionId, await this.#host.remote!.resolve(remote), remote.session);
    } catch (error) {
      if (error instanceof Closed || error instanceof ProjectToolsError) return;
      return this.#setIssue(id, { ...issue, message: error instanceof RunnerSetupError ? error.message : "The runner could not be reached. Check its connection and try again." });
    }
    this.#setIssue(id, null);
  }

  /** Goes on from wherever this implementation is. One at a time for each. */
  #work(id: string, resolution?: Resolution) {
    if (this.#jobs.has(id)) return;
    const job = this.#goOn(id, resolution)
      .catch((error: unknown) => {
        if (error instanceof Closed || this.#isClosed) return;
        const issue = error instanceof Blocked ? error.issue : error instanceof WorktreeError ? issueOf(error) : unexpected;
        return this.#insist(id, () => this.#save(id, { ...(this.#find(id).status !== "started" && { status: "blocked" }), issue }));
      })
      .finally(() => this.#jobs.delete(id));
    this.#jobs.set(id, job);
  }

  async #goOn(id: string, resolution: Resolution | undefined) {
    const remote = this.#host.store.launches.implementation(this.#find(id).discussionId);
    if (remote) return this.#prepareRemote(id, remote);
    const { status, setup } = this.#find(id);
    // A new checkout has only what was committed, so the setup belongs to it again. Until then, no agent gets it.
    const needsSetup = resolution === "recreate" && setup.state === "done";
    const hasStarted = status === "started" && !needsSetup;
    if (!hasStarted) this.#save(id, { status: "preparing", issue: null, ...(needsSetup && { setupState: "waiting", setupExitCode: null, setupOutput: "" }) });
    await this.recovered(id);
    const binding = await this.#checkOut(id, resolution, () => needsSetup && this.#save(id, { setupState: "done", setupExitCode: setup.exitCode, setupOutput: setup.output }));
    if (!hasStarted && !(await this.#setUp(id, binding))) return;
    if (!hasStarted || resolution === "recreate") {
      const mockup = approvedMockup(this.#host.store, this.#find(id).scope);
      if (mockup) {
        let exported = mockup.length > 0;
        for (const [index, page] of mockup.entries()) exported &&= await exportMockup(binding.path, page.html, index);
        this.#requireOpen();
        this.#save(id, { mockupExported: exported ? 1 : 0 });
      }
    }
    if (hasStarted) return this.#setIssue(id, null);
    this.#start(id);
  }

  async #prepareRemote(id: string, remote: RunnerPlace & { attempt: string }) {
    const { store, remote: runners } = this.#host;
    const item = this.#find(id);
    const { discussionId, repositoryPath, base, baseRef, setupCommand, setup } = item;
    if (!runners) throw new Blocked({ code: "runner-unavailable", message: "Reconnect the original runner." });
    if (item.status === "started") return this.#retryTools(id, remote);
    if (setup.state !== "running") this.#save(id, { status: "preparing", issue: null });
    if (!item.branch) {
      await this.#checkPrerequisites(item);
      const current = await commitOfBranch(repositoryPath, baseRef);
      if (current !== undefined && current !== base) throw new Blocked(movedBase(baseRef, base, current));
    }
    const { session, attempt } = remote;
    let prepared = setup.state === "running";
    let hasTools = prepared;
    let cursor = 0;
    let output = "";
    while (true) {
      this.#requireOpen();
      try {
        if (!prepared) {
          await runners.prepare(remote, item.agent, { path: repositoryPath, revision: base, implementation: true });
          // The runner only has what the branch has. Nothing has run in the checkout yet.
          const conflict = item.scope.type === "goal" && item.scope.conflict;
          if (conflict && !item.branch && !(await new RemoteSource(item, remote, runners).sendTarget(base, conflict.commit))) {
            throw new Blocked({ code: "remote-setup", message: "The runner did not take the commit of main. Try again." });
          }
          this.#save(id, { branch: "octave/" + session });
          prepared = true;
        }
        const host = await runners.resolve(remote);
        if (!hasTools) {
          await this.prepareTools(discussionId, host, session);
          hasTools = true;
        }
        if (!setupCommand || this.#find(id).setup.state === "done" || setup.state === "skipped") {
          const mockups = approvedMockup(store, item.scope);
          if (mockups) {
            const pages = mockups.map(page => page.html);
            const exported = pages.length > 0 && pages.every((page): page is string => !!page) &&
              await host.handoff?.(session, pages);
            this.#requireOpen();
            this.#save(id, { mockupExported: exported ? 1 : 0 });
          }
          break;
        }
        this.#requireOpen();
        if (this.#find(id).setup.state === "waiting") this.#save(id, { status: "setting-up", setupState: "running" });
        let result = await host.status(attempt, cursor);
        this.#requireOpen();
        const saved = store.launches.implementation(discussionId)!;
        if (!result && saved.confirmed) {
          return this.#save(id, { status: "setup-uncertain", setupState: "uncertain" });
        }
        if (saved.stopping) {
          if (!result || result.state === "running") await host.cancel(attempt);
          result = await host.status(attempt, cursor);
        } else if (!result) {
          result = await host.start({ id: attempt, session, command: setupCommand, setup: true });
        }
        this.#requireOpen();
        if (result) {
          if (!saved.confirmed) store.launches.confirmSetup(discussionId, attempt);
          for (const event of result.events) {
            if (event.sequence !== cursor + 1) throw Error("Incomplete setup output");
            output = (output + event.text).slice(-8000);
            cursor++;
          }
          if (result.state === "completed") {
            this.#save(id, { setupState: "done", setupOutput: output, setupExitCode: 0 });
            continue;
          }
          if (result.state !== "running") {
            const uncertain = result.state === "interrupted";
            return this.#save(id, { status: uncertain ? "setup-uncertain" : "setup-failed",
              setupState: uncertain ? "uncertain" : "failed", setupOutput: output, setupExitCode: result.exitCode ?? null });
          }
          if (result.events.length) this.#save(id, { setupOutput: output });
        }
      } catch (error) {
        this.#requireOpen();
        if (error instanceof Blocked) throw error;
        if (error instanceof ProjectToolsError) return this.#save(id, { status: "blocked" });
        if (error instanceof RunnerSetupError && !store.launches.implementation(discussionId)?.confirmed) {
          throw new Blocked({ code: "remote-setup", message: error.message });
        }
        if (error instanceof RunnerAccountError || error instanceof MissingSource) {
          throw new Blocked({ code: "remote-setup", message: error instanceof RunnerAccountError ?
            "Check the agent subscription in Settings → Runners and retry." : "Check the selected repository and starting commit." });
        }
        await sleep(runners.pollMs ?? 4000);
      }
      await sleep(runners.pollMs ?? 800);
    }
    this.#requireOpen();
    this.#start(id);
  }

  /** Makes the checkout, or finds out whether the one that is there can be used. */
  async #checkOut(id: string, resolution: Resolution | undefined, onUnchanged: () => void): Promise<WorktreeBinding> {
    const worktrees = this.#worktrees;
    if (!worktrees) throw new Blocked(this.#storageIssue ?? noStorage);
    await this.#releasing.get(id);
    if (this.#left.has(id)) throw new Blocked(processesLeft);
    const implementation = this.#find(id);
    const { repositoryPath: location, baseRef, base } = implementation;
    await this.#checkPrerequisites(implementation);
    let key = keyOf(implementation);
    if (!key) {
      const repositoryId = await worktrees.repositoryIdFor(location);
      this.#save(id, { worktreeRepositoryId: repositoryId });
      key = { repositoryId, implementationId: id };
    }

    return this.#prepareLocal(worktrees, key, location, baseRef, base, resolution, onUnchanged);
  }

  async #checkPrerequisites(implementation: StoredImplementation) {
    const { repositoryPath: location, base, id } = implementation;
    const source = implementation.planningDiscussionId;
    const plan = source && this.#host.store.briefs.find(source)?.plan;
    if (plan && implementation.status !== "started") {
      const row = planRows(plan, source!, this.#host.store.briefs.revisions(source!), this.#host.store.implementations.snapshot()).find(r => r.run?.id === id);
      for (const parent of row?.parents ?? []) {
        if (parent?.scope.experiment?.shares.length) continue;
        if (!parent?.completion || !(await isAncestor(location, parent.completion.result, base))) {
          throw new Blocked({ code: "missing-prerequisite", message: "The starting commit does not include every prerequisite." });
        }
      }
    }
  }

  async #prepareLocal(worktrees: Worktrees, key: ImplementationKey, location: string, baseRef: string, base: string,
    resolution: Resolution | undefined, onUnchanged: () => void) {
    const id = key.implementationId;
    let inspection = await this.#recover(worktrees, key, resolution, onUnchanged);
    if (!inspection) {
      // The branch can have moved since it was on screen.
      const current = await commitOfBranch(location, baseRef);
      if (current !== undefined && current !== base) throw new Blocked(movedBase(baseRef, base, current));
      this.#requireOpen();
      await worktrees.prepare({ ...key, location, baseRef });
      inspection = await worktrees.inspect(key);
    }
    this.#requireOpen();
    const issue = problemOf(inspection);
    if (issue) throw new Blocked(issue);
    const { binding } = inspection;
    // It can also move between the check and Git's own look. Nothing has run in the checkout then.
    if (binding.base !== base) throw new Blocked(movedBase(baseRef, base, binding.base));
    this.#save(id, { branch: binding.branch, path: binding.path });
    return binding;
  }

  /** Undefined when nothing was ever recorded for it. */
  async #recover(worktrees: Worktrees, key: ImplementationKey, resolution: Resolution | undefined, onUnchanged: () => void): Promise<WorktreeInspection | undefined> {
    try {
      return await worktrees.recover(key, resolution);
    } catch (error) {
      if (!(error instanceof WorktreeError)) throw error;
      if (error.code === "unknown-implementation") return undefined;
      // It was settled in another way in the meantime.
      if (error.code === "resolution-not-applicable") {
        onUnchanged();
        return worktrees.inspect(key);
      }
      throw error;
    }
  }

  /** False when the person has to decide first. */
  async #setUp(id: string, binding: WorktreeBinding) {
    const { setupCommand, setup } = this.#find(id);
    if (setupCommand === null || setup.state === "none" || setup.state === "done" || setup.state === "skipped") return true;
    if (setup.state !== "waiting") {
      this.#save(id, { status: setup.state === "failed" ? "setup-failed" : "setup-uncertain" });
      return false;
    }
    const writer = await this.#worktrees!.openWriter(keyOf(this.#find(id))!);
    try {
      this.#requireOpen();
      // From here on, only the person can let it run a second time.
      this.#save(id, { status: "setting-up", setupState: "running", setupExitCode: null, setupOutput: "" });
    } catch (error) {
      await this.#free(id, writer);
      throw error;
    }
    const startedAt = Date.now();
    const run = runSetup(setupCommand, binding.path, (output) => {
      if (this.#isClosed) return;
      try {
        this.#save(id, { setupOutput: output });
      } catch {
        // Only for reading along. The end is saved again, and a full disk may not end Octave.
      }
    });
    this.#setups.set(id, run);
    const { exitCode, output, left, owned } = await run.ended;
    this.#setups.delete(id);
    if (left > 0 && owned) this.#keepFor(id, writer, owned);
    else await this.#free(id, writer);
    // Then it counts as uncertain at the next start, because it was cut off.
    this.#requireOpen();
    this.#host.record("implementation.setup-ended", { implementationId: id, reason: exitCode === 0 ? "done" : "failed", durationMs: Date.now() - startedAt });
    if (exitCode === 0) {
      this.#save(id, { setupState: "done", setupExitCode: 0, setupOutput: output });
      if (left > 0) throw new Blocked(processesLeft);
      return true;
    }
    this.#save(id, { status: "setup-failed", setupState: "failed", setupExitCode: exitCode, setupOutput: output });
    return false;
  }

  /** The first message has one ID for ever, so it can only be sent once. */
  #start(id: string) {
    const { store, submit, catalog } = this.#host;
    const implementation = this.#find(id);
    // The setup of a checkout that was made again. The message is not.
    if (store.findRunBySubmission(submissionIdOf(implementation))) return this.#save(id, { status: "started" });
    this.#save(id, { status: "starting" });
    const { discussionId, scope } = implementation;
    // The same agent that the window shows below the discussion.
    const discussion = store.findDiscussion(discussionId)!;
    const selection = resolveAgent({ catalog: catalog(), defaultAgent: store.defaultAgent() }, store.findProject(discussion.homeProjectId)!, discussion);
    if (!selection) return this.#save(id, { status: "agent-refused", issue: { code: "no-agent", message: "" } });
    const result = submit({ discussionId, submissionId: submissionIdOf(implementation), text: firstMessage(scope), selection });
    if (result.status === "accepted") this.#save(id, { status: "started" });
    else this.#save(id, { status: "agent-refused", issue: { code: result.reason, message: "" } });
  }

  // Ending

  /** Whoever wants the checkout next comes after this. */
  #waitFor(id: string, work: Promise<void>) {
    const releasing = work
      .catch((error: unknown) => void (error instanceof Closed || this.#host.record("worktree.failed", { implementationId: id, reason: "unexpected" })))
      .finally(() => this.#releasing.get(id) === releasing && this.#releasing.delete(id));
    this.#releasing.set(id, releasing);
  }

  async #release(id: string, writer: WorktreeWriter, connection: AgentConnection | undefined, owned: OwnedProcesses | undefined) {
    // The tree is still whole here. Later, a server that left the group has lost its parent.
    await owned?.alive();
    await connection?.ended;
    const left = (await owned?.settle(endTime)) ?? 0;
    if (left > 0) return this.#keepFor(id, writer, owned!);
    owned?.stopLooking();
    await this.#free(id, writer);
  }

  /** Saved in the records of the checkouts, which can fail on a full disk. Nobody else gets the checkout before that. */
  async #free(id: string, writer: WorktreeWriter) {
    await this.#insist(id, () => writer.release());
    if (!this.#isClosed) this.#host.record("workspace.released", { implementationId: id });
  }

  /** Tries until it is saved, or until Octave ends. The next start settles the rest. */
  async #insist(id: string, save: () => unknown) {
    for (let isFirst = true; ; isFirst = false) {
      try {
        save();
        return;
      } catch (error) {
        if (error instanceof Closed || this.#isClosed) return;
        if (isFirst) this.#host.record("implementation.save-failed", { implementationId: id });
        await sleep(savePause, undefined, { ref: false });
      }
    }
  }

  /** The agent is gone, but something that it started is not. It could still write, so nobody else may. */
  #keepFor(id: string, writer: WorktreeWriter, owned: OwnedProcesses) {
    this.#left.set(id, owned);
    this.#host.record("implementation.processes-left", { implementationId: id });
    void this.#insist(id, () => this.#left.has(id) && this.#find(id).status === "started" && this.#setIssue(id, processesLeft));
    const look = async () => {
      while (((await owned.alive())?.length ?? 1) > 0) {
        if (this.#isClosed) return;
        await sleep(this.#left.has(id) ? lookPause / 3 : lookPause, undefined, { ref: false });
      }
      owned.stopLooking();
      await this.#free(id, writer);
      this.#left.delete(id);
      if (this.#isClosed) return;
      const { status, issue } = this.#find(id);
      if (issue?.code !== processesLeft.code) return;
      if (status === "started") await this.#insist(id, () => this.#setIssue(id, null));
      // It was waiting for nothing else.
      else this.#work(id);
    };
    look().catch(() => this.#host.record("worktree.failed", { implementationId: id, reason: "unexpected" }));
  }

  // Starting again

  /** Runs that were cut off are settled by the core. This is about everything before the first run. */
  #settleInterrupted() {
    const { store } = this.#host;
    for (const implementation of store.implementations.all()) {
      const { id, status, setup, issue } = implementation;
      if (store.launches.implementation(implementation.discussionId)) continue;
      // Those programs were ours, and the records of the checkouts know whether something is still inside.
      if (issue?.code === processesLeft.code) store.implementations.update(id, { issue: null, ...(status === "blocked" && { status: "interrupted" }) });
      if (setup.state === "running") store.implementations.update(id, { setupState: "uncertain", status: "setup-uncertain" });
      else if (isPreparing(implementation)) store.implementations.update(id, { status: setup.state !== "waiting" && store.findRunBySubmission(submissionIdOf(implementation)) ? "started" : "interrupted" });
    }
  }

  #recoverAll(worktrees: Worktrees) {
    const { store, record } = this.#host;
    const implementations = new Map(store.implementations.all().map((implementation) => [implementation.id, implementation]));
    const slots = new Slots(looksAtOnce, lookPatience);
    for (const key of worktrees.keys()) {
      const id = key.implementationId;
      const implementation = implementations.get(id);
      const attached = implementation && this.#host.runner?.(implementation.discussionId);
      if (attached) {
        // It has the checkout, so there is nothing to find out before it ends.
        this.#waitFor(id, attached.then(() => {
          this.#requireOpen();
          return worktrees.recover(key);
        }).then((inspection) => this.#settleWriter(worktrees, implementation, inspection)));
        continue;
      }
      this.#looks.set(id, slots.run(async () => {
        if (this.#isClosed) return;
        const inspection = await worktrees.recoverOne(key);
        if (implementation && !this.#isClosed) this.#waitFor(id, this.#settleWriter(worktrees, implementation, inspection));
      }).catch(() => record("worktree.failed", { implementationId: id, reason: "unexpected" })));
    }
  }

  /** The agent of an Octave that has just ended needs a moment. Others do not wait for it. */
  async #settleWriter(worktrees: Worktrees, { id, status }: StoredImplementation, inspection: WorktreeInspection) {
    const end = Date.now() + settleTime;
    while (inspection.state === "ready" && inspection.writer === "unconfirmed" && Date.now() < end) {
      await sleep(500, undefined, { ref: false });
      this.#requireOpen();
      inspection = await worktrees.recover({ repositoryId: inspection.binding.repository.id, implementationId: id });
    }
    if (status === "started" && !this.#find(id).completion) this.#setIssue(id, problemOf(inspection) ?? null);
  }

  // Saving

  #find(id: string): StoredImplementation {
    this.#requireOpen();
    return this.#host.store.implementations.find(id)!;
  }

  #requireOpen() {
    if (this.#isClosed) throw new Closed();
  }

  #changed(id: string): WorkspaceChange {
    return { type: "implementation.changed", implementation: toView(this.#host.store.implementations.find(id)!) };
  }

  #save(id: string, changes: Partial<Progress>, alongside?: () => void) {
    this.#requireOpen();
    this.#host.change(() => {
      alongside?.();
      this.#host.store.implementations.update(id, changes);
      return [this.#changed(id)];
    });
    if (changes.status) this.#host.record("implementation.changed", { implementationId: id, reason: changes.status });
  }

  #setIssue(id: string, issue: ImplementationIssue | null) {
    if (this.#isClosed || JSON.stringify(this.#find(id).issue) === JSON.stringify(issue)) return;
    this.#save(id, { issue });
  }
}

/** The person gave it up, and the cleanup deleted what there was. */
export const discardedIssue: ImplementationIssue = { code: "discarded", message: "This work was dropped, and its worktree and branch were deleted after the discussion was closed. Start a new implementation to go on." };
const toolsMissing = "tools-missing";
const noStorage: ImplementationIssue = { code: "storage-unavailable", message: "This Octave has no place for checkouts." };
const finished: ImplementationIssue = { code: "finished", message: "This work was merged. Start a new implementation to go on." };
const unexpected: ImplementationIssue = { code: "unexpected", message: "Something went wrong that Octave does not know. Nothing was sent. Try again." };
const processesLeft: ImplementationIssue = { code: "processes-left", message: "The agent has ended, but a program that it started still runs and could change files. Octave goes on as soon as it is gone." };

const issueOf = ({ code, message }: { code: string; message: string }): ImplementationIssue => (code === discardedIssue.code ? discardedIssue : { code, message });
const blocked = ({ code, message }: ImplementationIssue): ImplementationWorkspace => ({ status: "unavailable", reason: "blocked", code, message });
const submissionIdOf = ({ id }: Pick<StoredImplementation, "id">) => `launch-${id}`;
const keyOf = ({ id, worktreeRepositoryId }: StoredImplementation): ImplementationKey | undefined => (worktreeRepositoryId === null ? undefined : { repositoryId: worktreeRepositoryId, implementationId: id });

/** Undefined when an agent may work there. */
function problemOf({ state, issue, writer, binding, processes }: WorktreeInspection): ImplementationIssue | undefined {
  if (state === "discarded") return discardedIssue;
  if (state === "removed") return { code: "removed", message: `The checkout was cleaned up. Its commits are on ${binding.branch}.` };
  if (state !== "ready") return issue ? issueOf(issue) : unexpected;
  if (writer === "unconfirmed") {
    const code = "writer-unconfirmed";
    if (!processes) return { code, message: "Octave could not check which programs are using this checkout." };
    if (!processes.length) return { code, message: "No programs were found." };
    return { code, processes, message: "These programs may still be using the checkout." };
  }
  return undefined;
}

const toolReasons: Record<ToolProblem["problem"], string> = {
  "no-download": "it could not be downloaded",
  "unknown-version": "this version was not found",
  full: "the disk is full",
  "not-writable": "Octave cannot write to its folder",
  unreadable: "",
  failed: "the installation failed",
};

function missingTools(tools: ToolProblem[]): ImplementationIssue {
  const message = tools.map(({ name, version, problem, detail }) => problem === "unreadable"
    ? `Octave could not read which versions the repository asks for: ${detail}`
    : `${nameOfTool(name)} ${version}: ${toolReasons[problem]}${detail && ` (${detail})`}.`).join("\n");
  return { code: toolsMissing, message, tools };
}

function movedBase(baseRef: string, base: string, current: string): ImplementationIssue {
  return { code: "base-moved", message: `${branchNameOf(baseRef)} was at ${base.slice(0, 7)} when you started this, and is at ${current.slice(0, 7)} now.`, base: current };
}

/** Becomes part of the branch name. */
function slug(title: string) {
  return title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").slice(0, 22).replace(/^-|-$/g, "") || "work";
}

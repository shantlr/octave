import type { SubmitResult } from "./index.ts";
import type { CommandReader } from "./ideas.ts";
import type { ImplementationScope } from "./implementations.ts";
import type { RepositoryChanges, RepositoryProblem, ReviewFile } from "./review.ts";

/** `local`: Octave merges into a branch on this computer when the person says so. `manual`: only the person does, for example with a pull request. */
export const deliveryModes = ["local", "manual"] as const;
export type DeliveryMode = (typeof deliveryModes)[number];

/** What a local merge leaves in the destination. `squash`: one commit with the whole change. `merge`: every commit of the implementation. */
export const mergeMethods = ["squash", "merge"] as const;
export type MergeMethod = (typeof mergeMethods)[number];

/** How finished work leaves its own branch. A repository has none until the person has chosen. */
export interface RepositoryDelivery {
  /** `null` until the person has chosen. */
  mode: DeliveryMode | null;
  /** The full name of a local branch. New implementations start from it and go back to it. */
  targetRef: string | null;
  removesCheckout: boolean;
  /** Only counts for `local`. */
  method: MergeMethod;
}

/** For a new repository, until the person has chosen something else. Those from before there was a choice keep all commits. */
export const defaultDelivery: Readonly<RepositoryDelivery> = { mode: null, targetRef: null, removesCheckout: true, method: "squash" };

/** A squash would lose the link to main, and the conflicts that were just resolved would come back. */
export const mergeMethodFor = (scope: ImplementationScope, delivery: RepositoryDelivery | null) => (scope.type === "goal" && scope.conflict ? "merge" : (delivery ?? defaultDelivery).method);

/** Far above a useful commit message. */
export const maxSquashMessageLength = 20_000;

/** `squash`: the destination got one new commit, and does not have the commits of the implementation. */
export type MergeKind = "fast-forward" | "merge" | "squash";

/**
 * `none`: nobody asked for it. `pending`: asked for, and at work as long as there is no issue.
 * `kept`: the person decided to keep the checkout.
 */
export type CleanupState = "none" | "pending" | "removed" | "kept";

export interface CompletionIssue {
  code: string;
  /** For the person. It can have a path in it. */
  message: string;
}

/** A merge that was started. One that did not happen leaves none behind. */
export interface Completion {
  operationId: string;
  /** `uncertain`: Octave was interrupted, and Git does not say clearly what happened. */
  status: "merging" | "merged" | "uncertain";
  kind: MergeKind;
  targetRef: string;
  /** Where both branches were. */
  source: string;
  target: string;
  /** The commit that the destination got. */
  result: string;
  /** ISO time. */
  mergedAt: string | null;
  issue: CompletionIssue | null;
  cleanup: { state: CleanupState; issue: CompletionIssue | null };
}

/** Why nothing can be merged now. The window has the words for each. */
export const mergeBlocks = [
  "merging",
  "agent-working",
  "checkout-unavailable",
  "checkout-busy",
  "uncommitted",
  "staged-only",
  "hidden-edits",
  "no-commits",
  "manual",
  "target-missing",
  "target-is-implementation",
  "already-contained",
  "unrelated-history",
  "git-unsupported",
  "conflicts",
  "identity-missing",
  "target-ambiguous",
  "target-unavailable",
  "target-busy",
  "target-dirty",
  "large-files",
  "undecided",
] as const;
export type MergeBlock = (typeof mergeBlocks)[number];

/** Resolution applies only to the same branches at the same two commits. */
export interface MergeConflict { ref: string; version: string }

/** What the person sees before a merge. Both commits and the result are fixed by the token. */
export interface MergePreview {
  conflict?: MergeConflict;
  branch: string;
  source: string | null;
  target: { ref: string; commit: string | null; /** Taken from the start, because nobody has chosen one for this older implementation. */ isSuggested: boolean };
  /** Local branches that can be the destination. */
  branches: string[];
  delivery: RepositoryDelivery | null;
  method: MergeMethod;
  /** As many as the list of its commits has, also while there is no result. `null` when Git cannot tell. */
  commits: number | null;
  /** `null` while there is no result. */
  result: {
    kind: MergeKind;
    /** Of the implementation, that the destination does not have. */
    commits: number;
    files: number;
    /** Of the destination, that the implementation does not have. */
    advanced: number;
  } | null;
  blocked: { code: MergeBlock; message: string; files: string[]; count: number } | null;
  /** Only a merge that is possible has one. */
  token: string | null;
  uncommitted: { files: string[]; count: number; version: string; hasMixedEdits: boolean; commitToken: string | null } | null;
  /** The checkout of the implementation, for a person who wants to commit there. */
  checkout: string | null;
}

export type CompletionLook = { status: "open"; preview: MergePreview } | { status: "started"; branch: string; targetRef: string; completion: Completion };

export type CompletionCommand =
  | { type: "delivery.save"; repositoryId: string; delivery: RepositoryDelivery }
  /** The first choice, made beside a review. It keeps everything else of the settings. */
  | { type: "completion.choose-mode"; discussionId: string; mode: DeliveryMode }
  | { type: "completion.choose-target"; discussionId: string; targetRef: string }
  | { type: "completion.snapshot"; discussionId: string }
  | { type: "completion.snapshot-status"; discussionId: string }
  | { type: "completion.look"; discussionId: string }
  /** What the destination would get, or got. */
  | { type: "completion.files"; discussionId: string }
  | { type: "completion.file"; discussionId: string; path: string }
  /** `operationId` is made once for each click that a person means. `token` is that of the preview on screen. */
  | { type: "completion.merge"; discussionId: string; operationId: string; token: string; removesCheckout: boolean; /** Of the one commit that a squash makes, exactly as it was on screen. */ message?: string }
  /**
   * The message for a squash of what the preview with this `token` shows. Takes the one that is saved for these changes. Without one,
   * or with `isRefresh`, an agent writes it now, which takes a while.
   */
  | { type: "completion.message"; discussionId: string; token: string; isRefresh: boolean }
  /** Looks at Git again after an interruption. Never merges. */
  | { type: "completion.check"; discussionId: string }
  /** The person has looked, and the merge did not happen. */
  | { type: "completion.discard"; discussionId: string }
  /** Deletes the checkout with its ignored files. */
  | { type: "completion.clean-up"; discussionId: string }
  | { type: "completion.keep"; discussionId: string }
  /** Makes the checkout again after it was removed, and its branch when that is gone too. */
  | { type: "completion.restore"; discussionId: string }
  | { type: "completion.ask-commit"; discussionId: string; submissionId: string; version: string }
  | { type: "completion.ask-check"; discussionId: string; submissionId: string; version: string }
  | { type: "completion.ask-resolution"; discussionId: string; submissionId: string; version: string };

type Refused<Reason extends string> = { status: "rejected"; reason: Reason };
type Changed<Reason extends string> = { status: "accepted" } | Refused<Reason>;
/** Why no agent could write a message. The person can still write one. */
export type MessageProblem = "no-agent" | "backend-unavailable" | "drafting-unsupported" | "failed";
type NoCompletion = "unknown-implementation" | "not-applicable";

export interface CompletionResults {
  "completion.snapshot": { status: "snapshot"; path: string | null } | Refused<"unavailable" | "busy" | "edited" | "too-large" | "unsupported">;
  "completion.snapshot-status": CompletionResults["completion.snapshot"];
  "delivery.save": Changed<"unknown-repository" | "unknown-branch">;
  "completion.choose-mode": Changed<"unknown-implementation">;
  "completion.choose-target": Changed<NoCompletion | "unknown-branch">;
  "completion.look": { status: "found"; look: CompletionLook } | Refused<"unknown-implementation" | "not-prepared">;
  "completion.files": { status: "loaded"; changes: RepositoryChanges } | Refused<"unknown-repository" | RepositoryProblem>;
  "completion.file": { status: "loaded"; file: ReviewFile } | Refused<"unknown-repository" | "not-changed" | RepositoryProblem>;
  /**
   * `stale`: something is different from what was on screen. `already-started`: another click was first.
   * `not-merged`: The destination was not updated. The worktree may have a new commit. `uncertain`: look at it.
   * `terminal-in-use`: a program in the terminal of the checkout could not be ended, or the person wants to keep it before a cleanup.
   */
  "completion.merge": { status: "merged"; duplicate: boolean } | (Refused<"unknown-implementation" | "stale" | "already-started" | "operation-conflict" | "message-missing" | "not-merged" | "uncertain" | "terminal-in-use"> & { message?: string; conflict?: MergeConflict });
  /** `changes` names what the message is about, so an edit of it is not offered for other changes. Also there when no message could be written. */
  "completion.message":
    | { status: "ready"; message: string; changes: string; commits: number; files: number }
    | { status: "failed"; problem: MessageProblem; changes: string; commits: number; files: number }
    | Refused<NoCompletion | "stale">;
  "completion.check": Changed<NoCompletion>;
  "completion.discard": Changed<NoCompletion>;
  "completion.clean-up": { status: "accepted" } | (Refused<NoCompletion | "terminal-in-use"> & { message?: string });
  "completion.keep": Changed<NoCompletion>;
  "completion.restore": { status: "accepted" } | (Refused<NoCompletion | "failed"> & { message?: string });
  "completion.ask-commit": SubmitResult | Refused<NoCompletion | "stale" | "no-agent">;
  "completion.ask-check": CompletionResults["completion.ask-commit"];
  "completion.ask-resolution": CompletionResults["completion.ask-commit"];
}

export interface CompletionBridge {
  saveDelivery(repositoryId: string, delivery: RepositoryDelivery): Promise<CompletionResults["delivery.save"]>;
  chooseMode(discussionId: string, mode: DeliveryMode): Promise<CompletionResults["completion.choose-mode"]>;
  chooseTarget(discussionId: string, targetRef: string): Promise<CompletionResults["completion.choose-target"]>;
  snapshot(discussionId: string): Promise<CompletionResults["completion.snapshot"]>;
  snapshotStatus(discussionId: string): Promise<CompletionResults["completion.snapshot"]>;
  look(discussionId: string): Promise<CompletionResults["completion.look"]>;
  getFiles(discussionId: string): Promise<CompletionResults["completion.files"]>;
  getFile(discussionId: string, path: string): Promise<CompletionResults["completion.file"]>;
  merge(discussionId: string, operationId: string, token: string, removesCheckout: boolean, message?: string): Promise<CompletionResults["completion.merge"]>;
  getMessage(discussionId: string, token: string, isRefresh: boolean): Promise<CompletionResults["completion.message"]>;
  check(discussionId: string): Promise<CompletionResults["completion.check"]>;
  discard(discussionId: string): Promise<CompletionResults["completion.discard"]>;
  cleanUp(discussionId: string): Promise<CompletionResults["completion.clean-up"]>;
  keep(discussionId: string): Promise<CompletionResults["completion.keep"]>;
  restore(discussionId: string): Promise<CompletionResults["completion.restore"]>;
  askCommit(discussionId: string, submissionId: string, version: string): Promise<CompletionResults["completion.ask-commit"]>;
  askCheck(discussionId: string, submissionId: string, version: string): Promise<CompletionResults["completion.ask-check"]>;
  askResolution(discussionId: string, submissionId: string, version: string): Promise<CompletionResults["completion.ask-resolution"]>;
}

export function isCompletionCommand<Command extends { type: string }>(command: Command): command is Extract<Command, CompletionCommand> {
  return command.type === "delivery.save" || command.type.startsWith("completion.");
}

export const isBranchRef = (value: unknown): value is string => typeof value === "string" && /^refs\/heads\/[^\u0000-\u0020\u007f]{1,240}$/.test(value);

/** Undefined when the command belongs to another part of Octave. */
export function parseCompletionCommand(input: Record<string, unknown>, read: CommandReader): CompletionCommand | undefined {
  const id = (name: string) => read.id(input[name], name);
  const flag = (value: unknown, name: string) => (typeof value === "boolean" ? value : read.refuse(`Invalid ${name}`));
  const ref = (value: unknown) => (isBranchRef(value) ? value : read.refuse("Invalid targetRef"));
  const mode = (value: unknown) => deliveryModes.find((option) => option === value) ?? read.refuse("Invalid mode");
  const method = (value: unknown) => mergeMethods.find((option) => option === value) ?? read.refuse("Invalid method");
  switch (input["type"]) {
    case "delivery.save": {
      read.fields("repositoryId", "delivery");
      const delivery = read.object(input["delivery"], "mode", "targetRef", "removesCheckout", "method");
      return {
        type: "delivery.save",
        repositoryId: id("repositoryId"),
        delivery: { mode: delivery["mode"] === null ? null : mode(delivery["mode"]), targetRef: delivery["targetRef"] === null ? null : ref(delivery["targetRef"]), removesCheckout: flag(delivery["removesCheckout"], "removesCheckout"), method: method(delivery["method"]) },
      };
    }
    case "completion.choose-mode":
      read.fields("discussionId", "mode");
      return { type: "completion.choose-mode", discussionId: id("discussionId"), mode: mode(input["mode"]) };
    case "completion.choose-target":
      read.fields("discussionId", "targetRef");
      return { type: "completion.choose-target", discussionId: id("discussionId"), targetRef: ref(input["targetRef"]) };
    case "completion.snapshot":
    case "completion.snapshot-status":
    case "completion.look":
    case "completion.files":
    case "completion.check":
    case "completion.discard":
    case "completion.clean-up":
    case "completion.keep":
    case "completion.restore":
      read.fields("discussionId");
      return { type: input["type"], discussionId: id("discussionId") };
    case "completion.file":
      read.fields("discussionId", "path");
      return { type: "completion.file", discussionId: id("discussionId"), path: read.text(input["path"], "path") };
    case "completion.message":
      read.fields("discussionId", "token", "isRefresh");
      return { type: "completion.message", discussionId: id("discussionId"), token: id("token"), isRefresh: flag(input["isRefresh"], "isRefresh") };
    case "completion.merge": {
      read.fields("discussionId", "operationId", "token", "removesCheckout", "message");
      const message = input["message"] === undefined ? undefined : read.text(input["message"], "message");
      if (message !== undefined && message.length > maxSquashMessageLength) read.refuse("Message too long");
      return { type: "completion.merge", discussionId: id("discussionId"), operationId: id("operationId"), token: id("token"), removesCheckout: flag(input["removesCheckout"], "removesCheckout"), ...(message !== undefined && { message }) };
    }
    case "completion.ask-check":
    case "completion.ask-resolution":
    case "completion.ask-commit":
      read.fields("discussionId", "submissionId", "version");
      return { type: input["type"], discussionId: id("discussionId"), submissionId: id("submissionId"), version: id("version") };
    default:
      return undefined;
  }
}

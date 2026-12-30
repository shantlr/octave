/** Fixed words, so a code can be logged and a window can choose its own wording. */
export type WorktreeCode =
  // The request
  | "invalid-id"
  | "invalid-base"
  | "base-missing"
  | "base-unborn"
  | "base-not-a-commit"
  | "conflicting-request"
  | "unknown-implementation"
  // The repository and the data root
  | "unsafe-path"
  | "repository-missing"
  | "repository-unreadable"
  | "repository-mismatch"
  | "repository-replaced"
  | "root-moved"
  | "records-newer"
  | "records-unreadable"
  // The branch and the checkout
  | "branch-collision"
  | "branch-in-use"
  | "branch-missing"
  | "commit-missing"
  | "branch-changed"
  | "directory-occupied"
  | "checkout-missing"
  | "checkout-moved"
  | "checkout-replaced"
  | "checkout-unconfirmed"
  | "creation-unfinished"
  | "creation-damaged"
  | "files-uncertain"
  | "index-locked"
  | "cleanup-unfinished"
  | "cleanup-leftover"
  | "removed"
  | "discarded"
  // Use and cleanup
  | "writer-active"
  | "writer-unconfirmed"
  | "resolution-not-applicable"
  | "cleanup-refused"
  // The surroundings
  | "busy"
  | "git-unavailable"
  | "git-failed"
  | "unexpected";

export type CleanupBlockerCode =
  | WorktreeCode
  | "tracked-edits"
  | "untracked-files"
  | "submodule-changes"
  | "submodule-data"
  | "hidden-edits-possible"
  | "private-refs"
  | "unsaved-commits"
  | "git-operation-unfinished"
  | "checkout-locked"
  | "process-inside"
  | "use-unknown"
  // Only after a merge
  | "branch-advanced"
  | "not-integrated";

/** Has no file names, because those can be private too. */
export interface CleanupBlocker {
  code: CleanupBlockerCode;
  message: string;
  count?: number;
}

interface Extras {
  blockers?: CleanupBlocker[];
  gitOutput?: string;
  cause?: unknown;
}

/** `message` says what to do next and can contain paths. Log `code` instead. */
export class WorktreeError extends Error {
  override name = "WorktreeError";
  readonly code: WorktreeCode;
  /** Only for `cleanup-refused`: everything that has to be settled first. */
  readonly blockers: readonly CleanupBlocker[];
  /** What Git printed. It can name files, so show it to the person and never log it. */
  readonly gitOutput: string | undefined;

  constructor(code: WorktreeCode, message: string, { blockers = [], gitOutput, cause }: Extras = {}) {
    super(message, { cause });
    this.code = code;
    this.blockers = blockers;
    this.gitOutput = gitOutput;
  }
}

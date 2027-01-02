import type { BriefRevision } from "./brief.ts";
import type { CompletionIssue } from "./completion.ts";
import type { CommandReader } from "./ideas.ts";
import type { Implementation, LaunchResult } from "./implementations.ts";
import { approvedVersion, mainRef, type Outcome, type Plan } from "./plan.ts";

/** `files`: only for `conflicts`, and at most a hundred of `count`. */
export interface FeatureIssue extends CompletionIssue {
  files?: string[];
  count?: number;
}

/**
 * The branch that the briefs of one discussion share. It exists from the first Handoff on. Until then, the plan only has a name.
 * There is one for each plan, and it stays known after its final merge.
 */
export interface FeatureBranch {
  /** The planning discussion. */
  id: string;
  repositoryId: string;
  /** The full name of the local branch. */
  ref: string;
  /**
   * The final merge into main. `null` until somebody asked for it. `failed`: main did not get the change, and it can be tried again.
   * Conflicts with main count as `failed` as soon as they are found, and go away with the conflicts.
   */
  merge: { status: "merging" | "merged" | "failed"; issue: FeatureIssue | null } | null;
}

/**
 * `drafts`: the briefs that the person saw as not started, so that they agree to exactly these staying behind.
 * `feature.look`: compares the branch with main again. What it finds arrives as an event.
 * `feature.resolve`: starts an implementation that merges main into the branch.
 */
export type FeatureCommand =
  | { type: "feature.merge"; discussionId: string; drafts: string[] }
  | { type: "feature.look"; discussionId: string }
  | { type: "feature.resolve"; discussionId: string; launchId: string };
export type FeatureEvent = { type: "feature.changed"; feature: FeatureBranch };

type LaunchRejection = Extract<LaunchResult, { status: "rejected" }>["reason"];
export type ResolveRejection = LaunchRejection | "unknown-feature" | "no-agent" | "no-conflict" | "unfinished-work";

export interface FeatureResults {
  /** `blocked`: nothing was merged, and `message` says why. `stale`: other briefs are waiting than the ones on screen. */
  "feature.merge": { status: "merged" } | { status: "rejected"; reason: "unknown-feature" } | { status: "rejected"; reason: "stale" | "blocked"; message: string };
  "feature.look": { status: "looked" };
  /** While one is open, the answer is that one. */
  "feature.resolve": { status: "accepted"; discussionId: string } | { status: "rejected"; reason: ResolveRejection };
}

export interface FeatureBridge {
  merge(discussionId: string, drafts: string[]): Promise<FeatureResults["feature.merge"]>;
  look(discussionId: string): Promise<FeatureResults["feature.look"]>;
  resolve(discussionId: string, launchId: string): Promise<FeatureResults["feature.resolve"]>;
}

const commands: readonly string[] = ["feature.merge", "feature.look", "feature.resolve"] satisfies FeatureCommand["type"][];
export const isFeatureCommand = <Command extends { type: string }>(command: Command): command is Extract<Command, FeatureCommand> => commands.includes(command.type);

/** Where the next Handoff of a plan starts and merges. */
export const destinationOf = (plan: Pick<Plan, "branch">, feature: FeatureBranch | undefined) => (feature?.merge?.status === "merged" ? mainRef : `refs/heads/${plan.branch}`);

/** Each Handoff chooses where it starts and merges: nobody planned a branch, and no brief has to find the work of another one there. */
export const isFree = ({ branch, destination, outcomes }: Plan, feature: FeatureBranch | undefined) => !feature && !destination && `refs/heads/${branch}` === mainRef && outcomes.every(({ requires }) => requires.length === 0);

/**
 * An approval that the person edited past can still start, and the newer words then become a brief of their own.
 * An experiment, a shared branch and a brief that took the place of others go on from the latest state.
 */
export function canStartEarlier(plan: Plan, feature: FeatureBranch | undefined, { id, type }: Outcome, approval: BriefRevision) {
  const merged = plan.history?.[id]?.mergedVersion;
  return type !== "experiment" && isFree(plan, feature) && (merged === undefined || (approvedVersion(approval) ?? 0) >= merged);
}

/** The implementation that brings main into the shared branch of this discussion, until it is merged or dropped. */
export const openResolution = (discussionId: string, implementations: readonly Implementation[]) =>
  implementations.findLast(({ planningDiscussionId, scope, isDropped, completion }) => planningDiscussionId === discussionId && scope.type === "goal" && scope.conflict && !isDropped && completion?.status !== "merged");

/** Undefined when the command belongs to another part of Octave. */
export function parseFeatureCommand(input: Record<string, unknown>, read: CommandReader): FeatureCommand | undefined {
  const id = (name: string) => read.id(input[name], name);
  switch (input["type"]) {
    case "feature.merge": {
      read.fields("discussionId", "drafts");
      const { drafts } = input;
      if (!Array.isArray(drafts) || drafts.length > 100) return read.refuse("Invalid drafts");
      return { type: "feature.merge", discussionId: id("discussionId"), drafts: drafts.map((draft) => read.id(draft, "drafts")) };
    }
    case "feature.look":
      read.fields("discussionId");
      return { type: "feature.look", discussionId: id("discussionId") };
    case "feature.resolve":
      read.fields("discussionId", "launchId");
      return { type: "feature.resolve", discussionId: id("discussionId"), launchId: id("launchId") };
    default:
      return undefined;
  }
}

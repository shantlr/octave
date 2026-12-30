import type { CompletionIssue } from "./completion.ts";
import type { CommandReader } from "./ideas.ts";
import { mainRef, type Plan } from "./plan.ts";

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
  /** The final merge into main. `null` until somebody asked for it. `failed`: main did not get the change, and it can be tried again. */
  merge: { status: "merging" | "merged" | "failed"; issue: CompletionIssue | null } | null;
}

/** `drafts`: the briefs that the person saw as not started, so that they agree to exactly these staying behind. */
export type FeatureCommand = { type: "feature.merge"; discussionId: string; drafts: string[] };
export type FeatureEvent = { type: "feature.changed"; feature: FeatureBranch };

export interface FeatureResults {
  /** `blocked`: nothing was merged, and `message` says why. `stale`: other briefs are waiting than the ones on screen. */
  "feature.merge": { status: "merged" } | { status: "rejected"; reason: "unknown-feature" } | { status: "rejected"; reason: "stale" | "blocked"; message: string };
}

export interface FeatureBridge {
  merge(discussionId: string, drafts: string[]): Promise<FeatureResults["feature.merge"]>;
}

export const isFeatureCommand = <Command extends { type: string }>(command: Command): command is Extract<Command, FeatureCommand> => command.type === "feature.merge";

/** Where the next Handoff of a plan starts and merges. */
export const destinationOf = (plan: Pick<Plan, "branch">, feature: FeatureBranch | undefined) => (feature?.merge?.status === "merged" ? mainRef : `refs/heads/${plan.branch}`);

/** Undefined when the command belongs to another part of Octave. */
export function parseFeatureCommand(input: Record<string, unknown>, read: CommandReader): FeatureCommand | undefined {
  if (input["type"] !== "feature.merge") return undefined;
  read.fields("discussionId", "drafts");
  const { drafts } = input;
  if (!Array.isArray(drafts) || drafts.length > 100) return read.refuse("Invalid drafts");
  return { type: "feature.merge", discussionId: read.id(input["discussionId"], "discussionId"), drafts: drafts.map((id) => read.id(id, "drafts")) };
}

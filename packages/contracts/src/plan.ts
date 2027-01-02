import type { BriefRevision } from "./brief.ts";
import type { Implementation } from "./implementations.ts";

export type BriefType = "implementation" | "experiment";

export function experimentProblem(document: string) {
  const sections = document.split(/^##[ \t]+/m).slice(1);
  for (const field of ["Question", "Objective", "Judging criteria"]) {
    const filled = sections.some(section => {
      const [heading, ...lines] = section.split("\n");
      return heading?.trim().toLowerCase() === field.toLowerCase() && lines.some(line => /[\p{L}\p{N}]/u.test(line));
    });
    if (!filled) return `Add a ## ${field} section with its contents before Handoff.`;
  }
  return undefined;
}

export interface Outcome {
  type?: BriefType;
  id: string;
  title: string;
  document: string;
  requires: string[];
  mockups: string[];
}
/** Where a plan without a shared branch starts and merges, and where a shared branch ends up. */
export const mainRef = "refs/heads/main";

export interface Plan {
  /** The planned destination. Other than main, it is a branch that all briefs share. */
  branch: string;
  /** Set when the person saved the branch. Without it, the name is only a suggestion of the agent. `new`: the first Handoff creates it. */
  destination?: { kind: "new" | "existing"; repositoryId: string };
  outcomes: Outcome[];
  /** Maintained by core and never taken from an incoming plan. */
  history?: Record<string, OutcomeRecord>;
  /** The brief in `brief/brief.md`. Also maintained by core. Without one, new words in that file become a brief of their own. */
  current?: string;
}

/** What the core knows about one brief of a plan, across all of its edits. */
export interface OutcomeRecord {
  /** Changes with every edit, so an approval names the text that it is about. */
  version: number;
  before?: string;
  /** An approval from when the discussion had no plan. */
  originalRevision?: string;
  /** The version that `originalRevision` approved, if the brief still was what the person had approved. */
  originalVersion?: number;
  /** Older approvals without a plan that were never launched. */
  earlier?: string[];
  /** The version in which it took the place of other briefs. An approval from before is about less than that. */
  mergedVersion?: number;
  /** Nobody named it, so it has the title of its discussion and keeps it until the Handoff. */
  followsTitle?: true;
  /** Nobody named it, and an earlier brief has the title of the discussion. It goes by its goal. */
  followsGoal?: true;
}

/** The one rule for when work gets a brief of its own. Every place that instructs an agent about it uses these words. */
export const splittingRule = `For an explicit experiment request always use coordinate_briefs, even for one brief. Read first. Save type "experiment" with nonempty Markdown sections ## Question, ## Objective and ## Judging criteria. Use main unless a destination exists. Preserve the existing delivery brief, unrelated edits and links. Add the experiment ID to requires when delivery depends on its findings. Revise the same ID on follow-ups. Only report ready after verifying the saved result. Findings alone never authorize changing delivery or starting work. Other briefs default to implementation. How to split work into briefs: decide it yourself and never ask how to split. One brief is the default. Related changes stay together in it, and so do several simple changes, even when they are independent of each other or could ship separately. Only a substantial feature that is separate from the rest gets a brief of its own, automatically. When the person wants parts of a feature handed off separately, each part gets a brief of its own too, and a part that needs another one requires it. Coding, testing and review steps stay in the brief of their feature. When the person wants everything together or in one go, put it into one brief in the same reply. Never answer that with a shared branch and several Handoffs. Briefs that were not launched can be merged into one at any time, also when they are approved.`;

/** The one rule for the branch of a plan, for every place that instructs an agent about it. */
export const branchRule = `How to set the branch of a plan: when several briefs build one feature together, above all when one requires another, suggest a short shared branch name for it yourself, such as feature/message-editor, and name it in your reply. The person can edit or replace it in the Brief pane before the first Handoff. Nothing is created in Git until then. Use main for a single brief and for briefs that have nothing to do with each other. A shared branch is never the answer to a wish for everything together or in one go: that is one brief on main. When the person names a branch, use that one.`;

/** The rules of Git for the name of a local branch, without the ones that only matter for other refs. */
export function isBranchName(name: unknown): name is string {
  return typeof name === "string" && name.length <= 200 && name !== "HEAD" && !name.startsWith("-") && !/[\u0000-\u0020\u007f~^:?*[\\]|\.\.|@\{/.test(name)
    && name.split("/").every(part => part !== "" && !part.startsWith(".") && !part.endsWith(".") && !part.endsWith(".lock"));
}

/** Git cannot keep `feature` beside `feature/editor`, and most computers here do not tell upper and lower case apart. */
export function findTakenBranch(name: string, existing: readonly string[]) {
  const wanted = name.toLowerCase();
  return existing.find(other => {
    const taken = other.toLowerCase();
    return taken === wanted || taken.startsWith(wanted + "/") || wanted.startsWith(taken + "/");
  });
}

/** A brief from before there were plans could have five sections as long as a message. */
const maxDocumentLength = 600_000;

/** Validate the whole replacement before publishing any edge. */
export function parsePlan(value: unknown): Plan {
  const { branch, outcomes, destination } = value as Plan;
  if (destination !== undefined && (!["new", "existing"].includes(destination?.kind) || typeof destination.repositoryId !== "string" || !destination.repositoryId || destination.repositoryId.length > 200)) throw Error("Invalid destination");
  if (!isBranchName(branch) || !Array.isArray(outcomes) || !outcomes.length || outcomes.length > 100) throw Error("Invalid branch or outcomes");
  const ids = new Set<string>();
  const list = (items: string[]) => Array.isArray(items) && items.every(id => typeof id === "string" && id.length <= 256) && new Set(items).size === items.length;
  const nodes = outcomes.map(({ type, id, title, document, requires, mockups }) => {
    if (typeof id !== "string" || !/^[\w-]{1,80}$/.test(id)) throw Error("Every brief needs an ID of up to 80 letters, digits, dashes or underscores");
    if (ids.has(id)) throw Error(`Two briefs have the ID "${id}"`);
    if (typeof title !== "string" || !title.trim() || title.length > 180) throw Error(`Brief "${id}" needs a title of up to 180 characters`);
    if (typeof document !== "string" || document.length > maxDocumentLength) throw Error(`Brief "${id}" needs a document of up to ${maxDocumentLength} characters`);
    if (!list(requires) || !list(mockups)) throw Error(`Brief "${id}" needs lists of different IDs for requires and mockups`);
    ids.add(id);
    if (type !== undefined && type !== "implementation" && type !== "experiment") throw Error("Invalid brief type");
    return { id, title, document, requires, mockups, ...(type === "experiment" && { type }) };
  });
  for (const { id, requires } of nodes) {
    const missing = requires.find(parent => !ids.has(parent));
    if (missing !== undefined) throw Error(`Brief "${id}" requires "${missing}", which is not in the plan`);
  }
  const ordered: Outcome[] = [];
  const visited = new Set<string>();
  while (ids.size) {
    const next = nodes.find(node => ids.has(node.id) && node.requires.every(id => visited.has(id)));
    if (!next) throw Error(`The prerequisites form a cycle: ${[...ids].join(", ")}`);
    ordered.push(next);
    visited.add(next.id);
    ids.delete(next.id);
  }
  return { branch, ...(destination && { destination: { kind: destination.kind, repositoryId: destination.repositoryId } }), outcomes: ordered };
}

export function outcomeId(revision: BriefRevision) {
  return revision.artifacts.find(ref => ref.kind === "outcome")?.id;
}

/** Also an approval from before there was a plan. */
export function isOfOutcome({ history }: Pick<Plan, "history">, id: string, revision: BriefRevision) {
  const record = history?.[id];
  return outcomeId(revision) === id || record?.originalRevision === revision.id || record?.earlier?.includes(revision.id) === true;
}

/** The version that an approval is about. Undefined for one from before there was a plan. */
export function approvedVersion({ artifacts }: BriefRevision) {
  const version = /^version-(\d+)$/.exec(artifacts.find(({ kind }) => kind === "outcome")?.revision ?? "")?.[1];
  return version === undefined ? undefined : Number(version);
}

/** Whether this approval is about the brief as it is now. An approved text never changes, so an edited brief needs another one. */
export function isCurrentApproval({ history }: Pick<Plan, "history">, id: string, agentVersion: number, revision: BriefRevision) {
  const record = history?.[id];
  const reference = revision.artifacts.find(({ kind }) => kind === "outcome");
  if (reference) return reference.id === id && reference.revision === `version-${record?.version ?? agentVersion}`;
  return record?.originalRevision === revision.id && record.originalVersion === record.version;
}

/** Done for good: a merged implementation, or an experiment whose findings reached the discussion. A failed merge or submission is neither. */
export const isDone = ({ scope, completion }: Pick<Implementation, "scope" | "completion">) => (scope.experiment ? scope.experiment.shares.length > 0 : completion?.status === "merged");

/** One brief can go to several repositories. Finished work counts, whatever else is still under way. */
export const workOf = (runs: readonly Implementation[]) => runs.findLast(isDone) ?? runs.at(-1);

export function planRows(plan: Plan, discussionId: string, revisions: BriefRevision[], implementations: Implementation[]) {
  const runs = plan.outcomes.map(node => {
    const own = revisions.filter(r => r.discussionId === discussionId && isOfOutcome(plan, node.id, r));
    const run = workOf(implementations.filter(i => !i.isDropped && i.scope.type === "brief" && own.some(r => i.scope.type === "brief" && i.scope.revisionId === r.id)));
    return { node, run };
  });
  return runs.map(({ node, run }) => {
    const parents = node.requires.map(id => runs.find(row => row.node.id === id)?.run);
    // A shared branch keeps its commits when it goes into main, so later work can start there too.
    const waitingFor = node.requires.filter((_, index) => {
      const experiment = parents[index]?.scope.experiment;
      if (experiment) return !experiment.shares.length;
      const merge = parents[index]?.completion;
      return merge?.status !== "merged" || ![mainRef, "refs/heads/" + plan.branch].includes(merge.targetRef);
    });
    const blocked = waitingFor.length > 0;
    const status = run?.completion?.status ?? (run ? run.status : blocked ? "Waiting" : "Draft");
    return { node, run, blocked, waitingFor, status, parents };
  });
}

/** How far the briefs of a plan are. The shared branch can go into main while some have not started, but not while one is under way. */
export function planProgress(rows: ReturnType<typeof planRows>) {
  const merged = rows.filter(({ run }) => run?.completion?.status === "merged");
  const drafts = rows.filter(({ run }) => !run);
  const underway = rows.filter((row) => !row.run?.scope.experiment && !merged.includes(row) && !drafts.includes(row));
  return { merged, drafts, underway, canMerge: merged.length > 0 && underway.length === 0 };
}

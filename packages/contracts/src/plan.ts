import type { BriefRevision } from "./brief.ts";
import type { Implementation } from "./implementations.ts";

export interface Outcome {
  id: string;
  title: string;
  document: string;
  requires: string[];
  mockups: string[];
}
export interface Plan {
  branch: string;
  outcomes: Outcome[];
  /** Maintained by core and never taken from an incoming plan. */
  history?: Record<string, { version: number; before?: string; originalRevision?: string }>;
}

/** The one rule for when work gets a brief of its own. Every place that instructs an agent about it uses these words. */
export const splittingRule = `How to split work into briefs: decide it yourself and never ask how to split. One brief is the default. Related changes stay together in it, and so do several simple changes, even when they are independent of each other or could ship separately. Only a substantial feature that is separate from the rest gets a brief of its own, automatically. Coding, testing and review steps stay in the brief of their feature. When the person wants everything together or in one go, put it into one brief in the same reply. Never answer that with a shared branch and several Handoffs. Briefs that were not launched can be merged into one at any time, also when they are approved.`;

/** Validate the whole replacement before publishing any edge. */
export function parsePlan(value: unknown): Plan {
  const { branch, outcomes } = value as Plan;
  if (typeof branch !== "string" || !/^[\w/-]{1,120}$/.test(branch) || !Array.isArray(outcomes) || !outcomes.length || outcomes.length > 100) throw Error("Invalid branch or outcomes");
  const ids = new Set<string>();
  const list = (items: string[]) => Array.isArray(items) && items.every(id => typeof id === "string" && id.length <= 256) && new Set(items).size === items.length;
  const nodes = outcomes.map(({ id, title, document, requires, mockups }) => {
    if (typeof id !== "string" || !/^[\w-]{1,80}$/.test(id)) throw Error("Every brief needs an ID of up to 80 letters, digits, dashes or underscores");
    if (ids.has(id)) throw Error(`Two briefs have the ID "${id}"`);
    if (typeof title !== "string" || !title.trim() || title.length > 180) throw Error(`Brief "${id}" needs a title of up to 180 characters`);
    if (typeof document !== "string" || document.length > 60000) throw Error(`Brief "${id}" needs a document of up to 60000 characters`);
    if (!list(requires) || !list(mockups)) throw Error(`Brief "${id}" needs lists of different IDs for requires and mockups`);
    ids.add(id);
    return { id, title, document, requires, mockups };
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
  return { branch, outcomes: ordered };
}

export function outcomeId(revision: BriefRevision) {
  return revision.artifacts.find(ref => ref.kind === "outcome")?.id;
}

export function planRows(plan: Plan, discussionId: string, revisions: BriefRevision[], implementations: Implementation[]) {
  const runs = plan.outcomes.map(node => {
    const own = revisions.filter(r => r.discussionId === discussionId && (outcomeId(r) === node.id || plan.history?.[node.id]?.originalRevision === r.id));
    const run = implementations.findLast(i => !i.isDropped && i.scope.type === "brief" && own.some(r => i.scope.type === "brief" && i.scope.revisionId === r.id));
    return { node, run };
  });
  return runs.map(({ node, run }) => {
    const parents = node.requires.map(id => runs.find(row => row.node.id === id)?.run);
    const blocked = parents.some(parent => parent?.completion?.status !== "merged" || parent.completion.targetRef !== "refs/heads/" + plan.branch);
    const status = run?.completion?.status ?? (run ? run.status : blocked ? "Waiting" : "Draft");
    return { node, run, blocked, status, parents };
  });
}

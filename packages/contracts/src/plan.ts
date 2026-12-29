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

/** Validate the whole replacement before publishing any edge. */
export function parsePlan(value: unknown): Plan {
  const { branch, outcomes } = value as Plan;
  if (typeof branch !== "string" || !/^[\w/-]{1,120}$/.test(branch) || !Array.isArray(outcomes) || !outcomes.length || outcomes.length > 100) throw Error("Invalid branch or outcomes");
  const ids = new Set<string>();
  const list = (items: string[]) => Array.isArray(items) && items.every(id => typeof id === "string" && id.length <= 256) && new Set(items).size === items.length;
  const nodes = outcomes.map(({ id, title, document, requires, mockups }) => {
    if (typeof id !== "string" || !/^[\w-]{1,80}$/.test(id) || ids.has(id) || typeof title !== "string" || !title.trim() || title.length > 180 || typeof document !== "string" || document.length > 60000 || !list(requires) || !list(mockups)) throw Error("Invalid or duplicate brief");
    ids.add(id);
    return { id, title, document, requires, mockups };
  });
  const ordered: Outcome[] = [];
  const visited = new Set<string>();
  while (ids.size) {
    const next = nodes.find(node => ids.has(node.id) && node.requires.every(id => visited.has(id)));
    if (!next) throw Error("Cycle or missing prerequisite");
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

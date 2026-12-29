import { documentText, emptyBrief, outcomeId, parsePlan, planRows, readDocument, type Plan } from "@octave/contracts";
import type { AgentTool } from "../agent.ts";
import type { Store } from "../store.ts";

export function planningContext(store: Store, id: string) {
  const saved = store.briefs.find(id);
  const runs = store.implementations.snapshot();
  const revisions = store.briefs.snapshot().revisions.filter(r => r.discussionId === id);
  const history = revisions.map(r => ({
    outcome: outcomeId(r) ?? saved?.plan?.outcomes.find(node => saved.plan?.history?.[node.id]?.originalRevision === r.id)?.id ?? "ready-" + r.number, title: r.title, revision: r.number,
    implementations: runs.filter(i => i.scope.type === "brief" && i.scope.revisionId === r.id).map(i => ({
      status: i.isDropped ? "dropped" : i.completion?.status ?? i.status, target: i.targetRef, agent: i.agent.backendId,
    })),
  }));
  const designs = store.designs.snapshot();
  const mockups = designs.revisions.filter(d => d.discussionId === id).map(d => ({
    id: d.directionId, title: d.title, approved: designs.approvals.some(a => a.revisionId === d.id && !a.ended),
  }));
  return JSON.stringify({
    version: saved?.agentVersion ?? 0,
    plan: saved?.plan ? { branch: saved.plan.branch, outcomes: saved.plan.outcomes } : null,
    original: saved?.plan ? undefined : documentText(saved ?? emptyBrief),
    history, mockups,
  });
}

/** The client supplies draft contents. Only core can associate them with launched work. */
export function preparePlan(store: Store, id: string, plan: Plan) {
  const saved = store.briefs.find(id) ?? emptyBrief;
  const old = saved.plan;
  const directions = new Set(store.designs.snapshot().directions.filter(d => d.discussionId === id).map(d => d.id));
  if (plan.outcomes.some(node => node.mockups.some(link => !directions.has(link)))) return false;
  if (plan.outcomes.some(node => !readDocument(emptyBrief, node.document))) return false;
  const revisions = store.briefs.snapshot().revisions.filter(r => r.discussionId === id);
  const runs = store.implementations.snapshot().filter(i => i.planningDiscussionId === id && !i.isDropped);
  const history: NonNullable<Plan["history"]> = Object.create(null);
  for (const node of plan.outcomes) {
    const previous = old?.outcomes.find(item => item.id === node.id);
    const record = old?.history?.[node.id];
    const unchanged = old?.branch === plan.branch && JSON.stringify(previous) === JSON.stringify(node);
    history[node.id] = {
      ...record,
      version: unchanged ? record?.version ?? saved.agentVersion : saved.agentVersion + 1,
      ...(previous && previous.document !== node.document && { before: previous.document }),
    };
  }
  if (old && planRows(old, id, revisions, runs).some(({ node, run }) =>
    !history[node.id] || (run && history[node.id]!.version === saved.agentVersion + 1))) return false;

  // A discussion may already have work in progress when a second feature emerges.
  for (const revision of revisions) {
    if (outcomeId(revision)) continue;
    const run = runs.find(i => i.scope.type === "brief" && i.scope.revisionId === revision.id);
    if (!run || Object.values(history).some(item => item.originalRevision === revision.id)) continue;
    const node = plan.outcomes.find(item => item.id === "ready-" + revision.number)
      ?? plan.outcomes.find(item => item.document === documentText(saved) && item.document.trim());
    if (!node || node.requires.length || history[node.id]!.originalRevision || run.targetRef !== "refs/heads/" + plan.branch) return false;
    history[node.id]!.originalRevision = revision.id;
  }
  plan.history = history;
  return true;
}

export function planningTool(store: Store, id: string, save: (plan: Plan, version: number) => boolean, available: () => boolean): AgentTool {
  return {
    name: "coordinate_briefs", title: "Coordinate briefs",
    description: "Read with no arguments. A null plan means you can create one now. An empty original means no draft exists yet. Create the first draft yourself in brief/brief.md, or submit version and plan here to create it. Automatically split independently deliverable features without asking. Keep coding, testing and review steps together in each document. Replace the whole plan with stable IDs and current version. Include the original brief too. For a previously launched brief use its exact outcome ID from history and keep the original destination. Update dependencies and affected drafts whenever they change. Use brief.md headings for each document. Link Studio direction IDs under mockups. Preserve user links. Leave launched outcomes unchanged. Use main unless a shared feature branch was chosen. Never starts work.",
    inputSchema: { type: "object", properties: { version: { type: "integer" }, plan: { type: "object", properties: { branch: { type: "string" }, outcomes: { type: "array", items: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, document: { type: "string" }, requires: { type: "array", items: { type: "string" } }, mockups: { type: "array", items: { type: "string" } } }, required: ["id","title","document","requires","mockups"], additionalProperties: false } } }, required: ["branch","outcomes"], additionalProperties: false } }, additionalProperties: false },
    onOffered() {},
    call(input) {
      try {
        if (!available()) throw Error("Turn ended");
        const { plan, version } = input as { plan?: unknown; version: number };
        if (plan && !save(parsePlan(plan), version)) throw Error("Stale version or invalid change. Read again and preserve launched outcomes.");
        return { text: planningContext(store, id), isError: false };
      } catch (error) {
        return { text: String(error), isError: true };
      }
    },
  };
}

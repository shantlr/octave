import type { DiscussionDesigns } from "./designs.ts";

/** Parent paths describe lineage. A manual screen assignment takes precedence over lineage. */
export function designFlows(snapshot: DiscussionDesigns, discussionId: string) {
  const revisions = snapshot.revisions.filter(r => r.discussionId === discussionId);
  const byId = new Map(revisions.map(r => [r.id, r]));
  const active = snapshot.approvals.filter(a => a.discussionId === discussionId && !a.ended);
  const approvedIds = new Set(active.map(a => a.revisionId));
  const groups = Map.groupBy(revisions, revision => {
    let root = revision;
    while (!root.screen && root.parentId && byId.has(root.parentId)) root = byId.get(root.parentId)!;
    return root.screen ?? root.directionId;
  });
  const screens = Array.from(groups, ([id, options]) => {
    const root = options.find(r => r.directionId === id) ?? options[0]!;
    const approved = options.find(r => approvedIds.has(r.id));
    const latest = options.findLast(r => r.directionId === root.directionId)!;
    const current = options.find(r => r.id === root.trial) ?? approved ?? latest;
    const suggested = options.findLast(r => r.directionId === id && r.flows)?.flows ?? options.find(r => r.flows)?.flows;
    const steps = root.membership ? [...new Map([...root.membership, ...(suggested ?? [])].map(step => [step.name, step])).values()] : suggested;
    return { id, options, root, approved, current, steps: steps ?? [{ name: "Flow", order: screensIndex(root.directionId), action: "", change: "" }] };
  });

  function screensIndex(id: string) {
    return snapshot.directions.find(d => d.id === id)?.position ?? 0;
  }

  const entries = screens.flatMap(screen => screen.steps.map(step => ({
    ...screen, ...step, rank: Object.hasOwn(screen.root.orders ?? {}, step.name) ? screen.root.orders![step.name]! : step.order,
  })));
  const flows = Array.from(Map.groupBy(entries, entry => entry.name), ([name, steps]) => ({
    name, steps: steps.sort((a,b) => a.rank - b.rank),
  }));
  const approved = [...new Set(flows.flatMap(flow => flow.steps.flatMap(step => step.approved ? [step.approved] : [])))];
  return { flows, screens, approvedIds, approved, active };
}

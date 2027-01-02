import type { DesignRevision, DiscussionDesigns } from "./designs.ts";

/** Parent paths describe lineage. A manual screen assignment takes precedence over lineage. */
export function designFlows(snapshot: DiscussionDesigns, discussionId: string) {
  const revisions = snapshot.revisions.filter(r => r.discussionId === discussionId);
  const byId = new Map(revisions.map(r => [r.id, r]));
  const active = snapshot.approvals.filter(a => a.discussionId === discussionId && !a.ended);
  const approvedIds = new Set(active.map(a => a.revisionId));
  /** What the person approved stays a design, whatever an agent writes about it later. */
  const isContext = ({ id, about }: DesignRevision) => about?.role === "context" && !approvedIds.has(id);
  const groups = Map.groupBy(revisions, revision => {
    let root = revision;
    while (!root.screen && root.parentId && byId.has(root.parentId)) root = byId.get(root.parentId)!;
    return root.screen ?? root.directionId;
  });
  const screens = Array.from(groups, ([id, options]) => {
    const root = options.find(r => r.directionId === id) ?? options[0]!;
    const approved = options.find(r => approvedIds.has(r.id));
    const newest = [...Map.groupBy(options, r => r.directionId).values()].flatMap(own => own.findLast(r => !r.isSetAside) ?? []);
    /** One proposal is enough to make the screen a design. Pages without a change are then only its history. */
    const isContextScreen = !approved && (newest.length ? newest : options.slice(-1)).every(isContext);
    const shown = isContextScreen ? options : options.filter(r => !isContext(r));
    const latest = shown.findLast(r => r.directionId === root.directionId) ?? shown.at(-1)!;
    const current = shown.find(r => r.id === root.trial) ?? approved ?? latest;
    const suggested = options.findLast(r => r.directionId === id && r.flows)?.flows ?? options.find(r => r.flows)?.flows;
    const steps = root.membership ? [...new Map([...root.membership, ...(suggested ?? [])].map(step => [step.name, step])).values()] : suggested;
    return { id, options, root, approved, current, isContext: isContextScreen, steps: steps ?? [{ name: "Flow", order: screensIndex(root.directionId), action: "", change: "" }] };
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
  /** The screens that someone reviews and approves. Only these have anything to do with Handoff. */
  const proposals = screens.filter(screen => !screen.isContext);
  return { flows, screens, proposals, isContext, approvedIds, approved, active };
}

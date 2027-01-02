import type { WorkspaceData } from "../workspace-state.ts";
import { briefOf, designReference, emptyBrief, isCurrentApproval, isOfOutcome, planRows, renderBrief, withDesign, type Brief, type Discussion } from "@octave/contracts";
import { designsOf } from "../studio/studio-state.ts";
import { briefWorkOf } from "./brief-state.ts";
import { isUnchanged } from "./unchanged.ts";

type Source = Pick<WorkspaceData, "designs" | "briefs" | "briefWork" | "projects" | "decisions" | "implementations">;

/** The brief that somebody writes in without choosing one: that of the agent, or else the first that can still change. */
function openBriefOf({ plan }: Brief, discussionId: string, { briefWork, implementations }: Source) {
  const open = plan ? planRows(plan, discussionId, briefWork.revisions, implementations).filter(({ run }) => !run).map(({ node }) => node.id) : [];
  return open.find((id) => id === plan?.current) ?? open[0];
}

/** One brief as an approval would freeze it now, with the approved designs that it links. Without an ID, the one to go on with, or none yet. */
export function currentHandoff(workspace: Source, discussion: Discussion, briefId?: string) {
  const designs = designsOf(workspace.designs, discussion.id);
  const saved = workspace.briefs[discussion.id] ?? emptyBrief;
  const { plan } = saved;
  const id = briefId ?? openBriefOf(saved, discussion.id, workspace);
  const node = plan?.outcomes.find((outcome) => outcome.id === id);
  // Until there is a brief, every approved design that no other one has would join it.
  const taken = new Set(plan?.outcomes.flatMap(({ mockups }) => mockups));
  const approved = designs.approved.filter(({ directionId }) => (node ? node.mockups.includes(directionId) : !taken.has(directionId)));
  const flat = plan ? briefOf(saved, id) : saved;
  const artifacts = withDesign(flat, null).filter((reference) => reference.kind !== "studio-flow");
  for (const page of approved) artifacts.push(designReference(page, designs.label(page)));
  if (approved.length && designs.proposals.length > 1) {
    for (const [index, flow] of designs.flows.entries()) {
      if (!flow.steps.some((step) => step.approved && approved.includes(step.approved))) continue;
      const proposed = flow.steps.filter(step => !step.isContext);
      const steps = proposed.map((step, i) => {
        const { approved: page, root, change } = step;
        // The next one in Handoff is only where the action leads when no context screen lies between them.
        const action = flow.steps[flow.steps.indexOf(step) + 1] === proposed[i + 1] ? step.action : "";
        const name = page ? `${designs.label(page)} · ${page.title}` : `Missing · ${root.title} (not approved)`;
        return i === proposed.length - 1 || !action ? name : `${name} — ${action} · ${change}`;
      });
      artifacts.push({ id: `flow-${index}`, kind: "studio-flow", label: [flow.name, ...steps].join(" → ").replace(/\s+/g, " ").trim(), revision: null });
    }
  }
  const brief = { ...flat, artifacts };
  const work = briefWorkOf(workspace.briefWork, discussion.id);
  const markdown = renderBrief({ discussion, projects: workspace.projects, decisions: workspace.decisions, brief });
  const own = plan ? work.revisions.filter((revision) => id !== undefined && isOfOutcome(plan, id, revision)) : work.revisions;
  const lastRevision = own.at(-1);
  const isApproved = lastRevision !== undefined && isUnchanged(lastRevision, markdown, approved) && (!plan || isCurrentApproval(plan, id!, saved.agentVersion, lastRevision));
  return { ...work, updates: work.updates.filter((update) => update.briefId === id), designs, approved, saved, briefId: id, brief, markdown, lastRevision, isApproved };
}

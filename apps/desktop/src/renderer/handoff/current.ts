import type { WorkspaceData } from "../workspace-state.ts";
import { designReference, emptyBrief, renderBrief, withDesign, type Discussion } from "@octave/contracts";
import { designsOf } from "../studio/studio-state.ts";
import { briefWorkOf } from "./brief-state.ts";
import { isUnchanged } from "./unchanged.ts";

/** The brief as an approval would freeze it now, with the design that is approved. */
export function currentHandoff(workspace: Pick<WorkspaceData, "designs" | "briefs" | "briefWork" | "projects" | "decisions">, discussion: Discussion) {
  const designs = designsOf(workspace.designs, discussion.id);
  const { approved } = designs;
  const saved = workspace.briefs[discussion.id] ?? emptyBrief;
  const artifacts = withDesign(saved, null).filter(a => a.kind !== "studio-flow");
  for (const page of approved) artifacts.push(designReference(page, designs.label(page)));
  if (approved.length && designs.proposals.length > 1) {
    for (const [index, flow] of designs.flows.entries()) {
      if (!flow.steps.some(step => step.approved)) continue;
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
  const brief = { ...saved, artifacts };
  const work = briefWorkOf(workspace.briefWork, discussion.id);
  const markdown = renderBrief({ discussion, projects: workspace.projects, decisions: workspace.decisions, brief });
  const lastRevision = work.revisions.at(-1);
  return { ...work, designs, approved, brief, markdown, lastRevision, isApproved: lastRevision !== undefined && isUnchanged(lastRevision, markdown, approved) };
}

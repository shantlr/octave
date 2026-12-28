import type { WorkspaceData } from "../workspace-state.ts";
import { designReference, emptyBrief, renderBrief, withDesign, type Discussion } from "@octave/contracts";
import { designsOf } from "../studio/studio-state.ts";
import { briefWorkOf } from "./brief-state.ts";

/** The brief as an approval would freeze it now, with the design that is approved. */
export function currentHandoff(workspace: Pick<WorkspaceData, "designs" | "briefs" | "briefWork" | "projects" | "decisions">, discussion: Discussion) {
  const designs = designsOf(workspace.designs, discussion.id);
  const approved = designs.find(designs.approvedId);
  const saved = workspace.briefs[discussion.id] ?? emptyBrief;
  const brief = { ...saved, artifacts: withDesign(saved, approved ? designReference(approved, designs.label(approved)) : null) };
  const work = briefWorkOf(workspace.briefWork, discussion.id);
  const markdown = renderBrief({ discussion, projects: workspace.projects, decisions: workspace.decisions, brief });
  const lastRevision = work.revisions.at(-1);
  return { ...work, designs, approved, brief, markdown, lastRevision, isApproved: lastRevision?.markdown === markdown };
}

import { useWorkspaceStore } from "../workspace.ts";
import { Icon } from "../controls.tsx";
import type { BriefControl } from "./use-brief.ts";
import "./brief.css";

/** Says after a reply that its agent changed the brief, and leads to exactly that change. */
export function BriefNotice({ discussionId, runId, control }: { discussionId: string; runId: string | null; control: BriefControl }) {
  const briefWork = useWorkspaceStore(state => state.workspace!.briefWork);
  const plan = useWorkspaceStore(state => state.workspace!.briefs[discussionId]?.plan);
  const updates = runId === null ? [] : briefWork.updates.filter((update) => update.runId === runId && update.discussionId === discussionId);
  return updates.map(({ id, briefId, isFirst }) => {
    // One reply can write several briefs.
    const title = updates.length > 1 && plan?.outcomes.find((outcome) => outcome.id === briefId)?.title;
    return (
      <button key={id} type="button" className="quiet brief-notice" onClick={() => control.openBrief({ discussionId, briefId }, isFirst ? undefined : id)}>
        <Icon name="brief" /> {title ? `“${title}”` : "Brief"} {isFirst ? "written · Open" : "updated · View changes"}
      </button>
    );
  });
}

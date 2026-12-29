import { useWorkspaceStore } from "../workspace.ts";
import { Icon } from "../controls.tsx";
import type { BriefControl } from "./use-brief.ts";
import "./brief.css";

/** Says after a reply that its agent changed the brief, and leads to exactly that change. */
export function BriefNotice({ discussionId, runId, control }: { discussionId: string; runId: string | null; control: BriefControl }) {
  const briefWork = useWorkspaceStore(state => state.workspace!.briefWork);
  const updates = runId === null ? [] : briefWork.updates.filter((update) => update.runId === runId && update.discussionId === discussionId);
  return updates.map(({ id, isFirst }) => (
    <button key={id} type="button" className="quiet brief-notice" onClick={() => control.open(discussionId, isFirst ? undefined : id)}>
      <Icon name="brief" /> {isFirst ? "Brief written · Open" : "Brief updated · View changes"}
    </button>
  ));
}

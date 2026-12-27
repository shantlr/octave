import type { WorkspaceSnapshot } from "@octave/contracts";
import { Icon } from "../controls.tsx";
import type { BriefControl } from "./use-brief.ts";
import "./brief.css";

/** Stands beside the button of the Design Studio, because only one of the panes is open. */
export function BriefButton({ discussionId, control }: { discussionId: string; control: BriefControl }) {
  return (
    <button type="button" className="quiet" aria-label="Brief" title="Brief" aria-pressed={control.isOpen(discussionId)} onClick={() => control.toggle(discussionId)}>
      <Icon name="brief" /> <span>Brief</span>
    </button>
  );
}

/** Says after a reply that its agent changed the brief, and leads to exactly that change. */
export function BriefNotice({ discussionId, runId, workspace, control }: { discussionId: string; runId: string | null; workspace: WorkspaceSnapshot; control: BriefControl }) {
  const updates = runId === null ? [] : workspace.briefWork.updates.filter((update) => update.runId === runId && update.discussionId === discussionId);
  return updates.map(({ id, isFirst }) => (
    <button key={id} type="button" className="quiet brief-notice" onClick={() => control.open(discussionId, isFirst ? undefined : id)}>
      <Icon name="brief" /> {isFirst ? "Brief written · Open" : "Brief updated · View changes"}
    </button>
  ));
}

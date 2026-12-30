import { useWorkspaceStore } from "../workspace.ts";
import type { Discussion } from "@octave/contracts";
import { useMemo } from "react";
import { Icon } from "../controls.tsx";
import { designsOf } from "./studio-state.ts";
import type { StudioControl } from "./use-studio.ts";

interface ApprovalsProps {
  discussion: Discussion;
  /** Those that were made after this run. `null` stands for the time before the first message. */
  runId: string | null;
  control: StudioControl;
}

/** What was approved, where it happened in the discussion. Each line leads to the exact revision, whatever was made since. */
export function Approvals({ discussion, runId, control }: ApprovalsProps) {
  const studioDesigns = useWorkspaceStore(state => state.workspace!.designs);
  const designs = useMemo(() => designsOf(studioDesigns, discussion.id), [studioDesigns, discussion.id]);
  const approvals = designs.approvals.filter(({ afterRunId }) => afterRunId === runId);
  if (approvals.length === 0) return null;
  return (
    <ul className="approvals" aria-label="Approved designs">
      {approvals.map((approval) => {
        const revision = designs.find(approval.revisionId)!;
        const label = designs.label(revision);
        return (
          <li key={approval.id}>
            <Icon name="check" small />
            <span title={new Date(approval.createdAt).toLocaleString()}>
              You approved <strong>{label}</strong> · {revision.title}
            </span>
            {approval.ended === "replaced" && <small>Replaced by a later approval</small>}
            {approval.ended === "removed" && <small>Removed from selection</small>}
            <button type="button" className="quiet" aria-label={`Show ${label}, approved`} onClick={() => control.open(revision)}>
              Show {label}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

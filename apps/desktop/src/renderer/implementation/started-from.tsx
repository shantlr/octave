import type { WorkspaceData } from "../workspace-state.ts";
import type { Implementation } from "@octave/contracts";
import { Icon } from "../controls.tsx";
import { describeStatus, describeWorker } from "./words.ts";

/** Implementations that exist already for a brief, so nobody starts one twice without knowing. */
export function StartedFrom({ implementations, workspace, onOpen }: { implementations: Implementation[]; workspace: WorkspaceData; onOpen: (discussionId: string) => void }) {
  return (
    <section className="started-from" aria-label="Started from this brief">
      <h4>Started from this brief</h4>
      <ul>
        {implementations.map((implementation) => {
          const isClosed = workspace.discussions.find(({ id }) => id === implementation.discussionId)?.closedAt != null;
          return (
            <li key={implementation.id}>
              <Icon name="implementation" small />
              <span title={implementation.branch ?? undefined}>
                {describeWorker(workspace.catalog, implementation)} · {implementation.repositoryName}
              </span>
              <small>{isClosed ? "Closed" : (describeStatus(implementation) ?? "Started")}</small>
              {!isClosed && (
                <button type="button" className="quiet" onClick={() => onOpen(implementation.discussionId)}>
                  Open
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

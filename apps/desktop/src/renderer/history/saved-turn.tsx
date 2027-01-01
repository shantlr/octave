import { isLive, type Entry, type Run } from "@octave/contracts";
import { explainFailure, explainPause } from "../agent-choice.tsx";
import { FinishedThreads } from "../conversation/finished-threads.tsx";
import { Markdown } from "../markdown.tsx";
import { MessageText } from "../review/message-text.tsx";
import { useWorkspaceStore } from "../workspace.ts";

interface SavedTurnProps {
  run: Run;
  entries: Entry[];
  /** Without it, only what another agent said carries a name. */
  namesAgent?: boolean;
}

/** One message and its reply, to read only. */
export function SavedTurn({ run, entries, namesAgent = true }: SavedTurnProps) {
  const agentName = useWorkspaceStore((state) => state.workspace?.catalog.backends.find(({ id }) => id === run.agent.backendId)?.name) ?? run.agent.backendId;
  const end = explainEnd(run, agentName, entries.some(({ role }) => role === "agent"));
  return (
    <article data-run={run.id}>
      {entries.map((entry, index) => {
        if (entry.role === "user") {
          if (run.submissionId.startsWith("finished-") && entry.id === `${run.id}-request`) return <FinishedThreads key={entry.id} run={run} fallback={entry.text} />;
          return <div key={entry.id} className="request" data-message={entry.id}><MessageText text={entry.text} /></div>;
        }
        return (
          <div key={entry.id} data-message={entry.id}>
            {(namesAgent || entry.role === "peer") && entries[index - 1]?.role !== entry.role && <p className="history-by">{entry.role === "peer" ? "Implementation agent" : agentName}</p>}
            <Markdown text={entry.text} entryId={entry.id} comments={undefined} />
          </div>
        );
      })}
      {end && <p className="history-end">{end}</p>}
    </article>
  );
}

/** Undefined for a reply that arrived whole. */
function explainEnd(run: Run, agentName: string, hasWorked: boolean) {
  if (isLive(run.status)) return "The agent is still working on this.";
  if (run.status === "failed") return explainFailure(run, agentName, hasWorked);
  if (run.pause) return explainPause(run.pause, agentName);
  if (run.status === "cancelled") return "Stopped. What arrived until then is kept.";
  return run.status === "interrupted" ? "Interrupted before the reply was finished." : undefined;
}

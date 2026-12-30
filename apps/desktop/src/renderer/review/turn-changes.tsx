import type { ImplementationTurn, LineCounts } from "@octave/contracts";
import { Icon } from "../controls.tsx";
import type { DiscussionPanes } from "../panes.ts";
import { Select } from "../select.tsx";
import { useWorkspaceStore } from "../workspace.ts";
import "./turn-changes.css";

const nameFiles = (count: number) => `${count.toLocaleString("en")} ${count === 1 ? "file" : "files"}`;

function Lines({ added, removed }: LineCounts) {
  return <span className="line-totals"><ins>+{added}</ins> <del>−{removed}</del></span>;
}

/** Below a finished reply of an implementation. Leads to its changes in the review. */
export function TurnChanges({ discussionId, runId, panes }: { discussionId: string; runId: string; panes: DiscussionPanes }) {
  const turn = useWorkspaceStore((state) => state.workspace!.turns.find((candidate) => candidate.runId === runId));
  if (turn?.state === "unavailable") return <p className="status">The file changes of this turn could not be captured.</p>;
  if (turn?.state !== "finished" || turn.files === 0) return null;
  const isShown = panes.isOpen(discussionId, "review") && panes.turnOf(discussionId) === runId;
  return (
    <button type="button" className="turn-changes" aria-pressed={isShown} title="Review the changes of this turn" onClick={() => panes.showTurn(discussionId, runId)}>
      <Icon name="changes" />
      {nameFiles(turn.files)} changed <Lines {...turn} />
      <Icon name="disclosure" small />
    </button>
  );
}

const all = "all";

interface TurnScopeProps {
  turns: ImplementationTurn[];
  shownId: string | undefined;
  /** Of what is on the screen. Missing until it is known. */
  files: number | undefined;
  lines: LineCounts | undefined;
  onTurn: (runId: string | undefined) => void;
}

/** What the review below is about: the whole implementation, or one of its turns. */
export function TurnScope({ turns, shownId, files, lines, onTurn }: TurnScopeProps) {
  // The one on the screen stays in the list, also when it turns out to have changed nothing.
  const offered = turns.filter(({ runId, state, files: count }) => runId === shownId || state === "working" || (state === "finished" && count > 0));
  const options = offered.map(({ runId, number, title, state }) => ({ value: runId, label: `Turn ${number} · ${title}`, ...(state === "working" && { description: "The agent is working" }) }));
  return (
    <div className="turn-scope" role="group" aria-label="Review scope">
      <Select compact={{}} showDescriptions label="Changes to review" value={shownId ?? all} options={[{ value: all, label: "All changes" }, ...options]} onChange={(value) => onTurn(value === all ? undefined : value)} />
      {files !== undefined && <span className="turn-totals">{nameFiles(files)}{lines && <Lines {...lines} />}</span>}
    </div>
  );
}

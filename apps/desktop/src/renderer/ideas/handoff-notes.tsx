import type { WorkspaceData } from "../workspace-state.ts";
import { ideaTitle, maxMessageLength, splitAttachments, type Discussion } from "@octave/contracts";
import { notesAround } from "./ideas-state.ts";

interface HandoffNotesProps {
  discussion: Discussion;
  workspace: WorkspaceData;
  goal: string;
  onGoal: (goal: string) => void;
}

/** Offers the notes a discussion was started with. A note joins the goal only on request, below whatever is written there. */
export function HandoffNotes({ discussion, workspace, goal, onGoal }: HandoffNotesProps) {
  // The files of an idea are in the discussion already. A goal takes its words only.
  const notes = notesAround(workspace.ideas, discussion).linked.map(({ id, text }) => ({ id, text: splitAttachments(text).body })).filter(({ text }) => text.trim() !== "");
  if (notes.length === 0) return null;
  return (
    <fieldset>
      <legend className="field-label">
        Linked ideas <small>Only what you add is in the brief</small>
      </legend>
      {notes.map(({ id, text }) => {
        const isThere = goal.includes(text.trim());
        const joined = [goal.trimEnd(), text.trim()].filter(Boolean).join("\n\n");
        const isTooLong = !isThere && joined.length > maxMessageLength;
        const label = isThere ? "In the goal" : isTooLong ? "Too long to add" : "Add to goal";
        return (
          <div key={id} className="handoff-note">
            <span title={text}>{ideaTitle(text)}</span>
            <button type="button" className="quiet" aria-label={`${label}: ${ideaTitle(text)}`} disabled={isThere || isTooLong} onClick={() => onGoal(joined)}>
              {label}
            </button>
          </div>
        );
      })}
    </fieldset>
  );
}

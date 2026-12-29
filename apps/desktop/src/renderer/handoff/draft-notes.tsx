import { Checkbox } from "../controls.tsx";
import type { WorkspaceData } from "../workspace-state.ts";
import { ideaTitle, type Discussion } from "@octave/contracts";
import { notesAround } from "../ideas/ideas-state.ts";

/** Lets an agent read a note for a draft. None is sent unless it is ticked here. */
export function DraftNotes({ discussion, workspace, includedNoteIds, onInclude }: { discussion: Discussion; workspace: WorkspaceData; includedNoteIds: string[]; onInclude: (ids: string[]) => void }) {
  const { linked, saved } = notesAround(workspace.ideas, discussion);
  const notes = [...linked, ...saved].filter(({ text, projectId }) => text.trim() !== "" && projectId === discussion.homeProjectId);
  if (notes.length === 0) return null;
  return (
    <fieldset>
      <legend className="field-label">
        Notes for the draft <small>The agent reads only what you tick</small>
      </legend>
      {notes.map(({ id, text }) => (
        <label key={id}>
          <Checkbox checked={includedNoteIds.includes(id)} onChange={({ target }) => onInclude(target.checked ? [...includedNoteIds, id] : includedNoteIds.filter((other) => other !== id))} />
          <span>{ideaTitle(text)}</span>
        </label>
      ))}
    </fieldset>
  );
}

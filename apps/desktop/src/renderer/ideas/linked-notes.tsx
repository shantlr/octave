import { useWorkspaceStore } from "../workspace.ts";
import { ideaPaneWidths, ideaTitle, type Discussion, type Idea } from "@octave/contracts";
import { useState } from "react";
import { Icon } from "../controls.tsx";
import { RightPane } from "../right-pane.tsx";
import { notesAround } from "./ideas-state.ts";
import { NoteEditor } from "./note-editor.tsx";
import type { IdeasControl } from "./use-ideas.ts";

interface LinkedNotesProps {
  discussion: Discussion;
  control: IdeasControl;
  coreStopped: boolean;
  onOpenIdea: (ideaId: string) => void;
}

/** The notes of this discussion as they are now. Changing one leaves the message that was sent alone. */
export function LinkedNotes({ discussion, control, coreStopped, onOpenIdea }: LinkedNotesProps) {
  const ideas = useWorkspaceStore(state => state.workspace!.ideas);
  const [openId, setOpenId] = useState<string>();
  const { linked, saved } = notesAround(ideas, discussion);
  const notes = [...linked, ...saved];
  const open = notes.find(({ id }) => id === openId) ?? notes[0];
  if (!open) return null;
  const origin = (note: Idea) => (linked.includes(note) ? "Started this discussion" : "Saved from here");

  return (
    <RightPane className="linked-notes" label="Linked ideas" resizeLabel="Resize linked idea" initialWidth={control.paneWidth ?? ideas.paneWidth} limits={ideaPaneWidths} onWidth={control.savePaneWidth} onClose={() => control.togglePane(discussion.id)}>
      <header>
        <h2>{notes.length === 1 ? "Linked idea" : "Linked ideas"}</h2>
        <button type="button" className="quiet" aria-label="Close linked ideas" title="Close (Esc)" onClick={() => control.togglePane(discussion.id)}>
          <Icon name="close" />
        </button>
      </header>
      {notes.length > 1 && (
        <ul>
          {notes.map((note) => (
            <li key={note.id}>
              <button type="button" aria-current={note === open} onClick={() => setOpenId(note.id)}>
                {ideaTitle(note.text)}
              </button>
            </li>
          ))}
        </ul>
      )}
      <NoteEditor key={open.id} ideaId={open.id} projectId={open.projectId} idea={open} label="Linked idea" placeholder="Empty note" disabled={coreStopped}>
        {({ status, attach }) => (
          <footer>
            {attach}
            <span>{origin(open)}</span>
            {status}
            <button type="button" className="quiet" onClick={() => onOpenIdea(open.id)}>
              Open in Ideas
            </button>
          </footer>
        )}
      </NoteEditor>
    </RightPane>
  );
}

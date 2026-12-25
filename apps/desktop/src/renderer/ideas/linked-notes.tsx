import { ideaPaneWidths, ideaTitle, type Discussion, type Idea, type WorkspaceSnapshot } from "@octave/contracts";
import { useState } from "react";
import { Icon } from "../controls.tsx";
import { useResizableWidth } from "../resize.ts";
import { notesAround } from "./ideas-state.ts";
import { NoteEditor } from "./note-editor.tsx";
import type { IdeasControl } from "./use-ideas.ts";

interface LinkedNotesProps {
  discussion: Discussion;
  workspace: WorkspaceSnapshot;
  control: IdeasControl;
  coreStopped: boolean;
  onOpenIdea: (ideaId: string) => void;
}

/** The notes of this discussion as they are now. Changing one leaves the message that was sent alone. */
export function LinkedNotes({ discussion, workspace, control, coreStopped, onOpenIdea }: LinkedNotesProps) {
  const { width, dividerProps } = useResizableWidth({
    label: "Resize linked idea",
    initial: control.paneWidth ?? workspace.ideas.paneWidth,
    limits: ideaPaneWidths,
    side: "right",
    save: control.savePaneWidth,
  });
  const [openId, setOpenId] = useState<string>();
  const { linked, saved } = notesAround(workspace.ideas, discussion);
  const notes = [...linked, ...saved];
  const open = notes.find(({ id }) => id === openId) ?? notes[0];
  if (!open) return null;
  const origin = (note: Idea) => (linked.includes(note) ? "Started this discussion" : "Saved from here");

  return (
    <>
      <div className="divider idea-divider" {...dividerProps} />
      <aside className="linked-notes" aria-label="Linked ideas" style={{ width }}>
        <header>
          <h2>{notes.length === 1 ? "Linked idea" : "Linked ideas"}</h2>
          <button type="button" className="quiet" aria-label="Close linked ideas" title="Close" onClick={() => control.togglePane(discussion.id)}>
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
        <NoteEditor key={open.id} ideaId={open.id} projectId={open.projectId} idea={open} label="Linked idea" placeholder="Empty note" disabled={coreStopped} onSubmit={() => {}}>
          {({ status }) => (
            <footer>
              <span>{origin(open)}</span>
              {status}
              <button type="button" className="quiet" onClick={() => onOpenIdea(open.id)}>
                Open in Ideas
              </button>
            </footer>
          )}
        </NoteEditor>
      </aside>
    </>
  );
}

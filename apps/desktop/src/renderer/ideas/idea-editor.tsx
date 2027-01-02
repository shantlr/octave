import type { Idea, Project } from "@octave/contracts";
import { useRef } from "react";
import { send } from "../shortcuts.ts";
import { Button } from "../ui/button.tsx";
import { useShortcuts } from "../ui/keys.ts";
import type { WorkspaceData } from "../workspace-state.ts";
import { IdeaDate, RelatedCounts } from "./idea-list.tsx";
import type { RelatedWork } from "./ideas-state.ts";
import { useImports } from "./idea-files.ts";
import { DiscussionLink, Sources } from "./links.tsx";
import { NoteEditor } from "./note-editor.tsx";
import type { IdeasControl } from "./use-ideas.ts";
import { useWrittenNote } from "./written-notes.ts";

interface IdeaEditorProps {
  ideaId: string;
  /** Missing until the first words are saved. */
  idea: Idea | undefined;
  isNew: boolean;
  project: Project;
  workspace: WorkspaceData;
  work: RelatedWork | undefined;
  control: IdeasControl;
  coreStopped: boolean;
  /** Returns a promise for a saved idea. */
  onDelete: () => unknown;
}

/** The selected idea. It can always be edited, and saves itself. Give it the idea's ID as its key. */
export function IdeaEditor({ ideaId, idea, isNew, project, workspace, work, control, coreStopped, onDelete }: IdeaEditorProps) {
  const pane = useRef<HTMLElement>(null);
  const written = useWrittenNote(ideaId);
  // A file that is on its way would join an idea that is gone.
  const { isImporting } = useImports(ideaId);
  // Chosen ideas have a button with these keys. In here, they must never start a discussion by surprise.
  useShortcuts(pane, [{ ...send, editing: true, disabled: true, run: () => {} }]);
  // Its first words are on their way, so there is nothing to delete yet.
  const isArriving = !idea && written?.isSent === true && written.text.trim() !== "";

  return (
    <section ref={pane} className="idea-editor" aria-label="Note">
      <div className="idea-meta">
        <span>{project.name}</span>
        <span aria-hidden>/</span>
        <IdeaDate createdAt={idea?.createdAt} />
        <Button type="button" className="quiet" disabled={coreStopped || isArriving || isImporting} onClick={onDelete}>
          Delete
        </Button>
      </div>
      <RelatedCounts work={work} />
      <NoteEditor ideaId={ideaId} projectId={project.id} idea={idea} isNew={isNew} label="Note" placeholder="What do you want to come back to?" disabled={coreStopped} area={pane}>
        {({ text, status, attach }) => (
          <>
            {idea && <Around note={idea} workspace={workspace} control={control} coreStopped={coreStopped} />}
            <div className="idea-actions">
              {attach}
              {status}
              <Button type="button" className="primary" disabled={coreStopped || text.trim() === ""} onClick={() => control.start(project.id, [ideaId])}>
                Start discussion
              </Button>
            </div>
          </>
        )}
      </NoteEditor>
    </section>
  );
}

function Around({ note, workspace, control, coreStopped }: { note: Idea; workspace: WorkspaceData; control: IdeasControl; coreStopped: boolean }) {
  const started = workspace.ideas.links.filter(({ ideaId }) => ideaId === note.id).map(({ discussionId }) => discussionId);
  if (note.sources.length === 0 && started.length === 0) return null;
  return (
    <div className="idea-around">
      {note.sources.length > 0 && (
        <section aria-label="Where it came from">
          <h3>Where it came from</h3>
          <Sources sources={note.sources} discussions={workspace.discussions} disabled={coreStopped} onGoTo={(source) => void control.goTo(source)} />
        </section>
      )}
      {started.length > 0 && (
        <section aria-label="Discussions">
          <h3>Discussions</h3>
          <ul>
            {started.map((discussionId) => (
              <li key={discussionId}>
                <DiscussionLink discussion={workspace.discussions.find(({ id }) => id === discussionId)} disabled={coreStopped} onOpen={() => void control.show(discussionId)} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

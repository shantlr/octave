import { ideaTitle, matchesSearch, type Idea, type Project, type WorkspaceSnapshot } from "@octave/contracts";
import { useState } from "react";
import { Icon } from "../controls.tsx";
import { sendKey } from "../shortcuts.ts";
import { notesOf, pendingOf } from "./ideas-state.ts";
import { DiscussionLink, Sources, SuggestionsButton } from "./links.tsx";
import { NoteEditor } from "./note-editor.tsx";
import type { IdeasControl } from "./use-ideas.ts";

const newId = () => `idea-${crypto.randomUUID()}`;

interface IdeasViewProps {
  project: Project;
  ideaId: string | undefined;
  workspace: WorkspaceSnapshot;
  control: IdeasControl;
  coreStopped: boolean;
  problem: string;
  onOpen: (ideaId?: string) => void;
  onSuggestions: () => void;
  /** Missing when no conversation is open. */
  onBack: (() => void) | undefined;
}

/** The notes of one project. Give it the project's ID as its key. */
export function IdeasView({ project, ideaId, workspace, control, coreStopped, problem, onOpen, onSuggestions, onBack }: IdeasViewProps) {
  const [search, setSearch] = useState("");
  const [removed, setRemoved] = useState<Idea>();
  const [failure, setFailure] = useState("");
  const [blankId, setBlankId] = useState(newId);
  const notes = notesOf(workspace.ideas, project.id);
  const found = notes.filter((note) => matchesSearch(note, search));
  const checked = notes.filter(({ id }) => control.checked.has(id));
  const openId = ideaId ?? notes[0]?.id ?? blankId;
  const note = notes.find(({ id }) => id === openId);
  const pending = pendingOf(workspace.ideas, project.id);

  const create = () => {
    const id = newId();
    setBlankId(id);
    setSearch("");
    onOpen(id);
  };
  const remove = async (gone: Idea) => {
    const result = await window.octave.ideas.remove(gone.id).catch(() => undefined);
    setFailure(result?.status === "accepted" ? "" : "The note was not deleted. Try again.");
    if (result?.status !== "accepted") return;
    if (control.checked.has(gone.id)) control.toggle(gone.id);
    setRemoved(gone);
    setBlankId(newId());
    onOpen();
  };
  const restore = async (gone: Idea) => {
    const result = await window.octave.ideas.restore(gone.id).catch(() => undefined);
    setFailure(result?.status === "accepted" ? "" : "The note did not come back. Try again.");
    if (result?.status !== "accepted") return;
    setRemoved(undefined);
    onOpen(gone.id);
  };

  return (
    <main className="ideas">
      <header>
        <span className="home">{project.name}</span>
        <span aria-hidden>/</span>
        <strong>Ideas</strong>
        <span className="also" role={problem || failure ? "alert" : undefined}>
          {problem || failure}
        </span>
        {onBack && (
          <button className="outline" onClick={onBack}>
            Back to chat
          </button>
        )}
      </header>
      <div className="ideas-body">
        <section className="idea-list" aria-label="Notes">
          <div className="idea-list-top">
            <h1>Ideas</h1>
            <SuggestionsButton count={pending.length} onOpen={onSuggestions} />
            <button className="outline" disabled={coreStopped} onClick={create}>
              <Icon name="plus" /> New idea
            </button>
          </div>
          <input type="search" aria-label="Search ideas" placeholder="Search ideas" value={search} onChange={({ target }) => setSearch(target.value)} />
          <ul>
            {found.map((item) => (
              <li key={item.id} className="idea-row" data-open={item.id === openId || undefined}>
                <input type="checkbox" aria-label={`Select ${ideaTitle(item.text)}`} checked={control.checked.has(item.id)} onChange={() => control.toggle(item.id)} />
                <button aria-current={item.id === openId} onClick={() => onOpen(item.id)}>
                  <span>{ideaTitle(item.text)}</span>
                  <small>{describeOrigin(item, workspace)}</small>
                </button>
              </li>
            ))}
          </ul>
          {found.length === 0 && <p className="none">{notes.length === 0 ? "Nothing here yet. Write down what you want to come back to." : "No note has these words."}</p>}
          <footer>
            {removed && (
              <div role="status">
                <span>Deleted “{ideaTitle(removed.text)}”</span>
                <button className="quiet" disabled={coreStopped} onClick={() => void restore(removed)}>
                  Undo
                </button>
              </div>
            )}
            {checked.length > 0 && (
              <div>
                <span>{checked.length} selected</span>
                <button className="quiet" onClick={control.clearChecked}>
                  Clear
                </button>
                {/* In the order of the list, which is the order on screen. */}
                <button className="primary" disabled={coreStopped} onClick={() => void control.start(project.id, checked.map(({ id }) => id))}>
                  Discuss selected
                </button>
              </div>
            )}
          </footer>
        </section>
        <section className="idea-page" aria-label="Note">
          <NoteEditor key={openId} ideaId={openId} projectId={project.id} idea={note} label="Note" placeholder="What do you want to come back to?" autoFocus={!note} disabled={coreStopped} onSubmit={() => void control.start(project.id, [openId])}>
            {({ text, status, submit }) => (
              <div className="idea-actions">
                {status}
                {note && (
                  <button className="quiet" disabled={coreStopped} onClick={() => void remove(note)}>
                    Delete
                  </button>
                )}
                <button className="primary" title={`Start discussion (${sendKey})`} disabled={coreStopped || text.trim() === ""} onClick={submit}>
                  Start discussion
                </button>
              </div>
            )}
          </NoteEditor>
          {note && <Around note={note} workspace={workspace} control={control} coreStopped={coreStopped} />}
        </section>
      </div>
    </main>
  );
}

function describeOrigin({ sources }: Idea, { discussions }: WorkspaceSnapshot) {
  const [first, ...others] = sources;
  if (!first) return "Quick note";
  const title = discussions.find(({ id }) => id === first.discussionId)?.title ?? "";
  return others.length > 0 ? `${title} and ${others.length} more` : title;
}

function Around({ note, workspace, control, coreStopped }: { note: Idea; workspace: WorkspaceSnapshot; control: IdeasControl; coreStopped: boolean }) {
  const started = workspace.ideas.links.filter(({ ideaId }) => ideaId === note.id).map(({ discussionId }) => discussionId);
  if (note.sources.length === 0 && started.length === 0) return null;
  return (
    <div className="idea-around">
      {note.sources.length > 0 && (
        <section aria-label="Where it came from">
          <h2>Where it came from</h2>
          <Sources sources={note.sources} discussions={workspace.discussions} disabled={coreStopped} onGoTo={(source) => void control.goTo(source)} />
        </section>
      )}
      {started.length > 0 && (
        <section aria-label="Discussions">
          <h2>Discussions</h2>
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

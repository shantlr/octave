import type { WorkspaceData } from "../workspace-state.ts";
import { ideaTitle, matchesSearch, type Idea, type Project } from "@octave/contracts";
import { useLayoutEffect, useRef, useState } from "react";
import { Checkbox, Icon } from "../controls.tsx";
import { ariaKeys, label } from "../shortcuts.ts";
import { useShortcuts } from "../ui/keys.ts";
import { SubmitButton } from "../ui/submit-button.tsx";
import { notesOf, pendingOf } from "./ideas-state.ts";
import { DiscussionLink, Sources } from "./links.tsx";
import { Suggestions } from "./suggestions.tsx";
import { NoteEditor } from "./note-editor.tsx";
import { useWrittenNote } from "./written-notes.ts";
import type { IdeasControl } from "./use-ideas.ts";

const newIdea = { key: "n", mod: true, shift: true };
const newId = () => `idea-${crypto.randomUUID()}`;

interface IdeasViewProps {
  project: Project;
  ideaId: string | undefined;
  workspace: WorkspaceData;
  control: IdeasControl;
  coreStopped: boolean;
  problem: string;
  /** Missing when no conversation is open. */
  onBack: (() => void) | undefined;
}

/** The notes of one project. Give it the project's ID as its key. */
export function IdeasView({ project, ideaId, workspace, control, coreStopped, problem, onBack }: IdeasViewProps) {
  const [search, setSearch] = useState("");
  const [removed, setRemoved] = useState<Idea>();
  const [failure, setFailure] = useState("");
  const notes = notesOf(workspace.ideas, project.id);
  const [draftId, setDraftId] = useState(newId);
  const [openId, setOpen] = useState(() => ideaId ?? (notes.length ? undefined : draftId));
  const draft = useWrittenNote(draftId);
  const [tab, setTab] = useState<"inbox" | "suggestions" | "explored">("inbox");
  const [savedId, setSavedId] = useState<string>();
  const savedRow = useRef<HTMLButtonElement>(null);
  useShortcuts("workspace", [{ ...newIdea, editing: true, disabled: coreStopped, run: create }]);
  useLayoutEffect(() => {
    if (!savedId) return;
    savedRow.current?.focus();
    const timer = setTimeout(() => setSavedId(undefined), 1800);
    return () => clearTimeout(timer);
  }, [savedId]);

  const body = useRef<HTMLDivElement>(null);
  const linked = new Set(workspace.ideas.links.map(link => link.ideaId));
  const discussed = notes.filter(item => linked.has(item.id));
  const visible = tab === "explored" ? discussed : notes;
  // Keep the editor mounted when the user edits away the search words.
  const found = visible.filter(item => item.id === openId || !search || matchesSearch(item, search));
  const checked = notes.filter(({ id }) => control.checked.has(id));
  const note = notes.find(({ id }) => id === openId);
  const pending = pendingOf(workspace.ideas, project.id);

  // A link or Undo may open an older note below the fold.
  useLayoutEffect(() => {
    if (openId) body.current?.querySelector(".idea-row:has(.idea-page)")?.scrollIntoView({ block: "nearest" });
  }, [openId]);

  function browse(next: typeof tab, id?: string) {
    setSavedId(undefined);
    setTab(next);
    setSearch("");
    setOpen(id);
    body.current?.scrollTo(0, 0);
  }
  function create() {
    // Reopen any unsaved first words if the first save failed. A discarded idea does not come back.
    const isUsed = workspace.ideas.notes.some(item => item.id === draftId) || (draft?.isSent && !draft.text.trim());
    const id = isUsed ? newId() : draftId;
    setDraftId(id);
    browse("inbox", id);
    if (openId === id) body.current?.querySelector<HTMLTextAreaElement>(".idea-page textarea")?.focus({ preventScroll: true });
  }
  const remove = async (gone: Idea) => {
    const result = await window.octave.ideas.remove(gone.id).catch(() => undefined);
    setFailure(result?.status === "accepted" ? "" : "The note was not deleted. Try again.");
    if (result?.status !== "accepted") return;
    if (control.checked.has(gone.id)) control.toggle(gone.id);
    setRemoved(gone);
    setOpen(current => current === gone.id ? undefined : current);
  };
  const restore = async (gone: Idea) => {
    const result = await window.octave.ideas.restore(gone.id).catch(() => undefined);
    setFailure(result?.status === "accepted" ? "" : "The note did not come back. Try again.");
    if (result?.status !== "accepted") return;
    setRemoved(undefined);
    browse("inbox", gone.id);
  };

  const editor = openId && (
    <section key="editor" className="idea-page" aria-label="Note">
      <NoteEditor key={openId} ideaId={openId} projectId={project.id} idea={note} isNew={openId === draftId} label="Note" placeholder="What do you want to come back to?" autoFocus disabled={coreStopped} onSubmit={() => {
        setOpen(undefined);
        setSavedId(openId);
      }}>
        {({ text, status, submit }) => (
          <div className="idea-actions">
            {note ? (
              <button className="quiet" disabled={coreStopped} onClick={() => void remove(note)}>
                Delete
              </button>
            ) : (
              <button className="quiet" disabled={coreStopped || (draft?.isSent && text.trim() !== "")} onClick={() => setOpen(undefined)}>
                Delete
              </button>
            )}
            {status}
            <button className="outline" disabled={coreStopped || text.trim() === ""} onClick={() => void control.start(project.id, [openId])}>
              Start discussion
            </button>
            <SubmitButton anywhere disabled={coreStopped || text.trim() === ""} onClick={submit}>
              Done
            </SubmitButton>
          </div>
        )}
      </NoteEditor>
      {note && <Around note={note} workspace={workspace} control={control} coreStopped={coreStopped} />}
    </section>
  );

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
          <button className="quiet" onClick={onBack}>
            <Icon name="back" />
            Back to chat
          </button>
        )}
      </header>
      <div className="ideas-body" ref={body}>
        <section className="idea-list" aria-label="Notes">
          <div className="idea-list-top">
            <h1>Ideas</h1>
            <button className="primary" aria-keyshortcuts={ariaKeys(newIdea)} disabled={coreStopped} onClick={create}>
              <Icon name="plus" /> New idea <kbd aria-hidden>{label(newIdea)}</kbd>
            </button>
          </div>
          <div className="idea-filters">
            <button aria-pressed={tab === "inbox"} onClick={() => browse("inbox")}>Inbox <small>{notes.length}</small></button>
            <button aria-label={`${pending.length} ${pending.length === 1 ? "suggestion" : "suggestions"}`} aria-pressed={tab === "suggestions"} onClick={() => browse("suggestions")}>Suggestions <small>{pending.length}</small></button>
            <button aria-pressed={tab === "explored"} onClick={() => browse("explored")}>Explored <small>{discussed.length}</small></button>
            <label>
              <Icon name="search" />
              <input type="search" aria-label="Search ideas" placeholder="Search ideas" value={search} onChange={({ target }) => {
                setSearch(target.value);
                setOpen(undefined);
              }} />
            </label>
          </div>
          {tab === "suggestions" ? (
            <Suggestions project={project} workspace={workspace} control={control} coreStopped={coreStopped} search={search} />
          ) : (
            <>
              <ul>
                {(openId && !note ? [undefined, ...found] : found).map(item => {
                  if (!item) return (
                    <li key={openId} className="idea-draft">
                      <button className="idea-expand" aria-expanded onClick={() => setOpen(undefined)}>
                        <Icon name="disclosure" small />
                        <span>
                          <b>{draft?.text.trim() ? ideaTitle(draft.text) : "New idea"}</b>
                          <small><Icon name="pen" small />Personal note</small>
                        </span>
                        <small>Today</small>
                      </button>
                      {editor}
                    </li>
                  );
                  const expanded = item.id === openId;
                  const preview = item.text.trim().replace(/^[^\n]*/, "").trim();
                  const date = new Date(item.createdAt);
                  return (
                    <li key={item.id} className="idea-row">
                      <div className="idea-summary">
                        <Checkbox label={`Select ${ideaTitle(item.text)}`} checked={control.checked.has(item.id)} onChange={() => control.toggle(item.id)} />
                        <button className="idea-expand" ref={savedId === item.id ? savedRow : undefined} aria-expanded={expanded} onClick={() => {
                          setSavedId(undefined);
                          setOpen(expanded ? undefined : item.id);
                        }}>
                          <Icon name="disclosure" small />
                          <span>
                            <b>{ideaTitle(item.text)}</b>
                            {!expanded && preview && <span>{preview}</span>}
                            <small><Icon name={item.sources.length ? "discussion" : "pen"} small />{describeOrigin(item, workspace)}</small>
                          </span>
                          {savedId === item.id ? <small role="status"><Icon name="check" small /> Saved</small> : <time dateTime={item.createdAt} title={date.toLocaleString()}>{date.toDateString() === new Date().toDateString() ? "Today" : date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}</time>}
                        </button>
                      </div>
                      {expanded && editor}
                    </li>
                  );
                })}
              </ul>
              {!found.length && !openId && <p className="none">{search ? "No note has these words." : "No ideas here yet."}</p>}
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
                    {/* While a note is open, the keys belong to its Done. They must never start a discussion by surprise. */}
                    <SubmitButton anywhere shortcut={!openId} disabled={coreStopped} onClick={() => void control.start(project.id, checked.map(({ id }) => id))}>
                      Discuss selected
                    </SubmitButton>
                  </div>
                )}
              </footer>
            </>
          )}
        </section>
      </div>
    </main>
  );
}

function describeOrigin({ sources }: Idea, { discussions }: WorkspaceData) {
  const [first, ...others] = sources;
  if (!first) return "Personal note";
  const title = discussions.find(({ id }) => id === first.discussionId)?.title ?? "";
  return others.length > 0 ? `${title} and ${others.length} more` : title;
}

function Around({ note, workspace, control, coreStopped }: { note: Idea; workspace: WorkspaceData; control: IdeasControl; coreStopped: boolean }) {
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

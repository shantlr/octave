import type { WorkspaceData } from "../workspace-state.ts";
import { ideaTitle, matchesSearch, type Idea, type Project } from "@octave/contracts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { BeforeClose, Dialog, Icon } from "../controls.tsx";
import { ResizeHandle } from "../resize-handle.tsx";
import { ariaKeys, label, newDiscussion, newIdeaKey, settingsKey } from "../shortcuts.ts";
import { Button } from "../ui/button.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import { IdeaEditor } from "./idea-editor.tsx";
import { IdeaList, type ListedIdea } from "./idea-list.tsx";
import { notesOf, pendingOf, relatedWork, type IdeasPlace } from "./ideas-state.ts";
import { Suggestions } from "./suggestions.tsx";
import { firstView, isUnsavedDraft, nearestRow, newId, readPosition, restorePosition, type IdeasTab } from "./page-view.ts";
import { useWrittenNote } from "./written-notes.ts";
import type { IdeasControl } from "./use-ideas.ts";

interface IdeasViewProps {
  project: Project;
  place: IdeasPlace;
  workspace: WorkspaceData;
  control: IdeasControl;
  coreStopped: boolean;
  problem: string;
  onNewDiscussion: () => void;
  onClose: () => void;
  /** Its frame is on screen already. */
  isContinued: boolean;
}

/** A deleted idea, and where it was. */
interface Removal {
  idea: Idea;
  tab: IdeasTab;
  search: string;
}

const listRoom = 215;
const editorWidths = { min: 270, max: 900 - listRoom };
/** A little more than half of the dialog, which is as wide as its styles say. */
const usualWidth = () => Math.round(0.53 * Math.min(900, window.innerWidth - 48));

/** The ideas of one project beside the selected one, as someone left them. Give it the project's ID as its key. */
export function IdeasView({ project, place, workspace, control, coreStopped, problem, onNewDiscussion, onClose, isContinued }: IdeasViewProps) {
  const [first] = useState(() => firstView(place, control.viewOf(project.id), workspace.ideas));
  const [tab, setTab] = useState<IdeasTab>(first.tab);
  const [search, setSearch] = useState(first.search);
  const [draftId, setDraftId] = useState(first.draftId);
  const [chosenId, setChosen] = useState(first.openId);
  const [removed, setRemoved] = useState<Removal[]>([]);
  const [returningId, setReturning] = useState<string>();
  const [failure, setFailure] = useState("");
  const draft = useWrittenNote(draftId);

  const list = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const undo = useRef<HTMLButtonElement>(null);
  const width = useRef(control.editorWidth.current ?? usualWidth());

  const notes = notesOf(workspace.ideas, project.id);
  const related = useMemo(() => relatedWork(workspace.ideas.links, workspace.implementations), [workspace.ideas.links, workspace.implementations]);
  const discussed = notes.filter(({ id }) => related.has(id));
  const pending = pendingOf(workspace.ideas, project.id);
  const checked = notes.filter(({ id }) => control.checked.has(id));
  // Words that are not saved yet stay in the list while another idea is selected.
  const hasDraft = !notes.some(({ id }) => id === draftId) && (chosenId === draftId || isUnsavedDraft(draftId, notes, workspace.ideas.notes));
  const inbox: ListedIdea[] = hasDraft ? [{ id: draftId, text: draft?.text ?? "", sources: [] }, ...notes] : notes;
  const visible = tab === "inbox" ? inbox : tab === "explored" ? discussed : [];
  // The selected one stays when its search words are edited away.
  const found = visible.filter((item) => item.id === chosenId || !search || matchesSearch(item, search));

  /** What was on screen last, to find the neighbor of an idea that is gone. */
  const shown = useRef(first.position?.rows ?? []);
  useLayoutEffect(() => {
    shown.current = found.map(({ id }) => id);
  });
  let openId = chosenId;
  if (!found.some(({ id }) => id === chosenId)) {
    const rows = shown.current;
    openId = nearestRow({ rows, first: chosenId === undefined ? -1 : rows.indexOf(chosenId) }, new Set(found.map(({ id }) => id))) ?? found[0]?.id;
    // From here on it is the selected one, whatever happens to the list. Suggestions have none, and keep it for later.
    if (tab !== "suggestions" && openId !== chosenId) setChosen(openId);
  }
  const note = notes.find(({ id }) => id === openId);
  // The answer to Undo can come before the idea does.
  if (returningId && found.some(({ id }) => id === returningId)) {
    setReturning(undefined);
    setChosen(returningId);
  }

  const wantsFocus = useRef(first.openId === first.draftId || (place.ideaId !== undefined && !first.position));
  const isFirst = useRef(true);
  const focusEditor = () => body.current?.querySelector<HTMLTextAreaElement>(".idea-editor textarea")?.focus({ preventScroll: true });
  useLayoutEffect(() => {
    const isOpening = isFirst.current;
    isFirst.current = false;
    if (isOpening && first.position) restorePosition(list.current!, first.position);
    else if (openId) {
      const isStill = isOpening || matchMedia("(prefers-reduced-motion: reduce)").matches;
      list.current?.querySelector(`[data-row="${CSS.escape(openId)}"]`)?.scrollIntoView({ block: "nearest", behavior: isStill ? "instant" : "smooth" });
    }
    if (wantsFocus.current) focusEditor();
    else if (isOpening) searchField.current!.focus();
    wantsFocus.current = false;
  }, [openId]);
  // The button that deleted it is gone. Whoever writes elsewhere by now goes on.
  useLayoutEffect(() => {
    if (removed.length && !document.activeElement?.matches("input, textarea")) undo.current?.focus();
  }, [removed]);

  function open(id: string) {
    setChosen(id);
    if (id === openId) focusEditor();
    else wantsFocus.current = true;
  }
  function browse(next: IdeasTab) {
    setTab(next);
    setSearch("");
    list.current?.scrollTo(0, 0);
  }
  function create() {
    // Reopen any unsaved first words if the first save failed. A discarded idea does not come back.
    const isUsed = workspace.ideas.notes.some(({ id }) => id === draftId) || (draft?.isSent && !draft.text.trim());
    const id = isUsed ? newId() : draftId;
    setDraftId(id);
    browse("inbox");
    open(id);
  }
  // Undo ends with this dialog, and then the files of deleted ideas can go.
  const undoable = useRef(new Set<string>());
  const hasLeft = useRef(false);
  const forget = (ids: string[]) => {
    // As many as one command takes. What does not arrive is cleaned up at the next start.
    for (let start = 0; start < ids.length; start += 100) void window.octave.ideas.forget(ids.slice(start, start + 100)).catch(() => {});
  };
  useEffect(() => {
    hasLeft.current = false;
    return () => {
      hasLeft.current = true;
      forget([...undoable.current]);
      undoable.current.clear();
    };
  }, []);
  const remove = async (idea: Idea) => {
    // It is an ordinary idea from now on, so its words do not come back as a new one.
    if (idea.id === draftId) setDraftId(newId());
    const result = await window.octave.ideas.remove(idea.id, true).catch(() => undefined);
    setFailure(result?.status === "accepted" ? "" : "The idea was not deleted. Try again.");
    if (result?.status !== "accepted") return;
    if (hasLeft.current) forget([idea.id]);
    else undoable.current.add(idea.id);
    if (control.checked.has(idea.id)) control.toggle(idea.id);
    setRemoved((current) => [...current, { idea, tab, search }]);
  };
  const restore = async (removal: Removal) => {
    const { idea } = removal;
    const result = await window.octave.ideas.restore(idea.id).catch(() => undefined);
    setFailure(result?.status === "accepted" ? "" : "The idea did not come back. Try again.");
    if (result?.status !== "accepted") return;
    undoable.current.delete(idea.id);
    setRemoved((current) => current.filter((item) => item !== removal));
    setTab(removal.tab);
    setSearch(matchesSearch(idea, removal.search) ? removal.search : "");
    wantsFocus.current = true;
    setReturning(idea.id);
  };

  const last = removed.at(-1);
  const trouble = problem || failure;
  return (
    <Dialog
      label="Ideas"
      className={isContinued ? "ideas ideas-continued" : "ideas"}
      onClose={onClose}
      shortcuts={[
        { ...newIdeaKey, editing: true, disabled: coreStopped, run: create },
        { ...newDiscussion, editing: true, run: onNewDiscussion },
      ]}
      allow={[settingsKey]}
    >
      <BeforeClose run={() => control.keepView({ place, tab, search, openId: chosenId, draftId, position: readPosition(list.current!) })} />
      <header>
        <h2>Ideas</h2>
        <span aria-hidden>/</span>
        <span className="home">{project.name}</span>
        <button type="button" className="primary" aria-keyshortcuts={ariaKeys(newIdeaKey)} disabled={coreStopped} onClick={create}>
          <Icon name="plus" /> New idea <kbd aria-hidden>{label(newIdeaKey)}</kbd>
        </button>
      </header>
      <div className="idea-filters">
        <button type="button" aria-pressed={tab === "inbox"} onClick={() => browse("inbox")}>Inbox <small>{notes.length}</small></button>
        <button type="button" aria-label={`${pending.length} ${pending.length === 1 ? "suggestion" : "suggestions"}`} aria-pressed={tab === "suggestions"} onClick={() => browse("suggestions")}>Suggestions <small>{pending.length}</small></button>
        <button type="button" aria-pressed={tab === "explored"} onClick={() => browse("explored")}>Explored <small>{discussed.length}</small></button>
        <label>
          <Icon name="search" small />
          <input ref={searchField} type="search" aria-label="Search ideas" placeholder="Search ideas" value={search} onKeyDown={(event) => {
            // The browser would only empty the field. It closes Ideas as from anywhere else, and the search is still there the next time.
            if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            onClose();
          }} onChange={({ target }) => {
            setSearch(target.value);
            const current = visible.find(({ id }) => id === openId);
            if (current && target.value && !matchesSearch(current, target.value)) setChosen(undefined);
          }} />
        </label>
      </div>
      <div className="ideas-body" ref={body} style={{ "--editor-width": `${width.current}px` } as CSSProperties}>
        <section className="ideas-list" aria-label="Notes" ref={list}>
          {tab === "suggestions" ? (
            <Suggestions project={project} workspace={workspace} control={control} coreStopped={coreStopped} search={search} />
          ) : found.length > 0 ? (
            <IdeaList items={found} openId={openId} checked={new Set(checked.map(({ id }) => id))} related={related} onOpen={open} onBrowse={setChosen} onCheck={control.toggle} />
          ) : (
            <p className="none">{search ? "No note has these words." : "No ideas here yet."}</p>
          )}
        </section>
        {tab !== "suggestions" && (
          <>
            <ResizeHandle
              className="divider"
              label="Editor width"
              title="Drag or use ← → to resize · Double-click to reset"
              aria-controls="idea-detail"
              describe={(value) => `${value} pixels`}
              width={width}
              pane={body}
              property="--editor-width"
              limits={editorWidths}
              side="right"
              room={() => body.current!.clientWidth - listRoom}
              reset={usualWidth()}
              save={async (next) => void (control.editorWidth.current = next)}
            />
            <div id="idea-detail" className="idea-detail">
              {openId && (
                <IdeaEditor
                  key={openId}
                  ideaId={openId}
                  idea={note}
                  isNew={openId === draftId}
                  project={project}
                  workspace={workspace}
                  work={related.get(openId)}
                  control={control}
                  coreStopped={coreStopped}
                  onDelete={() => (note ? remove(note) : setChosen(undefined))}
                />
              )}
            </div>
          </>
        )}
      </div>
      {trouble && <p className="idea-bar" role="alert">{trouble}</p>}
      {last && (
        <div className="idea-bar">
          <span role="status">Deleted “{ideaTitle(last.idea.text)}”</span>
          <Button ref={undo} type="button" className="quiet" disabled={coreStopped} onClick={() => restore(last)}>
            Undo
          </Button>
        </div>
      )}
      {tab !== "suggestions" && checked.length > 0 && (
        <div className="idea-bar">
          <span>{checked.length} selected</span>
          <button type="button" className="quiet" onClick={control.clearChecked}>
            Clear
          </button>
          {/* In the order of the list, which is the order on screen. */}
          <SubmitButton type="button" disabled={coreStopped} onClick={() => control.start(project.id, checked.map(({ id }) => id))}>
            Discuss selected
          </SubmitButton>
        </div>
      )}
    </Dialog>
  );
}

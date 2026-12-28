import { briefLines, isLive, maxMessageLength, resolveAgent, type Discussion, type PassageComment } from "@octave/contracts";
import { useId, useImperativeHandle, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import { flushSync } from "react-dom";
import { useWorkspaceStore } from "../workspace.ts";
import { parkQuestion } from "../handoff/document.ts";
import { isSendShortcut } from "../shortcuts.ts";
import { sendDraft } from "../submissions.ts";
import { Popover } from "../ui/popover.tsx";
import { topicOf } from "./question-topic.ts";
import { openThreads } from "./threads.ts";
import "./questions.css";

interface Props {
  main: Discussion;
  active: Discussion;
  select: (id: string) => void;
}

/** What the queue above the composer needs of the list. */
export interface QuestionList {
  open: (comment: PassageComment) => void;
}

interface OpenQuestionsProps extends Props {
  ref: Ref<QuestionList>;
  message: RefObject<HTMLTextAreaElement | null>;
  review?: () => void;
  /** The action row above the composer, which holds the count at its end. */
  children: (count: ReactNode) => ReactNode;
}

function useThreads(main: Discussion) {
  const discussions = useWorkspaceStore(s => s.workspace!.discussions);
  return openThreads(discussions, main.id);
}

export function ThreadTabs({ main, active, select }: Props) {
  const threads = useThreads(main);
  const runs = useWorkspaceStore(s => s.runs);
  const unread = useWorkspaceStore(s => s.unread);
  const drafts = useWorkspaceStore(s => s.drafts);
  const comments = useWorkspaceStore(s => s.workspace!.comments);
  const designComments = useWorkspaceStore(s => s.workspace!.designComments);
  if (!threads.length) return null;
  return <nav className="focus-tabs" aria-label="Brainstorm threads">
    {[main, ...threads].map(d => {
      const busy = runs.some(run => run.discussionId === d.id && isLive(run.status));
      const state = busy ? "Thinking" : unread.has(d.id) && active !== d ? "New reply" : "";
      const name = d === main ? "Main" : d.title;
      const count = [...comments, ...designComments].filter(({ discussionId }) => discussionId === d.id).length;
      return <button key={d.id} aria-label={count ? `${name}, ${count} queued` : name} aria-pressed={active.id === d.id} title={d.focus?.question ?? "Main"} onClick={() => select(d.id)}>
        <i data-state={state} aria-label={state || undefined} />{name}{count > 0 && ` · ${count}`}{drafts[d.id] && " ✎"}
      </button>;
    })}
  </nav>;
}

/** Words that are in no queue yet. They outlive the editor, the list and the discussion on screen. */
const drafts = new Map<string, string>();

/** The count in the action row, its list, and what a settled thread offers beneath the row. */
export function OpenQuestions({ ref, main, active, select, message, review, children }: OpenQuestionsProps) {
  const threads = useThreads(main);
  const brief = useWorkspaceStore(s => s.workspace!.briefs[main.id]);
  const questions = [...new Set(briefLines(brief?.openQuestions ?? ""))];
  const comments = useWorkspaceStore(s => s.workspace!.comments);
  const queued = comments.filter(({ isQuestion, discussionId }) => isQuestion && (discussionId === main.id || threads.some(({ id }) => id === discussionId)));
  const parked = briefLines(brief?.parked ?? "");
  /** A queued answer keeps its row when the question is parked or settled, so it can still be read, changed or removed. */
  const rows = [...new Set([...questions, ...queued.map(({ quote }) => quote)])];
  const latest = useWorkspaceStore(s => s.runs.findLast(r => r.discussionId === active.id));
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  /** Without an ID, the comment is a new one. */
  const [editing, edit] = useState<{ question: string; commentId: string | undefined }>();
  const [pending, wait] = useState(false);
  /** It stays where it was reported, so opening or closing the list never moves the composer. */
  const [problem, report] = useState<{ place: "list" | "row"; text: string }>();
  const [continued, keep] = useState("");
  const focus = active.focus;
  const settled = focus && latest?.status === "completed" && (!questions.includes(focus.question) || latest.quickReplies?.includes("Finish thread"));

  const keyOf = (question: string) => JSON.stringify([main.id, question]);
  const rowOf = (question: string) => [...list.current?.querySelectorAll("details") ?? []].find(row => row.dataset.question === question);

  async function attempt(work: () => Promise<void>, failure = "Couldn’t complete that action. Check whether the thread is busy and try again.") {
    if (pending) return;
    wait(true);
    report(undefined);
    try {
      await work();
    } catch {
      report({ place: list.current?.matches(":popover-open") ? "list" : "row", text: failure });
    } finally {
      wait(false);
    }
  }

  function go(id: string) {
    list.current?.hidePopover();
    select(id);
  }

  async function send(target: Discussion, text: string) {
    const state = useWorkspaceStore.getState();
    const workspace = state.workspace!;
    const live = state.runs.find(run => run.discussionId === target.id && isLive(run.status));
    const agent = live?.agent ?? resolveAgent(workspace, workspace.projects.find(p => p.id === main.homeProjectId)!, target);
    if (!agent) throw Error();
    const parts = { text: "", commentIds: [] };
    const key = "question-" + target.id;
    const result = live
      ? await sendDraft(key, text, id => window.octave.steerRun(target.id, live.id, id, text, parts))
      : await sendDraft(key, text, id => window.octave.submitMessage(target.id, id, text, agent, parts));
    if (result.status !== "accepted") throw Error();
    go(target.id);
  }

  async function start(question: string) {
    const id = "discussion-" + crypto.randomUUID();
    const label = topicOf(question);
    let title = label;
    for (let n = 2; threads.some(d => d.title === title) || title === "Main"; n++) title = label + " " + n;
    const result = await window.octave.createDiscussion(id, main.homeProjectId, title, { mainId: main.id, question });
    if (result.status !== "accepted") throw Error();
    await send({ ...main, id }, question);
  }

  async function park(question: string) {
    if (!brief) return;
    const next = await parkQuestion(main.id, brief, question);
    if (!next) throw Error();
    useWorkspaceStore.getState().dispatch({ type: "brief", discussionId: main.id, brief: next });
  }

  async function finish() {
    if (!focus) return;
    if ((await window.octave.closeDiscussion(active.id)).status !== "accepted") throw Error();
    go(main.id);
  }

  async function queue(question: string, target: Discussion, comment: PassageComment | undefined, text: string) {
    const next = comment ? { ...comment, text } : { id: `comment-${crypto.randomUUID()}`, discussionId: target.id, entryId: null, isQuestion: true as const, start: 0, end: question.length, quote: question, place: 1, places: 1, text };
    if ((await window.octave.saveComment(next)).status !== "accepted") throw Error();
    drafts.delete(keyOf(question));
    edit(current => current?.question === question ? undefined : current);
    // The list stays for the next answer, and the keyboard stays in it.
    const row = rowOf(question);
    if (!row) return;
    row.open = false;
    if (list.current?.matches(":popover-open")) row.querySelector("summary")?.focus();
  }

  async function remove(question: string, comment: PassageComment) {
    if ((await window.octave.removeComment(comment.discussionId, comment.id)).status !== "accepted") throw Error();
    drafts.delete(keyOf(question));
  }

  function openEditor(question: string, comment?: PassageComment) {
    edit({ question, commentId: comment?.id });
  }

  useImperativeHandle(ref, () => ({
    open(comment) {
      const row = rowOf(comment.quote);
      if (!row) return;
      flushSync(() => openEditor(comment.quote, comment));
      // Before the list shows, so the row does not expand first. Until then its content is hidden, and takes no focus.
      row.open = true;
      list.current!.showPopover();
      row.querySelector("textarea")?.focus();
    },
  }));

  const reviewed = queued.some(({ discussionId }) => discussionId === active.id) ? active : [main, ...threads].find(({ id }) => id === queued[0]?.discussionId);
  function toComposer() {
    list.current?.hidePopover();
    if (reviewed && reviewed !== active) flushSync(() => select(reviewed.id));
    message.current?.focus();
  }

  const inRow = problem?.place === "row" || (problem && !rows.length);
  const alert = <div role="alert">{problem?.text}</div>;
  const nameOf = (discussion: Discussion) => discussion.id === main.id ? "Main" : discussion.title;
  const count = rows.length > 0 && <>
    {questions.length > 0 && <button type="button" className="question-toggle" popoverTarget={listId} aria-label={questions.length + (questions.length === 1 ? " open question" : " open questions")}>
      {questions.length}<span>&nbsp;open<span>&nbsp;question{questions.length === 1 ? "" : "s"}</span></span>
    </button>}
    <Popover id={listId} ref={list} className="popover question-panel" role="dialog" aria-label="Open questions" onKeyDown={event => {
      if (event.key !== "Escape" || !editing) return;
      // The first press leaves the comment, and the next one closes the list.
      event.preventDefault();
      edit(undefined);
    }}>
      {problem?.place === "list" && alert}
      {rows.map(question => {
        const isOpen = questions.includes(question);
        const thread = threads.find(d => d.focus?.question === question);
        const target = thread ?? main;
        const notes = main.questionNotes?.filter(note => note.question === question) ?? [];
        const own = queued.filter(({ quote }) => quote === question);
        const last = own.at(-1);
        const edited = editing?.question === question ? own.find(({ id }) => id === editing.commentId) : undefined;
        // An answer that was sent meanwhile has nothing left to edit.
        const isEditing = editing?.question === question && (editing.commentId === undefined || edited !== undefined);
        const home = last && [main, ...threads].find(({ id }) => id === last.discussionId)!;
        const state = !isOpen ? (parked.includes(question) ? "Parked for later" : "No longer open") : thread ? "Thread open" : "Not started";
        return <details key={question} name="open-question" data-question={question}>
          <summary><div>{question}<small className={thread && "active"}>{thread?.title ?? topicOf(question)} · {state}{notes.length > 0 && ` · ${notes.length} saved`}{home && <> · <span className="question-badge">Queued in {nameOf(home)}</span></>}</small></div></summary>
          {notes.map(({ text }, i) => <div className="question-note" key={i}><small>You · Saved on question</small>{text}</div>)}
          {isEditing ? <CommentEditor key={edited?.id} id={keyOf(question)} saved={edited?.text ?? ""} pending={pending} action={edited ? "Update comment" : `Queue in ${nameOf(target)}`}
            cancel={() => edit(undefined)} submit={text => void attempt(() => queue(question, target, edited, text), "Your comment was not queued. Try again.")} /> : <>
            {own.map(({ id, text }) => <div className="question-note" key={id}>{text}</div>)}
            <div className="focus-actions" role="group" aria-label="Question actions">
              {(isOpen || last) && <button onClick={() => openEditor(question, last)}>{last ? "Edit comment" : "Comment"}</button>}
              {last && <button disabled={pending} onClick={() => void attempt(() => remove(question, last), "The comment was not removed. Try again.")}>Remove</button>}
              {isOpen && <>
                <button disabled={pending} onClick={() => thread ? go(thread.id) : void attempt(() => start(question))}>{thread ? "Resume thread" : "Start thread"}</button>
                {!thread && <button disabled={pending} onClick={() => void attempt(() => send(main, question))}>Discuss in Main</button>}
                <button disabled={pending} onClick={() => void attempt(() => park(question))}>Park for later</button>
              </>}
            </div>
          </>}
        </details>;
      })}
      <footer>
        <span role="status">{queued.length > 0 && `${queued.length} queued`}</span>
        <button onClick={() => { list.current?.hidePopover(); review?.(); }}>Review for Handoff</button>
        <button onClick={toComposer}>{reviewed ? `Review in ${nameOf(reviewed)}` : "Done"}</button>
      </footer>
    </Popover>
  </>;

  return <>
    {children(count)}
    {(settled || inRow) && <div className="question-tray">
      {settled && <div className="focus-actions" role="group" aria-label="Suggested replies">
        <button onClick={() => void attempt(finish)} disabled={pending}>Finish thread</button>
        {continued !== latest.id && <button onClick={event => { keep(latest.id); event.currentTarget.closest("main")?.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus(); }}>Keep discussing</button>}
      </div>}
      {inRow && alert}
    </div>}
  </>;
}

function CommentEditor({ id, saved, action, pending, submit, cancel }: {
  id: string; /** The queued words, or none yet. */ saved: string; action: string; pending: boolean; submit: (text: string) => void; cancel: () => void;
}) {
  const [value, set] = useState(drafts.get(id) ?? saved);
  const disabled = pending || !value.trim();
  return <div className="question-editor">
    <textarea autoFocus aria-label="Comment" rows={2} maxLength={maxMessageLength} placeholder="Add a comment…" value={value} disabled={pending}
      onChange={event => { drafts.set(id, event.target.value); set(event.target.value); }}
      onKeyDown={event => {
        if (!isSendShortcut(event)) return;
        event.preventDefault();
        if (!disabled && !event.repeat) submit(value.trim());
      }} />
    <div>
      <button disabled={pending} onClick={() => { drafts.delete(id); cancel(); }}>Cancel</button>
      <button disabled={disabled} onClick={() => submit(value.trim())}>{action}</button>
    </div>
  </div>;
}

import { isLive, maxMessageLength, resolveAgent, type Discussion, type PassageComment } from "@octave/contracts";
import { Fragment, useId, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import { flushSync } from "react-dom";
import { Icon } from "../controls.tsx";
import { useWorkspaceStore } from "../workspace.ts";
import { parkInPlan, parkQuestion } from "../handoff/document.ts";
import { isSendShortcut } from "../shortcuts.ts";
import { sendDraft } from "../submissions.ts";
import { Popover } from "../ui/popover.tsx";
import { questionGroups, type QuestionGroup } from "./question-groups.ts";
import { topicOf } from "./question-topic.ts";
import { openThreads } from "./threads.ts";
import { Button } from "../ui/button.tsx";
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
        <i data-state={state} aria-label={state || undefined} />{name}{count > 0 && ` · ${count}`}{drafts[d.id] && <Icon name="pen" small />}
      </button>;
    })}
  </nav>;
}

/** One question in the list. The same question can be open in two briefs. */
interface Row {
  key: string;
  question: string;
  /** The brief where the question is open. Undefined for a queued answer whose question is not open any more. */
  group: QuestionGroup | undefined;
}

/** Words that are in no queue yet. They outlive the editor, the list and the discussion on screen. */
const drafts = new Map<string, string>();

/** The count in the action row, its list, and what a settled thread offers beneath the row. */
export function OpenQuestions({ ref, main, active, select, message, review, children }: OpenQuestionsProps) {
  const threads = useThreads(main);
  const brief = useWorkspaceStore(s => s.workspace!.briefs[main.id]);
  const revisions = useWorkspaceStore(s => s.workspace!.briefWork.revisions);
  const implementations = useWorkspaceStore(s => s.workspace!.implementations);
  const groups = useMemo(() => questionGroups({ discussionId: main.id, brief, revisions, implementations }), [main.id, brief, revisions, implementations]);
  const questions = groups.flatMap(group => group.questions);
  const comments = useWorkspaceStore(s => s.workspace!.comments);
  const queued = comments.filter(({ isQuestion, discussionId }) => isQuestion && (discussionId === main.id || threads.some(({ id }) => id === discussionId)));
  const parked = groups.flatMap(group => group.parked);
  const hasBands = groups.length > 1;
  const rowFor = (question: string, group?: QuestionGroup): Row => ({ key: hasBands ? JSON.stringify([group?.briefId, question]) : question, question, group });
  const asking = groups.filter(group => group.questions.length > 0).map(group => ({ id: group.briefId, title: group.title, rows: group.questions.map(question => rowFor(question, group)) }));
  /** A queued answer keeps its row when the question is parked or settled, so it can still be read, changed or removed. */
  const left = [...new Set(queued.map(({ quote }) => quote))].filter(quote => !questions.includes(quote)).map(quote => rowFor(quote));
  // No brief asks what is left, so with several briefs it has a band of its own.
  const sections = !hasBands ? [{ id: undefined, title: "", rows: [...asking.flatMap(section => section.rows), ...left] }]
    : left.length ? [...asking, { id: undefined, title: "No longer open", rows: left }] : asking;
  const rows = sections.flatMap(section => section.rows);
  const latest = useWorkspaceStore(s => s.runs.findLast(r => r.discussionId === active.id));
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  /** Without an ID, the comment is a new one. */
  const [editing, edit] = useState<{ row: string; commentId: string | undefined }>();
  const [pending, wait] = useState(false);
  /** It stays where it was reported, so opening or closing the list never moves the composer. */
  const [problem, report] = useState<{ place: "list" | "row"; text: string }>();
  const [continued, keep] = useState("");
  const focus = active.focus;
  const settled = focus && latest?.status === "completed" && (!questions.includes(focus.question) || latest.quickReplies?.includes("Finish thread"));

  const keyOf = (question: string) => JSON.stringify([main.id, question]);
  const elementOf = (key: string) => [...list.current?.querySelectorAll("details") ?? []].find(row => row.dataset.row === key);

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

  async function park(question: string, briefId: string | undefined) {
    if (!brief) return;
    if (briefId !== undefined) {
      if (!brief.plan || !await parkInPlan(main.id, { ...brief, plan: brief.plan }, briefId, question)) throw Error();
      return;
    }
    const next = await parkQuestion(main.id, brief, question);
    if (!next) throw Error();
    useWorkspaceStore.getState().dispatch({ type: "brief", discussionId: main.id, brief: next });
  }

  async function finish() {
    if (!focus) return;
    if ((await window.octave.closeDiscussion(active.id)).status !== "accepted") throw Error();
    go(main.id);
  }

  async function queue({ key, question }: Row, target: Discussion, comment: PassageComment | undefined, text: string) {
    const next = comment ? { ...comment, text } : { id: `comment-${crypto.randomUUID()}`, discussionId: target.id, entryId: null, isQuestion: true as const, start: 0, end: question.length, quote: question, place: 1, places: 1, text };
    if ((await window.octave.saveComment(next)).status !== "accepted") throw Error();
    drafts.delete(keyOf(question));
    edit(current => current?.row === key ? undefined : current);
    // The list stays for the next answer, and the keyboard stays in it.
    const row = elementOf(key);
    if (!row) return;
    row.open = false;
    if (list.current?.matches(":popover-open")) row.querySelector("summary")?.focus();
  }

  async function remove(question: string, comment: PassageComment) {
    if ((await window.octave.removeComment(comment.discussionId, comment.id)).status !== "accepted") throw Error();
    drafts.delete(keyOf(question));
  }

  function openEditor(row: Row, comment?: PassageComment) {
    edit({ row: row.key, commentId: comment?.id });
  }

  useImperativeHandle(ref, () => ({
    open(comment) {
      const target = rows.find(({ question }) => question === comment.quote);
      const row = target && elementOf(target.key);
      if (!row) return;
      flushSync(() => openEditor(target, comment));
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
  function renderRow(row: Row) {
    const { key, question, group } = row;
    const isOpen = group !== undefined;
    const thread = threads.find(d => d.focus?.question === question);
    const target = thread ?? main;
    const notes = main.questionNotes?.filter(note => note.question === question) ?? [];
    const own = queued.filter(({ quote }) => quote === question);
    const last = own.at(-1);
    const edited = editing?.row === key ? own.find(({ id }) => id === editing.commentId) : undefined;
    // An answer that was sent meanwhile has nothing left to edit.
    const isEditing = editing?.row === key && (editing.commentId === undefined || edited !== undefined);
    const home = last && [main, ...threads].find(({ id }) => id === last.discussionId)!;
    const state = !isOpen ? (parked.includes(question) ? "Parked for later" : "No longer open") : thread ? "Thread open" : "Not started";
    return <details key={key} name="open-question" data-row={key}>
      <summary><div>{question}<small className={thread && "active"}>{thread?.title ?? topicOf(question)} · {state}{notes.length > 0 && ` · ${notes.length} saved`}{home && <> · <span className="question-badge">Queued in {nameOf(home)}</span></>}</small></div></summary>
      {notes.map(({ text }, i) => <div className="question-note" key={i}><small>You · Saved on question</small>{text}</div>)}
      {isEditing ? <CommentEditor key={edited?.id} id={keyOf(question)} saved={edited?.text ?? ""} pending={pending} action={edited ? "Update comment" : `Queue in ${nameOf(target)}`}
        cancel={() => edit(undefined)} submit={text => attempt(() => queue(row, target, edited, text), "Your comment was not queued. Try again.")} /> : <>
        {own.map(({ id, text }) => <div className="question-note" key={id}>{text}</div>)}
        <div className="focus-actions" role="group" aria-label="Question actions">
          {(isOpen || last) && <button onClick={() => openEditor(row, last)}>{last ? "Edit comment" : "Comment"}</button>}
          {last && <Button disabled={pending} onClick={() => attempt(() => remove(question, last), "The comment was not removed. Try again.")}>Remove</Button>}
          {isOpen && <>
            <Button disabled={pending} onClick={() => thread ? go(thread.id) : attempt(() => start(question))}>{thread ? "Resume thread" : "Start thread"}</Button>
            {!thread && <Button disabled={pending} onClick={() => attempt(() => send(main, question))}>Discuss in Main</Button>}
            {!group.isLocked && <Button disabled={pending} onClick={() => attempt(() => park(question, group.briefId))}>Park for later</Button>}
          </>}
        </div>
      </>}
    </details>;
  }

  const count = rows.length > 0 && <>
    {questions.length > 0 && <button type="button" className="question-toggle" popoverTarget={listId} aria-label={questions.length + (questions.length === 1 ? " open question" : " open questions")}>
      <Icon name="question" small />{questions.length}<span>&nbsp;open<span>&nbsp;question{questions.length === 1 ? "" : "s"}</span></span>
    </button>}
    <Popover id={listId} ref={list} className="popover question-panel" role="dialog" aria-label="Open questions" onKeyDown={event => {
      if (event.key !== "Escape" || !editing) return;
      // The first press leaves the comment, and the next one closes the list.
      event.preventDefault();
      edit(undefined);
    }}>
      {problem?.place === "list" && alert}
      {sections.map(({ id, title, rows }) => hasBands
        ? <section key={id ?? ""} className="question-group" aria-label={title}>
          <h3><span>{title}</span><small>{rows.length}</small></h3>
          {rows.map(renderRow)}
        </section>
        : <Fragment key="">{rows.map(renderRow)}</Fragment>)}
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
        <Button onClick={() => attempt(finish)} disabled={pending}>Finish thread</Button>
        {continued !== latest.id && <button onClick={event => { keep(latest.id); event.currentTarget.closest("main")?.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus(); }}>Keep discussing</button>}
      </div>}
      {inRow && alert}
    </div>}
  </>;
}

function CommentEditor({ id, saved, action, pending, submit, cancel }: {
  id: string; /** The queued words, or none yet. */ saved: string; action: string; pending: boolean; submit: (text: string) => Promise<void>; cancel: () => void;
}) {
  const [value, set] = useState(drafts.get(id) ?? saved);
  const button = useRef<HTMLButtonElement>(null);
  const disabled = pending || !value.trim();
  return <div className="question-editor">
    <textarea autoFocus aria-label="Comment" rows={2} maxLength={maxMessageLength} placeholder="Add a comment…" value={value} disabled={pending}
      onChange={event => { drafts.set(id, event.target.value); set(event.target.value); }}
      onKeyDown={event => {
        if (!isSendShortcut(event)) return;
        event.preventDefault();
        if (!event.repeat) button.current!.click();
      }} />
    <div>
      <button disabled={pending} onClick={() => { drafts.delete(id); cancel(); }}>Cancel</button>
      <Button ref={button} disabled={disabled} onClick={() => submit(value.trim())}>{action}</Button>
    </div>
  </div>;
}

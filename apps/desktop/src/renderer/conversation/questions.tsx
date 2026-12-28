import { briefLines, isLive, resolveAgent, type Discussion } from "@octave/contracts";
import { useId, useRef, useState, type ReactNode } from "react";
import { useWorkspaceStore } from "../workspace.ts";
import { parkQuestion } from "../handoff/document.ts";
import { sendDraft } from "../submissions.ts";
import { Popover } from "../ui/popover.tsx";
import "./questions.css";

interface Props {
  main: Discussion;
  active: Discussion;
  select: (id: string) => void;
}

interface OpenQuestionsProps extends Props {
  review?: () => void;
  /** The action row above the composer, which holds the count at its end. */
  children: (count: ReactNode) => ReactNode;
}

function useThreads(main: Discussion) {
  const discussions = useWorkspaceStore(s => s.workspace!.discussions);
  return discussions.filter(d => d.focus?.mainId === main.id && !d.closedAt);
}

export function ThreadTabs({ main, active, select }: Props) {
  const threads = useThreads(main);
  const runs = useWorkspaceStore(s => s.runs);
  const unread = useWorkspaceStore(s => s.unread);
  const drafts = useWorkspaceStore(s => s.drafts);
  if (!threads.length) return null;
  return <nav className="focus-tabs" aria-label="Brainstorm threads">
    {[main, ...threads].map(d => {
      const busy = runs.some(run => run.discussionId === d.id && isLive(run.status));
      const state = busy ? "Thinking" : unread.has(d.id) && active !== d ? "New reply" : "";
      return <button key={d.id} aria-label={d === main ? "Main" : d.title} aria-pressed={active.id === d.id} title={d.focus?.question ?? "Main"} onClick={() => select(d.id)}>
        <i data-state={state} aria-label={state || undefined} />{d === main ? "Main" : d.title}{drafts[d.id] && " ✎"}
      </button>;
    })}
  </nav>;
}

const drafts = new Map<string, string>();

function topic(question: string) {
  const words = question.match(/[\p{L}\p{N}]+/gu) ?? [];
  const word = words.find(w => w.length > 3 && !/^(should|would|could|what|when|where|which|does|will|have|happens|chooses|picks|with|this|that|from|about|their|they|only|also)$/i.test(w)) ?? words.at(-1) ?? question;
  return word.charAt(0).toUpperCase() + word.slice(1, 25);
}

/** The count in the action row, its list, and what a settled thread offers beneath the row. */
export function OpenQuestions({ main, active, select, review, children }: OpenQuestionsProps) {
  const threads = useThreads(main);
  const brief = useWorkspaceStore(s => s.workspace!.briefs[main.id]);
  const questions = [...new Set(briefLines(brief?.openQuestions ?? ""))];
  const latest = useWorkspaceStore(s => s.runs.findLast(r => r.discussionId === active.id));
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const [editing, edit] = useState("");
  const [pending, wait] = useState(false);
  /** It stays where it was reported, so opening or closing the list never moves the composer. */
  const [problem, report] = useState<"list" | "row">();
  const [continued, keep] = useState("");
  const focus = active.focus;
  const settled = focus && latest?.status === "completed" && (!questions.includes(focus.question) || latest.quickReplies?.includes("Finish thread"));

  async function attempt(work: () => Promise<void>) {
    if (pending) return;
    wait(true);
    report(undefined);
    try {
      await work();
    } catch {
      report(list.current?.matches(":popover-open") ? "list" : "row");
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
    const label = topic(question);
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

  const inRow = problem === "row" || (problem && !questions.length);
  const alert = <div role="alert">Couldn’t complete that action. Check whether the thread is busy and try again.</div>;
  const count = questions.length > 0 && <>
    <button type="button" className="question-toggle" popoverTarget={listId} aria-label={questions.length + (questions.length === 1 ? " open question" : " open questions")}>
      {questions.length}<span>&nbsp;open<span>&nbsp;question{questions.length === 1 ? "" : "s"}</span></span>
    </button>
    <Popover id={listId} ref={list} className="popover question-panel" role="dialog" aria-label="Open questions" onKeyDown={event => {
      if (event.key !== "Escape" || !editing) return;
      // The first press leaves the comment, and the next one closes the list.
      event.preventDefault();
      edit("");
    }}>
      {problem === "list" && alert}
      {questions.map(question => {
        const thread = threads.find(d => d.focus?.question === question);
        const target = thread ?? main;
        const notes = main.questionNotes?.filter(note => note.question === question) ?? [];
        const key = JSON.stringify([main.id, question]);
        return <details key={key} name="open-question">
          <summary><div>{question}<small className={thread && "active"}>{thread?.title ?? topic(question)} · {thread ? "Thread open" : "Not started"}{notes.length > 0 && ` · ${notes.length} saved`}</small></div></summary>
          {notes.map(({ text }, i) => <div className="question-note" key={i}><small>You · Saved on question</small>{text}</div>)}
          {editing === question ? <CommentEditor id={key} pending={pending} target={thread?.title ?? "Main"} cancel={() => edit("")} submit={(text, post) => void attempt(async () => {
            if (post) await send(target, `Question: ${question}\n\n${text}`);
            else if ((await window.octave.saveQuestionComment(main.id, question, text)).status !== "accepted") throw Error();
            drafts.delete(key);
            edit("");
          })} /> : <div className="focus-actions">
            <button onClick={() => edit(question)}>Comment</button>
            <button disabled={pending} onClick={() => thread ? go(thread.id) : void attempt(() => start(question))}>{thread ? "Resume thread" : "Start thread"}</button>
            {!thread && <button disabled={pending} onClick={() => void attempt(() => send(main, question))}>Discuss in Main</button>}
            <button disabled={pending} onClick={() => void attempt(() => park(question))}>Park for later</button>
          </div>}
        </details>;
      })}
      <button onClick={() => { list.current?.hidePopover(); review?.(); }}>Review for Handoff</button>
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

function CommentEditor({ id, target, pending, submit, cancel }: {
  id: string; target: string; pending: boolean; submit: (text: string, post: boolean) => void; cancel: () => void;
}) {
  const [value, set] = useState(drafts.get(id) ?? "");
  const disabled = pending || !value.trim();
  return <div className="question-editor">
    <textarea autoFocus aria-label="Comment" rows={2} placeholder="Add a comment…" value={value} disabled={pending}
      onChange={event => { drafts.set(id, event.target.value); set(event.target.value); }}
      onKeyDown={event => { if (!disabled && event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit(value.trim(), true); }} />
    <div>
      <button disabled={pending} onClick={() => { drafts.delete(id); cancel(); }}>Cancel</button>
      <button disabled={disabled} onClick={() => submit(value.trim(), false)}>Save on question</button>
      <button disabled={disabled} onClick={() => submit(value.trim(), true)}>Send to {target}</button>
    </div>
  </div>;
}

import { BriefPlan, BriefTypeField } from "./plan.tsx";
import { useWorkspaceFields } from "../workspace.ts";
import { useEntryIds } from "../conversation/selectors.ts";
import { briefLines, documentText, includedDecisions, maxBriefLength, type Brief, type BriefResults, type BriefUpdate, type DesignRevision, type Discussion } from "@octave/contracts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useCommenting } from "../comments.tsx";
import { Icon } from "../controls.tsx";
import { commentsOf } from "../draft-message.ts";
import { currentHandoff } from "../handoff/current.ts";
import { DesignPicture } from "../handoff/design-choice.tsx";
import { conflictText, saveDocument } from "../handoff/save-document.ts";
import { isRunning } from "../handoff/words.ts";
import { Markdown } from "../markdown.tsx";
import type { DiscussionPanes } from "../panes.ts";
import { formatAge } from "../quota-text.ts";
import { RightPane } from "../right-pane.tsx";
import type { StudioControl } from "../studio/use-studio.ts";
import { SubmitButton } from "../ui/submit-button.tsx";
import type { BriefControl } from "./use-brief.ts";
import "./brief.css";

const widths = { min: 350, max: 1100 };

interface BriefPaneProps {
  discussion: Discussion;
  control: BriefControl;
  studio: StudioControl;
  panes: DiscussionPanes;
  coreStopped: boolean;
  onBrief: (brief: Brief) => void;
  /** With an ID, that brief of the plan. */
  onHandoff: (briefId?: string) => void;
  onOpenSession: (discussionId: string) => void;
}

/** The brief that the agent maintains, beside its discussion. The person reads, comments and edits. Approval has its own dialog. */
export function BriefPane({ discussion, control, studio, panes, coreStopped, onBrief, onHandoff, onOpenSession }: BriefPaneProps) {
  const workspace = useWorkspaceFields(({ designs, briefs, briefWork, projects, decisions, comments }) => ({ designs, briefs, briefWork, projects, decisions, comments }));
  const { id } = discussion;
  const page = useRef<HTMLDivElement>(null);
  const { brief, approved, designs, updates, latest, lastRevision, isApproved } = currentHandoff(workspace, discussion);
  const { updateId, edit, wanted } = control.view(id);
  const text = documentText(brief);
  const last = updates.at(-1);
  const lastByAgent = last?.author === "agent" && !last.isFirst ? last : undefined;
  const shown = edit ? undefined : updates.find((update) => update.id === updateId);
  const changes = useChanges(shown);
  /** An older change shows the text as it was then, and the comments belong to the text of today. */
  const isPast = shown !== undefined && shown !== last;
  const decisions = includedDecisions({ discussion, decisions: workspace.decisions, brief });

  const ids = useEntryIds(id);
  const comments = useMemo(() => commentsOf(workspace.comments, ids, id), [workspace.comments, ids, id]);
  const own = useMemo(() => comments.filter(({ entryId, isQuestion }) => entryId === null && !isQuestion), [comments]);
  const commenting = useCommenting({
    surface: "brief", discussionId: id, comments: own, message: control.message, coreStopped,
    thread: { ref: page, older: null, loadOlder: () => Promise.resolve(false), hold: () => {}, scrollTo: (top) => page.current!.scrollTo({ top }) },
  });
  const noteProblem = commenting.submission.reason ?? "";
  const { setNoteProblem, change } = control;
  useLayoutEffect(() => {
    setNoteProblem(noteProblem);
    return () => setNoteProblem("");
  }, [noteProblem, setNoteProblem]);
  useEffect(() => {
    if (!wanted) return;
    change(id, { wanted: undefined });
    commenting.reveal(wanted);
  }, [wanted]);

  const [saving, setSaving] = useState(false);
  const isLocked = coreStopped || saving;
  const save = async () => {
    if (!edit || isLocked) return;
    setSaving(true);
    const result = await saveDocument(id, brief, edit.text, edit.agentVersion, edit.type === "experiment" ? discussion.title : undefined);
    setSaving(false);
    if (result.status === "saved") {
      onBrief(result.brief);
      change(id, { edit: undefined, updateId: undefined });
    } else change(id, { edit: { ...edit, ...(result.status === "conflict" ? { agentVersion: result.agentVersion, problem: conflictText } : { problem: result.problem }) } });
  };

  const isEmpty = text === "";
  const questions = briefLines(brief.openQuestions).length;
  const progress = edit ? "Editing draft"
    : isRunning(latest) ? "Drafting…"
    : !brief.goal.trim() ? "Add a goal"
    : questions > 0 ? `${questions} open ${questions === 1 ? "question" : "questions"}`
    : "Ready for handoff";

  const state = isPast ? `As of ${new Date(shown.updatedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}`
    : isApproved ? `Ready ${lastRevision!.number} · Approved`
    : `Draft${lastRevision ? `, changed since Ready ${lastRevision.number}` : ""}`;

  if (brief.plan) return <RightPane className="brief-pane" label="Brief" resizeLabel="Resize brief" initialWidth={panes.briefWidth ?? Math.round(window.innerWidth * 0.53)} limits={widths} onWidth={async next => panes.setBriefWidth(next)} onClose={() => control.close(id)}>
    <BriefPlan commenting={commenting} comments={own} page={page} discussion={discussion} plan={brief.plan} control={control} disabled={coreStopped} onClose={() => control.close(id)} onHandoff={onHandoff} onOpenSession={onOpenSession}/>
  </RightPane>;

  return (
    <RightPane className="brief-pane" label="Brief" resizeLabel="Resize brief" initialWidth={panes.briefWidth ?? Math.max(widths.min, Math.round(window.innerWidth * 0.4))} limits={widths} onWidth={async (next) => panes.setBriefWidth(next)} onClose={() => control.close(id)}>
      <header>
        <h2>Brief</h2>
        {isPast && <button type="button" className="quiet" onClick={() => change(id, { updateId: undefined })}>Show current</button>}
        {!isPast && lastByAgent && <button type="button" className="quiet" aria-pressed={shown !== undefined} disabled={edit !== undefined} onClick={() => change(id, { updateId: shown ? undefined : lastByAgent.id })}>Changes</button>}
        {edit && <button type="button" className="quiet" disabled={saving} onClick={() => change(id, { edit: undefined })}>Cancel</button>}
        {!isPast && (
          <SubmitButton type="button" className="quiet" shortcut={edit !== undefined} disabled={isLocked || (edit !== undefined && !edit.text.trim())} isWorking={saving} workingText={edit && "Saving"} onClick={() => (edit ? save() : change(id, { updateId: undefined, edit: { text, agentVersion: brief.agentVersion, problem: "" } }))}>
            {edit ? "Save" : "Edit"}
          </SubmitButton>
        )}
        <button type="button" className="quiet" aria-label="Close brief" title="Close brief (Esc)" onClick={() => control.close(id)}><Icon name="close" /></button>
      </header>
      <div className="brief-page" ref={page} role="region" aria-label="Brief text" tabIndex={0} onClick={commenting.onClick} onMouseMove={commenting.onMouseMove}>
        <div className="brief-column">
          {edit ? (
            <>
              {edit.problem && <p className="problem" role="alert">{edit.problem}</p>}
              <BriefTypeField value={edit.type ?? "implementation"} disabled={isLocked} change={type => change(id, { edit: { ...edit, type } })}/>
              <textarea
                aria-label="Edit brief"
                autoFocus
                readOnly={isLocked}
                maxLength={maxBriefLength}
                value={edit.text}
                onChange={({ target }) => change(id, { edit: { ...edit, text: target.value } })}
              />
            </>
          ) : isEmpty ? (
            <div className="brief-empty">
              <h1>No brief yet</h1>
              <p>The agent writes it here once your use case and direction are clear, and updates it as you decide more.</p>
              <p>Say “start the brief” to have it now, or “let’s keep exploring” to wait.</p>
            </div>
          ) : (
            <>
              <small>Implementation · {state}{!isPast && last && <> · {last.author === "user" ? "Edited by you" : <>Updated <Age time={last.updatedAt} /></>}</>}</small>
              {!isPast && <small>Select text to comment</small>}
              <h1>{discussion.title}</h1>
              {isPast ? (
                changes?.status === "loaded" ? <div inert className="brief-past"><Markdown text={changes.text} entryId={null} comments={undefined} before={changes.before} /></div>
                : changes && <p className="problem" role="alert">This change could not be loaded. Close the brief and try again.</p>
              ) : <Markdown text={text} entryId={null} comments={own} before={changes?.status === "loaded" ? changes.before : undefined} />}
              {!isPast && decisions.length > 0 && (
                <section aria-label="Decisions" className="brief-decisions">
                  <h2>Decisions</h2>
                  <ul>{decisions.map(({ id: decisionId, text: words, rationale }) => <li key={decisionId}>{words}{rationale && ` · ${rationale}`}</li>)}</ul>
                </section>
              )}
              {!isPast && approved.map(page => <Design key={page.id} revision={page} label={designs.label(page)} onOpen={() => studio.open(page)} />)}
            </>
          )}
          {commenting.note}
        </div>
      </div>
      <footer>
        {comments.length > 0 ? (
          <button type="button" className="quiet pending" title="Go to your message" onClick={() => control.message.current?.focus()}>{comments.length} {comments.length === 1 ? "comment" : "comments"} in your message</button>
        ) : <span>{progress}</span>}
        <SubmitButton type="button" className={isEmpty && !edit ? "outline" : "primary review-handoff"} anywhere shortcut={!edit} disabled={edit !== undefined || coreStopped} onClick={() => {
          // The person comes back to the text that they may have changed there.
          change(id, { updateId: undefined });
          onHandoff();
        }}>
          {isEmpty && !edit ? "Draft handoff" : "Review handoff"}
        </SubmitButton>
      </footer>
    </RightPane>
  );
}

/** The text before and after one change. Undefined until it is there. */
function useChanges(update: BriefUpdate | undefined) {
  const [loaded, setLoaded] = useState<{ id: string; result: BriefResults["brief.changes"] | { status: "failed" } }>();
  const updateId = update?.id;
  useEffect(() => {
    if (updateId === undefined) return;
    let isCurrent = true;
    window.octave.briefs.changes(updateId).catch(() => ({ status: "failed" as const })).then((result) => isCurrent && setLoaded({ id: updateId, result }));
    return () => {
      isCurrent = false;
    };
    // The same change grows while its agent works.
  }, [updateId, update?.updatedAt]);
  return loaded?.id === updateId ? loaded?.result : undefined;
}

function Age({ time }: { time: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [time]);
  return formatAge(Date.parse(time), Math.max(now, Date.parse(time)));
}

function Design({ revision, label, onOpen }: { revision: DesignRevision; label: string; onOpen: () => void }) {
  return (
    <button type="button" className="brief-design-row" title="Open in Design Studio" onClick={onOpen}>
      <DesignPicture revision={revision} />
      <span><strong>{revision.title}</strong><small>Studio · {label}</small></span>
      <small><Icon name="check" small /> Approved</small>
    </button>
  );
}

import { BriefPlan, BriefTypeField } from "./plan.tsx";
import { useWorkspaceFields } from "../workspace.ts";
import { useEntryIds } from "../conversation/selectors.ts";
import { documentText, emptyBrief, maxBriefLength, outlineOf, type Brief, type Discussion } from "@octave/contracts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useCommenting } from "../comments.tsx";
import { Icon } from "../controls.tsx";
import { commentsOf } from "../draft-message.ts";
import { currentHandoff } from "../handoff/current.ts";
import { saveFirstBrief } from "../handoff/save-document.ts";
import { isRunning } from "../handoff/words.ts";
import { Markdown } from "../markdown.tsx";
import type { DiscussionPanes } from "../panes.ts";
import { RightPane } from "../right-pane.tsx";
import { Button } from "../ui/button.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import type { BriefControl } from "./use-brief.ts";
import "./brief.css";

const widths = { min: 350, max: 1100 };

interface BriefPaneProps {
  discussion: Discussion;
  control: BriefControl;
  panes: DiscussionPanes;
  coreStopped: boolean;
  /** With an ID, that brief. Otherwise the first one, which is not written yet. */
  onHandoff: (briefId?: string) => void;
  onOpenSession: (discussionId: string) => void;
}

/** The briefs of a discussion, beside it. The first one already has the list and the document that several have. */
export function BriefPane({ discussion, control, panes, coreStopped, onHandoff, onOpenSession }: BriefPaneProps) {
  const workspace = useWorkspaceFields(({ briefs, briefWork, implementations, comments }) => ({ briefs, briefWork, implementations, comments }));
  const { id } = discussion;
  const page = useRef<HTMLDivElement>(null);
  const saved = workspace.briefs[id];
  const plan = saved?.plan;
  const { wanted } = control.view(id);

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

  const launched = new Set(workspace.implementations.flatMap(({ isDropped, scope }) => (!isDropped && scope.type === "brief" ? [scope.revisionId] : [])));
  // Every brief is part of a plan by the time it is here. What is not could not be converted.
  const isOld = !plan && outlineOf(saved, { title: discussion.title, revisions: workspace.briefWork.revisions.filter(({ discussionId }) => discussionId === id), launched }) !== undefined;
  const close = () => control.close(id);

  return (
    <RightPane className="brief-pane" label="Brief" resizeLabel="Resize brief" initialWidth={panes.briefWidth ?? Math.max(widths.min, Math.round(window.innerWidth * 0.53))} limits={widths} onWidth={async (next) => panes.setBriefWidth(next)} onClose={close}>
      {plan ? <BriefPlan commenting={commenting} comments={own} waiting={comments.length} page={page} discussion={discussion} plan={plan} control={control} disabled={coreStopped} onClose={close} onHandoff={onHandoff} onOpenSession={onOpenSession} />
        : isOld ? <OldBrief brief={saved ?? emptyBrief} discussion={discussion} page={page} disabled={coreStopped} onClose={close} />
        : <FirstBrief discussion={discussion} control={control} page={page} disabled={coreStopped} onClose={close} onHandoff={() => onHandoff()} />}
    </RightPane>
  );
}

interface EmptyProps {
  discussion: Discussion;
  page: React.RefObject<HTMLDivElement | null>;
  disabled: boolean;
  onClose: () => void;
}

const CloseBrief = ({ onClose }: { onClose: () => void }) => <button type="button" className="quiet" aria-label="Close brief" title="Close brief (Esc)" onClick={onClose}><Icon name="close" /></button>;

function FirstBrief({ discussion, control, page, disabled, onClose, onHandoff }: EmptyProps & { control: BriefControl; onHandoff: () => void }) {
  const workspace = useWorkspaceFields(({ designs, briefs, briefWork, projects, decisions, implementations }) => ({ designs, briefs, briefWork, projects, decisions, implementations }));
  const { id, title } = discussion;
  const { edit } = control.view(id);
  const { change } = control;
  const { approved, latest } = currentHandoff(workspace, discussion);
  const [saving, setSaving] = useState(false);
  const isLocked = disabled || saving;
  const save = async () => {
    if (!edit || isLocked) return;
    setSaving(true);
    const result = await saveFirstBrief({
      discussionId: id, saved: workspace.briefs[id], title, type: edit.type, text: edit.text,
      revisions: workspace.briefWork.revisions.filter(({ discussionId }) => discussionId === id),
      mockups: [...new Set(approved.map(({ directionId }) => directionId))],
    });
    setSaving(false);
    // In a conflict the words stay. They go on beside the brief that came first.
    if (result.status === "saved") change(id, { edit: undefined, briefId: undefined, updateId: undefined });
    if (result.status === "failed") change(id, { edit: { ...edit, problem: result.problem } });
  };
  return (
    <>
      <header>
        <h2>Briefs</h2>
        {edit && <button type="button" className="quiet" disabled={saving} onClick={() => change(id, { edit: undefined })}>Cancel</button>}
        <SubmitButton type="button" className="quiet" shortcut={edit !== undefined} disabled={isLocked || (edit !== undefined && !edit.text.trim())} isWorking={saving} workingText={edit && "Saving"} onClick={() => (edit ? save() : change(id, { edit: { type: "implementation", text: "", problem: "" } }))}>
          {edit ? "Save" : "Edit"}
        </SubmitButton>
        <CloseBrief onClose={onClose} />
      </header>
      <div className="brief-page" ref={page} role="region" aria-label="Brief text" tabIndex={0}>
        <div className="brief-column">
          {edit ? (
            <>
              {edit.problem && <p className="problem" role="alert">{edit.problem}</p>}
              <BriefTypeField value={edit.type} disabled={isLocked} change={(type) => change(id, { edit: { ...edit, type } })} />
              <textarea aria-label="Edit brief" autoFocus readOnly={isLocked} maxLength={maxBriefLength} value={edit.text} onChange={({ target }) => change(id, { edit: { ...edit, text: target.value } })} />
            </>
          ) : (
            <div className="brief-empty">
              <h1>No brief yet</h1>
              <p>The agent writes it here once your use case and direction are clear, and updates it as you decide more.</p>
              <p>Say “start the brief” to have it now, or “let’s keep exploring” to wait.</p>
            </div>
          )}
        </div>
      </div>
      <footer>
        <span>{edit ? "Editing draft" : isRunning(latest) ? "Drafting…" : ""}</span>
        <SubmitButton type="button" className="outline" anywhere shortcut={!edit} disabled={edit !== undefined || disabled} onClick={onHandoff}>Draft handoff</SubmitButton>
      </footer>
    </>
  );
}

/** One from before every brief was part of a plan, which could not become one. It can be read, and nothing changes it until that worked. */
function OldBrief({ brief, discussion, page, disabled, onClose }: EmptyProps & { brief: Brief }) {
  const [hasFailed, setHasFailed] = useState(false);
  const retry = async () => {
    setHasFailed(false);
    const result = await window.octave.briefs.convert(discussion.id).catch(() => undefined);
    // Otherwise the event with the plan replaces this.
    if (result?.status !== "accepted") setHasFailed(true);
  };
  return (
    <>
      <header>
        <h2>Briefs</h2>
        <CloseBrief onClose={onClose} />
      </header>
      <div className="brief-page" ref={page} role="region" aria-label="Brief text" tabIndex={0}>
        <div className="brief-column">
          <div className="brief-old" role="alert">
            <p><strong>{hasFailed ? "It still could not be prepared for editing." : "This brief could not be prepared for editing."}</strong><br />Everything in it is unchanged. You can read it here and try again.</p>
            <Button type="button" className="outline" disabled={disabled} workingText="Trying" onClick={retry}>Try again</Button>
          </div>
          <h1>{discussion.title}</h1>
          <Markdown text={documentText(brief)} entryId={null} comments={undefined} />
        </div>
      </div>
    </>
  );
}

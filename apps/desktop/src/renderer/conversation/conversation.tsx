import type { WorkspaceState } from "../workspace-state.ts";
import { unreadableNote } from "../agent-choice.tsx";
import { useEntryIds } from "./selectors.ts";
import { instructions } from "@octave/agent-acp/instructions";
import { useThreadScroll } from "./use-thread-scroll.ts";
import { MessageColumn } from "../file-preview.tsx";
import { ExperimentWorkspace } from "../implementation/experiment.tsx";
import { experimentOf, isPreparing, resolveAgent, type Discussion, type Project, type PassageComment } from "@octave/contracts";
import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "../controls.tsx";
import { BriefNotice } from "../brief/brief-notice.tsx";
import type { BriefControl } from "../brief/use-brief.ts";
import { CommentChips, useCommenting } from "../comments.tsx";
import { commentsOf } from "../draft-message.ts";
import { useSourceJump } from "../ideas/source-jump.ts";
import { ConversationTools } from "../ideas/conversation-tools.tsx";
import type { IdeasControl } from "../ideas/use-ideas.ts";
import type { OnFold } from "../implementation/approved-brief.tsx";
import { ImplementationIntroduction, ImplementationState } from "../implementation/implementation-view.tsx";
import { explainSilence } from "../implementation/words.ts";
import type { DiscussionPanes } from "../panes.ts";
import { ReplySources } from "../reply-sources/reply-sources.tsx";
import type { KnowledgeByReply } from "../reply-sources/use-reply-knowledge.ts";
import { Approvals } from "../studio/approvals.tsx";
import { DesignCommentChips, StudioLineChips } from "../studio/comment-chips.tsx";
import { ReplyDesigns } from "../studio/reply-designs.tsx";
import { LatestReply } from "../studio/latest-reply.tsx";
import { StudioButton, useStudioCursor } from "../studio/studio-button.tsx";
import { designsOf } from "../studio/studio-state.ts";
import type { StudioControl } from "../studio/use-studio.ts";
import { useWorkspaceFields, useWorkspaceStore } from "../workspace.ts";
import { Header, type HeaderActions } from "./header.tsx";
import { CodeCommentChips, useDraftCodeComments } from "../review/draft-comments.tsx";
import { TurnChanges } from "../review/turn-changes.tsx";
import { QueuedMessages, UndeliveredMessages } from "../undelivered.tsx";
import { Composer } from "./composer.tsx";
import { MessageThread } from "./message-thread.tsx";
import { useDiscussionActivity } from "./activity.ts";

import { OpenQuestions, ThreadTabs, type QuestionList } from "./questions.tsx";

interface ConversationProps {
  main?: Discussion;
  onThread?: (id: string) => void;
  discussion: Discussion;
  project: Project;
  coreStopped: boolean;
  isNew: boolean;
  selectProblem: (state: WorkspaceState) => string;
  ideas: IdeasControl;
  studio: StudioControl;
  replyKnowledge: KnowledgeByReply;
  brief: BriefControl;
  panes: DiscussionPanes;
  actions: HeaderActions;
  onPlanning: (discussionId: string) => void;
  onNewIdea: (projectId: string) => void;
  onOpenIdea: (id: string) => void;
}

export function Conversation({ discussion, main = discussion, onThread, project, coreStopped, isNew, selectProblem, ideas, studio, replyKnowledge, brief, panes, actions, onPlanning, onNewIdea, onOpenIdea }: ConversationProps) {
  const workspace = useWorkspaceFields(({ defaultAgent, older, unreadable, comments, codeComments, designComments, designs, catalog, pinnedModels, quotas, steers }) => ({ defaultAgent, older, unreadable, comments, codeComments, designComments, designs, catalog, pinnedModels, quotas, steers }));
  const { id } = discussion;
  const implementation = useWorkspaceStore(state => state.workspace?.implementations.find(work => work.discussionId === id));
  const dispatch = useWorkspaceStore(state => state.dispatch);
  const agent = resolveAgent(workspace, project, discussion);
  const isUnreadable = workspace.unreadable?.includes(id) === true;
  const blocked = isUnreadable ? unreadableNote : implementation && explainSilence(implementation);
  const activity = useDiscussionActivity(workspace, id);
  const { runs, steers, undelivered, queued, live, isSettling, backendName } = activity;
  /** Its text returns to the draft with events that can come after the answer, so the card has to be gone first. */
  const [editedId, setEditedId] = useState<string>();
  const isEditing = steers.some((steer) => steer.id === editedId);
  const [replySlot, setReplySlot] = useState<HTMLDivElement | null>(null);
  const latest = runs.at(-1);
  const older = workspace.older[id] ?? null;
  const thread = useThreadScroll({ discussionId: id, older, firstRunId: runs[0]?.id, onHistory: (page) => dispatch({ type: "history", discussionId: id, before: older, page }) });
  // Text that arrives changes no order, but another number of entries can.
  const ids = useEntryIds(id);
  const comments = useMemo(() => commentsOf(workspace.comments, ids, id), [workspace.comments, ids, id]);
  const codeComments = useDraftCodeComments(id, workspace.codeComments);
  const { message } = brief;
  useStudioCursor({ discussion: main, control: studio, message });
  const designComments = useMemo(() => workspace.designComments.filter(({ discussionId }) => discussionId === id), [workspace.designComments, id]);
  const designs = useMemo(() => designsOf(workspace.designs, main.id), [workspace.designs, main.id]);
  const selected = studio.selected(designs, main.id);
  const studioLines = studio.lines(designs, main.id);
  const commenting = useCommenting({
    discussionId: id, comments, thread, message, coreStopped,
    onSaveIdea: ({ id: commentId, entryId, quote, start }, words) => ideas.saveFrom(project.id, `idea-${commentId}`, words || quote, { discussionId: id, entryId, quote, start }),
  });
  const questions = useRef<QuestionList>(null);
  const openInConversation = (comment: PassageComment) => (comment.isQuestion ? questions.current?.open(comment) : comment.entryId === null ? brief.reveal(comment) : commenting.reveal(comment));
  const [findingsProblem, setFindingsProblem] = useState("");
  const unsaved = brief.noteProblem || findingsProblem;
  const passageDraft = commenting.submission.comments && unsaved ? { reason: unsaved } : commenting.submission;
  useSourceJump(thread, ideas.jump?.source.discussionId === id ? ideas.jump : undefined, ideas.clearJump);
  const removeComment = (comment: PassageComment) => {
    // The chip stays when this fails, so it always shows what will be sent.
    void window.octave.removeComment(id, comment.id).catch(() => {});
    message.current?.focus();
  };

  const experiment = experimentOf(implementation);
  return <ExperimentWorkspace work={implementation} discussionId={id} open={onPlanning} launch={actions.onExperiment} agent={agent} comments={comments} message={message} coreStopped={coreStopped} onNoteProblem={setFindingsProblem} onFile={(from, target, image) => panes.show(id, { type: "file", target, image, ...(from !== id && { from }) })}>{({ show, close, visible, reveal }) => {
  // The expanded Studio covers the pane.
  const openComment = (comment: PassageComment) => { if (studio.view(main.id).isWide || !reveal(comment)) openInConversation(comment); };
  const actionRow = (end?: ReactNode) => (
    <ConversationTools discussion={discussion} control={ideas} coreStopped={coreStopped} onNewIdea={onNewIdea} onOpenIdea={onOpenIdea} end={end}>
      {!implementation && !discussion.focus && <button type="button" className="quiet" aria-label="Experiment Handoff…" title="Experiment Handoff…" onClick={() => show({ mode: "brief" })}><Icon name="experiment" /> <span>Experiment Handoff…</span></button>}
      {implementation && <StudioButton discussion={main} control={studio} />}
    </ConversationTools>
  );

  return (
    <main className="conversation">
      <Header
        message={message}
        studio={studio}
        discussion={main}
        implementation={implementation}
        panes={panes}
        isWorking={live !== undefined || isSettling || (implementation !== undefined && isPreparing(implementation))}
        coreStopped={coreStopped}
        selectProblem={selectProblem}
        actions={experiment ? { ...actions, onScope: () => visible ? close() : show({ mode: "results" }) } : actions}
      />
      {studio.view(main.id).isWide && studio.view(main.id).isTalking && <div className="talk-head"><span>Conversation</span><button type="button" className="outline" title="Back to the map (Esc)" onClick={() => studio.update(main.id, () => ({ isTalking: false }))}>Close</button></div>}
      {!implementation && onThread && <ThreadTabs main={main} active={discussion} select={onThread} />}
      <div className="thread" data-testid="thread" role="region" aria-label="Messages" tabIndex={0} ref={thread.ref} onScroll={thread.onScroll} onClick={commenting.onClick} onMouseMove={commenting.onMouseMove}>
        <MessageColumn discussionId={id} open={(target, image) => panes.show(id, { type: "file", target, image })}>
          {older === null ? (
            implementation ? (
              experiment ? <h1>{experiment.started ? "Implementation" : "Experiment"} · {implementation.scope.title}</h1> : <ImplementationIntroduction implementation={implementation} disabled={coreStopped} isUnderway={runs.length > 0} panes={panes} onFold={thread.preserveDuring} onScope={actions.onScope} onPlanning={onPlanning} />
            ) : <h1>{discussion.focus?.question ?? discussion.title}</h1>
          ) : (
            <button className="quiet earlier" onClick={() => void thread.loadOlder()}>
              Show earlier messages
            </button>
          )}
          {isUnreadable && <p className="status interrupted" role="alert">Octave cannot read the messages of this discussion. They are still saved, and Octave leaves them as they are. Your draft and all other discussions work as usual.</p>}
          {!isUnreadable && runs.length === 0 && !implementation && discussion.isTitleProvisional && <p className="first-thought">Start with your first thought. The agent will suggest a title you can change at any time.</p>}
          {older === null && !isUnreadable && (
            <SystemPrompt onFold={thread.preserveDuring}>
              {implementation ? instructions.implementation : instructions.discussion}
            </SystemPrompt>
          )}
          <MessageThread
            discussionId={id}
            activity={activity}
            thread={thread}
            comments={comments}
            agent={agent}
            coreStopped={coreStopped}
            blocked={blocked !== undefined}
            afterReply={(runId) => (
              <>
                {implementation && experiment?.started !== false && <TurnChanges discussionId={id} runId={runId} panes={panes} />}
                <ReplyDesigns runId={runId} discussionId={main.id} designs={workspace.designs} control={studio} />
                {latest?.id === runId && latest.quickReplies && <div ref={setReplySlot} data-reply={runId} />}
              </>
            )}
            footer={(runId) => <>{experiment && !experiment.started && <button className="quiet" onClick={() => show({ mode: "results" })}>Open latest findings</button>}<ReplySources runId={runId} discussionId={id} knowledge={replyKnowledge.get(runId)} panes={panes} /></>}
            afterRun={(runId) => (
              <>
                <BriefNotice discussionId={main.id} runId={runId} control={brief} />
                <Approvals discussion={discussion} runId={runId} control={studio} />
              </>
            )}
          />
          <UndeliveredMessages
            steers={undelivered}
            live={live}
            agent={agent}
            disabled={coreStopped || isSettling}
            nameOf={(runId) => backendName(runs.find((run) => run.id === runId))}
            onEditing={setEditedId}
            onEdited={() => message.current?.focus()}
          />
          <QueuedMessages
            steers={queued}
            live={live}
            agent={agent}
            isBlocked={undelivered.some(({ status }) => status === "uncertain")}
            coreStopped={coreStopped}
            onEditing={setEditedId}
            onEdited={() => message.current?.focus()}
          />
          {commenting.note}
        </MessageColumn>
      </div>
      <div className="message-area">
        {studio.view(main.id).isWide && <LatestReply discussionId={id} onOpen={() => studio.update(main.id, () => ({ isTalking: true }))} />}
        {studio.view(main.id).isWide && <p className="review-end" role="status">{studio.view(main.id).after}</p>}
        <CommentChips comments={comments} disabled={coreStopped || !commenting.submission.comments || !!unsaved} onOpen={openComment} onRemove={removeComment}>
          {codeComments.length + designComments.length + studioLines.length > 0 && (
            <>
              <DesignCommentChips comments={designComments} revisions={workspace.designs.revisions} control={studio} disabled={coreStopped} />
              <StudioLineChips lines={studioLines} discussionId={main.id} control={studio} disabled={coreStopped} />
              {codeComments.length > 0 && <CodeCommentChips onOpen={(commentId) => panes.showComment(id, commentId)} discussionId={id} comments={codeComments} disabled={coreStopped} />}
            </>
          )}
        </CommentChips>
        {implementation && <ImplementationState implementation={implementation} disabled={coreStopped || (implementation.issue?.code === "writer-unconfirmed" && (live !== undefined || isSettling))} isUnderway={runs.length > 0} onContinue={actions.onQuickFix} />}
        {!implementation && onThread ? <OpenQuestions ref={questions} message={message} review={actions.onHandoff} main={main} active={discussion} select={onThread}>{actionRow}</OpenQuestions> : actionRow()}
        <Composer
          replySlot={replySlot}
          permissions={implementation ? project : undefined}
          discussion={discussion}
          agent={agent}
          projectAgent={resolveAgent(workspace, project, { agent: null })}
          catalog={workspace.catalog}
          pins={workspace.pinnedModels}
          quotas={workspace.quotas}
          passageDraft={passageDraft}
          codeComments={codeComments}
          studio={{ commentCount: designComments.length, choiceCount: studioLines.length, collect: () => studio.collect(main.id) }}
          selected={selected?.design}
          withSelected={async (text, backendId) => (selected ? studio.withSelected(selected, text, backendId) : text)}
          message={message}
          activity={activity}
          isEditing={isEditing}
          blocked={blocked}
          placeholder={discussion.focus ? `Reply in ${discussion.title}…` : implementation ? "Write to the agent…" : "Capture a thought or decision…"}
          coreStopped={coreStopped}
          isNew={isNew}
        />
      </div>
    </main>
  );
  }}</ExperimentWorkspace>;
}

function SystemPrompt({ children, onFold }: { children: string; onFold: OnFold }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  return (
    <div className="system-prompt">
      <button
        type="button"
        aria-controls={id}
        aria-expanded={open}
        onClick={({ currentTarget }) => {
          setOpen(!open);
          onFold(panel.current!, currentTarget);
        }}
      >
        System prompt
      </button>
      <div className="system-prompt-panel" id={id} ref={panel} inert={!open}>
        <div><p>{children}</p></div>
      </div>
    </div>
  );
}

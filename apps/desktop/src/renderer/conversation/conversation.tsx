import { instructions } from "@octave/agent-acp/instructions";
import { useThreadScroll } from "./use-thread-scroll.ts";
import { MessageColumn } from "../file-preview.tsx";
import { isPreparing, resolveAgent, type Discussion, type Implementation, type Project, type PassageComment, type WorkspaceSnapshot } from "@octave/contracts";
import { useMemo, useState } from "react";
import { BriefButton, BriefNotice } from "../brief/brief-notice.tsx";
import type { BriefControl } from "../brief/use-brief.ts";
import { CommentChips, useCommenting } from "../comments.tsx";
import { commentsOf } from "../draft-message.ts";
import { useSourceJump } from "../ideas/source-jump.ts";
import { ConversationTools } from "../ideas/conversation-tools.tsx";
import type { IdeasControl } from "../ideas/use-ideas.ts";
import { ImplementationIntroduction, ImplementationState } from "../implementation/implementation-view.tsx";
import { explainSilence } from "../implementation/words.ts";
import type { DiscussionPanes } from "../panes.ts";
import { ReplySources } from "../reply-sources/reply-sources.tsx";
import type { KnowledgeByReply } from "../reply-sources/use-reply-knowledge.ts";
import { Approvals } from "../studio/approvals.tsx";
import { DesignCommentChips, SelectedDesignChip } from "../studio/comment-chips.tsx";
import { ReplyDesigns } from "../studio/reply-designs.tsx";
import { StudioButton } from "../studio/studio-button.tsx";
import { designsOf } from "../studio/studio-state.ts";
import type { StudioControl } from "../studio/use-studio.ts";
import type { Action } from "../workspace-state.ts";
import { Header, type HeaderActions } from "./header.tsx";
import { CodeCommentChips, useDraftCodeComments } from "../review/draft-comments.tsx";
import { UndeliveredMessages } from "../undelivered.tsx";
import { Composer } from "./composer.tsx";
import { MessageThread } from "./message-thread.tsx";
import { useDiscussionActivity } from "./activity.ts";

interface ConversationProps {
  discussion: Discussion;
  project: Project;
  implementation: Implementation | undefined;
  workspace: WorkspaceSnapshot;
  dispatch: (action: Action) => void;
  coreStopped: boolean;
  isNew: boolean;
  isListShown: boolean;
  hasUpdateFailed: boolean;
  problem: string;
  ideas: IdeasControl;
  studio: StudioControl;
  replyKnowledge: KnowledgeByReply;
  brief: BriefControl;
  panes: DiscussionPanes;
  actions: HeaderActions;
  onPlanning: (discussionId: string) => void;
  onOpenIdea: (id: string) => void;
}

export function Conversation({ discussion, project, implementation, workspace, dispatch, coreStopped, isNew, isListShown, hasUpdateFailed, problem, ideas, studio, replyKnowledge, brief, panes, actions, onPlanning, onOpenIdea }: ConversationProps) {
  const { id } = discussion;
  const agent = resolveAgent(workspace.defaultAgent, project, discussion);
  const blocked = implementation && explainSilence(implementation);
  const activity = useDiscussionActivity(workspace, id);
  const { runs, steers, live, isSettling, backendName } = activity;
  /** Its text returns to the draft with events that can come after the answer, so the card has to be gone first. */
  const [editedId, setEditedId] = useState<string>();
  const isEditing = steers.some((steer) => steer.id === editedId);
  const [replySlot, setReplySlot] = useState<HTMLDivElement | null>(null);
  const latest = runs.at(-1);
  const older = workspace.older[id] ?? null;
  const thread = useThreadScroll({ discussionId: id, older, firstRunId: runs[0]?.id, onHistory: (page) => dispatch({ type: "history", discussionId: id, page }) });
  // Text that arrives changes no order, but another number of entries can.
  const comments = useMemo(() => commentsOf(workspace, id), [workspace.comments, workspace.entries.length, id]);
  const codeComments = useDraftCodeComments(id, workspace.codeComments);
  const { message } = brief;
  const designComments = useMemo(() => workspace.designComments.filter(({ discussionId }) => discussionId === id), [workspace.designComments, id]);
  const designs = useMemo(() => designsOf(workspace.designs, id), [workspace.designs, id]);
  const selected = studio.selected(designs, id);
  const commenting = useCommenting({
    discussionId: id, comments, thread, message, coreStopped,
    onSaveIdea: ({ id: commentId, entryId, quote, start }, words) => ideas.saveFrom(project.id, `idea-${commentId}`, words || quote, { discussionId: id, entryId, quote, start }),
  });
  const unsaved = brief.noteProblem;
  const passageDraft = commenting.submission.comments && unsaved ? { reason: unsaved } : commenting.submission;
  useSourceJump(thread, ideas.jump?.source.discussionId === id ? ideas.jump : undefined, ideas.clearJump);
  const removeComment = (comment: PassageComment) => {
    // The chip stays when this fails, so it always shows what will be sent.
    void window.octave.removeComment(id, comment.id).catch(() => {});
    message.current?.focus();
  };

  return (
    <main className="conversation">
      <Header
        discussion={discussion}
        workspace={workspace}
        implementation={implementation}
        panes={panes}
        isWorking={live !== undefined || isSettling || (implementation !== undefined && isPreparing(implementation))}
        isListShown={isListShown}
        hasUpdateFailed={hasUpdateFailed}
        coreStopped={coreStopped}
        problem={problem}
        actions={actions}
      />
      <div className="thread" data-testid="thread" role="region" aria-label="Messages" tabIndex={0} ref={thread.ref} onScroll={thread.onScroll} onClick={commenting.onClick} onMouseMove={commenting.onMouseMove}>
        <MessageColumn discussionId={id} open={(target, image) => panes.show(id, { type: "file", target, image })}>
          {older === null ? (
            implementation ? (
              <ImplementationIntroduction implementation={implementation} workspace={workspace} disabled={coreStopped} isUnderway={runs.length > 0} onScope={actions.onScope} onPlanning={onPlanning} />
            ) : <h1>{discussion.title}</h1>
          ) : (
            <button className="quiet earlier" onClick={() => void thread.loadOlder()}>
              Show earlier messages
            </button>
          )}
          {runs.length === 0 && !implementation && discussion.isTitleProvisional && <p className="first-thought">Start with your first thought. The agent will suggest a title you can change at any time.</p>}
          {older === null && (
            <details className="system-prompt">
              <summary onClick={thread.preservePosition}>System prompt</summary>
              <p>{implementation ? instructions.implementation : instructions.discussion}</p>
            </details>
          )}
          <MessageThread
            discussionId={id}
            workspace={workspace}
            activity={activity}
            thread={thread}
            comments={comments}
            agent={agent}
            coreStopped={coreStopped}
            blocked={blocked !== undefined}
            afterReply={(runId) => (
              <>
                <ReplyDesigns runId={runId} discussionId={id} designs={workspace.designs} control={studio} />
                {latest?.id === runId && latest.quickReplies && <div ref={setReplySlot} data-reply={runId} />}
              </>
            )}
            footer={(runId) => <ReplySources runId={runId} discussionId={id} workspace={workspace} knowledge={replyKnowledge.get(runId)} panes={panes} />}
            afterRun={(runId) => (
              <>
                <BriefNotice discussionId={id} runId={runId} workspace={workspace} control={brief} />
                <Approvals discussion={discussion} runId={runId} workspace={workspace} control={studio} />
              </>
            )}
          />
          <UndeliveredMessages
            steers={steers.filter(({ status }) => status !== "pending")}
            live={live}
            agent={agent}
            disabled={coreStopped || isSettling}
            nameOf={(runId) => backendName(runs.find((run) => run.id === runId))}
            onEditing={setEditedId}
            onEdited={() => message.current?.focus()}
          />
          {commenting.note}
        </MessageColumn>
      </div>
      <CommentChips comments={comments} disabled={coreStopped || !commenting.submission.comments || !!brief.noteProblem} onOpen={(comment) => comment.entryId === null ? brief.reveal(comment) : commenting.reveal(comment)} onRemove={removeComment} before={selected?.isKept && <SelectedDesignChip selected={selected} control={studio} />}>
        {codeComments.length + designComments.length > 0 && (
          <>
            <DesignCommentChips comments={designComments} revisions={workspace.designs.revisions} control={studio} disabled={coreStopped} />
            {codeComments.length > 0 && <CodeCommentChips onOpen={(commentId) => panes.showComment(id, commentId)} discussionId={id} comments={codeComments} disabled={coreStopped} />}
          </>
        )}
      </CommentChips>
      {implementation && <ImplementationState implementation={implementation} disabled={coreStopped || (implementation.issue?.code === "writer-unconfirmed" && (live !== undefined || isSettling))} isUnderway={runs.length > 0} onContinue={actions.onQuickFix} />}
      <ConversationTools discussion={discussion} workspace={workspace} control={ideas} coreStopped={coreStopped} message={message} onOpenIdea={onOpenIdea}>
        {!implementation && <BriefButton discussionId={id} control={brief} />}
        <StudioButton discussion={discussion} control={studio} message={message} />
      </ConversationTools>
      <Composer
        replySlot={replySlot}
        permissions={implementation ? project : undefined}
        discussion={discussion}
        agent={agent}
        projectAgent={resolveAgent(workspace.defaultAgent, project, { agent: null })}
        catalog={workspace.catalog}
        quotas={workspace.quotas}
        draft={workspace.drafts[id] ?? ""}
        passageDraft={passageDraft}
        codeComments={codeComments}
        selected={selected?.design}
        withSelected={async (text, backendId) => (selected ? studio.withSelected(selected, text, backendId) : text)}
        message={message}
        activity={activity}
        isEditing={isEditing}
        blocked={blocked}
        placeholder={implementation ? "Write to the agent…" : "Capture a thought or decision…"}
        coreStopped={coreStopped}
        isNew={isNew}
        onDraft={(text) => dispatch({ type: "draft", discussionId: id, text })}
        onDraftSent={(text) => {
          dispatch({ type: "draft-sent", discussionId: id, text });
          studio.dropKept(id);
        }}
      />
    </main>
  );
}

import { instructions } from "@octave/agent-acp/instructions";
import { useAttachments } from "./attachments.tsx";
import { MessageColumn, GeneratedImages, useGeneratedImages } from "./file-preview.tsx";
import { Permissions } from "./implementation/permissions.tsx";
import {
  findSelectionProblem,
  isLive,
  maxMessageLength,
  maxTitleLength,
  renderMessage,
  type AgentCatalog,
  type AgentDefault,
  type AgentQuota,
  type AgentSelection,
  type CodeComment,
  type Decision,
  type Discussion,
  type Entry,
  type HistoryPage,
  type PassageComment,
  type PermissionRequest,
  type Run,
  type Steer,
  type SubmitResult,
  type WorkspaceSnapshot,
} from "@octave/contracts";
import { Fragment, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import icon from "../../../../docs/brand/octave-app-icon.svg";
import { AgentFields, describeAgent, explainRejection, explainSteer, failures, problems } from "./agent-choice.tsx";
import { CommentChips, useCommenting } from "./comments.tsx";
import { Icon, Menu } from "./controls.tsx";
import { commentsOf } from "./draft-message.ts";
import { useSourceJump } from "./ideas/source-jump.ts";
import type { SourceJump } from "./ideas/use-ideas.ts";
import { Markdown } from "./markdown.tsx";
import { ReplyDetails } from "./reply-details.tsx";
import { CodeCommentChips, useDraftCodeComments } from "./review/draft-comments.tsx";
import { MessageText } from "./review/message-text.tsx";
import { isMac, isSendShortcut, sendKey } from "./shortcuts.ts";
import { forgetSubmission, submissionFor } from "./submissions.ts";
import { Subscriptions } from "./subscriptions.tsx";
import { PendingMessages, UndeliveredMessages } from "./undelivered.tsx";

interface ConversationProps {
  discussion: Discussion;
  /** The agent the next message goes to. */
  agent: AgentDefault;
  /** What applies when the discussion has no choice of its own. */
  projectAgent: AgentDefault;
  workspace: WorkspaceSnapshot;
  coreStopped: boolean;
  /** Just created here, so the cursor goes to the message. */
  isNew: boolean;
  problem: string;
  onDraft: (text: string) => void;
  /** The core has this text. What was typed since then stays. */
  onDraftSent: (text: string) => void;
  onHistory: (page: HistoryPage) => void;
  onRename: (title: string) => void;
  onClose: () => void;
  onLinks: () => void;
  headerActions: ReactNode;
  /** More about this discussion, at the end of its menu. */
  menuItems?: ReactNode;
  /** Takes the place of the title in front of the first message. */
  introduction?: ReactNode;
  /** Why the agent cannot get a message now. */
  blocked?: string | undefined;
  /** Cannot be closed meanwhile. */
  isPreparing?: boolean;
  /** Stands above the composer. */
  tools: (message: RefObject<HTMLTextAreaElement | null>) => ReactNode;
  /** Stands below each finished reply. */
  afterReply: (entry: Entry) => ReactNode;
  /** Stands behind a run, and with `null` before the first one. */
  afterRun: (runId: string | null) => ReactNode;
  onSaveIdea: (passage: PassageComment, words: string) => Promise<boolean>;
  jump: SourceJump | undefined;
  onOpenFile: (target: string) => void;
  onReviewComment: (id: string) => void;
  onJumped: () => void;
}

export function Conversation({ discussion, agent, projectAgent, workspace, coreStopped, isNew, problem, onDraft, onDraftSent, onHistory, onRename, onClose, onLinks, headerActions, menuItems, introduction, blocked, isPreparing = false, tools, afterReply, afterRun, onSaveIdea, jump, onJumped, onOpenFile, onReviewComment }: ConversationProps) {
  const { id } = discussion;
  const runs = useMemo(() => workspace.runs.filter(({ discussionId }) => discussionId === id), [workspace.runs, id]);
  const entries = useMemo(() => Map.groupBy(workspace.entries.filter(({ discussionId }) => discussionId === id), ({ runId }) => runId), [workspace.entries, id]);
  const requests = useMemo(() => Map.groupBy(workspace.requests.filter(({ discussionId }) => discussionId === id), (request) => request.afterEntryId ?? entries.get(request.runId)?.[0]?.id), [workspace.requests, id, entries]);
  const pictures = useGeneratedImages(id, runs.findLast((run) => run.agent.backendId === "codex" && !isLive(run.status))?.id, entries);
  const live = runs.find(({ status }) => isLive(status));
  const steers = useMemo(() => workspace.steers.filter(({ discussionId }) => discussionId === id), [workspace.steers, id]);
  const pending = steers.filter(({ status }) => status === "pending");
  /** The reply is over, but the agent can still read a message and go on. */
  const isSettling = !live && pending.length > 0;
  /** Its text returns to the draft with events that can come after the answer, so the card has to be gone first. */
  const [editedId, setEditedId] = useState<string>();
  const isEditing = steers.some((steer) => steer.id === editedId);
  const older = workspace.older[id] ?? null;
  const thread = useThreadScroll({ discussionId: id, older, firstRunId: runs[0]?.id, onHistory });
  // Text that arrives changes no order, but another number of entries can.
  const comments = useMemo(() => commentsOf(workspace, id), [workspace.comments, workspace.entries.length, id]);
  const commentsByEntry = useMemo(() => Map.groupBy(comments, ({ entryId }) => entryId), [comments]);
  const codeComments = useDraftCodeComments(id, workspace.codeComments);
  const message = useRef<HTMLTextAreaElement>(null);
  const commenting = useCommenting({ discussionId: id, comments, thread, message, coreStopped, onSaveIdea });
  useSourceJump(thread, jump, onJumped);
  const removeComment = (comment: PassageComment) => {
    // The chip stays when this fails, so it always shows what will be sent.
    void window.octave.removeComment(id, comment.id).catch(() => {});
    message.current?.focus();
  };

  const backendName = (run: Run | undefined) => (run ? describeAgent(workspace.catalog, { backendId: run.agent.backendId, modelId: null, thinkingId: null }) : "The agent");

  return (
    <main className="conversation">
      <Header discussion={discussion} workspace={workspace} isWorking={live !== undefined || isSettling || isPreparing} coreStopped={coreStopped} problem={problem} onRename={onRename} onClose={onClose} onLinks={onLinks} headerActions={headerActions} menuItems={menuItems} />
      <div className="thread" data-testid="thread" role="region" aria-label="Messages" tabIndex={0} ref={thread.ref} onScroll={thread.onScroll} onClick={commenting.onClick} onMouseMove={commenting.onMouseMove}>
        <MessageColumn discussionId={id} open={onOpenFile}>
          {older === null ? (
            (introduction ?? <h1>{discussion.title}</h1>)
          ) : (
            <button className="quiet earlier" onClick={() => void thread.loadOlder()}>
              Show earlier messages
            </button>
          )}
          {runs.length === 0 && !introduction && discussion.isTitleProvisional && <p className="first-thought">Write down the first thought. It names the discussion, and you can rename it at any time.</p>}
          {older === null && (
            <details className="system-prompt">
              <summary onClick={thread.preservePosition}>System prompt</summary>
              <p>{introduction ? instructions.implementation : instructions.discussion}</p>
            </details>
          )}
          <GeneratedImages paths={pictures.get(null)} unassigned />
          {older === null && afterRun(null)}
          {runs.map((run) => (
            <Fragment key={run.id}>
              <article data-run={run.id}>
                {entries.get(run.id)?.map((entry, _index, all) => (
                  <Fragment key={entry.id}>
                    <EntryView entry={entry} run={run} isLast={entry === all.findLast(({ role }) => role === "agent")} onHold={thread.hold} comments={commentsByEntry.get(entry.id)} agentName={describeAgent(workspace.catalog, run.effectiveAgent ?? run.agent)} backendName={backendName(run)} />
                    {entry.role === "agent" && !isLive(run.status) && afterReply(entry)}
                    {requests.get(entry.id)?.map((request) => (
                      <Permission key={request.id} request={request} disabled={coreStopped} onToggle={thread.preservePosition} />
                    ))}
                  </Fragment>
                ))}
                <GeneratedImages paths={pictures.get(run.id)} />
                {run === runs.at(-1) && <PendingMessages steers={pending} isWaiting={live?.status === "waiting"} agentName={backendName(run)} />}
                <RunState run={run} isSettling={isSettling} text={run === runs.at(-1) ? entries.get(run.id)?.find(({ role }) => role === "user")?.text : undefined} agent={agent} coreStopped={coreStopped || blocked !== undefined} />
              </article>
              {afterRun(run.id)}
            </Fragment>
          ))}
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
      <CommentChips comments={comments} disabled={coreStopped} onOpen={commenting.reveal} onRemove={removeComment}>
        {codeComments.length > 0 && <CodeCommentChips onOpen={onReviewComment} discussionId={id} comments={codeComments} disabled={coreStopped} />}
      </CommentChips>
      {tools(message)}
      <Composer permissions={introduction ? workspace.projects.find(({ id }) => id === discussion.homeProjectId) : undefined} discussion={discussion} agent={agent} projectAgent={projectAgent} catalog={workspace.catalog} quotas={workspace.quotas} draft={workspace.drafts[id] ?? ""} comments={comments} codeComments={codeComments} message={message} live={live} pending={pending} workerName={backendName(live ?? runs.at(-1))} isEditing={isEditing} blocked={blocked} placeholder={introduction ? "Write to the agent…" : "Capture a thought or decision…"} coreStopped={coreStopped} isNew={isNew} onDraft={onDraft} onDraftSent={onDraftSent} />
    </main>
  );
}

interface HeaderProps extends Pick<ConversationProps, "discussion" | "workspace" | "coreStopped" | "problem" | "onRename" | "onClose" | "onLinks" | "headerActions" | "menuItems"> {
  isWorking: boolean;
}

function Header({ discussion, workspace, isWorking, coreStopped, problem, onRename, onClose, onLinks, headerActions, menuItems }: HeaderProps) {
  const [title, setTitle] = useState<string>();
  const projectName = (id: string) => workspace.projects.find((project) => project.id === id)?.name;
  const finish = () => {
    if (title?.trim() && title.trim() !== discussion.title) onRename(title);
    setTitle(undefined);
  };

  return (
    <header>
      <span className="home">{projectName(discussion.homeProjectId)}</span>
      <span aria-hidden>/</span>
      {title === undefined ? (
        <>
          <strong title={discussion.title}>{discussion.title}</strong>
          <Menu label="Discussion menu" className="quiet" icon={<Icon name="down" />}>
            <button disabled={coreStopped} onClick={() => setTitle(discussion.title)}>
              Rename
            </button>
            <button disabled={coreStopped} onClick={onLinks}>
              Show in other projects…
            </button>
            <button disabled={coreStopped || isWorking} title={isWorking ? "Stop the agent first" : undefined} onClick={onClose}>
              Close discussion
            </button>
            {menuItems}
          </Menu>
        </>
      ) : (
        <input
          className="rename"
          aria-label="Discussion name"
          autoFocus
          maxLength={maxTitleLength}
          value={title}
          onFocus={({ target }) => target.select()}
          onChange={({ target }) => setTitle(target.value)}
          onBlur={finish}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") finish();
            if (event.key === "Escape") setTitle(undefined);
          }}
        />
      )}
      <span className="also" role={problem ? "alert" : undefined}>
        {problem || (discussion.linkedProjectIds.length > 0 && `Also in ${discussion.linkedProjectIds.map(projectName).join(", ")}`)}
      </span>
      {headerActions}
    </header>
  );
}

interface EntryViewProps {
  entry: Entry;
  run: Run;
  /** The end of the reply. The details of its usage cover all of its parts. */
  isLast: boolean;
  onHold: (isHeld: boolean, holder: string) => void;
  comments: PassageComment[] | undefined;
  agentName: string;
  backendName: string;
}

/** Only the growing reply is drawn again while text arrives, however long the discussion is. */
const EntryView = memo(function EntryView({ entry, run, isLast, onHold, comments, agentName, backendName }: EntryViewProps) {
  if (entry.role === "user") {
    return (
      <div className="request" data-message={entry.id}>
        <MessageText text={entry.text} />
      </div>
    );
  }
  const isFinished = !isLive(run.status);
  return (
    <div className="reply" data-testid="reply" data-message={entry.id}>
      <div className="byline">
        <img src={icon} alt="" width="24" height="24" /> <strong>Octave</strong> <small>{agentName}</small>
        {isFinished && isLast && <ReplyDetails run={run} backendName={backendName} onHold={onHold} />}
      </div>
      <Markdown text={entry.text} entryId={entry.id} isFinished={isFinished} comments={comments} />
    </div>
  );
});

function Working({ activity }: { activity: Run["activity"] }) {
  const current = activity?.find(({ status }) => status === "running");
  const label = <span className="working-label" role="status">{current?.title ?? "Working…"}</span>;
  if (!activity?.length) return <p className="status working">{label}</p>;

  return (
    <details className="run-activity">
      <summary className="status working">
        {label}
        <span className="activity-toggle">Activity</span>
      </summary>
      <ul aria-label="Recent tool activity">
        {activity.map(({ id, title, status }) => (
          <li key={id} data-state={status}>
            <span>{status === "running" ? "Running" : status === "completed" ? "Done" : "Failed"}</span>
            <bdi>{title}</bdi>
          </li>
        ))}
      </ul>
    </details>
  );
}

const outcomes = {
  waiting: "Waiting for your answer",
  stopping: "Stopping…",
  cancelled: "Stopped. What arrived until then is kept.",
  interrupted: "Interrupted before the reply was finished. Nothing was sent again.",
};

/** `text` is what to send again. Only the latest message has it. */
function RunState({ run, isSettling, text, agent, coreStopped }: { run: Run; isSettling: boolean; text: string | undefined; agent: AgentDefault; coreStopped: boolean }) {
  // Kept across a lost answer, so a second click cannot start a second run.
  const [submissionId] = useState(() => `submission-${crypto.randomUUID()}`);
  const [problem, setProblem] = useState("");
  if (run.status === "completed") return null;
  if (run.status === "streaming") return <Working activity={run.activity} />;
  const isProblem = run.status === "failed" || run.status === "interrupted";
  const canRepeat = !isLive(run.status) && text !== undefined;

  const repeat = async (selection: AgentSelection) => {
    const result = await window.octave.submitMessage(run.discussionId, submissionId, text!, selection).catch(() => undefined);
    if (result?.status === "accepted") return;
    setProblem(result ? explainRejection(result) : "Your message was not sent.");
  };

  return (
    <p className={`status ${isProblem ? "interrupted" : ""}`}>
      {problem || (run.status === "failed" ? failures[run.failure ?? "backend-error"] : outcomes[run.status])}
      {canRepeat && (
        <button className="quiet" disabled={coreStopped || isSettling || !agent} title={agent ? undefined : "Choose an agent below first"} onClick={() => agent && void repeat(agent)}>
          Send again
        </button>
      )}
    </p>
  );
}

const answers = { allowed: "Allowed once", denied: "Denied", expired: "Expired. The agent that asked is gone." };

function Permission({ request, disabled, onToggle }: { request: PermissionRequest; disabled: boolean; onToggle: () => void }) {
  const [isSending, setIsSending] = useState(false);
  const canRemember = request.status === "pending" && request.sessionApproval === "available";
  const answer = async (decision: Decision) => {
    setIsSending(true);
    // The outcome arrives as a workspace event, also when the answer came too late.
    await window.octave.answerRequest(request.runId, request.id, decision).catch(() => {});
    setIsSending(false);
  };

  const description = (
    <>
      <strong>{request.title}</strong>
      <code>{request.detail}</code>
    </>
  );
  if (request.status !== "pending") {
    return (
      <section className="permission resolved" aria-label="Permission request">
        <details>
          <summary onClick={onToggle}>
            {request.sessionApproval === "granted" ? "Allowed for session" : answers[request.status]}
            <span>{request.title}</span>
          </summary>
          {description}
        </details>
      </section>
    );
  }

  return (
    <section className="permission" aria-label="Permission request">
      {description}
      {canRemember && (
        <small>Allow this exact command in this workspace until the agent session ends or Octave quits. Scripts may change between runs.</small>
      )}
      <div className="answers">
        <button className={canRemember ? undefined : "primary"} disabled={disabled || isSending} onClick={() => void answer("allow")}>
          Allow once
        </button>
        {canRemember && (
          <button className="primary" disabled={disabled || isSending} onClick={() => void answer("allow-session")}>
            Allow for session
          </button>
        )}
        <button disabled={disabled || isSending} onClick={() => void answer("deny")}>
          Deny
        </button>
      </div>
    </section>
  );
}

interface ComposerProps {
  permissions: WorkspaceSnapshot["projects"][number] | undefined;
  discussion: Discussion;
  agent: AgentDefault;
  projectAgent: AgentDefault;
  catalog: AgentCatalog;
  draft: string;
  comments: PassageComment[];
  codeComments: CodeComment[];
  message: RefObject<HTMLTextAreaElement | null>;
  live: Run | undefined;
  /** Messages to the agent that have no verdict yet. */
  pending: Steer[];
  workerName: string;
  /** A message is on its way back into the draft. */
  isEditing: boolean;
  blocked: string | undefined;
  placeholder: string;
  quotas: AgentQuota[];
  coreStopped: boolean;
  isNew: boolean;
  onDraft: (text: string) => void;
  onDraftSent: (text: string) => void;
}

function Composer({ permissions, discussion, agent, projectAgent, catalog, quotas, draft, comments, codeComments, message, live, pending, workerName, isEditing, blocked, placeholder, coreStopped, isNew, onDraft, onDraftSent }: ComposerProps) {
  const discussionId = discussion.id;
  const [problem, setProblem] = useState("");
  const selectionProblem = agent ? findSelectionProblem(catalog, agent) : undefined;

  const change = (text: string) => {
    onDraft(text);
    window.octave.saveDraft(discussionId, text).then(
      () => setProblem(""),
      () => setProblem("Your last change was not saved."),
    );
  };

  const attachments = useAttachments(message, draft, maxMessageLength, change, coreStopped || isEditing);
  const whole = renderMessage(draft, comments, codeComments);
  const isTooLong = whole.length > maxMessageLength;
  const isSettling = !live && pending.length > 0;
  /** A message to a working agent goes to that agent, whatever is chosen for the next reply. */
  const hasReceiver = live ? live.status !== "stopping" : blocked === undefined && !isSettling && agent !== null && !selectionProblem;
  const canSend = !attachments.saving && whole.trim() !== "" && !isTooLong && !coreStopped && !isEditing && hasReceiver;
  const send = async () => {
    if (!canSend) return;
    const id = submissionFor(discussionId, whole);
    const parts = { text: draft, commentIds: [...comments, ...codeComments].map((comment) => comment.id) };
    try {
      const result = live ? await window.octave.steerRun(discussionId, live.id, id, whole, parts) : await window.octave.submitMessage(discussionId, id, whole, agent!, parts);
      // Refused for good, so the next attempt needs an ID of its own.
      if (result.status === "accepted" || result.reason === "submission-conflict") forgetSubmission(discussionId);
      if (result.status === "rejected") return setProblem(live ? explainSteer(result) : explainRejection(result as Extract<SubmitResult, { status: "rejected" }>));
      setProblem("");
      onDraftSent(draft);
    } catch {
      setProblem("Your message was not sent.");
    }
  };

  const stoppable = live?.id ?? pending[0]?.runId;
  const hint = () => {
    if (coreStopped) return `Octave stopped working. Quit and start it again. ${problem || "Your work is saved."}`;
    if (problem) return problem;
    if (live?.status === "stopping") return "Stopping. Your text stays here.";
    if (isSettling) return `Checking whether ${workerName} read your message`;
    if (!live && blocked !== undefined) return blocked;
    if (!live && !agent) return "Choose an agent to send";
    if (!live && selectionProblem) return problems[selectionProblem];
    if (isTooLong) return "Too long to send. Shorten it or remove a comment.";
    const count = comments.length + codeComments.length;
    const what = count === 0 ? "" : `Sends ${draft.trim() ? "with " : ""}${count} ${count === 1 ? "comment" : "comments"}`;
    if (live?.status === "waiting") return `${what && `${what}. `}The request still needs its own answer.`;
    return live ? `${what || "Goes"} to ${workerName} while it works` : what;
  };

  return (
    <form
      className="composer"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void send();
      }}
    >
      {attachments.chips}
      <textarea
        {...attachments.events}
        ref={message}
        aria-label="Message"
        placeholder={placeholder}
        autoFocus={isNew}
        maxLength={attachments.maxLength}
        value={attachments.body}
        readOnly={coreStopped || isEditing}
        onChange={(event) => attachments.edit(event.target.value)}
        onKeyDown={(event: KeyboardEvent) => {
          if (!isSendShortcut(event)) return;
          event.preventDefault();
          // A key that is still down from saving a comment must not send it as well.
          if (!event.repeat) void send();
        }}
      />
      <div className="actions">
        {attachments.controls}
        <AgentChoice discussion={discussion} agent={agent} projectAgent={projectAgent} catalog={catalog} quotas={quotas} workerName={live && workerName} isMissing={!agent || selectionProblem !== undefined} disabled={coreStopped} />
        {permissions && <Permissions project={permissions} active={live?.autoPermissions} disabled={coreStopped || live !== undefined || isSettling} />}
        {/* Its own place, so a click on Stop can never land on Send when the reply ends at that moment. */}
        <button type="button" className="outline stop" style={{ visibility: live || isSettling ? "visible" : "hidden" }} disabled={coreStopped || live?.status === "stopping"} onClick={() => stoppable && void window.octave.cancelRun(stoppable).catch(() => {})}>
          Stop
        </button>
        <span role="status" title={hint()}>
          {hint()}
        </span>
        <button className="send" aria-label="Send" title={`Send (${sendKey})`} aria-keyshortcuts={isMac ? "Meta+Enter" : "Control+Enter"} disabled={!canSend}>
          <Icon name="send" />
          <kbd>{sendKey}</kbd>
        </button>
      </div>
    </form>
  );
}

function AgentChoice({ discussion, agent, projectAgent, catalog, quotas, workerName, isMissing, disabled }: Pick<ComposerProps, "discussion" | "agent" | "projectAgent" | "catalog" | "quotas"> & { /** Set while an agent works. */ workerName: string | undefined; isMissing: boolean; disabled: boolean }) {
  const id = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);
  const choose = (value: AgentSelection | string) => {
    window.octave.chooseAgent(discussion.id, typeof value === "string" ? null : value).then(
      ({ status }) => setHasFailed(status !== "accepted"),
      () => setHasFailed(true),
    );
  };
  return (
    <>
      <button type="button" className={`quiet agent ${isMissing ? "missing" : ""}`} aria-label="Agent for this discussion" popoverTarget={id} disabled={disabled}>
        <span>{agent ? describeAgent(catalog, agent) : "Choose an agent"}</span>
        <Icon name="down" />
      </button>
      <div id={id} popover="auto" className="popover agent-popover" onToggle={(event) => setIsOpen(event.newState === "open")}>
        {/* Asks the backends what they offer, so it exists only while it is open. */}
        {isOpen && (
          <AgentFields catalog={catalog} value={discussion.agent ?? "project"} others={[{ value: "project", label: projectAgent ? `Project default · ${describeAgent(catalog, projectAgent)}` : "Choose an agent" }]} onChange={choose} />
        )}
        <small>{hasFailed ? "The choice was not saved. Try again." : workerName ? `Applies from the next reply. Until then, your messages go to ${workerName}.` : "Applies from the next message in this discussion."}</small>
        {isOpen && <Subscriptions catalog={catalog} quotas={quotas} backendId={agent?.backendId} />}
      </div>
    </>
  );
}

/** Close enough to the start to fetch the next page before the reader gets there. */
const loadDistance = 600;

interface ThreadScrollOptions {
  discussionId: string;
  older: number | null;
  firstRunId: string | undefined;
  onHistory: (page: HistoryPage) => void;
}

/** The first complete block in view and its distance from the top. It stays right when text around it is added or wraps differently. */
interface ReadingPlace {
  runId: string;
  index: number;
  top: number;
}

/** Where someone stopped reading, for the way back from another discussion. Discussions that were at their end are missing. */
const readingPlaces = new Map<string, ReadingPlace>();

const blocksOf = (article: Element) => [...article.querySelectorAll(".bubble, .markdown > *, .permission")];

function findPlace(thread: Element): ReadingPlace | undefined {
  const edge = thread.getBoundingClientRect().top;
  let place: ReadingPlace | undefined;
  for (const article of thread.querySelectorAll<HTMLElement>("article")) {
    if (article.getBoundingClientRect().bottom < edge) continue;
    for (const [index, block] of blocksOf(article).entries()) {
      const top = block.getBoundingClientRect().top - edge;
      // A block that fills the whole view started above it.
      if (place && top >= thread.clientHeight) return place;
      place = { runId: article.dataset["run"]!, index, top };
      if (top >= 0) return place;
    }
  }
  return place;
}

function returnTo(thread: Element, { runId, index, top }: ReadingPlace) {
  const article = [...thread.querySelectorAll<HTMLElement>("article")].find(({ dataset }) => dataset["run"] === runId);
  const block = article && blocksOf(article)[index];
  if (!block) return;
  const moved = block.getBoundingClientRect().top - thread.getBoundingClientRect().top - top;
  if (Math.abs(moved) >= 0.5) thread.scrollTop += moved;
}

const sizeOf = ({ clientWidth, clientHeight }: Element) => `${clientWidth} ${clientHeight}`;

/** Follows new text at the end, stays put for someone reading further up, and adds older messages above without moving the text. */
function useThreadScroll({ discussionId, older, firstRunId, onHistory }: ThreadScrollOptions) {
  const ref = useRef<HTMLDivElement>(null);
  const isAtEnd = useRef(true);
  const isLoading = useRef(false);
  const place = useRef<ReadingPlace>(undefined);
  const lastTop = useRef(0);
  /** The height the reader has seen. Text that arrived since then is not part of it. */
  const seenHeight = useRef(0);
  /** The size of the pane that `settle` has dealt with. */
  const settledSize = useRef("");
  const losesFocus = useRef(false);
  /** While someone writes a comment or reads the details of a reply, the end is not followed. One can open before the other has closed. */
  const holders = useRef(new Set<string>());

  const measure = () => {
    const { scrollHeight, scrollTop, clientHeight } = ref.current!;
    // The browser moves the text itself when the pane changes its size, and says so before `settle` runs. Nobody has scrolled then.
    if (sizeOf(ref.current!) !== settledSize.current) return;
    const distance = Math.min(scrollHeight, seenHeight.current) - scrollTop - clientHeight;
    // Text can arrive between a scroll and its event. Only moving up means that someone wants to leave the end.
    isAtEnd.current = scrollTop < lastTop.current ? distance < 2 : isAtEnd.current || distance < 24;
    lastTop.current = scrollTop;
    place.current = findPlace(ref.current!);
    if (isAtEnd.current || !place.current) readingPlaces.delete(discussionId);
    else readingPlaces.set(discussionId, place.current);
  };

  // Stays the same function, so finished replies are not drawn again while text arrives.
  const hold = useCallback((value: boolean, holder = "note") => {
    const wasHeld = holders.current.size > 0;
    if (value) holders.current.add(holder);
    else holders.current.delete(holder);
    // Without a thread, the discussion is being left.
    if (value ? wasHeld : !wasHeld || holders.current.size > 0 || !ref.current) return;
    const { scrollHeight, scrollTop, clientHeight } = ref.current!;
    // Text may have arrived below in the meantime. Going there now would take the reader away.
    if (!value) isAtEnd.current = scrollHeight - scrollTop - clientHeight < 24;
    measure();
  }, [discussionId]);

  /** False when there is nothing more to get. */
  const loadOlder = async () => {
    if (older === null) return false;
    if (isLoading.current) return true;
    isLoading.current = true;
    const result = await window.octave.getHistory(discussionId, older).catch(() => undefined);
    isLoading.current = false;
    if (!ref.current || result?.status !== "loaded") return false;
    measure();
    // The button disappears with the last page. Without a new place, the next Tab would start at the top of the window.
    losesFocus.current = result.page.older === null && document.activeElement?.matches(".earlier") === true;
    onHistory(result.page);
    return true;
  };

  const shownFirst = useRef(firstRunId);
  useLayoutEffect(() => {
    if (shownFirst.current !== undefined && shownFirst.current !== firstRunId && place.current) returnTo(ref.current!, place.current);
    shownFirst.current = firstRunId;
    seenHeight.current = ref.current!.scrollHeight;
    if (losesFocus.current) ref.current!.focus({ preventScroll: true });
    losesFocus.current = false;
  }, [firstRunId]);

  useLayoutEffect(() => {
    const thread = ref.current!;
    place.current = readingPlaces.get(discussionId);
    isAtEnd.current = place.current === undefined;
    // Runs before the next frame is drawn, for new text and for a pane that changes its size.
    const settle = () => {
      if (isAtEnd.current && holders.current.size === 0) thread.scrollTop = thread.scrollHeight;
      else if (place.current) returnTo(thread, place.current);
      lastTop.current = thread.scrollTop;
      seenHeight.current = thread.scrollHeight;
      settledSize.current = sizeOf(thread);
    };
    settle();
    const observer = new ResizeObserver(settle);
    observer.observe(thread);
    observer.observe(thread.firstElementChild!);
    return () => observer.disconnect();
  }, [discussionId]);

  const loadIfNear = () => {
    if (ref.current!.scrollTop < loadDistance) void loadOlder();
  };
  // Also when a page is too short to scroll at all.
  useEffect(loadIfNear, [older]);

  return {
    ref,
    older,
    loadOlder,
    hold,
    preservePosition: () => {
      // The native summary click changes the layout before the next resize observation.
      hold(true, "details");
      requestAnimationFrame(() => {
        if (!ref.current) return;
        // This height change was requested by the reader, so count it as seen.
        seenHeight.current = ref.current.scrollHeight;
        hold(false, "details");
      });
    },
    scrollTo: (top: number) => {
      ref.current!.scrollTop = top;
      measure();
    },
    onScroll: () => {
      measure();
      loadIfNear();
    },
  };
}

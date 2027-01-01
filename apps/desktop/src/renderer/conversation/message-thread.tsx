import { FindingsCard } from "../implementation/experiment.tsx";
import { RunDuration } from "./run-duration.tsx";
import { TurnActivity } from "./turn-activity.tsx";
import { useWorkspaceStore } from "../workspace.ts";
import { FinishedThreads } from "./finished-threads.tsx";
import { entryOf, useEntryOrder, useRequests } from "./selectors.ts";
import { Check } from "./check.tsx";
import type { useThreadScroll } from "./use-thread-scroll.ts";
import { GeneratedImages, IsGrowing, useGeneratedImages } from "../file-preview.tsx";
import { ImageGroup } from "../image-group.tsx";
import { SandboxWarning } from "./sandbox-warning.tsx";
import { isLive, type AgentDefault, type AgentSelection, type Decision, type PassageComment, type PermissionRequest, type Run, type RunOutage, type AgentStartError } from "@octave/contracts";
import { Fragment, memo, useMemo, useState, type ReactNode } from "react";
import icon from "../../../../../docs/brand/octave-app-icon.svg";
import { describeAgent, explainRejection, explainFailure, explainPause } from "../agent-choice.tsx";
import { Markdown } from "../markdown.tsx";
import { ReplyDetails } from "../reply-details.tsx";
import { MessageText } from "../review/message-text.tsx";
import { PendingMessages } from "../undelivered.tsx";
import type { DiscussionActivity } from "./activity.ts";
import { Button } from "../ui/button.tsx";

interface ThreadProps {
  discussionId: string;
  activity: DiscussionActivity;
  thread: ReturnType<typeof useThreadScroll>;
  comments: PassageComment[];
  agent: AgentDefault;
  coreStopped: boolean;
  blocked: boolean;
  afterReply: (runId: string) => ReactNode;
  /** Below everything that belongs to a finished reply. */
  footer: (runId: string) => ReactNode;
  afterRun: (id: string | null) => ReactNode;
}

export function MessageThread({ discussionId: id, activity, thread, comments, agent, coreStopped, blocked, afterReply, footer, afterRun }: ThreadProps) {
  const catalog = useWorkspaceStore(state => state.workspace!.catalog);
  const { runs, pending, live, isSettling, backendName } = activity;
  const ordered = useEntryOrder(id);
  const entries = useMemo(() => Map.groupBy(ordered, ({ runId }) => runId), [ordered]);
  const ownRequests = useRequests(id);
  const requests = useMemo(() => Map.groupBy(ownRequests, (request) => request.afterEntryId ?? entries.get(request.runId)?.[0]?.id), [ownRequests, entries]);
  const pictures = useGeneratedImages(id, runs.findLast((run) => run.agent.backendId === "codex" && !isLive(run.status))?.id);
  const commentsByEntry = useMemo(() => Map.groupBy(comments, ({ entryId }) => entryId), [comments]);

  return (
    <>
      <GeneratedImages paths={pictures.get(null)} unassigned />
      {thread.older === null && afterRun(null)}
      {runs.map((run) => (
        <Fragment key={run.id}>
          <ImageGroup><article data-run={run.id}>
            {entries.get(run.id)?.map((entry, _index, all) => (
              <Fragment key={entry.id}>
                <EntryView entryId={entry.id} run={run} isLast={entry === all.findLast(({ role }) => role === "agent")} onHold={thread.hold} comments={commentsByEntry.get(entry.id)} agentName={describeAgent(catalog, run.effectiveAgent ?? run.agent)} backendName={backendName(run)} />
                {requests.get(entry.id)?.map((request) => (
                  <Permission key={request.id} request={request} disabled={coreStopped} onToggle={thread.preservePosition} />
                ))}
                {run.checks?.filter(check => check.afterEntryId === entry.id).map(check => (
                  <Check showDuration={run.status === "streaming" && !run.outage && check === run.checks?.find(item => !item.ended)} key={check.id} check={check} run={run} canRetry={!live && !isSettling && !coreStopped && !blocked && run === runs.at(-1)} />
                ))}
              </Fragment>
            ))}
            {run.status === "completed" && !entries.get(run.id)?.some(entry => entry.role === "agent") && run.timing?.ended !== undefined && <p className="status">Completed<RunDuration run={run} /></p>}
            {!isLive(run.status) && afterReply(run.id)}
            <GeneratedImages paths={pictures.get(run.id)} />
            {!isLive(run.status) && entries.get(run.id)?.some(({ role }) => role === "agent") && footer(run.id)}
            {run === runs.at(-1) && <PendingMessages steers={pending} isWaiting={live?.status === "waiting"} agentName={backendName(run)} />}
            <RunState run={run} hasWorked={!!entries.get(run.id)?.some(({ role }) => role === "agent") || !!run.activityCount} agentName={backendName(run)} isSettling={isSettling} text={run === runs.at(-1) ? entries.get(run.id)?.find(({ role }) => role === "user")?.prompt : undefined} agent={agent} coreStopped={coreStopped || blocked} />
          </article></ImageGroup>
          {afterRun(run.id)}
        </Fragment>
      ))}
    </>
  );
}

interface EntryViewProps {
  entryId: string;
  run: Run;
  /** The end of the reply. The details of its usage cover all of its parts. */
  isLast: boolean;
  onHold: (isHeld: boolean, holder: string) => void;
  comments: PassageComment[] | undefined;
  agentName: string;
  backendName: string;
}

/** Only the growing reply is drawn again while text arrives, however long the discussion is. */
const EntryView = memo(function EntryView({ entryId, run, isLast, onHold, comments, agentName, backendName }: EntryViewProps) {
  const entry = useWorkspaceStore(entryOf(run.discussionId, entryId));
  if (!entry) return null;
  if (entry.role === "peer") {
    return <div className="reply" data-message={entry.id}>
      <div className="byline"><strong>Implementation agent</strong></div>
      <p>{entry.text}</p>
    </div>;
  }
  if (entry.role === "user") {
    if (run.submissionId.startsWith("finished-") && entry.id === run.id + "-request") return <FinishedThreads run={run} fallback={entry.text} />;
    const message = <div className="request" data-message={entry.id}><MessageText text={entry.text} /></div>;
    return entry.id === run.id + "-request" ? <FindingsCard submissionId={run.submissionId} entryId={entry.id}>{message}</FindingsCard> : message;
  }
  const isFinished = !isLive(run.status);
  return (
    <div className="reply" data-testid="reply" data-message={entry.id}>
      <div className="byline">
        <img src={icon} alt="" width="24" height="24" /> <strong>Octave</strong> <small>{agentName}</small>
        {run.status === "completed" && isLast && <RunDuration run={run} />}
        {isFinished && isLast && <ReplyDetails run={run} backendName={backendName} onHold={onHold} />}
        {isLast && !!run.activityCount && <TurnActivity runId={run.id} count={run.activityCount} onHold={onHold} />}
      </div>
      <IsGrowing value={!isFinished}><Markdown text={entry.text} entryId={entry.id} comments={comments} /></IsGrowing>
    </div>
  );
});

function Working({ run }: { run: Run }) {
  const { activity } = run;
  const current = activity?.find(({ status }) => status === "running");
  const label = <span className="working-label" role="status">{current?.title ?? "Working…"}</span>;
  if (!activity?.length) return <p className="status working">{label}<RunDuration run={run} /></p>;

  return (
    <details className="run-activity">
      <summary className="status working">
        {label}
        <RunDuration run={run} />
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

/** Octave keeps looking by itself, so there is nothing to press but Stop. */
function Outage({ run, outage: { state, since }, agentName }: { run: Run; outage: RunOutage; agentName: string }) {
  if (state === "slow") return <p className="status working"><span className="working-label" role="status">{agentName} is slow to respond. Trying again…</span><RunDuration run={run} /></p>;
  const time = new Date(since);
  const isToday = time.toDateString() === new Date().toDateString();
  const when = time.toLocaleString([], isToday ? { timeStyle: "short" } : { dateStyle: "medium", timeStyle: "short" });
  if (state === "unattached") return (
    <p className="status outage" role="status">
      <span className="outage-heading"><strong>Could not reconnect</strong><RunDuration run={run} /></span>
      {agentName} was at work when Octave ended, and may still be. Until it is done, no other agent starts here, and new messages wait.
    </p>
  );
  return (
    <p className="status outage" role="status">
      <span className="outage-heading"><strong>{state === "unsent" ? "Waiting for a connection" : "Connection lost"}</strong><RunDuration run={run} /></span>
      {state === "unsent"
        ? `${agentName} has been out of reach since ${when}. Your message has not been sent, and goes out when the connection is back.`
        : `${agentName} has been out of reach since ${when}. Octave keeps checking and goes on by itself.`}
    </p>
  );
}

function Uncertain({ actions }: { actions: string[] }) {
  return (
    <span className="uncertain-actions">
      {actions.map((action, index) => <code key={index}>{action}</code>)}
    </span>
  );
}

/** The agent did not start on its runner. Nobody can look there, so this is all there is to go by. */
function WhyNotStarted({ reason, isOutput }: AgentStartError) {
  return (
    <span className="start-error">
      {reason === null ? "The agent gave no reason." : <>{isOutput && "The agent gave no reason. The last lines of its error output:"}<samp>{reason}</samp></>}
    </span>
  );
}

const outcomes = {
  waiting: "Waiting for your answer",
  stopping: "Stopping…",
  cancelled: "Stopped. What arrived until then is kept.",
  interrupted: "Interrupted before the reply was finished. Nothing was sent again.",
};

/** `text` is what to send again. Only the latest message has it. */
function RunState({ run, hasWorked, isSettling, text, agent, agentName, coreStopped }: { run: Run; hasWorked: boolean; agentName: string; isSettling: boolean; text: string | undefined; agent: AgentDefault; coreStopped: boolean }) {
  // Kept across a lost answer, so a second click cannot start a second run.
  const [submissionId] = useState(() => `submission-${crypto.randomUUID()}`);
  const [problem, setProblem] = useState("");
  const octie=useWorkspaceStore(state=>state.workspace?.discussions.find(d=>d.id===run.discussionId)?.octie);
  if (octie && (run.failure==="token-limit" || (octie.submission===run.submissionId && (octie.status==="ended" || run.status==="waiting")))) return null;
  if (run.status === "completed") return null;
  if (run.outage && run.status !== "stopping") return <Outage run={run} outage={run.outage} agentName={agentName} />;
  if (run.status === "streaming") return run.checks?.some(check => !check.ended) ? null : <Working run={run} />;
  const isProblem = run.status === "failed" || run.status === "interrupted";
  // After a doubtful action, the same words could cause it twice.
  const canRepeat = !isLive(run.status) && text !== undefined && !run.checks?.length && (!run.pause || run.pause.reason === "delivery-unknown");

  const repeat = async (selection: AgentSelection) => {
    const result = await window.octave.submitMessage(run.discussionId, submissionId, text!, selection).catch(() => undefined);
    if (result?.status === "accepted") return;
    setProblem(result ? explainRejection(result) : "Your message was not sent.");
  };

  return (
    <p className={`status ${isProblem ? "interrupted" : ""}`}>
      {problem || (run.status === "failed" ? explainFailure(run, agentName, hasWorked) : run.pause ? explainPause(run.pause, agentName) : outcomes[run.status])}
      <RunDuration run={run} />
      {!problem && run.startError && <WhyNotStarted {...run.startError} />}
      {!problem && run.pause && run.pause.actions.length > 0 && <Uncertain actions={run.pause.actions} />}
      {canRepeat && (
        <Button className="quiet" disabled={coreStopped || isSettling || !agent} title={agent ? undefined : "Choose a model below first"} onClick={() => agent && repeat(agent)}>
          Send again
        </Button>
      )}
    </p>
  );
}

const answers = { allowed: "Allowed once", denied: "Denied", expired: "Expired. The agent that asked is gone." };

function Permission({ request, disabled, onToggle }: { request: PermissionRequest; disabled: boolean; onToggle: (summary: Element) => void }) {
  const [isSending, setIsSending] = useState(false);
  const octie=useWorkspaceStore(state=>state.workspace?.discussions.find(d=>d.id===request.discussionId)?.octie);
  const isOutside = request.outsideSandbox === true;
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
  if (octie?.answer?.request===request.id) return <p>Answer saved. Waiting to resume.</p>;
  if (request.status === "blocked") {
    return <p className="blocked-action"><b>Blocked by Octave</b>{request.title}</p>;
  }
  if (request.status !== "pending") {
    return (
      <section className="permission resolved" aria-label="Permission request">
        <details>
          <summary onClick={({ currentTarget }) => onToggle(currentTarget)}>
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
      {octie && <strong>Waiting for your answer · {octie.skipped} scheduled times skipped</strong>}
      {description}
      {isOutside && <SandboxWarning />}
      {canRemember && (
        <small>Allow this exact command in this workspace until the agent session ends or Octave quits. {isOutside ? "Repeats run outside the sandbox without asking." : "Scripts may change between runs."}</small>
      )}
      <div className="answers">
        <Button className={canRemember && !isOutside ? undefined : "primary"} disabled={disabled || isSending} onClick={() => answer("allow")}>
          Allow once
        </Button>
        {canRemember && (
          <Button className={isOutside ? undefined : "primary"} disabled={disabled || isSending} onClick={() => answer("allow-session")}>
            Allow for session
          </Button>
        )}
        <Button disabled={disabled || isSending} onClick={() => answer("deny")}>
          Deny
        </Button>
      </div>
    </section>
  );
}

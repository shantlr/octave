import { maxMessageLength, type Decision, type Discussion, type PermissionRequest, type Run, type WorkspaceSnapshot } from "@octave/contracts";
import { useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import icon from "../../../../docs/brand/octave-app-icon.svg";

interface ConversationProps {
  discussion: Discussion;
  workspace: WorkspaceSnapshot;
  coreStopped: boolean;
  onDraft: (text: string) => void;
}

export function Conversation({ discussion, workspace, coreStopped, onDraft }: ConversationProps) {
  const entries = workspace.entries.filter(({ discussionId }) => discussionId === discussion.id);
  const runs = workspace.runs.filter(({ discussionId }) => discussionId === discussion.id);
  const projectName = (id: string) => workspace.projects.find((project) => project.id === id)?.name;
  const isWorking = runs.some(({ status }) => status === "streaming" || status === "waiting");
  const thread = useFollowedScroll(workspace.sequence);

  return (
    <main className="conversation">
      <header>
        <span>{projectName(discussion.homeProjectId)}</span>
        <span aria-hidden>/</span>
        <strong>{discussion.title}</strong>
        {discussion.linkedProjectIds.length > 0 && <span className="also">Also in {discussion.linkedProjectIds.map(projectName).join(", ")}</span>}
      </header>
      <div className="thread" {...thread}>
        <div className="column">
          <h1>{discussion.title}</h1>
          {runs.map((run) => (
            <article key={run.id}>
              {entries
                .filter(({ runId }) => runId === run.id)
                .map((entry) =>
                  entry.role === "user" ? (
                    <p key={entry.id} className="bubble">
                      {entry.text}
                    </p>
                  ) : (
                    <div key={entry.id} className="reply" data-testid="reply">
                      <strong>
                        <img src={icon} alt="" width="24" height="24" /> Octave
                      </strong>
                      <p>{entry.text}</p>
                    </div>
                  ),
                )}
              {workspace.requests
                .filter(({ runId }) => runId === run.id)
                .map((request) => (
                  <Permission key={request.id} request={request} disabled={coreStopped} />
                ))}
              <RunStatus run={run} />
            </article>
          ))}
        </div>
      </div>
      <Composer discussionId={discussion.id} draft={workspace.drafts[discussion.id] ?? ""} isWorking={isWorking} coreStopped={coreStopped} onDraft={onDraft} />
    </main>
  );
}

function RunStatus({ run }: { run: Run }) {
  if (run.status === "streaming") return <p className="status">Working…</p>;
  if (run.status === "waiting") return <p className="status">Waiting for your answer</p>;
  if (run.status === "interrupted") return <p className="status interrupted">Interrupted before the reply was finished. Nothing was sent again.</p>;
  return null;
}

const outcomes = { allowed: "Allowed once", denied: "Denied", expired: "Expired. The agent that asked is gone." };

function Permission({ request, disabled }: { request: PermissionRequest; disabled: boolean }) {
  const [isSending, setIsSending] = useState(false);
  const answer = async (decision: Decision) => {
    setIsSending(true);
    // The outcome arrives as a workspace event, also when the answer came too late.
    await window.octave.answerRequest(request.runId, request.id, decision).catch(() => {});
    setIsSending(false);
  };

  return (
    <section className="permission" aria-label="Permission request">
      <strong>{request.title}</strong>
      <code>{request.detail}</code>
      <div className="answers">
        {request.status === "pending" ? (
          <>
            <button className="primary" disabled={disabled || isSending} onClick={() => void answer("allow")}>
              Allow once
            </button>
            <button disabled={disabled || isSending} onClick={() => void answer("deny")}>
              Deny
            </button>
          </>
        ) : (
          <span>{outcomes[request.status]}</span>
        )}
      </div>
    </section>
  );
}

interface ComposerProps {
  discussionId: string;
  draft: string;
  isWorking: boolean;
  coreStopped: boolean;
  onDraft: (text: string) => void;
}

function Composer({ discussionId, draft, isWorking, coreStopped, onDraft }: ComposerProps) {
  const [problem, setProblem] = useState("");
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  // A retry of the same text keeps its ID, so a lost answer cannot turn into a second run.
  const submission = useRef<{ id: string; text: string }>(undefined);

  const change = (text: string) => {
    onDraft(text);
    window.octave.saveDraft(discussionId, text).then(
      () => setProblem(""),
      () => setProblem("Your last change was not saved."),
    );
  };

  const canSend = draft.trim() !== "" && !isWorking && !coreStopped;
  const send = async () => {
    if (!canSend) return;
    if (submission.current?.text !== draft) submission.current = { id: `submission-${crypto.randomUUID()}`, text: draft };
    const { id, text } = submission.current;
    try {
      const result = await window.octave.submitMessage(discussionId, id, text);
      if (result.status === "rejected") return setProblem("Your message was not sent.");
      submission.current = undefined;
      setProblem("");
      if (latestDraft.current === text) onDraft("");
    } catch {
      setProblem("Your message was not sent.");
    }
  };

  const stopped = `Octave stopped working. Quit and start it again. ${problem || "Your work is saved."}`;
  const hint = coreStopped ? stopped : problem || (isWorking ? "You can write now and send when the reply is finished." : "Enter to send");

  return (
    <form
      className="composer"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void send();
      }}
    >
      <textarea
        aria-label="Message"
        placeholder="Capture a thought or decision…"
        maxLength={maxMessageLength}
        value={draft}
        readOnly={coreStopped}
        onChange={(event) => change(event.target.value)}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          void send();
        }}
      />
      <div className="actions">
        <span role="status">{hint}</span>
        <button className="send" aria-label="Send" disabled={!canSend}>
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
            <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
    </form>
  );
}

/** Follows new text at the end, and stays put for someone who scrolled up to read. */
function useFollowedScroll(revision: number) {
  const ref = useRef<HTMLDivElement>(null);
  const isAtEnd = useRef(true);
  useLayoutEffect(() => {
    if (isAtEnd.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [revision]);
  const onScroll = () => {
    const { scrollHeight, scrollTop, clientHeight } = ref.current!;
    isAtEnd.current = scrollHeight - scrollTop - clientHeight < 24;
  };
  return { ref, onScroll };
}

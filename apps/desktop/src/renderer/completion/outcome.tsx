import { branchNameOf, type Completion, type IgnoredFiles } from "@octave/contracts";
import { useState, type ReactNode } from "react";
import { Icon } from "../controls.tsx";
import { shortCommit } from "../implementation/words.ts";
import "./completion.css";

interface OutcomeProps {
  discussionId: string;
  completion: Completion;
  ignored: IgnoredFiles | null;
  disabled: boolean;
  /** The next place to go. */
  children?: ReactNode;
}

/** After a merge was started: what became of it, and of the worktree. The two never change each other. */
export function Outcome({ discussionId, completion, ignored, disabled, children }: OutcomeProps) {
  const { status, targetRef, result, issue, cleanup } = completion;
  const [problem, setProblem] = useState("");
  const [isSending, setIsSending] = useState(false);
  const target = branchNameOf(targetRef);
  const send = async (work: () => Promise<{ status: string }>) => {
    setIsSending(true);
    const answer = await work().catch(() => undefined);
    // Refused: it went on in the meantime, and that arrives as an event.
    setProblem(answer ? "" : "That did not reach Octave. Try again.");
    setIsSending(false);
  };
  const bridge = window.octave.completion;
  const isOff = disabled || isSending;
  const personal = ignored?.personalCount ?? 0;
  // Whoever agreed to lose these files already is not asked again.
  const needsConsent = personal > 0 && (cleanup.state !== "pending" || cleanup.issue?.code === "ignored-files");
  const isBlocked = cleanup.state === "pending" && cleanup.issue !== null;
  const title =
    status === "merging" ? (
      `Merging into ${target}…`
    ) : status === "uncertain" ? (
      `Octave does not know whether ${target} has the change`
    ) : (
      <>
        Merged into {target} · <code>{shortCommit(result)}</code>
        {isBlocked && " · Cleanup pending"}
      </>
    );

  return (
    <section className="outcome" aria-label="Completion" data-state={status === "merged" ? (isBlocked ? "pending" : "done") : status}>
      <div>
        <strong role="status">
          {status === "merged" && !isBlocked && <Icon name="check" />}
          <span>{title}</span>
        </strong>
        {issue && <p>{issue.message}</p>}
        {status === "merged" && <p>{isBlocked ? cleanup.issue!.message : describeCleanup(completion)}</p>}
        {status === "merged" && cleanup.state !== "removed" && personal > 0 && (cleanup.state !== "pending" || isBlocked) && (
          <p>
            Removing the worktree also deletes <Names files={ignored!.personal} count={personal} />. Git cannot bring {personal === 1 ? "it" : "them"} back.
          </p>
        )}
        {problem && <p role="alert">{problem}</p>}
      </div>
      <div className="outcome-actions">
        {status === "uncertain" && (
          <>
            <button type="button" className="primary" disabled={isOff} onClick={() => void send(() => bridge.check(discussionId))}>
              Check again
            </button>
            <button type="button" className="outline" disabled={isOff} title="Only when you have looked at the branch. Then you can merge again." onClick={() => void send(() => bridge.discard(discussionId))}>
              It was not merged
            </button>
          </>
        )}
        {status === "merged" && (isBlocked || cleanup.state === "none" || cleanup.state === "kept") && (
          <>
            <button type="button" className={isBlocked && !needsConsent ? "primary" : "outline"} disabled={isOff} onClick={() => void send(() => bridge.cleanUp(discussionId, needsConsent ? ignored!.version : null))}>
              {needsConsent ? "Delete these files and the worktree" : isBlocked ? "Retry cleanup" : "Remove worktree"}
            </button>
            {isBlocked && (
              <button type="button" className="outline" disabled={isOff} onClick={() => void send(() => bridge.keep(discussionId))}>
                Keep worktree
              </button>
            )}
          </>
        )}
        {children}
      </div>
    </section>
  );
}

function describeCleanup({ cleanup }: Completion) {
  switch (cleanup.state) {
    case "removed":
      return "The worktree was removed. The branch and this discussion are kept.";
    case "pending":
      return "Removing the worktree…";
    case "none":
    case "kept":
      return "The worktree is kept.";
  }
}

export function Names({ files, count }: { files: readonly string[]; count: number }) {
  const shown = files.slice(0, 5);
  return (
    <span title={files.join("\n")}>
      {shown.map((file, index) => (
        <span key={file}>
          {index > 0 && ", "}
          <code>{file}</code>
        </span>
      ))}
      {count > shown.length && ` and ${count - shown.length} more`}
    </span>
  );
}

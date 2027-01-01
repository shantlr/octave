import { branchNameOf, type Completion } from "@octave/contracts";
import { useState, type ReactNode } from "react";
import { Icon } from "../controls.tsx";
import { shortCommit } from "../implementation/words.ts";
import { Button } from "../ui/button.tsx";
import "./completion.css";

interface OutcomeProps {
  discussionId: string;
  completion: Completion;
  disabled: boolean;
  /** The next place to go. */
  children?: ReactNode;
}

/** After a merge was started: what became of it, and of the worktree. The two never change each other. */
export function Outcome({ discussionId, completion, disabled, children }: OutcomeProps) {
  const { status, targetRef, result, issue, cleanup } = completion;
  const [problem, setProblem] = useState("");
  const [isSending, setIsSending] = useState(false);
  const target = branchNameOf(targetRef);
  const send = async (work: () => Promise<{ status: string; message?: string }>) => {
    setIsSending(true);
    const answer = await work().catch(() => undefined);
    // Refused: it went on in the meantime, and that arrives as an event.
    setProblem(answer ? (answer.message ?? "") : "That did not reach Octave. Try again.");
    setIsSending(false);
  };
  const bridge = window.octave.completion;
  const isOff = disabled || isSending;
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
          {status === "merged" && !isBlocked && <Icon name="check" small />}
          <span>{title}</span>
        </strong>
        {issue && <p>{issue.message}</p>}
        {status === "merged" && <p>{isBlocked ? cleanup.issue!.message : describeCleanup(completion)}</p>}
        {problem && <p role="alert">{problem}</p>}
      </div>
      <div className="outcome-actions">
        {status === "uncertain" && (
          <>
            <Button type="button" className="primary" disabled={isOff} onClick={() => send(() => bridge.check(discussionId))}>
              Check again
            </Button>
            <Button type="button" className="outline" disabled={isOff} title="Only when you have looked at the branch. Then you can merge again." onClick={() => send(() => bridge.discard(discussionId))}>
              It was not merged
            </Button>
          </>
        )}
        {status === "merged" && (isBlocked || cleanup.state === "none" || cleanup.state === "kept") && (
          <>
            <Button type="button" className={isBlocked ? "primary" : "outline"} disabled={isOff} onClick={() => send(() => bridge.cleanUp(discussionId))}>
              {isBlocked ? "Retry cleanup" : "Remove worktree"}
            </Button>
            {isBlocked && (
              <Button type="button" className="outline" disabled={isOff} onClick={() => send(() => bridge.keep(discussionId))}>
                Keep worktree
              </Button>
            )}
          </>
        )}
        {status === "merged" && cleanup.state === "removed" && (
          <Button type="button" className="outline" disabled={isOff} title="Brings the worktree back, with its branch as it was at the merge." onClick={() => send(() => bridge.restore(discussionId))}>
            Make it again
          </Button>
        )}
        {children}
      </div>
    </section>
  );
}

function describeCleanup({ cleanup }: Completion) {
  switch (cleanup.state) {
    case "removed":
      return "The worktree was removed. This discussion is kept.";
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

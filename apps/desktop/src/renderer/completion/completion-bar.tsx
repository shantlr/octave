import { branchNameOf, type CompletionResults, type MergePreview } from "@octave/contracts";
import { useRef, useState } from "react";
import { Dialog } from "../controls.tsx";
import { Select } from "../select.tsx";
import { Names } from "./outcome.tsx";

/** `launch`: everything since the start, with edits that are not committed. `result`: what the destination would get, or got. */
export type ReviewSource = "launch" | "result";

interface CompletionBarProps {
  discussionId: string;
  preview: MergePreview;
  source: ReviewSource;
  disabled: boolean;
  onSource: (source: ReviewSource) => void;
  onReport: (text: string) => void;
  onChanged: () => void;
}

const count = (amount: number, one: string, many = `${one}s`) => `${amount} ${amount === 1 ? one : many}`;

/** Below the header of a review: where the work goes, what is in the way, and the one button that merges. The discussion beside it says what became of a merge. */
export function CompletionBar({ discussionId, preview, source, disabled, onSource, onReport, onChanged }: CompletionBarProps) {
  const { branch, target, branches, result, blocked, token, uncommitted, ignored, delivery, checkout } = preview;
  const name = branchNameOf(target.ref);
  const [isSending, setIsSending] = useState(false);
  const isBusy = useRef(false);
  // A consent is for the files that were on screen. When there are others, it has to be given again.
  const version = ignored?.version ?? "";
  const [wish, setWish] = useState<{ version: string; removesCheckout: boolean }>();
  const personal = ignored?.personalCount ?? 0;
  const removesCheckout = wish?.version === version ? wish.removesCheckout : (delivery?.removesCheckout ?? false) && personal === 0;
  const isOff = disabled || isSending;

  const send = async <Answer extends { status: string; reason?: string; message?: string }>(work: () => Promise<Answer>, explain: (answer: Answer | undefined) => string) => {
    // State arrives one drawing later, and a double click is faster.
    if (isBusy.current) return undefined;
    isBusy.current = true;
    setIsSending(true);
    onReport("");
    const answer = await work().catch(() => undefined);
    onReport(explain(answer));
    onChanged();
    isBusy.current = false;
    setIsSending(false);
    return answer;
  };
  const unlessRefused = (text: string) => (answer: { status: string } | undefined) => (answer?.status === "accepted" ? "" : text);
  const bridge = window.octave.completion;
  const commitToken = uncommitted?.commitToken;
  const [confirmation, setConfirmation] = useState<string>();
  const merge = (approval: string) => void send(() => bridge.merge(discussionId, `merge-${crypto.randomUUID()}`, approval, { removesCheckout, ignoredVersion: removesCheckout && ignored ? ignored.version : null }), explainMerge);
  const chooseMode = (mode: "local" | "manual") => void send(() => bridge.chooseMode(discussionId, mode), unlessRefused("That was not saved. Try again."));
  const targetCommit = target.commit;

  const options = branches.map((ref) => ({ value: ref, label: branchNameOf(ref) }));
  if (!branches.includes(target.ref)) options.unshift({ value: target.ref, label: name });

  return (
    <section className="completion" aria-label="Completion">
      <div className="completion-row">
        <span className="route">
          <code title={branch}>{branch}</code>
          <span aria-hidden>→</span>
          <Select label="Destination" value={target.ref} options={options} disabled={isOff} onChange={(ref) => void send(() => bridge.chooseTarget(discussionId, ref), unlessRefused("This branch cannot be the destination. Choose another one."))} />
        </span>
        {result && (
          <span className="amount">
            {count(result.commits, "commit")} · {count(result.files, "file")}
            {result.advanced > 0 && ` · ${name} advanced by ${count(result.advanced, "commit")}`}
          </span>
        )}
        {result && (
          <div className="views" role="group" aria-label="Compare">
            <button aria-pressed={source === "launch"} title="Everything since the start, with edits that are not committed" onClick={() => onSource("launch")}>
              Since launch
            </button>
            <button aria-pressed={source === "result"} title={`What a merge changes in ${name} as it is now`} onClick={() => onSource("result")}>
              Merge result
            </button>
          </div>
        )}
        {delivery?.mode !== "manual" && (
          <button type="button" className="primary" disabled={isOff || (!token && !commitToken)} onClick={() => token ? merge(token) : setConfirmation(commitToken ?? undefined)}>
            Merge into {name}
          </button>
        )}
      </div>
      {confirmation && (
        <Dialog label="Commit and merge" className="editor commit-merge" onClose={() => setConfirmation(undefined)}>
          <form onSubmit={(event) => {
            event.preventDefault();
            if (isOff || confirmation !== commitToken) return;
            setConfirmation(undefined);
            merge(confirmation);
          }}>
            <h2>Commit and merge into {name}?</h2>
            {confirmation === commitToken && uncommitted ? (
              <>
                <p className="lead">Octave will commit the current contents of {count(uncommitted.count, "file")} on <code>{branch}</code>, including staged, unstaged and new files. Ignored files stay out of the commit.</p>
                {uncommitted.hasMixedEdits && (
                  <label className="loss">
                    <input type="checkbox" required /> Use the working copies for files with both staged and unstaged edits. This replaces their staged versions.
                  </label>
                )}
                <ul>{uncommitted.files.map((file, index) => <li key={index}><code>{file}</code></li>)}
                  {uncommitted.count > uncommitted.files.length && <li>And {uncommitted.count - uncommitted.files.length} more</li>}
                </ul>
                <p>If the merge fails, the commit stays on this branch.</p>
                {removesCheckout && <p>After a successful merge, Octave will remove the worktree and its ignored files.</p>}
              </>
            ) : <p role="alert">The review changed. Cancel and check it again.</p>}
            <footer>
              <button type="button" className="quiet" autoFocus onClick={() => setConfirmation(undefined)}>Cancel</button>
              <button className="primary" disabled={isOff || confirmation !== commitToken}>Commit and merge</button>
            </footer>
          </form>
        </Dialog>
      )}
      {blocked && (
        <div className="completion-row blocked">
          <p>
            {target.isSuggested && blocked.code === "undecided" && `This implementation started from ${name}. `}
            {blocked.message}
            {blocked.files.length > 0 && (
              <>
                {" "}
                <Names files={blocked.files} count={blocked.count} />
              </>
            )}
            {blocked.code === "undecided" && uncommitted && (
              <> {uncommitted.count === 1 ? "One file has" : `${uncommitted.count} files have`} changes that are not committed. <Names files={uncommitted.files} count={uncommitted.count} /></>
            )}
            {(blocked.code === "uncommitted" || blocked.code === "staged-only") && checkout && (
              <small>
                {/* A click marks the whole path. */}
                Commit by hand in <code title={checkout}>{checkout}</code>
              </small>
            )}
          </p>
          {blocked.code === "undecided" && (
            <>
              <button type="button" className="outline" disabled={isOff} title="Octave merges into a branch on this computer, only when you say so. It never pushes." onClick={() => chooseMode("local")}>
                Direct local merge
              </button>
              <button type="button" className="outline" disabled={isOff} title="For example with a pull request. Octave changes nothing in the branch." onClick={() => chooseMode("manual")}>
                Manual
              </button>
            </>
          )}
          {(blocked.code === "uncommitted" || blocked.code === "undecided") && uncommitted && (
            <button
              type="button"
              className="outline"
              disabled={isOff}
              onClick={() =>
                void send(
                  () => bridge.askCommit(discussionId, `commit-${crypto.randomUUID()}`, uncommitted.version),
                  (answer) => (answer?.status === "accepted" ? "The agent was asked to commit these edits." : answer?.reason === "stale" ? "The edits have changed. Look at them again." : answer?.reason === "no-agent" ? "Choose an agent in the discussion first." : "The agent was not asked. Try again."),
                )
              }
            >
              Ask agent to commit
            </button>
          )}
          {blocked.code === "conflicts" && targetCommit && (
            <button
              type="button"
              className="outline"
              disabled={isOff}
              onClick={() =>
                void send(
                  () => bridge.askResolution(discussionId, `resolve-${crypto.randomUUID()}`, targetCommit),
                  (answer) => (answer?.status === "accepted" ? "The agent was asked to resolve the conflicts." : answer?.reason === "stale" ? "The branches have changed. Look at them again." : answer?.reason === "no-agent" ? "Choose an agent in the discussion first." : "The agent was not asked. Try again."),
                )
              }
            >
              Ask agent to resolve conflicts
            </button>
          )}
        </div>
      )}
      {(!blocked || commitToken) && (
        <div className="completion-row cleanup">
          <label>
            <input type="checkbox" checked={removesCheckout} disabled={isOff} onChange={({ target: box }) => setWish({ version, removesCheckout: box.checked })} /> Remove worktree after merge
          </label>
          <small>
            {removesCheckout ? "The branch and the discussion are kept." : "The worktree is kept."}
            {personal > 0 && (
              <span className="loss">
                {removesCheckout ? " This also deletes " : " Removing it would delete "}
                <Names files={ignored!.personal} count={personal} />, which Git cannot bring back.
              </span>
            )}
            {removesCheckout && ignored!.rebuildable.length > 0 && (
              <>
                {" "}
                Ignored files that can be made again go too: <Names files={ignored!.rebuildable} count={ignored!.rebuildable.length} />.
              </>
            )}
          </small>
        </div>
      )}
    </section>
  );
}

function explainMerge(answer: CompletionResults["completion.merge"] | undefined) {
  if (!answer) return "That did not reach Octave. Try again.";
  if (answer.status === "merged") return "";
  switch (answer.reason) {
    case "stale":
      return "Something has changed since you looked. Nothing was merged. Look at it again.";
    case "not-merged":
      return `Nothing was merged. ${answer.message ?? ""}`;
    // The bar says so itself.
    case "already-started":
    case "uncertain":
      return "";
    default:
      return "Nothing was merged. Try again.";
  }
}

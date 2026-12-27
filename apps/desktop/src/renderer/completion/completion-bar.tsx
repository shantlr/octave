import { branchNameOf, type CompletionResults, type MergePreview } from "@octave/contracts";
import { useRef, useState } from "react";
import { CommitConfirmation } from "./commit-confirmation.tsx";
import { Select } from "../select.tsx";
import { mergeRules, type CleanupChoice, type Confirmation } from "./completion-rules.ts";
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
  const { branch, target, branches, result, blocked, uncommitted, ignored, checkout } = preview;
  const name = branchNameOf(target.ref);
  const [isSending, setIsSending] = useState(false);
  const isBusy = useRef(false);
  const [wish, setWish] = useState<CleanupChoice>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const { cleanup, showMerge, showCleanup, direct, confirmationNeeded, canConfirm } = mergeRules(preview, wish, confirmation);
  const { removesCheckout } = cleanup;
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
  const merge = (approval: string) => void send(() => bridge.merge(discussionId, `merge-${crypto.randomUUID()}`, approval, cleanup), explainMerge);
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
        {showMerge && (
          <button type="button" className="primary" disabled={isOff || (!direct && !confirmationNeeded)} onClick={() => direct ? merge(direct) : setConfirmation(confirmationNeeded)}>
            Merge into {name}
          </button>
        )}
      </div>
      {confirmation && (
        <CommitConfirmation
          branch={branch}
          name={name}
          uncommitted={canConfirm ? uncommitted : null}
          removesCheckout={removesCheckout}
          disabled={isOff}
          onClose={() => setConfirmation(undefined)}
          onConfirm={() => {
            setConfirmation(undefined);
            merge(confirmation.token);
          }}
        />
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
      {showCleanup && ignored && (
        <div className="completion-row cleanup">
          <label>
            <input type="checkbox" checked={removesCheckout} disabled={isOff} onChange={({ target: box }) => setWish({ version: ignored.version, removesCheckout: box.checked })} /> Remove worktree after merge
          </label>
          <small>
            {removesCheckout ? "The branch and the discussion are kept." : "The worktree is kept."}
            {ignored.personalCount > 0 && (
              <span className="loss">
                {removesCheckout && !cleanup.ignoredVersion ? " Cleanup will wait for your permission to delete " : removesCheckout ? " This also deletes " : " Removing it would delete "}
                <Names files={ignored.personal} count={ignored.personalCount} />, which Git cannot bring back.
              </span>
            )}
            {removesCheckout && ignored.rebuildable.length > 0 && (
              <>
                {" "}
                Ignored files that can be made again go too: <Names files={ignored.rebuildable} count={ignored.rebuildable.length} />.
              </>
            )}
          </small>
          {removesCheckout && ignored.personalCount > 0 && (
            <label>
              <input type="checkbox" checked={!!cleanup.ignoredVersion} disabled={isOff} onChange={({ target }) => setWish({ version: ignored.version, removesCheckout: true, consent: target.checked })} /> Allow deletion of these files
            </label>
          )}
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

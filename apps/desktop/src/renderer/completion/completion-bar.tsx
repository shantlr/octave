import { branchNameOf, type CompletionResults, type MergePreview } from "@octave/contracts";
import { Icon } from "../controls.tsx";
import { useId, useRef, useState } from "react";
import { CommitConfirmation } from "./commit-confirmation.tsx";
import { Select } from "../select.tsx";
import { mergeRules, type Confirmation } from "./completion-rules.ts";
import { Names } from "./outcome.tsx";

/** `launch`: everything since the start, with edits that are not committed. `result`: what the destination would get, or got. */
export type ReviewSource = "launch" | "result";

interface CompletionBarProps {
  discussionId: string;
  preview: MergePreview;
  head: string | undefined;
  source: ReviewSource;
  disabled: boolean;
  onSource: (source: ReviewSource) => void;
  onReport: (text: string) => void;
  onChanged: () => void;
}

const count = (amount: number, one: string, many = `${one}s`) => `${amount} ${amount === 1 ? one : many}`;

/** Below the header of a review: where the work goes, what is in the way, and the one button that merges. The discussion beside it says what became of a merge. */
export function CompletionBar({ discussionId, preview, head, source, disabled, onSource, onReport, onChanged }: CompletionBarProps) {
  const { branch, target, branches, result, blocked, uncommitted, checkout } = preview;
  const branchTip = useId();
  const agentTip = useId();
  const working = blocked?.code === "agent-working";
  const name = branchNameOf(target.ref);
  const [isSending, setIsSending] = useState(false);
  const [check, setCheck] = useState<{ key: string; sent: boolean }>();
  const checkKey = JSON.stringify([discussionId, checkout, preview.source]);
  // While the agent runs, its progress temporarily replaces the checkout warning.
  if (check && (check.key !== checkKey || (blocked?.code !== "checkout-busy" && blocked?.code !== "agent-working"))) setCheck(undefined);
  const isBusy = useRef(false);
  const [wish, setWish] = useState<boolean>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const { removesCheckout, showMerge, showCleanup, direct, confirmationNeeded, canConfirm } = mergeRules(preview, wish, confirmation);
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
  const merge = (approval: string) => void send(() => bridge.merge(discussionId, `merge-${crypto.randomUUID()}`, approval, removesCheckout), explainMerge);
  const chooseMode = (mode: "local" | "manual") => void send(() => bridge.chooseMode(discussionId, mode), unlessRefused("That was not saved. Try again."));
  const targetCommit = target.commit;
  const checkoutHead = preview.source;

  const options = branches.map((ref) => ({ value: ref, label: branchNameOf(ref) }));
  if (!branches.includes(target.ref)) options.unshift({ value: target.ref, label: name });

  const askCommit = uncommitted && (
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
  );

  return (
    <section className="completion" aria-label="Completion">
      <div className="merge-row">
        <span className="route">
          <span className="branch-info">
            <button className="quiet" aria-describedby={branchTip}><Icon name="branch" /><code>{branch}</code></button>
            <span className="head" role="tooltip" id={branchTip}>{branch}{head && `\nHEAD · ${head}`}</span>
          </span>
          <Icon name="arrow" />
          <Select label="Destination" value={target.ref} options={options} disabled={isOff} onChange={(ref) => void send(() => bridge.chooseTarget(discussionId, ref), unlessRefused("This branch cannot be the destination. Choose another one."))} />
        </span>
        {working && (
          <span className="agent-info">
            <button className="quiet" aria-label="Agent working" aria-describedby={agentTip}><span>Agent</span> working</button>
            <span role="tooltip" id={agentTip}>Wait for the agent to finish or stop it before merging this checkout.</span>
          </span>
        )}
        {showMerge && (
          <button type="button" className="primary" aria-label={`Merge into ${name}`} disabled={isOff || working || (!direct && !confirmationNeeded)} onClick={() => direct ? merge(direct) : setConfirmation(confirmationNeeded)}>
            Merge<span>into {name}</span>
          </button>
        )}
      </div>
      {result && (
        <div className="completion-row">
          <span className="amount">
            {count(result.commits, "commit")} · {count(result.files, "file")}
            {result.advanced > 0 && ` · ${name} advanced by ${count(result.advanced, "commit")}`}
          </span>
          <div className="views" role="group" aria-label="Compare">
            <button aria-pressed={source === "launch"} title="Everything since the start, with edits that are not committed" onClick={() => onSource("launch")}>
              Since launch
            </button>
            <button aria-pressed={source === "result"} title={`What a merge changes in ${name} as it is now`} onClick={() => onSource("result")}>
              Merge result
            </button>
          </div>
        </div>
      )}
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
      {blocked?.code === "uncommitted" ? (
        <UncommittedNotice key={discussionId} files={blocked.files} total={blocked.count} checkout={checkout}>
          {askCommit}
        </UncommittedNotice>
      ) : blocked && !working && (
        <div className={blocked.code === "checkout-busy" ? "completion-row blocked unfinished" : "completion-row blocked"}>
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
            {blocked.code === "staged-only" && checkout && (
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
          {blocked.code === "undecided" && askCommit}
          {blocked.code === "checkout-busy" && checkoutHead && (
            <button
              type="button"
              className="outline"
              aria-live="polite"
              title="Check which Git operation is unfinished in this checkout, explain what happened, and recommend how to proceed. Don’t make any changes yet."
              disabled={isOff || !!check}
              onClick={() =>
                void send(
                  () => {
                    setCheck({ key: checkKey, sent: false });
                    return bridge.askCheck(discussionId, `check-${crypto.randomUUID()}`, checkoutHead);
                  },
                  (answer) => {
                    if (answer?.status === "accepted") {
                      setCheck({ key: checkKey, sent: true });
                      return "The agent was asked to check this checkout.";
                    }
                    setCheck(undefined);
                    if (!answer) return "Could not confirm whether the prompt was sent. Check the discussion.";
                    if (answer.reason === "stale") return "The checkout has changed. Look at it again.";
                    if (answer.reason === "no-agent") return "Choose an agent in the discussion first.";
                    return "The agent was not asked. Try again.";
                  },
                )
              }
            >
              {check?.sent ? "✓ Prompt sent" : check ? "Sending…" : "Ask agent to check"}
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
      {showCleanup && (
        <div className="completion-row cleanup">
          <label>
            <input type="checkbox" checked={removesCheckout} disabled={isOff} onChange={({ target: box }) => setWish(box.checked)} /> Remove worktree after merge
          </label>
          <small>{removesCheckout ? "The branch and the discussion are kept." : "The worktree is kept."}</small>
        </div>
      )}
    </section>
  );
}

function UncommittedNotice({ files, total, checkout, children }: { files: readonly string[]; total: number; checkout: string | null; children: React.ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const details = useId();
  const shown = files.slice(0, 5);
  return (
    <div className="blocked uncommitted">
      <div className="completion-row">
        <button type="button" className="file-count" aria-expanded={expanded} aria-controls={details} onClick={() => setExpanded(!expanded)}>
          <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {count(total, "file")} with uncommitted changes
        </button>
        {children}
      </div>
      <div className="commit-details" id={details} aria-hidden={!expanded}>
        <div>
          <div className="commit-paths">
            {shown.map((file) => <div key={file}><code>{file}</code></div>)}
            {total > shown.length && <div>and {total - shown.length} more</div>}
            {checkout && <div className="manual-path">Commit by hand in <code>{checkout}</code></div>}
          </div>
        </div>
      </div>
    </div>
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

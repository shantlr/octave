import { recordMerge, resolveConflict, explainResolution } from "./conflicts.ts";
import { branchNameOf, type CompletionResults, type MergePreview } from "@octave/contracts";
import { Checkbox, Icon } from "../controls.tsx";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { ariaKeys, label, reviewKeys } from "../shortcuts.ts";
import { CommitConfirmation } from "./commit-confirmation.tsx";
import { SquashConfirmation } from "./squash-confirmation.tsx";
import { forgetEdit } from "./squash-message.ts";
import { Select } from "../select.tsx";
import { Button } from "../ui/button.tsx";
import { askAgent, useAsked } from "./asked.ts";
import { mergeRules, type Confirmation } from "./completion-rules.ts";
import { AskAgent, ConflictNotice, UncommittedNotice } from "./file-notice.tsx";
import { Names } from "./outcome.tsx";

/** `launch`: everything since the start, with edits that are not committed. `result`: what the destination would get, or got. */
export type ReviewSource = "launch" | "result";

interface CompletionBarProps {
  discussionId: string;
  preview: MergePreview;
  /** When the check began that `preview` comes from. */
  lookedAt: number;
  head: string | undefined;
  /** Missing while the review is about something else. */
  source: ReviewSource | undefined;
  disabled: boolean;
  onSource: (source: ReviewSource) => void;
  onReport: (text: string) => void;
  onChanged: () => void;
}

const count = (amount: number, one: string, many = `${one}s`) => `${amount} ${amount === 1 ? one : many}`;

const mergeKey = { "data-shortcut": reviewKeys.merge.key, "aria-keyshortcuts": ariaKeys(reviewKeys.merge) };

/** Below the header of a review: where the work goes, what is in the way, and the one button that merges. The discussion beside it says what became of a merge. */
export function CompletionBar({ discussionId, preview, lookedAt, head, source, disabled, onSource, onReport, onChanged }: CompletionBarProps) {
  const { branch, target, branches, result, blocked, uncommitted, checkout } = preview;
  const branchTip = useId();
  const agentTip = useId();
  const working = blocked?.code === "agent-working";
  const name = branchNameOf(target.ref);
  const [isSending, setIsSending] = useState(false);
  const [isMerging, setIsMerging] = useState(false);
  const asked = { resolve: useAsked(discussionId, "resolve", lookedAt), commit: useAsked(discussionId, "commit", lookedAt) };
  const [check, setCheck] = useState<{ key: string; sent: boolean }>();
  const checkKey = JSON.stringify([discussionId, checkout, preview.source]);
  // While the agent runs, its progress temporarily replaces the checkout warning.
  if (check && (check.key !== checkKey || (blocked?.code !== "checkout-busy" && blocked?.code !== "agent-working"))) setCheck(undefined);
  const isBusy = useRef(false);
  const [wish, setWish] = useState<boolean>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const { removesCheckout, showMerge, showCleanup, isSquash, direct, confirmationNeeded, canConfirm } = mergeRules(preview, wish, confirmation);
  const isOff = disabled || isSending;

  const send = async <Answer extends { status: string; reason?: string; message?: string }>(work: () => Promise<Answer | undefined>, explain: (answer: Answer | undefined) => string) => {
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
  const merge = (approval: string, message?: string) => send(async () => {
    setIsMerging(true);
    const answer = await bridge.merge(discussionId, `merge-${crypto.randomUUID()}`, approval, removesCheckout, message).finally(() => setIsMerging(false));
    if (answer.status === "merged") forgetEdit(discussionId);
    recordMerge(discussionId, answer);
    return answer;
  }, explainMerge);
  const chooseMode = (mode: "local" | "manual") => send(() => bridge.chooseMode(discussionId, mode), unlessRefused("That was not saved. Try again."));
  const conflict = preview.conflict;
  const checkoutHead = preview.source;

  const options = branches.map((ref) => ({ value: ref, label: branchNameOf(ref) }));
  if (!branches.includes(target.ref)) options.unshift({ value: target.ref, label: name });

  const cleanup = showCleanup && (
    <label className="cleanup" title="The discussion is kept.">
      <Checkbox checked={removesCheckout} disabled={isOff} onChange={({ target: box }) => setWish(box.checked)} /> Remove the worktree after a merge
    </label>
  );

  const askCommit = uncommitted && (
    <AskAgent
      labels={["Ask agent to commit", "Ask to commit", "Ask to commit"]}
      disabled={isOff}
      asked={disabled ? undefined : asked.commit}
      onClick={() =>
        send(
          () => askAgent(discussionId, "commit", () => bridge.askCommit(discussionId, `commit-${crypto.randomUUID()}`, uncommitted.version)),
          (answer) => (answer?.status === "accepted" ? "The agent was asked to commit these edits." : answer?.reason === "stale" ? "The edits have changed. Look at them again." : answer?.reason === "no-agent" ? "Choose a model in the discussion first." : "The agent was not asked. Try again."),
        )
      }
    />
  );

  const bar = useRef<HTMLElement>(null);
  const hasFocus = useRef(false);
  // A button that is turned off or goes away takes the focus with it. The review keeps it, so its keys go on working.
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (hasFocus.current && (active === document.body || (bar.current!.contains(active) && active!.matches(":disabled")))) bar.current!.closest("aside")?.focus({ preventScroll: true });
  });

  return (
    <section ref={bar} className="completion" aria-label="Completion" onFocus={() => (hasFocus.current = true)} onBlur={() => (hasFocus.current = false)}>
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
        {showMerge && isSquash && (
          <Button type="button" className="primary" isWorking={isMerging} aria-label={`Squash and merge into ${name}`} title={`Squash and merge into ${name}`} {...mergeKey} disabled={isOff || working || !confirmationNeeded} onClick={() => setConfirmation(confirmationNeeded)}>
            Squash<kbd aria-hidden>{label(reviewKeys.merge)}</kbd>
          </Button>
        )}
        {showMerge && !isSquash && (
          <Button type="button" className="primary" isWorking={isMerging} aria-label={`Merge into ${name}`} {...mergeKey} disabled={isOff || working || (!direct && !confirmationNeeded)} onClick={() => direct ? merge(direct) : setConfirmation(confirmationNeeded)}>
            Merge<span>into {name}</span><kbd aria-hidden>{label(reviewKeys.merge)}</kbd>
          </Button>
        )}
      </div>
      {result && (
        <div className="completion-row">
          <span className="amount">
            {count(result.commits, "commit")}{isSquash && " → 1 commit"} · {count(result.files, "file")}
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
          {cleanup}
        </div>
      )}
      {confirmation && isSquash && (
        <SquashConfirmation
          key={confirmation.token}
          discussionId={discussionId}
          name={name}
          preview={preview}
          confirmation={confirmation}
          isCurrent={canConfirm}
          disabled={isOff}
          onClose={() => setConfirmation(undefined)}
          onConfirm={(message) => {
            setConfirmation(undefined);
            void merge(confirmation.token, message);
          }}
        />
      )}
      {confirmation && !isSquash && (
        <CommitConfirmation
          branch={branch}
          name={name}
          uncommitted={canConfirm ? uncommitted : null}
          removesCheckout={removesCheckout}
          disabled={isOff}
          onClose={() => setConfirmation(undefined)}
          onConfirm={() => {
            setConfirmation(undefined);
            void merge(confirmation.token);
          }}
        />
      )}
      {blocked?.code === "uncommitted" ? (
        <UncommittedNotice key={discussionId} files={blocked.files} total={blocked.count} checkout={checkout}>
          {askCommit}
        </UncommittedNotice>
      ) : blocked?.code === "conflicts" ? (
        <ConflictNotice key={`${discussionId} conflicts`} name={name} files={blocked.files} total={blocked.count}>
          {conflict && (
            <AskAgent
              labels={["Ask agent to resolve conflicts", "Ask agent to resolve", "Ask agent"]}
              disabled={isOff}
              asked={disabled ? undefined : asked.resolve}
              onClick={() => send(() => askAgent(discussionId, "resolve", () => resolveConflict(discussionId, conflict)), explainResolution)}
            />
          )}
        </ConflictNotice>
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
              <Button type="button" className="outline" disabled={isOff} title="Octave merges into a branch on this computer, only when you say so. It never pushes." onClick={() => chooseMode("local")}>
                Direct local merge
              </Button>
              <Button type="button" className="outline" disabled={isOff} title="For example with a pull request. Octave changes nothing in the branch." onClick={() => chooseMode("manual")}>
                Manual
              </Button>
            </>
          )}
          {blocked.code === "undecided" && askCommit}
          {blocked.code === "checkout-busy" && checkoutHead && (
            <Button
              type="button"
              className="outline"
              aria-live="polite"
              workingText="Sending"
              title="Check which Git operation is unfinished in this checkout, explain what happened, and recommend how to proceed. Don’t make any changes yet."
              disabled={isOff || !!check}
              onClick={() =>
                send(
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
                    if (answer.reason === "no-agent") return "Choose a model in the discussion first.";
                    return "The agent was not asked. Try again.";
                  },
                )
              }
            >
              {check?.sent ? <><Icon name="check" small /> Prompt sent</> : "Ask agent to check"}
            </Button>
          )}
        </div>
      )}
      {!result && cleanup && <div className="completion-row">{cleanup}</div>}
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
    case "terminal-in-use":
      return answer.message ?? "";
    // The bar says so itself.
    case "already-started":
    case "uncertain":
      return "";
    default:
      return "Nothing was merged. Try again.";
  }
}

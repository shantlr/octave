import { branchNameOf, mainRef, openResolution, planProgress, type FeatureBranch, type FeatureResults, type LaunchResult, type ResolveRejection } from "@octave/contracts";
import { useEffect, useRef, useState, type RefObject } from "react";
import { FileNotice } from "../completion/file-notice.tsx";
import { explainLaunch } from "../implementation/words.ts";
import { useRepeatedLook } from "../looking.ts";
import { ariaKeys, label, reviewKeys } from "../shortcuts.ts";
import { Button } from "../ui/button.tsx";
import { useShortcuts } from "../ui/keys.ts";
import { useWorkspaceFields } from "../workspace.ts";
import type { PlanRow } from "./plan-words.ts";

/** What the shared branch and main both changed. Undefined while something else decides first. */
export function conflictOf(feature: FeatureBranch, rows: PlanRow[]) {
  const { status, issue } = feature.merge ?? {};
  return status === "failed" && issue?.code === "conflicts" && planProgress(rows).canMerge ? issue : undefined;
}

interface Props {
  feature: FeatureBranch;
  rows: PlanRow[];
  /** The key works while the focus is in here. */
  pane: RefObject<HTMLElement | null>;
  disabled: boolean;
  onOpen: (discussionId: string) => void;
}

/** Above the shared branch while it conflicts with main: the files, and the session that resolves them. */
export function FeatureConflict({ feature, rows, pane, disabled, onOpen }: Props) {
  const { implementations } = useWorkspaceFields(({ implementations }) => ({ implementations }));
  const canConflict = planProgress(rows).canMerge && feature.merge?.status !== "merging" && feature.merge?.status !== "merged";
  // What is different arrives as an event.
  const lookNow = useRepeatedLook(canConflict && !disabled ? feature.id : null, async () => {
    await window.octave.features.look(feature.id).catch(() => undefined);
    return () => {};
  });
  const session = openResolution(feature.id, implementations);
  const sessionId = session?.discussionId;
  // Its merge, or the end of its work, can settle the conflicts.
  useEffect(() => lookNow(), [sessionId, lookNow]);

  const [problem, setProblem] = useState("");
  const conflict = conflictOf(feature, rows);
  const isShown = conflict !== undefined;
  useEffect(() => {
    if (!isShown || sessionId) setProblem("");
  }, [isShown, sessionId]);
  const action = useRef<HTMLButtonElement>(null);
  useShortcuts(pane, isShown && !session ? [{ ...reviewKeys.ask, run: () => action.current?.click() }] : []);
  if (!conflict) return null;

  const resolve = async () => {
    const result = await window.octave.features.resolve(feature.id, `launch-${crypto.randomUUID()}`).catch(() => undefined);
    // An accepted one arrives as an event, and takes the place of this button.
    setProblem(result?.status === "accepted" ? "" : explain(result));
  };
  const button = session ? (
    <button type="button" className="outline ask-agent" onClick={() => onOpen(session.discussionId)}>Open session</button>
  ) : (
    <Button ref={action} type="button" className="outline ask-agent" aria-keyshortcuts={ariaKeys(reviewKeys.ask)} data-shortcut={reviewKeys.ask.key} disabled={disabled} onClick={resolve}>
      {problem ? "Try again" : <>Ask agent to resolve<kbd aria-hidden>{label(reviewKeys.ask)}</kbd></>}
    </Button>
  );
  const files = conflict.files ?? [];
  const total = conflict.count ?? files.length;
  const words = `${total || "Some"} ${total === 1 ? "file conflicts" : "files conflict"} with ${branchNameOf(mainRef)}`;
  return (
    <section className="completion feature-conflict" aria-label="Conflicts with main">
      {problem && !session ? (
        <div className="blocked file-notice">
          <div className="notice-row failed">
            <p role="alert"><strong>The agent could not start</strong><small>{problem}</small></p>
            {button}
          </div>
        </div>
      ) : (
        <FileNotice className="conflicts" labels={[words, words, words]} files={files} total={total}>{button}</FileNotice>
      )}
    </section>
  );
}

const problems: Partial<Record<ResolveRejection, string>> = {
  "no-agent": "Choose a model in this discussion, then try again. Nothing was changed.",
  "no-conflict": "The branch does not conflict with main any more.",
  "unknown-feature": "The shared branch is not there any more.",
  "unfinished-work": "Another implementation is running or waits for its merge. Merge or drop it first.",
  "branch-failed": "Git could not read the shared branch. Look at the repository, then try again.",
};

function explain(result: FeatureResults["feature.resolve"] | undefined) {
  if (!result) return "Octave did not answer. Try again.";
  if (result.status === "accepted") return "";
  return problems[result.reason] ?? explainLaunch(result as LaunchResult);
}

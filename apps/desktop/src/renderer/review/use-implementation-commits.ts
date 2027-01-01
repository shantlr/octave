import type { CommitsResults, CompletionLook, ImplementationCommits } from "@octave/contracts";
import { useEffect, useState } from "react";

type Problem = Extract<CommitsResults["commits.implementation"], { status: "rejected" }>["reason"];

/** `merged` has none, because the commits are only for work that is still under review. */
export type CommitsState = { status: "loading" } | { status: "merged" } | { status: "failed"; reason: Problem } | ({ status: "loaded"; source: string } & ImplementationCommits);

const pause = 5000;

/**
 * The commits between the two ends that the last look at the merge found. That look repeats itself, so new commits arrive with it,
 * and those of a runner are on this Mac by then. Two commits always have the same ones between them, so only a failure is asked again.
 * Nothing is asked while nobody sees the list. Whoever comes back gets what was read before, until the new answer is there.
 */
export function useImplementationCommits(discussionId: string, { look, hasAnswered }: { look: CompletionLook | undefined; hasAnswered: boolean }, { isMerged, isVisible }: { isMerged: boolean; isVisible: boolean }): CommitsState {
  const [answer, setAnswer] = useState<CommitsState>({ status: "loading" });
  const { source, target } = !look ? { source: null, target: null } : look.status === "started" ? look.completion : { source: look.preview.source, target: look.preview.target.commit };

  useEffect(() => {
    if (source === null || isMerged || !isVisible) return;
    let isCurrent = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      const result = await window.octave.commits.implementation(discussionId, source, target).catch(() => ({ status: "rejected", reason: "failed" }) as const);
      if (!isCurrent) return;
      if (result.status === "loaded") return setAnswer({ ...result, source });
      setAnswer({ status: "failed", reason: result.reason });
      timer = setTimeout(ask, pause);
    };
    void ask();
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [discussionId, source, target, isMerged, isVisible]);

  if (isMerged) return { status: "merged" };
  // Commits that were read stay when the next look fails.
  if (source === null && hasAnswered && answer.status !== "loaded") return { status: "failed", reason: "workspace-unavailable" };
  return answer;
}

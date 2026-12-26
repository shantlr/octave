import type { CompletionLook } from "@octave/contracts";
import { useEffect, useState } from "react";
import { useRepeatedLook } from "../looking.ts";

/** What can happen to the work of an implementation now, or what has happened to it. */
export function useCompletion(discussionId: string, isWanted: boolean) {
  const [found, setFound] = useState<{ discussionId: string; look: CompletionLook }>();
  /** The core has said that there is nothing to complete yet, as before the checkout is there. */
  const [refusedId, setRefusedId] = useState<string>();
  const lookNow = useRepeatedLook(isWanted ? discussionId : null, async () => {
    const result = await window.octave.completion.look(discussionId).catch(() => undefined);
    return () => {
      setRefusedId(result?.status === "rejected" ? discussionId : undefined);
      // Without an answer, the last one stays. A merge compares everything again anyway.
      if (result?.status !== "found") return;
      setFound((last) => (last?.discussionId === discussionId && JSON.stringify(last.look) === JSON.stringify(result.look) ? last : { discussionId, look: result.look }));
    };
  });
  // A merge that was started somewhere else, a new setting, or the end of an agent.
  useEffect(() => {
    if (!isWanted) return;
    return window.octave.onWorkspaceEvent((event) => {
      if (event.type === "implementation.changed" || event.type === "repositories.changed" || event.type === "run.changed") lookNow();
    });
  }, [isWanted, lookNow]);
  return { look: isWanted && found?.discussionId === discussionId ? found.look : undefined, isUnavailable: refusedId === discussionId, lookNow };
}

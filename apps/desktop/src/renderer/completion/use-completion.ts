import { isLive, type CompletionLook } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import { useRepeatedLook } from "../looking.ts";
import { changesMerge } from "../review/relevance.ts";
import { useWorkspaceStore } from "../workspace.ts";

/** What can happen to the work of an implementation now, or what has happened to it. */
export function useCompletion(discussionId: string, isWanted: boolean) {
  const [found, setFound] = useState<{ discussionId: string; look: CompletionLook }>();
  const [answeredId, setAnsweredId] = useState<string>();
  const [lookedAt, setLookedAt] = useState(0);
  const lookNow = useRepeatedLook(isWanted ? discussionId : null, async () => {
    const startedAt = performance.now();
    const result = await window.octave.completion.look(discussionId).catch(() => undefined);
    return () => {
      setAnsweredId(discussionId);
      // Without an answer, the last one stays. A merge compares everything again anyway.
      if (result?.status !== "found") return;
      setLookedAt(startedAt);
      setFound((last) => (last?.discussionId === discussionId && JSON.stringify(last.look) === JSON.stringify(result.look) ? last : { discussionId, look: result.look }));
    };
  });
  // A merge that was started somewhere else, a new setting, or the start or the end of an agent. What an agent does in between comes too often.
  const wasLive = useRef<boolean>(undefined);
  useEffect(() => {
    if (!isWanted) return;
    wasLive.current = undefined;
    return window.octave.onWorkspaceEvent((event) => {
      if (event.type === "run.changed") {
        if (event.run.discussionId !== discussionId || isLive(event.run.status) === wasLive.current) return;
        wasLive.current = isLive(event.run.status);
        lookNow();
      } else if (changesMerge(event, discussionId, useWorkspaceStore.getState().workspace)) lookNow();
    });
  }, [discussionId, isWanted, lookNow]);
  /** Also after a look that failed, so nobody waits for more than the first answer. */
  const hasAnswered = answeredId === discussionId;
  return { hasAnswered, look: isWanted && found?.discussionId === discussionId ? found.look : undefined, /** When the check began that `look` comes from. */ lookedAt, lookNow };
}

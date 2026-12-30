import { useEffect, useMemo, useState } from "react";
import { baseRequests, type Look } from "./launch-branches.ts";

/** Keep the last result visible during a refresh. Only the latest completed lookup can authorize a launch. */
export function useBase(repositoryId: string | undefined) {
  // Returning to A after visiting B starts a new lookup, even if B never answered.
  const [attempt, setAttempt] = useState(0);
  const visit = useMemo(() => ({ repositoryId }), [repositoryId, attempt]);
  const [answer, setAnswer] = useState<{ visit: typeof visit; look: Look; refreshing: boolean }>();
  useEffect(() => {
    const { repositoryId } = visit;
    if (repositoryId === undefined) return;
    const requests = baseRequests(() => window.octave.implementations.look(repositoryId), (look) => setAnswer({ visit, look, refreshing: false }));
    const refresh = () => {
      setAnswer((last) => last?.visit === visit ? { ...last, refreshing: true } : undefined);
      void requests.refresh();
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      requests.cancel();
      window.removeEventListener("focus", refresh);
    };
  }, [visit]);
  const current = answer?.visit === visit ? answer : undefined;
  return { look: current?.look, refreshing: repositoryId !== undefined && (!current || current.refreshing), lookAgain: () => setAttempt((count) => count + 1) };
}

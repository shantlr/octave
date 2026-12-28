import type { UpdateState } from "@octave/contracts";
import { useEffect, useState } from "react";

const doneTime = 4000;

/** What the sidebar has to say about a rebuild. Undefined when there is nothing, or when the person has seen how it ended. */
export function useUpdateNotice(state: UpdateState | undefined, isPageOpen: boolean): UpdateState | undefined {
  /** Every new outcome is another object. */
  const [seen, setSeen] = useState<UpdateState>();

  useEffect(() => {
    if (state?.status !== "restarted" && state?.status !== "failed") return;
    if (isPageOpen) {
      setSeen(state);
      return;
    }
    // A failure waits until somebody has looked.
    if (state.status === "failed") return;
    const timer = setTimeout(() => setSeen(state), doneTime);
    return () => clearTimeout(timer);
  }, [isPageOpen, state]);

  return state?.status === "idle" || seen === state ? undefined : state;
}

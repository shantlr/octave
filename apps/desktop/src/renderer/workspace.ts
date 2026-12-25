import type { WorkspaceEvent } from "@octave/contracts";
import { useEffect, useReducer } from "react";
import { initialState, reduce } from "./workspace-state.ts";

export function useWorkspace() {
  const [state, dispatch] = useReducer(reduce, initialState);

  useEffect(() => window.octave.onCoreStopped(() => dispatch({ type: "core-stopped" })), []);

  useEffect(() => {
    let isCurrent = true;
    let early: WorkspaceEvent[] | undefined = [];
    // Listening starts before the snapshot is requested, so nothing falls between the two.
    const stop = window.octave.onWorkspaceEvent((event) => {
      if (early) early.push(event);
      else dispatch({ type: "event", event });
    });
    window.octave.getWorkspace().then(
      (workspace) => {
        if (!isCurrent) return;
        dispatch({ type: "loaded", workspace });
        for (const event of early ?? []) dispatch({ type: "event", event });
        early = undefined;
      },
      () => isCurrent && dispatch({ type: "core-stopped" }),
    );
    return () => {
      isCurrent = false;
      stop();
    };
  }, [state.isStale]);

  return [state, dispatch] as const;
}
